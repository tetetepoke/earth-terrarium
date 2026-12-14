import { startupMark } from './startup-timing';
import { installPreview, IS_PREVIEW } from './preview';
import { parseEraArchive, mergeEraArchives, eraFromFileName, type EraArchive } from './storage/era-archive';
import { METABOLISMS } from './life/biosphere';
import { resourceField } from './sim/resources';
import { ENV_DOMAIN_VERSION, stampRecordFromWorker } from './storage/world-payload';
import { addEvents, addMap, addPoint, emptyTimeline } from './sim/timeline';
import { DEPOSIT_TYPES } from './sim/minerals';
import type { DepositAtPoint } from './ui/hud';
import type { HistoryEvent } from './sim/history';
import './style.css';
import * as THREE from 'three';
import { generateWorld, type WorldState } from './sim/world';
import { newRecord, restore, encodeFields, physicsHash, branch, reproWarning, reproVersionError, SNAPSHOT_FIELDS, type WorldlineRecord } from './sim/history';
import { normalizeParams, presetById } from './sim/planet';
import { celestialAt, equilibriumTide } from './sim/celestial';
import { SimClient, type SimState, type TerrainUpdate } from './sim-client';
import { createEnvironmentAPI } from './sim/api';
import { PlanetView } from './render/planet-view';
import { DEFAULT_DISPLAY, makeRenderSource, type DisplaySettings } from './render/terrain-sampler';
import type { MapMode } from './render/palette';
import { Hud } from './ui/hud';
import { openSetup } from './ui/setup';
import { deleteLegacyDatabase, fromFileJSON, loadLegacy, packFields, toFileJSON, unpackFields, type SaveData } from './storage/save-store';
import { CloudSaveEngine } from './storage/cloud/save-engine';
import { LoadQueue, type LoadCtx, type LoadKind } from './storage/cloud/load-queue';
import { Reflector } from './storage/cloud/reflect';
import { CHUNK_BYTES, decodeChunk, encodeChunk, planChunks } from './storage/cloud/chunks';
import { DropboxAuth, beginLogin, buildAppKey, getAppKey, redirectUri, setAppKey } from './storage/cloud/dropbox-auth';
import { DropboxBackend } from './storage/cloud/dropbox-client';
import type { WorldPayload } from './storage/cloud/format';
import { pauseDecision, readMemory } from './storage/cloud/memory-guard';
import { CloudPanel, loadingProgressText, statusText } from './ui/cloud-panel';
import { TimelinePanel } from './ui/timeline-panel';
import { generateRegion } from './sim/regional';
import { LIFE_DOMAIN_VERSION } from './life/engine';
import { H_COUNT } from './life/hypotheses';
import { BIOMASS_CHANNEL } from './life/engine';
import { helpButton } from './ui/help';
import { escapeHtml, latlon } from './ui/format';
import { VisualUI } from './ui/visual-ui';
import { openMicroscope } from './ui/microscope';
import { openSection } from './ui/section-view';
import { ROCK_NAMES } from './sim/tectonics';

/**
 * アプリの組み立て。シミュレーション（sim/）・描画（render/）・保存（storage/）・UI（ui/）をつなぐだけで、
 * 物理の計算はここでは行わない。
 * シミュレーションの状態は RAM（WorldState）にだけ置き、永続保存は Dropbox（storage/cloud/）に限る。
 */
startupMark('main-start');
const canvas = document.getElementById('planet') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui') as HTMLElement;
makeStars(document.getElementById('stars') as HTMLElement);

let resField: Float32Array | undefined;
let world: WorldState | null = null;
let record: WorldlineRecord | null = null;
let presetId = 'prebiotic';
let display: DisplaySettings = { ...DEFAULT_DISPLAY };
let mode: MapMode = 'normal';
let selected: THREE.Vector3 | null = null;
let speed: string | null = 'x1000';
let simulationPause: string | null = null;  // メモリ不足で一時停止中の理由（null なら時間を進めてよい）
const sim = new SimClient();

const view = new PlanetView(canvas);
startupMark('three-init');
const hud = new Hud(uiRoot, {
  history() { if (record && world) { record.simTime = world.simTime; timelinePanel.open(record, cloud.listCommits()); void sim.lifeHistory().then(h => timelinePanel.setLife(h?.rows ?? null, h?.bio ?? null)); } },
  observe() { cloudPanel.open(); hud.toast(cloud.status.connected ? '見たい地球の「👀 見る」を押してください' : 'Dropbox に接続すると、保存された地球を見られます', 4000); },
  turbo() { setTurbo(appMode !== 'turbo'); },
  pcEngine() { showPcEngine(); },
  region() { if (world && selected) showRegion(world.grid.cellAt(selected.x, selected.y, selected.z)); },
  mode(m) { mode = m; view.setMode(m); },
  lifeLambda(x) { for (let h = 0; h < H_COUNT; h++) sim.lifeLambda(h, Math.pow(10, x)); hud.toast(`生命誕生の係数 Λ を 10^${x} にしました（仮定の値）`); },
  lifeSpecies(s) { selectLifeChannel(s); },
  lifeTree() { return sim.lifeTree(); },
  north() { view.cam.northUp(); },
  overview() { view.overview(); },
  save() { void persist('manual'); },
  cloud() { cloudPanel.toggle(); },
  exportFile() { void exportFile(); },
  importFile(f) { void importFile(f); },
  importArchive(f) { void importArchive(f); },
  archiveDropbox() { void openDropboxArchive(); },
  newPlanet() { void createPlanet(true); },
  display(d) { display = d; view.setDisplay(d); cloud.markDirty(); },
  descend() { if (selected) view.descendTo(selected); },
  closePoint() { selected = null; view.showMarker(null); visual.setSelected(false); },
  expertChanged() { selected = null; view.showMarker(null); },
  speed(id) { setSpeed(id); },
  sunlight(v) { view.setSunlight(v); }
}, display);

// ───────── Visual Phase 1：視点の段階・7つの表示モード・タイムライン・顕微鏡・内部の断面 ─────────
const visual = new VisualUI(uiRoot, {
  flyStage(st) { view.flyToStage(st, selected ?? undefined); },
  openMicroscope() { void showMicroscope(); },
  openSection() { showSection(); },
  history() { hud.historyOpen(); },
  events: () => record?.events ?? [],
  simTime: () => world?.simTime ?? 0,
  zoomStep(f) { const c = view.cam, d = THREE.MathUtils.clamp(c.distance * f, c.minDistance, c.maxDistance); c.flyTo(c.up(), d, c.maxTilt(d) * 0.85); }
});
view.onStage = st => { visual.setStage(st); if (st >= 4) void refreshSceneryLife(true); };
view.cam.onPastMin = () => { if (view.stage >= 5) void showMicroscope(); };
/** 注視点の場所（地点を選んでいればその場所）のセル */
function focusCell() { if (!world) return -1; const d = selected ?? view.focusDir(); return world.grid.cellAt(d.x, d.y, d.z); }
let sceneryAsked = 0;
/** 地表の風景の微生物：注視点のセルの生命（生命エンジンの計算値）を約2秒ごとに聞く */
async function refreshSceneryLife(force = false) {
  if (!world || view.stage < 4) return;
  if (!force && performance.now() - sceneryAsked < 2000) return;
  sceneryAsked = performance.now();
  const c = world.grid.cellAt(...view.focusDir().toArray() as [number, number, number]);
  const info = await sim.lifePoint(c);
  if (!info) return; // 計算が忙しくて答えが来なかった：前の表示のまま
  view.setSceneryLife(info.life ? { lineages: info.life.lineages.map(L => ({ mode: L.mode, layers: L.layers ?? [L.biomass, 0, 0] })), waterDepth: world.waterDepth[c] } : null);
}
function placeName(c: number) {
  if (!world) return '';
  const g = world.grid.center;
  return latlon(Math.asin(Math.max(-1, Math.min(1, g[c * 3 + 1]))) * 180 / Math.PI, Math.atan2(g[c * 3], g[c * 3 + 2]) * 180 / Math.PI);
}
async function showMicroscope() {
  if (!world) return;
  const c = focusCell(), kind = world.waterDepth[c] > 0 ? '海' : '陸';
  openMicroscope(null, placeName(c), kind);
  // 計算が忙しいと答えが遅れるので、届くまで聞き直す（最大約30秒）
  for (let k = 0; k < 6; k++) {
    const info = await sim.lifePoint(c);
    if (!document.querySelector('.micro-view')) return;
    if (info) { openMicroscope(info, placeName(c), String(info.conditions?.['水'] ?? kind)); return; }
  }
}
function showSection() {
  if (!world || !selected) return;
  const w = world, c = focusCell();
  void sim.lifePoint(c).then(info => openSection({
    place: placeName(c), elevation: w.seaLevel === null ? w.surfaceHeight[c] : w.surfaceHeight[c] - w.seaLevel, waterDepth: w.waterDepth[c], seaIce: w.seaIce[c],
    sediment: w.sediment[c], crustThickness: w.crustThickness[c], continentality: w.continentality[c], rockName: ROCK_NAMES[w.rockType[c]] ?? '—', rockType: w.rockType[c],
    volcanism: w.volcanism[c], seismicity: w.seismicity[c], crustAge: w.crustAge[c], temperature: w.surfaceTemperature[c],
    deposits: depositsAt(c).map(x => ({ name: x.name, depth: x.depth })), life: info
  }, w.waterDepth[c] > 0 ? 'ocean' : 'ground'));
}

/** 生命の表示の量を選ぶ。いつもの表示の水の緑み（生命の量）は、バイオマスの量が届いてから出す（ほかの量で色をつけない） */
let lifeTintPending = false;
function selectLifeChannel(s: number) {
  lifeTintPending = s === BIOMASS_CHANNEL;
  view.setLifeTint(false);
  sim.lifeSelect(s);
}

function setSpeed(id: string | null) {
  if (observing && id !== null && recomputeTarget === null) { hud.toast('👀 観察モードでは計算しません（「この端末で計算する」で切り替え）', 3500); hud.setSpeed(null); return; }
  if (archive && id !== null) { hud.toast('🗂️ 時代アーカイブは観察専用です（計算しません）', 3500); hud.setSpeed(null); return; }
  // 地球の準備（Worker の復元）の最中は速さを変えない。準備が終わると showWorld が保存されていた速さで始める（S12.17）
  // 準備の失敗・Worker の失敗の後も、開き直す（再初期化）まで進めない（S12.18）
  if (!sim.readyNow && id !== null) { if (world) hud.toast(sim.preparing ? '⏳ 地球の準備中です。準備が終わってから速さを選んでください' : '⚠️ 計算が止まっています。地球を開き直してください', 3000); hud.setSpeed(null); return; }
  speed = id;
  sim.setSpeed(simulationPause ? null : id);  // メモリ不足で一時停止中は進めない
  if (world && record) record.events.push({ time: world.simTime, kind: 'speed', cause: 'ユーザーの操作', detail: { speed: id } });
  // 1日/秒より速いと昼と夜が点滅するので、観察用の光に切り替える（物理計算は日平均の日射で進む）
  view.setSunlight(hud.sunlightWanted && (id === null || id.startsWith('x')));
  hud.setSpeed(id);
}

let lastHud = 0, lastCard = 0, lastDirty = 0;
/** 次の保存で歴史の時系列に加える出来事 */
const pendingTimelineEvents: HistoryEvent[] = [];
/** 鉱床の一覧（Worker から約2回/秒） */
let deposits = new Float32Array(0);
/** 生命の表示の量（いつもの表示ではバイオマス）：開発・確認用の移動に使う */
let lastLifeField: Float32Array | null = null;
let lastLifeStats: SimState['lifeStats'] | null = null;
sim.onState = (s: SimState) => {
  startupMark('worker-first-state');
  if (!world || !record) return;
  for (let c = 0; c < world.grid.cellCount; c++) { world.surfaceTemperature[c] = s.temp[c]; world.seaIce[c] = s.ice[c]; }
  if (s.simTime !== world.simTime && performance.now() - lastDirty > 5000) { lastDirty = performance.now(); cloud.markDirty(); }
  world.simTime = s.simTime;
  if (s.events?.length) handleEvents(s.events);
  if (s.lifeStats) lastLifeStats = s.lifeStats;
  if (s.lifeStats) { noticeReplicators(s.lifeStats.replicators); noticeExtinction(s.lifeStats.bio?.lineages ?? 0, s.simTime); noticeBioEvents(s.lifeStats.bioEvents ?? []); }
  view.setSimState(s.temp, s.ice, s.insol, { sunDir: s.sunDir, moonDir: s.moonDir, moonPhase: s.moonPhase, hasMoon: world.params.moonMass > 0 });
  if (s.atm) {
    const a = s.atm;
    world.precipMean.set(a.precipMean); world.cloud.set(a.cloud); world.pressure.set(a.pressure); world.wind.set(a.wind); world.vapor.set(a.vapor); world.soilWater.set(a.soilWater);
    world.snow.set(a.snow); world.glacier.set(a.glacier); world.lake.set(a.lake); world.groundwater.set(a.groundwater); world.discharge.set(a.discharge); world.current.set(a.current); world.salinity.set(a.salinity); world.sediment.set(a.sediment); world.erosionRate.set(a.erosion);
    world.waterOffset[0] = s.waterOffset;
    view.updateAtmosphere(a.precipMean, s.atmStats.moistActive ? a.cloud : null, a.pressure, a.wind, world.derived.surfacePressure, world.grid.center);
    view.updateWater(a.snow, a.glacier, a.lake, a.discharge, a.soilWater);
    view.updateOcean(a.current, a.salinity, world.waterDepth, world.grid.center, a.erosion, a.sediment);
    resField = resourceField(world, resField);
    view.updateResources(resField);
    view.updateDisasters(a.disaster);
    deposits = a.deposits;
    view.updateLife(a.life); lastLifeField = a.life;
    view.updateDeposits(deposits, world.grid.center);
  }
  if (recomputeTarget !== null && s.simTime >= recomputeTarget) {
    const t = recomputeTarget; recomputeTarget = null;
    setSpeed(null); setTurbo(false);
    hud.setModeBanner(`👀 計算し直した ${fmtYears(t)} ごろの地球を見ています（保存していません。もとの歴史は変わりません）`, [['🔙 いまの地球に戻る', () => void stopObserve(true)]]);
  }
  // 歴史の時系列（RAM。保存のときに一緒に Dropbox へ）：約5秒ごと、時刻が進んでいれば1点
  if (s.tlPoint && performance.now() - lastTimeline > 5000 && !observing) {
    lastTimeline = performance.now();
    const tl = record.timeline ?? (record.timeline = emptyTimeline());
    const lastT = tl.points[tl.points.length - 1]?.t ?? -1;
    if (s.tlPoint.t > lastT) { addPoint(tl, s.tlPoint); addMap(tl, world, Math.max(1e5, world.simTime / 200)); addEvents(tl, pendingTimelineEvents.splice(0)); if (timelinePanel.isOpen) { record.simTime = world.simTime; timelinePanel.update(record, cloud.listCommits()); } }
  }
  if (appMode === 'turbo' && performance.now() - lastTurboBanner > 1000) { lastTurboBanner = performance.now(); turboBanner(s); }
  const now = performance.now();
  if (now - lastHud > 240) { lastHud = now; hud.updateTime(s, world); visual.updateTime(s.simTime, s.speed, s.actualRate); void refreshSceneryLife(); }
  if (now - lastCard > 1000) { lastCard = now; hud.updateGlobal(world, record, s); if (selected) refreshPoint(false); }
};

/** 地形が変わった（プレートの移動）：地表の量を写し、描画を作り直し、大きな地震を記録・表示する */
// 画面側の予期しないエラーも表示する（原因を知らせてもらえるように）
let lastErrToast = 0;
function showUnexpected(msg: string) {
  console.error(msg);
  if (performance.now() - lastErrToast < 5000) return;
  lastErrToast = performance.now();
  hud.toast(`⚠️ エラー：${msg.slice(0, 160)}`, 15000);
}
window.addEventListener('error', e => showUnexpected(e.message || String(e.error)));
window.addEventListener('unhandledrejection', e => showUnexpected((e.reason as Error)?.message ?? String(e.reason)));
sim.onLifeField = f => { view.updateLife(f); lastLifeField = f; view.setLifeTint(lifeTintPending); };
sim.onError = (where, message) => {
  console.error('[sim worker]', where, message);
  const head = message.split('\n')[0];
  // S12.27（チャッピー S12.26 項目2 の一部）：生命の停止の後も環境だけは進むが、生命との物質のやりとりが無い計算なので正常な地球ではない。
  // 「地球の計算は続きます」と正常に見せず、保存できないこと・最後の正常な保存から開き直すことを知らせる（常に出し続ける表示は未実装）
  hud.toast(where === 'life'
    ? `⚠️ 生命エンジンでエラーが起きたので、生命の計算を止めました。この後の地球は生命とのやりとりの無い計算で、正常な地球ではありません（保存・書き出しはできません）。最後の正常な保存から開き直してください：${head}`
    : `⚠️ 計算を始められませんでした：${head}`, where === 'life' ? 60000 : 15000);
};
sim.onTerrain = (t: TerrainUpdate) => {
  if (!world || !record) return;
  const w = world;
  w.surfaceHeight.set(t.surfaceHeight); w.continentality.set(t.continentality); w.crustThickness.set(t.crustThickness); w.crustDensity.set(t.crustDensity);
  w.slope.set(t.slope); w.waterDepth.set(t.waterDepth); w.plateId.set(t.plateId); w.crustAge.set(t.crustAge); w.rockType.set(t.rockType);
  w.volcanism.set(t.volcanism); w.seismicity.set(t.seismicity); w.rockOxides.set(t.rockOxides); w.surfaceState.set(t.surfaceState);
  w.seaLevel = t.seaLevel; w.stats = t.stats;
  handleEvents(t.events);
  view.updateTerrain(makeRenderSource(w), display, { plate: w.plateId, volcanism: w.volcanism, seismicity: w.seismicity, age: w.crustAge, rock: w.rockType }, w.grid.center);
  if (t.tectonics) view.updateTectonics(t.tectonics, w.grid.center);
  if (t.tectonicsGlobal) hud.setLand(t.tectonicsGlobal);
  if (selected) refreshPoint(false);
};

function refreshPoint(open: boolean) {
  if (!world || !record || !selected) return;
  const api = createEnvironmentAPI(world);
  const c = world.grid.cellAt(selected.x, selected.y, selected.z);
  const st = sim.last;
  const extra = st ? {
    insolation: st.insol[c],
    tide: equilibriumTide(world.params, celestialAt(world.params, world.derived, st.t), [selected.x, selected.y, selected.z]),
    velocity: plateVelocity(st, world.plateId[c], [selected.x, selected.y, selected.z]),
    deposits: depositsAt(c)
  } : undefined;
  hud.showPoint(api.sampleCell(c), record, extra, open);
  // 地点の化学はワーカーに聞く（同じ場所なら1.5秒に1回まで）
  const now = performance.now();
  if (open || c !== lifeAsked.cell || now - lifeAsked.t > 1500) { lifeAsked = { cell: c, t: now }; void sim.lifePoint(c).then(info => hud.showLifePoint(c, info)); }
}
let lifeAsked = { cell: -1, t: 0 };

/** セル c にある鉱床（地表から近い順） */
function depositsAt(c: number): DepositAtPoint[] {
  const out: DepositAtPoint[] = [];
  for (let j = 0; j < deposits.length; j += 12) {
    if (deposits[j] !== c) continue;
    const t = DEPOSIT_TYPES[deposits[j + 1]];
    if (!t) continue;
    const masses: Record<string, number> = {};
    t.els.forEach((s, k) => { masses[s] = deposits[j + 6 + k]; });
    out.push({ name: t.name, key: t.key, masses, formed: deposits[j + 2], last: deposits[j + 3], depth: deposits[j + 4] });
  }
  return out.sort((a, b) => a.depth - b.depth);
}

/** プレートの速度 [m/年]（東向き・北向きの成分）：v = ω × r */
function plateVelocity(st: SimState, p: number, d: [number, number, number]) {
  const k = st.geo?.kin;
  if (!k || p < 0 || p >= k.speed.length || !world) return null;
  const ax = k.axis[p * 3], ay = k.axis[p * 3 + 1], az = k.axis[p * 3 + 2], om = k.speed[p] * k.factor;
  const v = [om * (ay * d[2] - az * d[1]), om * (az * d[0] - ax * d[2]), om * (ax * d[1] - ay * d[0])];
  const east = [d[2], 0, -d[0]], el = Math.hypot(east[0], east[2]) || 1;
  const north = [-d[1] * d[0], 1 - d[1] * d[1], -d[1] * d[2]], nl = Math.hypot(...north) || 1;
  return { east: (v[0] * east[0] + v[2] * east[2]) / el, north: (v[0] * north[0] + v[1] * north[1] + v[2] * north[2]) / nl };
}

view.onPick = dir => {
  if (!dir || !world || !record) return;
  selected = dir;
  visual.setSelected(true);
  refreshPoint(true);
};
let perfTimer = 0;
view.onFrame = () => { if (world) startupMark('interactive'); const now = performance.now(); if (now - perfTimer > 500) { perfTimer = now; hud.updatePerf(view.stats); } };
view.start();

async function showWorld(w: WorldState, r: WorldlineRecord, savedView?: unknown, lifeFields?: Record<string, { type: string; data: Uint8Array }>, lifeVersion?: number) {
  world = w; record = r;
  view.setPlanet(makeRenderSource(w), display, w.derived.surfacePressure);
  view.setMode(mode);
  // Worker がこの地球を復元し終えるまで計算を進めない（前の地球の速さのまま始めない）。復元に失敗したら投げる（呼び出し側の reflect が保存を止める。S12.16）
  sim.setSpeed(null);
  const ready = sim.start(r, encodeFields(w), lifeFields, undefined, lifeVersion);
  if (mode === 'normal') selectLifeChannel(BIOMASS_CHANNEL); else view.setLifeTint(false);
  knownReplicators = -1; lastLineages = -1;
  await ready;
  if (world !== w) return; // 待っている間に別の地球になった
  setSpeed(speed);
  const v = savedView as { camera?: Parameters<typeof view.cam.fromJSON>[0]; display?: DisplaySettings; presetId?: string } | undefined;
  if (v?.camera) view.cam.fromJSON(v.camera);
  hud.updateGlobal(w, r);
  hud.hidePoint();
  startupMark('world-shown');
}

async function createPlanet(canCancel: boolean) {
  startupMark('setup-shown');
  const res = await openSetup(uiRoot, { presetId, seed: record?.seed, params: canCancel && world ? world.params : undefined }, canCancel, hud.expert, v => { hud.expert = v; hud.setExpert(v); });
  if (!res) return;
  presetId = res.presetId;
  // 読み込みの順番に並ぶ（進行中の読み込みを中止し、その反映が終わってから作る。古い読み込みが新しい惑星を上書きしない。S12.16）
  await runLoad('create', '惑星が生まれています…', async ({ current }) => {
  await nextFrame();
  if (!current()) return;
  try {
    startupMark('generate-start');
    const w = generateWorld(res.seed, res.params);
    startupMark('generate-end');
    const r = newRecord(w);
    await reflect(async () => {
      await cloud.close();
      leaveObserve();
      await showWorld(w, r);
      cloud.detachWorld(worldName());
    }, { worldId: null, worldlineId: () => r.worldlineId });
    const msg = hud.expert ? `生成しました（${w.grid.cellCount.toLocaleString()} セル・${Math.round(w.stats.generationMs)} ms）` : '惑星が生まれました 🌍';
    hud.toast(cloud.status.connected ? msg : `${msg}（Dropbox 未接続のため保存されていません）`, cloud.status.connected ? 2600 : 5000);
  } catch (e) {
    console.error(e);
    hud.toast(hud.expert ? '生成に失敗しました：' + (e as Error).message : '惑星をつくれませんでした。もう一度お試しください', 5000);
  }
  }, undefined);
}

/** RAM（Worker が持つ倍精度の最新状態）から、保存する物理量と記録を取り出す */
async function captureState() {
  if (!world || !record) throw new Error('惑星がありません');
  const snap = await sim.snapshot();
  // Worker の最新の状態が届かない（準備の最中・別の地球に替わった・準備の失敗）ときは保存しない。以前は画面側の古い量（encodeFields(world)）で
  // 代わりに保存していたが、それは計算の進んだ状態ではなく、生命の領域も無いため、保存済みの生命を消してしまう（S12.17）
  if (!snap) throw new Error('計算の最新の状態を受け取れませんでした（地球の準備中か、計算が止まっています）');
  if (snap.lifeLost) throw new Error(snap.lifeLost);
  const fields = snap.fields;
  stampRecordFromWorker(record, { simTime: snap.simTime, rng: snap.rng, params: snap.params, fields });
  // 歴史の時系列：Worker が送った最新の1点と、今の大陸の地図・この間の出来事
  const tl = record.timeline ?? (record.timeline = emptyTimeline());
  if (sim.last?.tlPoint) addPoint(tl, sim.last.tlPoint);
  addMap(tl, world, Math.max(1e5, world.simTime / 200));
  addEvents(tl, pendingTimelineEvents.splice(0));
  return { record, fields, life: snap.life, view: { camera: view.cam.toJSON(), display, presetId, speed } };
}

async function snapshot(): Promise<SaveData> {
  const c = await captureState();
  return { record: c.record, fields: await packFields(c.fields), view: c.view, life: c.life ? await packFields(c.life) : undefined, lifeVersion: c.life ? LIFE_DOMAIN_VERSION : undefined };
}

/** Dropbox に保存する。未接続なら接続画面を開く（ブラウザ内には保存しない） */
async function persist(kind: 'manual' | 'snapshot' | 'backup', label?: string) {
  if (!world || !record) return;
  if (observing) { hud.toast('👀 観察中の地球は保存しません（「別の世界線」にすると保存できます）', 4000); return; }
  if (archive) { hud.toast('🗂️ 時代アーカイブは観察専用のデータです。保存しません', 4000); return; }
  if (!cloud.status.connected) { cloudPanel.open(); hud.toast('Dropbox に接続すると保存できます（いまは未保存です）', 4000); return; }
  try {
    await cloud.save(kind, label);
    hud.toast(kind === 'snapshot' ? 'スナップショットを保存しました 📸' : kind === 'backup' ? 'バックアップを保存しました 🗄' : 'Dropbox に保存しました 💾');
    if (cloudPanel.isOpen) void cloudPanel.refresh();
  } catch (e) {
    console.error(e);
    hud.toast(hud.expert ? '保存できませんでした（未保存）：' + (e as Error).message : '保存できませんでした（未保存です）', 6000);
  }
}

function worldName() {
  const p = presetById(presetId);
  return `${p ? p.name : 'カスタム'}・${record?.seed ?? ''}`;
}

/** RAM 上の状態から、保存エンジンに渡すデータを作る */
async function cloudPayload(): Promise<WorldPayload> {
  if (observing) throw new Error('観察中の地球は保存しません');
  const c = await captureState();
  return {
    name: cloud.status.worldName ?? worldName(), worldlineId: c.record.worldlineId, simTime: c.record.simTime, record: c.record,
    view: c.view, domains: { environment: { version: ENV_DOMAIN_VERSION, fields: c.fields }, ...(c.life ? { life: { version: LIFE_DOMAIN_VERSION, fields: c.life } } : {}) }
  };
}

async function load(data: SaveData, label: string) {
  await loadRaw(data.record, await unpackFields(data.fields), data.view, label, data.life ? await unpackFields(data.life) : undefined, data.lifeVersion);
}

async function loadRaw(rec: WorldlineRecord, fields: Record<string, { type: string; data: Uint8Array }>, savedView: unknown, label: string, lifeFields?: Record<string, { type: string; data: Uint8Array }>, lifeVersion?: number) {
  hud.setLoading('惑星を復元しています…');
  await nextFrame();
  try {
    // S12.20：扱えない再現性の版・来歴（未知の将来版・不正な値・矛盾）の記録は開かない（計算も上書きもしない。元の記録を残す）
    const badRepro = reproVersionError(rec);
    if (badRepro) throw new Error(badRepro);
    rec.params = normalizeParams(rec.params);
    startupMark('restore-start');
    const { world: w, regeneratedMatches } = restore(rec, fields);
    startupMark('restore-end');
    const v = savedView as { display?: DisplaySettings; presetId?: string; speed?: string | null } | undefined;
    if (v && 'speed' in v) speed = v.speed ?? null;
    if (v?.display) { display = { ...DEFAULT_DISPLAY, ...v.display }; hud.setDisplay(display); }
    if (v?.presetId) presetId = v.presetId;
    await showWorld(w, rec, savedView, lifeFields, lifeVersion);
    const ok = physicsHash(w) === rec.snapshots[rec.snapshots.length - 1]?.hash;
    const mismatch = !(regeneratedMatches && ok);
    const repro = reproWarning(rec);  // 旧アプリ・由来の分からない保存は必ず注意する（S12.18）
    hud.toast(`${label}${mismatch && hud.expert && !archive ? '（注意：エンジンの版が異なるため初期状態が一致しません）' : ''}${repro ? ` ⚠️ ${repro}` : ''}`, repro ? 8000 : mismatch && hud.expert && !archive ? 6000 : 2200);
  } finally { hud.setLoading(queue.base); } // 次の Dropbox の読み込みが待っていれば、その表示に戻す（S12.15）
}

/** Dropbox から読み込んだデータを RAM に展開する */
async function applyPayload(p: WorldPayload, label: string) {
  const env = p.domains.environment;
  if (!env) throw new Error('地球環境のデータがありません');
  if (env.version > ENV_DOMAIN_VERSION) throw new Error('新しい版のアプリで保存された地球です。アプリを更新してください');
  const lifeDom = p.domains.life;
  if (lifeDom && lifeDom.version > LIFE_DOMAIN_VERSION) throw new Error('新しい版のアプリで保存された生命のデータです。アプリを更新してください');
  await loadRaw(p.record as WorldlineRecord, env.fields, p.view, label, lifeDom?.fields, lifeDom?.version);
}

async function exportFile() {
  if (!world) return;
  const text = toFileJSON(await snapshot());
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `earth-terrarium-${record!.seed}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  hud.toast('保存ファイルを書き出しました');
}

/**
 * 時代アーカイブ（観察専用、Phase 2-11）：保存済みの時代を、年代のスライダーで切り替えて見るだけ。計算を進めず（速さを選べない）、保存もしない。
 * ふつうのシミュレーションのデータとは別のファイル（kind = era-archive）で、ふつうの読み込みでは開けない。
 * - ファイルから：複数の時代のファイルをまとめて選ぶ
 * - Dropbox から：PC 計算エンジンの保存先（アプリのフォルダの中）を探し、選んだ時代だけを読み込む（iPhone で通信と記憶を節約）
 */
interface ArchiveEntry { time: number; label: string; data?: SaveData; path?: string; earth?: string; info?: EraInfo }
interface EraInfo { T: number; o2: number; co2: number; ch4: number; ice: number; land: number; biomass: number; lineages: number; oxyphoto: number }
let archive: { title: string; entries: ArchiveEntry[]; index: number; loading: number } | null = null;
let archivePanel: HTMLElement | null = null;
async function enterArchive(title: string, entries: ArchiveEntry[]) {
  if (!entries.length) { hud.toast('時代がありません', 3000); return; }
  if (!confirmDiscard()) return;
  await cloud.close().catch(() => {});
  leaveObserve();
  cloud.setAutoSave(false);
  entries.sort((a, b) => a.time - b.time);
  archive = { title, entries, index: entries.length - 1, loading: 0 };
  setSpeed(null); // 観察専用：計算を止める
  showArchivePanel();
  await showArchiveEra();
}
async function importArchive(files: File[]) {
  try {
    hud.setLoading('時代アーカイブを読み込んでいます…');
    const parts: EraArchive[] = [];
    for (const f of files) parts.push(parseEraArchive(await f.text()));
    hud.setLoading(null);
    const data = mergeEraArchives(parts);
    await enterArchive(files.length === 1 ? files[0].name : `${files.length} 個のファイル`, data.eras.map(e => ({ time: e.time, label: e.label.replace(/^[\d.]+億年：/, '').replace(/（[^（）]*）$/, ''), data: e.data, earth: e.earth, info: e.info as EraInfo | undefined })));
  } catch (e) { hud.setLoading(null); hud.toast('読み込めませんでした：' + (e as Error).message, 5000); }
}
/** Dropbox のアプリのフォルダの中から、PC 計算エンジンの時代のフォルダ（eras）を探す（深さ 4 まで） */
type EraFolder = { path: string; earth: string | null; files: { name: string; path: string; label?: string; info?: EraInfo }[] };
async function findEraFolders(path = '', depth = 0): Promise<EraFolder[]> {
  const items = await cloud.listPath(path);
  const out: EraFolder[] = [];
  for (const it of items) {
    if (!it.folder) continue;
    if (it.name === 'eras') {
      const all = await cloud.listPath(it.path);
      const fs = all.filter(f => !f.folder && eraFromFileName(f.name));
      if (!fs.length) continue;
      // 時代の一覧（PC 計算エンジンの index.json：小さい）があれば、年代・地球の名前・生命・気温・酸素を、時代のファイルを読まずに表示する
      let idx: { earth?: string; eras?: { file: string; label: string; metrics: EraInfo }[] } | null = null;
      const ix = all.find(f => f.name === 'index.json');
      if (ix) { try { idx = JSON.parse(new TextDecoder().decode(await cloud.readFile(ix.path))); } catch { idx = null; } }
      const meta = new Map((idx?.eras ?? []).map(e => [e.file, e]));
      out.push({ path: it.path, earth: idx?.earth ?? null, files: fs.map(f => ({ name: f.name, path: f.path, label: meta.get(f.name)?.label, info: meta.get(f.name)?.metrics })) });
    }
    else if (depth < 3 && it.name !== 'earths' && it.name !== 'backups') out.push(...await findEraFolders(it.path, depth + 1));
  }
  return out;
}
async function openDropboxArchive() {
  if (!cloud.status.connected) { cloudPanel.open(); hud.toast('Dropbox に接続すると、PC 計算エンジンの時代アーカイブを見られます', 4000); return; }
  hud.setLoading('Dropbox の時代アーカイブを探しています…');
  let found: Awaited<ReturnType<typeof findEraFolders>> = [];
  try { found = await findEraFolders(); } catch (e) { hud.toast('探せませんでした：' + (e as Error).message, 5000); }
  finally { hud.setLoading(null); }
  if (!found.length) { hud.toast('時代アーカイブが見つかりません。PC 計算エンジンの保存先を、Dropbox の「アプリ」の中のこのアプリのフォルダにしてください', 7000); return; }
  const el = document.createElement('section');
  el.className = 'panel pc-panel';
  el.innerHTML = `<div class="tl-head"><h3>🗂️ Dropbox の時代アーカイブ（観察専用）</h3><button class="x" aria-label="閉じる">✕</button></div>
    <p class="note">見たい地球を選んでください。選んだ時代だけを読み込みます（計算はしません）。</p>
    ${found.map((f, i) => { const parts = f.path.split('/').filter(Boolean); return `<button class="wide" data-i="${i}">${escapeHtml(f.earth ?? parts.slice(-3, -2).join(''))}・${escapeHtml(parts.slice(-2, -1).join(''))}（${f.files.length} 時代）</button>`; }).join('')}`;
  uiRoot.appendChild(el);
  (el.querySelector('.x') as HTMLElement).onclick = () => el.remove();
  el.querySelectorAll<HTMLButtonElement>('button[data-i]').forEach(b => b.onclick = () => {
    const f = found[Number(b.dataset.i)];
    el.remove();
    const earth = f.earth ?? f.path.split('/').filter(Boolean).slice(-3, -2).join('');
    const entries = f.files.map(x => { const e = eraFromFileName(x.name)!; return { time: e.time, label: x.label ?? e.label, path: x.path, earth, info: x.info }; });
    void enterArchive(earth, entries);
  });
}
const archiveCache = new Map<string, SaveData>();
async function eraData(e: ArchiveEntry): Promise<SaveData> {
  if (e.data) return e.data;
  const hit = archiveCache.get(e.path!);
  if (hit) return hit;
  const text = new TextDecoder().decode(await cloud.readFile(e.path!));
  const a = parseEraArchive(text);
  const d = a.eras[0].data;
  e.label = a.eras[0].label.replace(/^[\d.]+億年：/, '').replace(/（[^（）]*）$/, '');
  e.info ??= a.eras[0].info as EraInfo | undefined;
  archiveCache.set(e.path!, d);
  while (archiveCache.size > 3) archiveCache.delete(archiveCache.keys().next().value!); // iPhone の記憶を節約：直近の3時代だけ
  return d;
}
async function showArchiveEra() {
  if (!archive) return;
  const a = archive, my = ++a.loading, e = a.entries[a.index];
  updateArchivePanel();
  appMode = 'observe';
  try {
    hud.setLoading(`時代を読み込んでいます：${fmtYears(e.time)}`);
    const d = await eraData(e);
    if (!archive || my !== archive.loading) return; // スライダーがほかの時代へ動いた
    await load(d, `🗂️ ${fmtYears(e.time)}：${e.label}`);
    setSpeed(null);
    updateArchivePanel();
  } catch (err) { hud.toast('読み込めませんでした：' + (err as Error).message, 5000); }
  finally { hud.setLoading(null); }
}
function showArchivePanel() {
  archivePanel?.remove();
  const el = document.createElement('section');
  el.className = 'era-slider';
  el.innerHTML = `<div class="era-top"><b>🗂️ 観察専用</b><span class="era-title"></span><button class="x" aria-label="観察を終える">✕</button></div>
    <div class="era-now"></div>
    <div class="era-row"><button class="era-prev" aria-label="前の時代">◀</button><input type="range" min="0" step="1"><button class="era-next" aria-label="次の時代">▶</button></div>
    <div class="era-info"></div>
    <div class="era-row"><button class="era-list-btn">📋 時代の一覧</button><span class="era-note">保存された時代を見るだけです（計算しません・保存しません）</span></div>
    <div class="era-list hidden"></div>`;
  uiRoot.appendChild(el);
  archivePanel = el;
  const r = el.querySelector('input') as HTMLInputElement;
  let t = 0;
  r.oninput = () => { if (!archive) return; archive.index = Number(r.value); updateArchivePanel(); clearTimeout(t); t = window.setTimeout(() => void showArchiveEra(), 450); };
  (el.querySelector('.era-prev') as HTMLElement).onclick = () => { if (archive && archive.index > 0) { archive.index--; void showArchiveEra(); } };
  (el.querySelector('.era-next') as HTMLElement).onclick = () => { if (archive && archive.index < archive.entries.length - 1) { archive.index++; void showArchiveEra(); } };
  (el.querySelector('.x') as HTMLElement).onclick = () => leaveArchive();
  const list = el.querySelector('.era-list') as HTMLElement;
  (el.querySelector('.era-list-btn') as HTMLElement).onclick = () => { list.classList.toggle('hidden'); if (!list.classList.contains('hidden')) renderEraList(); };
  list.onclick = ev => { const b = (ev.target as HTMLElement).closest('[data-k]') as HTMLElement | null; if (b && archive) { archive.index = Number(b.dataset.k); list.classList.add('hidden'); void showArchiveEra(); } };
  hud.setModeBanner(null);
}
const eraInfoText = (i?: EraInfo) => !i ? '' : `${i.biomass > 0 ? `生命あり（系統 ${i.lineages}${i.oxyphoto > 0 ? '・酸素を出す光合成あり' : ''}）` : '生命なし'}・気温 ${i.T.toFixed(1)} ℃・O₂ ${i.o2 < 1e-6 ? '10⁻⁶ 未満' : i.o2 >= 1e-3 ? (i.o2 * 100).toFixed(2) + '%' : i.o2.toExponential(1)}・CO₂ ${(i.co2 * 100).toFixed(1)}%・陸 ${(i.land * 100).toFixed(0)}%・氷 ${(i.ice * 100).toFixed(0)}%`;
function renderEraList() {
  if (!archive || !archivePanel) return;
  const a = archive;
  (archivePanel.querySelector('.era-list') as HTMLElement).innerHTML = a.entries.map((e, k) => `<button class="era-item${k === a.index ? ' on' : ''}" data-k="${k}"><b>${fmtYears(e.time)}</b>　${escapeHtml(e.label)}${e.earth ? `<small>${escapeHtml(e.earth)}</small>` : ''}<small>${eraInfoText(e.info)}</small></button>`).join('');
}
function updateArchivePanel() {
  if (!archive || !archivePanel) return;
  const a = archive, e = a.entries[a.index], r = archivePanel.querySelector('input') as HTMLInputElement;
  r.max = String(a.entries.length - 1); r.value = String(a.index);
  (archivePanel.querySelector('.era-title') as HTMLElement).textContent = `${a.title}（${a.index + 1}/${a.entries.length}）`;
  (archivePanel.querySelector('.era-now') as HTMLElement).textContent = `${fmtYears(e.time)}　${e.label}`;
  (archivePanel.querySelector('.era-info') as HTMLElement).textContent = eraInfoText(e.info);
}
function leaveArchive() {
  if (!archive) return;
  leaveObserve();
  void createPlanet(true);
}

async function importFile(f: File) {
  await runLoad('file', null, async ({ current }) => {
  try {
    const data = fromFileJSON(await f.text());
    if (!current()) return;
    await reflect(async () => {
      await cloud.close();
      leaveObserve();
      await load(data, '保存ファイルを読み込みました（Dropbox にはまだ保存されていません）');
      cloud.detachWorld(worldName());
    }, { worldId: null, worldlineId: () => data.record.worldlineId });
  } catch (e) { if (current()) hud.toast('読み込めませんでした：' + (e as Error).message, 5000); }
  }, undefined);
}

function nextFrame() { return new Promise<void>(r => requestAnimationFrame(() => setTimeout(r, 0))); }

function makeStars(el: HTMLElement) {
  const c = document.createElement('canvas');
  const w = 1024, h = 1024;
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  let s = 12345;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 420; i++) {
    const r = rnd() < 0.08 ? 1.6 : 0.8;
    g.fillStyle = `rgba(255,255,255,${0.35 + rnd() * 0.6})`;
    g.beginPath(); g.arc(rnd() * w, rnd() * h, r, 0, Math.PI * 2); g.fill();
  }
  el.style.backgroundImage = `url(${c.toDataURL()})`;
}

// 開発・自動テスト用の参照口（状態を書き換える操作は置かない）
(window as unknown as { __earthTerrarium: unknown }).__earthTerrarium = {
  stats: () => view.stats,
  summary: () => world && { cells: world.grid.cellCount, seaLevel: world.seaLevel, ocean: world.stats.oceanFraction, generationMs: world.stats.generationMs },
  sim: () => sim.last && { simTime: sim.last.simTime, actualRate: sim.last.actualRate, speed: sim.last.speed, meanT: sim.last.stats.mean, ice: sim.last.stats.iceFraction, energyError: sim.last.audit.relativeError, sweeps: sim.last.sweeps },
  /** 最も高いセルの方向へ地上視点で降りる */
  descendToHighest() {
    if (!world) return;
    let best = 0;
    for (let c = 1; c < world.grid.cellCount; c++) if (world.surfaceHeight[c] > world.surfaceHeight[best]) best = c;
    const g = world.grid.center;
    const d = new THREE.Vector3(g[best * 3], g[best * 3 + 1], g[best * 3 + 2]);
    view.showMarker(d); view.descendTo(d);
  },
  /** 視点の段階へ移動する（where：'coast' 海岸の陸、'high' 最も高い所、なければ今の場所） */
  goto(stage: number, where?: 'coast' | 'high' | 'life') {
    if (!world) return;
    const g = world.grid.center;
    let best = -1;
    if (where === 'high') { best = 0; for (let c = 1; c < world.grid.cellCount; c++) if (world.surfaceHeight[c] > world.surfaceHeight[best]) best = c; }
    if (where === 'life' && lastLifeField) { let v = 0; for (let c = 0; c < world.grid.cellCount; c++) if (lastLifeField[c * 4 + 3] > v && world.waterDepth[c] > 0 && world.waterDepth[c] < 400) { v = lastLifeField[c * 4 + 3]; best = c; } }
    if (where === 'coast') {
      let score = -Infinity;
      for (let c = 0; c < world.grid.cellCount; c++) {
        if (world.waterDepth[c] > 0) continue;
        let sea = 0; for (let k = 0; k < 4; k++) if (world.waterDepth[world.grid.neighbors[c * 4 + k]] > 0) sea++;
        const sc = sea > 0 && sea < 4 ? world.surfaceHeight[c] - Math.abs(g[c * 3 + 1]) * 3000 : -Infinity;
        if (sc > score) { score = sc; best = c; }
      }
    }
    view.flyToStage(stage, best >= 0 ? new THREE.Vector3(g[best * 3], g[best * 3 + 1], g[best * 3 + 2]) : undefined);
  },
  stage: () => view.stage,
  /** 起動の計測用：保存するデータの大きさ（64 KB のチャンクの数）と、復元（restore）にかかる時間。今の状態は変えない */
  async saveSizes() {
    const t0 = performance.now(); const c = await captureState(); const tCapture = performance.now() - t0;
    const size = (f: Record<string, { data: Uint8Array }> | undefined) => Object.values(f ?? {}).reduce((s, x) => s + x.data.byteLength, 0);
    const chunks = (f: Record<string, { data: Uint8Array }> | undefined) => Object.values(f ?? {}).reduce((s, x) => s + Math.ceil(x.data.byteLength / CHUNK_BYTES), 0);
    const t1 = performance.now(); restore(structuredClone(c.record), c.fields); const tRestore = performance.now() - t1;
    // 読み込みで取得する数：同じ内容のチャンクは1回だけ取得する（save-engine の loadPayload と同じ数え方）。圧縮後の大きさも数える
    const uniq = new Map<string, number>(); let tEncode = 0, tDecode = 0;
    for (const f of [...Object.values(c.fields), ...Object.values(c.life ?? {})]) for (const part of await planChunks(f.data)) {
      if (uniq.has(part.hash)) continue;
      const t = performance.now(); const enc = await encodeChunk(part.bytes); tEncode += performance.now() - t;
      uniq.set(part.hash, enc.data.byteLength);
      const t2 = performance.now(); await decodeChunk(enc.data, { hash: part.hash, offset: 0, rawSize: part.bytes.byteLength, storedSize: enc.data.byteLength, encoding: enc.encoding }); tDecode += performance.now() - t2;
    }
    return { simTime: c.record.simTime, envBytes: size(c.fields), envChunks: chunks(c.fields), lifeBytes: size(c.life), lifeChunks: chunks(c.life), uniqueChunks: uniq.size, storedBytes: [...uniq.values()].reduce((s, x) => s + x, 0), encodeMs: Math.round(tEncode), decodeMs: Math.round(tDecode), captureMs: Math.round(tCapture), restoreMs: Math.round(tRestore) };
  },
  lifePointAt: async () => { const c = focusCell(); const t0 = performance.now(); const i = await sim.lifePoint(c); return { c, ms: Math.round(performance.now() - t0), ok: !!i, lin: i?.life?.lineages.length ?? -1, water: i?.conditions?.['水'] }; },
  /** 生命誕生の係数 Λ（画面の設定と同じ操作） */
  setLambda(x: number) { for (let h = 0; h < H_COUNT; h++) sim.lifeLambda(h, Math.pow(10, x)); },
  life: () => lastLifeStats ? { bio: lastLifeStats.bio, replicators: lastLifeStats.replicators.length, maxField: lastLifeField ? Math.max(...Array.from({ length: lastLifeField.length / 4 }, (_, c) => lastLifeField![c * 4 + 3])) : 0 } : null
};

// ───────── Dropbox 保存 ─────────
/** 地球環境の領域（environment）のデータ形式の版。encodeFields の形を変えたら上げる */
const LAST_WORLD_KEY = 'earthTerrarium.lastWorldId';  // 最後に開いた地球のID（場所の目印のみ。地球のデータではない）
const local = (() => { try { return window.localStorage; } catch { return null; } })();

function deviceInfo() {
  let id = local?.getItem('earthTerrarium.deviceId');
  if (!id) { id = crypto.randomUUID(); local?.setItem('earthTerrarium.deviceId', id); }
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad|Macintosh.*Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'PC';
  return { deviceId: id, deviceLabel: `${kind}（${id.slice(0, 4)}）` };
}

const auth = new DropboxAuth();
const cloud = new CloudSaveEngine({ ...deviceInfo(), isOnline: () => navigator.onLine });
cloud.setProvider(cloudPayload);
/**
 * 画面の読み込み（開く・観察・別の世界線・観察の更新・新しく作る・ファイルから読む）を 1 つずつ、世代つきで行う（S12.15、S12.16 で
 * src/storage/cloud/load-queue.ts に切り出し）。queue.base は読み込みの表示の 1 行目（null なら保存エンジンの進み具合で表示を書き換えない）
 */
const queue = new LoadQueue(hud);
function runLoad<T>(kind: LoadKind, base: string | null, fn: (c: LoadCtx) => Promise<T>, fallback: T) { return queue.run(kind, base, fn, fallback); }

/**
 * 画面への反映（惑星の復元と Worker の準備）の間は保存しない。始まっている保存は終わるのを待ってから反映する。
 * 失敗したら、次に反映が成功する（開き直す・新しく作る・ファイルから読む）まで、自動でも手動でも保存しない（S12.16・S12.17、src/storage/cloud/reflect.ts）。
 * expect は反映の後の確かめ：保存先の地球（worldId、undefined なら確かめない）と、画面の世界線（worldlineId）が期待どおりで、
 * Worker が今の世代の地球の準備を終えているか（ID だけでなく、復元した世界線・世代の一致）。
 */
const reflector = new Reflector(cloud);
async function reflect(apply: () => Promise<void>, expect?: { worldId?: string | null; worldlineId: () => string }) {
  await reflector.run(apply, () => shownMismatch(expect));
}
function shownMismatch(expect?: { worldId?: string | null; worldlineId: () => string }): string | null {
  if (!world || !record) return '画面に地球がありません';
  if (!sim.readyNow) return '計算の準備が今の地球で終わっていません';
  if (!expect) return null;
  if (expect.worldId !== undefined && cloud.currentWorldId !== expect.worldId) return '保存先と表示中の地球が一致しません';
  if (record.worldlineId !== expect.worldlineId()) return '表示中の地球の世界線が、読み込んだ保存と一致しません';
  return null;
}

// ───────── 3つのモード（👀 観察・🌍 ふつう・🚀 高速計算）と 📜 地球の歴史 ─────────
let appMode: 'normal' | 'observe' | 'turbo' = 'normal';
/** 観察中の地球（読むだけ。計算も保存もしない） */
let observing: { id: string; seq: number; past: boolean; timer: number } | null = null;
/** 保存していない年代を見るときの目標の年（ここまで計算したら止める） */
let recomputeTarget: number | null = null;
let lastTurboBanner = 0, lastTimeline = 0;
const fmtYears = (y: number) => Math.abs(y) >= 1e8 ? `${(y / 1e8).toFixed(2)}億年` : Math.abs(y) >= 1e4 ? `${(y / 1e4).toFixed(1)}万年` : `${y.toFixed(1)}年`;
const timelinePanel = new TimelinePanel(uiRoot, {
  viewCommit(seq) { const id = observing?.id ?? cloud.currentWorldId; if (id) void startObserve(id, seq); },
  recompute(seq, t) { const id = observing?.id ?? cloud.currentWorldId; if (id) void startObserve(id, seq).then(ok => { if (ok) { recomputeTarget = t; setSpeed(t - (world?.simTime ?? 0) > 1e6 ? 'myr' : 'kyr'); setTurbo(true); } }); },
  branch(seq) { const id = observing?.id ?? cloud.currentWorldId; if (id) void branchFrom(id, seq); }
});

/** 観察モード：Dropbox の地球を読むだけで開く。past = 過去の保存地点（新しい保存を追いかけない） */
async function startObserve(id: string, seq?: number) {
  if (!observing && !confirmDiscard()) return false;
  return runLoad('observe', 'Dropbox から読み込んでいます（見るだけ）…', async c => {
  const { signal, current } = c;
  try {
    const r = await cloud.openReadOnly(id, { seq, signal });
    if (!current()) return false; // 置き換えられた：結果を使わない
    queue.endFetch(c);
    if (!observing) await cloud.close();
    if (observing) clearInterval(observing.timer);
    cloud.setAutoSave(false);
    setTurbo(false);
    observing = { id, seq: r.seq, past: seq !== undefined, timer: 0 };
    appMode = 'observe';
    await reflect(() => applyPayload(r.payload, seq !== undefined ? `👀 保存 #${r.seq} の地球を見ています` : '👀 観察モード'), { worldId: null, worldlineId: () => (r.payload.record as WorldlineRecord).worldlineId });
    setSpeed(null);
    observeBanner(r.payload.name, r.payload.simTime);
    if (!observing.past) observing.timer = window.setInterval(() => void pollObserve(), 60000);
    return true;
  } catch (e) {
    if (current()) hud.toast((e as { code?: string }).code === 'aborted' ? (e as Error).message : '読み込めませんでした：' + (e as Error).message, 6000);
    return false;
  }
  }, false);
}
function observeBanner(name: string, simTime: number) {
  if (!observing) return;
  const o = observing;
  hud.setModeBanner(o.past ? `👀 過去の地球（保存 #${o.seq}・${fmtYears(simTime)}）を見ています。もとの歴史は変わりません` : `👀 観察モード：「${escapeHtml(name)}」（${fmtYears(simTime)}）。計算はほかの端末に任せ、1分ごとに新しい保存を確かめます`,
    o.past ? [['🔙 いまの地球に戻る', () => void stopObserve(true)], ['🌿 ここから別の世界線', () => void branchFrom(o.id, o.seq)]]
      : [['🔄 最新にする', () => void pollObserve(true)], ['💻 この端末で計算する', () => void stopObserve(false)]]);
}
async function pollObserve(force = false) {
  if (!observing || observing.past || queue.busy) return; // 利用者の読み込みの最中は確かめない
  const id = observing.id;
  await runLoad('poll', null, async ({ signal, current }) => {
  const still = () => current() && observing?.id === id && !observing.past;
  try {
    const h = await cloud.peekHead(id);
    if (!still() || !observing) return;
    if (h && (force || h.latestSeq !== observing.seq)) {
      const r = await cloud.openReadOnly(id, { signal, background: true });
      if (!still() || !observing) return; // 観察をやめた・別の読み込みが始まった後の結果は使わない
      observing.seq = r.seq;
      const cam = view.cam.toJSON();
      await reflect(() => applyPayload({ ...r.payload, view: { ...(r.payload.view as object ?? {}), camera: cam } }, `🔄 新しい保存（${fmtYears(r.payload.simTime)}）を読み込みました`), { worldId: null, worldlineId: () => (r.payload.record as WorldlineRecord).worldlineId });
      setSpeed(null);
      observeBanner(r.payload.name, r.payload.simTime);
    }
  } catch (e) { if (still()) console.warn('観察の更新に失敗', e); }
  }, undefined);
}
/** 観察モード・過去の地球を見ている状態から、ふつうの地球へ（別の地球を開く・新しく作るとき）。自動保存を元に戻す */
function leaveObserve() {
  if (observing) { clearInterval(observing.timer); observing = null; }
  if (archive) { for (const e of archive.entries) e.data = undefined; archive = null; archivePanel?.remove(); archivePanel = null; archiveCache.clear(); hud.setModeBanner(null); appMode = 'normal'; } // 観察を閉じたら、時代のデータと一時的な記憶を手放す
  recomputeTarget = null;
  if (appMode === 'observe') { appMode = 'normal'; hud.setModeBanner(null); }
  cloud.setAutoSave(true);
}
/** 観察をやめる。backToNow = 過去の地球から、保存の最新へ戻る（読むだけのまま） */
async function stopObserve(backToNow: boolean) {
  if (!observing) return;
  const id = observing.id;
  if (backToNow) { observing.past = false; recomputeTarget = null; await startObserve(id); return; }
  if (!confirm('この端末で計算を続けますか？パソコンで計算中なら、その計算とぶつからないようパソコン側を止めてください。')) return;
  clearInterval(observing.timer);
  observing = null; appMode = 'normal';
  hud.setModeBanner(null);
  cloud.setAutoSave(true);
  await openCloudWorld(id, { takeOver: true, force: true });
}
/** 保存地点から別の世界線として続ける（もとの世界線は Dropbox にそのまま残る） */
async function branchFrom(id: string, seq: number) {
  await runLoad('branch', '別の世界線をつくっています…', async c => {
  const { signal, current } = c;
  try {
    const r = await cloud.openReadOnly(id, { seq, signal });
    if (!current()) return;
    queue.endFetch(c);
    const rec = branch(r.payload.record as WorldlineRecord, r.payload.simTime);
    // 閉じてから反映が終わるまで保存しない（閉じた後の自動保存が、画面に残る前の地球を新しい地球として保存しないように。S12.16）
    await reflect(async () => {
      if (observing) { clearInterval(observing.timer); observing = null; }
      if (cloud.currentWorldId) await cloud.close();
      appMode = 'normal';
      hud.setModeBanner(null);
      cloud.setAutoSave(true);
      await applyPayload({ ...r.payload, record: rec }, '🌿 別の世界線として続けます（保存すると新しい地球になります）');
      cloud.detachWorld(`${r.payload.name}（別の世界線）`);
    }, { worldId: null, worldlineId: () => rec.worldlineId });
  } catch (e) { if (current()) hud.toast('つくれませんでした：' + (e as Error).message, 6000); }
  }, undefined);
}
/** 高速計算モード：3D の表示を止めて、この端末の性能で速く計算する */
function setTurbo(on: boolean) {
  if (on && observing && recomputeTarget === null) { hud.toast('👀 観察モードでは計算しません', 3000); return; }
  if (on && archive) { hud.toast('🗂️ 時代アーカイブは観察専用です', 3000); return; }
  if (!on && appMode !== 'turbo') { sim.setTurbo(false); view.setPaused(false); return; }
  appMode = on ? 'turbo' : observing ? 'observe' : 'normal';
  sim.setTurbo(on);
  view.setPaused(on);
  if (on) { if (!speed) setSpeed('myr'); if (sim.last) turboBanner(sim.last); }
  else if (!observing) hud.setModeBanner(null);
}
function turboBanner(s: SimState) {
  hud.setModeBanner(`🚀 高速計算モード：3D の表示を止めて計算しています　<b>${fmtYears(s.simTime)}</b>　速さ ${fmtYears(s.actualRate / 31557600)}/秒${recomputeTarget !== null ? `　目標 ${fmtYears(recomputeTarget)}` : ''}`,
    [['🌍 表示にもどる', () => setTurbo(false)]]);
}
/** 🔍 くわしい地形：選んだセルのまわりを細かい格子で作って、上から見た図にする（全球の状態は変えない） */
function showRegion(c: number) {
  if (!world) return;
  const r = generateRegion(world, c, 129);
  const el = document.createElement('section');
  el.className = 'panel pc-panel';
  const km = (r.spacing * (r.size - 1) / 1000).toFixed(0);
  el.innerHTML = `<div class="tl-head"><h3>🔍 くわしい地形 ${helpButton('region')}</h3><button class="x" aria-label="閉じる">✕</button></div>
    <canvas width="${r.size}" height="${r.size}" class="tl-map region-map"></canvas>
    <p class="note">1辺 約${km} km（1点 約${Math.round(r.spacing)} m）・平均の標高 ${Math.round(r.meanHeight)} m（全球のセルと同じ）
    ${r.river ? `<br>🏞️ 川：1秒に約${Math.round(r.river.discharge).toLocaleString()} トン・幅 約${Math.round(r.river.width)} m・深さ 約${r.river.depth.toFixed(1)} m・蛇行の度合い ${r.river.sinuosity.toFixed(2)}` : ''}
    ${r.caves.length ? `<br>🕳️ 洞窟の入口の候補 ${r.caves.length} か所（石灰岩などの堆積岩と雨の多さから）` : ''}
    <br>色：茶色＝岩の大地、黄土色＝堆積物、青＝海・湖・川、黒い点＝洞窟の入口。細かい起伏は地形の統計に似せた推定で、実際の地形の再現ではありません。</p>`;
  uiRoot.appendChild(el);
  (el.querySelector('.x') as HTMLElement).onclick = () => el.remove();
  const cv = el.querySelector('canvas') as HTMLCanvasElement, g = cv.getContext('2d')!, img = g.createImageData(r.size, r.size), S = r.size;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, h = r.height[i];
    const gx = (r.height[Math.min(S - 1, x + 1) + y * S] - r.height[Math.max(0, x - 1) + y * S]) / (2 * r.spacing);
    const gy = (r.height[x + Math.min(S - 1, y + 1) * S] - r.height[x + Math.max(0, y - 1) * S]) / (2 * r.spacing);
    const shade = Math.max(0.35, Math.min(1.25, 0.85 + (-gx + gy) * 6));
    let col: number[];
    if (r.water[i] === 1) col = [40, 90 + Math.max(-60, h / 60), 170];
    else if (r.water[i] === 2) col = [70, 140, 210];
    else if (r.water[i] === 3) col = [90, 160, 230];
    else { const sed = r.rock[i] === 4; const t = Math.min(1, Math.max(0, h / 3000)); col = sed ? [196, 170, 120] : [150 - 30 * t, 120 - 20 * t, 95 - 10 * t]; col = col.map(v => v * shade); }
    img.data.set([col[0], col[1], col[2], 255], i * 4);
  }
  for (const cave of r.caves) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) img.data.set([10, 10, 10, 255], ((cave.y + dy) * S + cave.x + dx) * 4);
  g.putImageData(img, 0, 0);
}

/** 💻 パソコンで計算する：PC 計算エンジンのダウンロードと使い方 */
function showPcEngine() {
  const el = document.createElement('section');
  el.className = 'panel pc-panel';
  el.innerHTML = `<div class="tl-head"><h3>💻 パソコンで計算する</h3><button class="x" aria-label="閉じる">✕</button></div>
    <p>パソコン（Windows）で長期計算（例：46億年）を行います。科学計算は Web 版と同じです。ブラウザを閉じても計算は続き、保存は指定したフォルダ（Dropbox のフォルダも可）へ置きます。</p>
    <ol class="pc-steps"><li><a href="./earth-terrarium-pc.zip" download>📦 PC 計算エンジンをダウンロード</a>して「すべて展開」</li>
    <li><b>start-earth-pc.bat</b> をダブルクリック（Node.js が無ければ自動で入れます）。ブラウザに操作画面が開きます</li>
    <li>保存先のフォルダを選び、計算する地球（原始地球 Seed 1・Seed 2・初期の海）にチェックを入れて「始める」</li>
    <li>計算の途中で、出来事（生命の誕生・光合成・全球凍結など）の時代が自動で保存されます。このアプリのメニュー「🗂️ 時代アーカイブを開く」で見られます</li></ol>
    <p class="note">進み具合・残り時間・CPU とメモリの使用率は操作画面に出ます。パソコンを再起動しても、起動すれば続きから計算します。くわしくは ZIP の中の README.txt を見てください。</p>`;
  uiRoot.appendChild(el);
  (el.querySelector('.x') as HTMLElement).onclick = () => el.remove();
}
let legacyPending = false;


const cloudPanel = new CloudPanel(uiRoot, cloud, {
  appKey: getAppKey,
  appKeyFromBuild: () => !!buildAppKey(),
  redirectUri,
  setAppKey,
  connect(remember) { if (IS_PREVIEW) { hud.toast('開発版プレビューでは Dropbox に接続しません（本番の保存と分けるため）', 5000); return; } beginLogin(remember).catch(e => hud.toast((e as Error).message, 5000)); },
  async disconnect() {
    await cloud.close();
    await auth.disconnect();
    cloud.setBackend(null);
    if (world) cloud.detachWorld(worldName());
    hud.toast('Dropbox との接続を解除しました（この地球は未保存になります）', 4000);
  },
  save(kind, label) { void persist(kind, label); },
  openWorld(id, opt) { void openCloudWorld(id, opt); },
  watchWorld(id) { void startObserve(id); },
  async restoreBackup(id, path) {
    if (!confirmDiscard()) return;
    // ほかの読み込みと同じ順番に並び、復元の開始から反映の完了まで保存しない（始まっている保存は終わるのを待つ）。
    // 反映に失敗したら、保存先はこの地球のまま保存を止める（途中まで復元した状態で保存先を上書きしない。S12.17）
    await runLoad('file', 'バックアップを読み込んでいます…', async ({ current }) => {
      const pre = cloud.holdSaves('バックアップから復元しています');
      try {
        await cloud.waitSaves();
        const p = await cloud.restoreBackup(id, path);
        if (!current()) { await cloud.close().catch(() => {}); return; }
        await reflect(async () => {
          leaveObserve();
          await applyPayload(p, 'バックアップから復元しました（まだ保存されていません）');
        }, { worldId: id, worldlineId: () => (p.record as WorldlineRecord).worldlineId });
      } catch (e) { if (current()) hud.toast('復元できませんでした：' + (e as Error).message, 6000); }
      finally { cloud.releaseSaves(pre); }
    }, undefined);
  },
  async resolveConflict(how) {
    try {
      if (how === 'reload') { const id = cloud.currentWorldId; if (id) await openCloudWorld(id, { takeOver: true, force: true }); return; }
      await cloud.resolveConflict(how);
      hud.toast(how === 'copy' ? '別の地球として保存しました' : '上書き保存しました');
      void cloudPanel.refresh();
    } catch (e) { hud.toast('解決できませんでした：' + (e as Error).message, 6000); }
  },
  newPlanet() { void createPlanet(!!world); }
});

function confirmDiscard() {
  return !cloud.status.dirty || !world || confirm('この地球には未保存の変更があります。破棄して開きますか？');
}

async function openCloudWorld(id: string, opt: { takeOver?: boolean; seq?: number; force?: boolean } = {}) {
  if (!opt.force && !confirmDiscard()) return false;
  return runLoad('open', 'Dropbox から読み込んでいます…', async c => {
  const { signal, current } = c;
  // 開き始めてから反映が終わるまで保存しない：open が使用中の印をつけた（保存先がこの地球になった）後、画面にはまだ前の地球が
  // 残っているので、その間に自動保存が走ると前の地球の状態をこの地球へ書いてしまう（S12.16）
  const pre = cloud.holdSaves('地球を開いています');
  try {
    let r: Awaited<ReturnType<typeof cloud.open>>;
    try { r = await cloud.open(id, { takeOver: opt.takeOver, seq: opt.seq, signal }); }
    catch (e) {
      if (!current()) return false; // 置き換えられた読み込みの失敗は知らせない
      const code = (e as { code?: string }).code;
      if (code === 'locked') { cloudPanel.rememberLocked(id); cloudPanel.open(); }
      else if (code === 'aborted') hud.toast((e as Error).message, 3000); // 中止：いまの地球はそのまま
      else hud.toast('読み込めませんでした：' + (e as Error).message, 6000);
      return false;
    }
    // open が成功した＝使用中の印をつけ終えた（中止できない段階の後）。置き換えられていても、Dropbox とこの端末の
    // 「開いている地球」はこの地球になったので、画面もそれに合わせる（次の読み込みは、この反映が終わってから始まる）
    queue.endFetch(c);
    try {
      await reflect(async () => {
        leaveObserve();
        await applyPayload(r.payload, r.skipped.length ? `読み込みました（注意：${r.skipped[0]}）` : opt.seq ? `保存 #${r.seq} を読み込みました` : 'おかえりなさい 🌍');
      }, { worldId: id, worldlineId: () => r.payload.worldlineId });
    } catch (e) {
      // 反映に失敗：画面はこの地球になっていない。この地球の印を外し、保存は止めたまま（reflect）。前の地球の状態をこの地球へ書かない
      await cloud.close().catch(() => {});
      hud.toast('開いた地球を画面に反映できませんでした（保存を止めています）：' + (e as Error).message, 8000);
      return false;
    }
    local?.setItem(LAST_WORLD_KEY, id);
    if (cloudPanel.isOpen) void cloudPanel.refresh();
    return true;
  } finally { cloud.releaseSaves(pre); }
  }, false);
}

cloud.onStatus(s => {
  const base = queue.base;
  if (base) {
    const p = loadingProgressText(s.progress);
    hud.setLoading(p ? `${base} ${p}` : base);
    // 中止できる段階（見出し・目録・データ）だけボタンを出す。使用中の印の段階は中止できない（S12.14）
    hud.setLoadingCancel(s.progress?.stage && s.progress.cancellable ? () => { cloud.cancelLoad(); } : null);
  }
  const t = statusText(s, cloud.isSaved);
  hud.setSaveState(t.text, t.tone);
  if (s.worldId) local?.setItem(LAST_WORLD_KEY, s.worldId);
  if (legacyPending && cloud.isSaved) {
    legacyPending = false;
    void deleteLegacyDatabase().then(() => hud.toast('Dropbox に保存できたので、ブラウザ内の旧保存を削除しました', 4000));
  }
  checkMemory();
});

/** メモリの見張り：未保存のまま足りなくなりそうなら、シミュレーションを一時停止する */
function worldBytes() {
  if (!world) return 0;
  let b = world.grid.center.byteLength + world.area.byteLength;
  for (const f of SNAPSHOT_FIELDS) b += world[f].byteLength;
  return b * 3; // 描画用の頂点データ・保存時の一時バッファを含めた概算
}
function checkMemory() {
  const s = cloud.status;
  const unsaved = s.dirty && (!s.connected || s.phase === 'offline' || s.phase === 'error' || s.phase === 'conflict');
  const reason = pauseDecision(readMemory(worldBytes()), unsaved, simulationPause !== null);
  if (reason !== simulationPause) {
    const was = simulationPause;
    simulationPause = reason;
    hud.setPause(reason);
    if (!!was !== !!reason) sim.setSpeed(reason ? null : speed);  // 時間の進行を止める／再開する
  }
}
setInterval(checkMemory, 5000);

window.addEventListener('online', () => cloud.notifyOnline());
window.addEventListener('offline', () => cloud.notifyOffline());
window.addEventListener('beforeunload', e => { if (world && cloud.status.dirty) { e.preventDefault(); e.returnValue = ''; } });
// 画面を離れるときは、変更があれば保存を試みる（完了は保証されないので、表示は完了まで「未保存」のまま）
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && world && cloud.status.dirty && cloud.status.connected && cloud.status.phase === 'idle') void cloud.save('auto').catch(() => {});
});

// 起動：Dropbox から戻ってきた認証を処理 → 旧ブラウザ保存があれば移行 → 最後に開いた地球 → なければ初期設定画面
(async () => {
  startupMark('ui-ready');
  if (IS_PREVIEW) { installPreview(uiRoot); await createPlanet(false); return; }  // 開発版：Dropbox・旧ブラウザ保存に触れない
  const r = await auth.handleRedirect().catch(e => ({ error: (e as Error).message }));
  if (r === 'connected') hud.toast('Dropbox に接続しました ☁️');
  else if (typeof r === 'object') hud.toast(r.error, 6000);
  if (auth.connected) cloud.setBackend(new DropboxBackend(auth));

  try {
    const legacy = await loadLegacy();
    if (legacy) {
      await load(legacy.data, '以前のブラウザ内保存を読み込みました。Dropbox に保存すると、ブラウザ内の保存は削除されます');
      cloud.detachWorld(worldName());
      legacyPending = true;
      if (!auth.connected) cloudPanel.open();
      return;
    }
  } catch (e) { console.warn('旧保存の読み込みに失敗', e); }

  if (auth.connected) {
    const last = local?.getItem(LAST_WORLD_KEY);
    if (last && await openCloudWorld(last, { force: true })) return;
    try {
      const list = await cloud.listWorlds();
      if (list.length) { cloudPanel.open(); return; }
    } catch (e) { hud.toast('Dropbox の一覧を取得できませんでした：' + (e as Error).message, 6000); }
  }
  await createPlanet(false);
})();

/** 最初の自己複製系が生まれた・途絶えたことを知らせ、歴史に記録する（読み込んだ時点までのものは知らせない） */
let knownReplicators = -1;
function noticeReplicators(list: { time: number; cell: number; ja: string; kind: string; alive: boolean }[]) {
  if (!world || !record) return;
  if (knownReplicators < 0) { knownReplicators = list.length; return; }
  for (let i = knownReplicators; i < list.length; i++) {
    const r = list[i], p = world.grid.center;
    const x = p[r.cell * 3], y = p[r.cell * 3 + 1], z = p[r.cell * 3 + 2];
    const lat = Math.asin(Math.max(-1, Math.min(1, y))) * 180 / Math.PI, lon = Math.atan2(x, z) * 180 / Math.PI;
    const e: HistoryEvent = { time: r.time, kind: 'replicator', cause: `最初の自己複製系（${r.kind === 'rna' ? 'RNA' : '代謝'}）：${r.ja}の仮説のモデル`, location: { lat, lon } };
    record.events.push(e); pendingTimelineEvents.push(e);
    visual.banner('🟢', '生命のはじまり', `${r.ja}のモデルで、最初の${r.kind === 'rna' ? '自己複製する RNA' : '自分を増やす化学反応の輪'}が生まれました（仮説のモデル・偶然で決まります）`, 12000);
  }
  knownReplicators = list.length;
}

/** 生物圏の出来事（新しい代謝・大量絶滅・酸素の急増と減少・全球凍結）を歴史年表に記録する（読み込んだ時点までのものは記録しない） */
let knownBioEvent = -1;
function noticeBioEvents(list: { time: number; kind: number; value: number; index: number }[]) {
  if (!record) return;
  const last = list.length ? list[list.length - 1].index : -1;
  if (knownBioEvent < 0 && knownBioEvent !== -2) { knownBioEvent = last; if (knownBioEvent < 0) knownBioEvent = -2; return; }
  for (const ev of list) {
    if (ev.index <= knownBioEvent) continue;
    const kinds = ['', 'metabolism', 'massExtinction', 'oxygenation', 'deoxygenation', 'snowball', 'thaw'] as const;
    const kind = kinds[ev.kind]; if (!kind) continue;
    const cause = ev.kind === 1 ? `「${METABOLISMS[ev.value]?.ja ?? ''}」の生命が広がった（代謝の型の獲得は偶然の出来事）`
      : ev.kind === 2 ? `生命の量が1刻みで ${Math.round(ev.value * 100)}% 減った`
      : ev.kind === 3 ? `大気の酸素が ${(ev.value * 100).toPrecision(2)}% に増えた（酸素の供給が消費を上回った結果）`
      : ev.kind === 4 ? '大気の酸素が 0.01% 未満に減った'
      : ev.kind === 5 ? `平均気温 ${ev.value.toFixed(0)} ℃（全球凍結）` : `平均気温 ${ev.value.toFixed(0)} ℃（全球凍結の終わり）`;
    const e: HistoryEvent = { time: ev.time, kind, cause };
    record.events.push(e); pendingTimelineEvents.push(e);
    const title = ['', '新しい生命が広がった', '大量絶滅', '酸素が増えた', '酸素が減った', '全球凍結', '全球凍結の終わり'][ev.kind];
    if (ev.kind !== 1 || ev.value === 3 || ev.value === 5 || ev.value === 7) visual.banner(ev.kind === 1 ? '🧫' : ev.kind === 2 ? '💀' : ev.kind === 3 ? '🫧' : ev.kind === 4 ? '🌫️' : ev.kind === 5 ? '❄️' : '🌤️', title, cause, 10000);
  }
  knownBioEvent = Math.max(knownBioEvent, last);
}

/** すべての生命が絶滅したら知らせて記録する */
let lastLineages = -1;
function noticeExtinction(n: number, t: number) {
  if (lastLineages > 0 && n === 0 && record) {
    const e: HistoryEvent = { time: t, kind: 'extinction', cause: 'すべての系統が絶滅（環境の変化・資源の不足など）' };
    record.events.push(e); pendingTimelineEvents.push(e);
    visual.banner('🪦', 'すべての生命が絶滅', 'すべての系統がいなくなりました（また生まれることもあります）', 10000);
  }
  lastLineages = n;
}

/** 出来事（地震・津波・噴火・洪水・干ばつ・衝突）を記録し、大きなものは画面に印を出す */
function handleEvents(events: HistoryEvent[]) {
  if (!record) return;
  let shown = 0;
  pendingTimelineEvents.push(...events);
  if (pendingTimelineEvents.length > 5000) pendingTimelineEvents.splice(0, pendingTimelineEvents.length - 5000);
  let puffs = 0;
  for (const e of events) {
    record.events.push(e);
    // 記録された噴火（場所つき）は小さなものも噴煙で見せる（1回の更新で3つまで）
    if (e.kind === 'eruption' && e.location && (e.magnitude ?? 0) < 6 && puffs < 3) { puffs++; const la = e.location.lat * Math.PI / 180, lo = e.location.lon * Math.PI / 180; view.showEruption(new THREE.Vector3(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)), e.magnitude ?? 4); }
    const big = (e.kind === 'earthquake' && (e.magnitude ?? 0) >= 8) || e.kind === 'impact' || (e.kind === 'eruption' && (e.magnitude ?? 0) >= 6) || e.kind === 'tsunami' || (e.kind === 'cyclone' && (e.magnitude ?? 0) >= 4);
    if (big && e.location && shown < 2) {
      shown++;
      const la = e.location.lat * Math.PI / 180, lo = e.location.lon * Math.PI / 180;
      const dir = new THREE.Vector3(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
      if (e.kind === 'eruption') view.showEruption(dir, e.magnitude ?? 6); else view.showQuake(dir, e.kind === 'earthquake' ? e.magnitude! : 9);
    }
  }
  hud.noteEvents(events);
  if (record.events.length > 500) record.events = [record.events[0], ...record.events.slice(-499)];
}
