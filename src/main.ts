import { resourceField } from './sim/resources';
import { DEPOSIT_TYPES } from './sim/minerals';
import type { DepositAtPoint } from './ui/hud';
import type { HistoryEvent } from './sim/history';
import './style.css';
import * as THREE from 'three';
import { generateWorld, type WorldState } from './sim/world';
import { newRecord, restore, encodeFields, physicsHash, SNAPSHOT_FIELDS, type WorldlineRecord } from './sim/history';
import { normalizeParams, presetById } from './sim/planet';
import { fnv1a } from './sim/hash';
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
import { DropboxAuth, beginLogin, buildAppKey, getAppKey, redirectUri, setAppKey } from './storage/cloud/dropbox-auth';
import { DropboxBackend } from './storage/cloud/dropbox-client';
import type { WorldPayload } from './storage/cloud/format';
import { pauseDecision, readMemory } from './storage/cloud/memory-guard';
import { CloudPanel, statusText } from './ui/cloud-panel';

/**
 * アプリの組み立て。シミュレーション（sim/）・描画（render/）・保存（storage/）・UI（ui/）をつなぐだけで、
 * 物理の計算はここでは行わない。
 * シミュレーションの状態は RAM（WorldState）にだけ置き、永続保存は Dropbox（storage/cloud/）に限る。
 */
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
const hud = new Hud(uiRoot, {
  mode(m) { mode = m; view.setMode(m); },
  north() { view.cam.northUp(); },
  overview() { view.overview(); },
  save() { void persist('manual'); },
  cloud() { cloudPanel.toggle(); },
  exportFile() { void exportFile(); },
  importFile(f) { void importFile(f); },
  newPlanet() { void createPlanet(true); },
  display(d) { display = d; view.setDisplay(d); cloud.markDirty(); },
  descend() { if (selected) view.descendTo(selected); },
  closePoint() { selected = null; view.showMarker(null); },
  expertChanged() { selected = null; view.showMarker(null); },
  speed(id) { setSpeed(id); },
  sunlight(v) { view.setSunlight(v); }
}, display);

function setSpeed(id: string | null) {
  speed = id;
  sim.setSpeed(simulationPause ? null : id);  // メモリ不足で一時停止中は進めない
  if (world && record) record.events.push({ time: world.simTime, kind: 'speed', cause: 'ユーザーの操作', detail: { speed: id } });
  // 1日/秒より速いと昼と夜が点滅するので、観察用の光に切り替える（物理計算は日平均の日射で進む）
  view.setSunlight(hud.sunlightWanted && (id === null || id.startsWith('x')));
  hud.setSpeed(id);
}

let lastHud = 0, lastCard = 0, lastDirty = 0;
/** 鉱床の一覧（Worker から約2回/秒） */
let deposits = new Float32Array(0);
sim.onState = (s: SimState) => {
  if (!world || !record) return;
  for (let c = 0; c < world.grid.cellCount; c++) { world.surfaceTemperature[c] = s.temp[c]; world.seaIce[c] = s.ice[c]; }
  if (s.simTime !== world.simTime && performance.now() - lastDirty > 5000) { lastDirty = performance.now(); cloud.markDirty(); }
  world.simTime = s.simTime;
  if (s.events?.length) handleEvents(s.events);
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
    view.updateDeposits(deposits, world.grid.center);
  }
  const now = performance.now();
  if (now - lastHud > 240) { lastHud = now; hud.updateTime(s, world); }
  if (now - lastCard > 1000) { lastCard = now; hud.updateGlobal(world, record, s); if (selected) refreshPoint(false); }
};

/** 地形が変わった（プレートの移動）：地表の量を写し、描画を作り直し、大きな地震を記録・表示する */
sim.onTerrain = (t: TerrainUpdate) => {
  if (!world || !record) return;
  const w = world;
  w.surfaceHeight.set(t.surfaceHeight); w.continentality.set(t.continentality); w.crustThickness.set(t.crustThickness); w.crustDensity.set(t.crustDensity);
  w.slope.set(t.slope); w.waterDepth.set(t.waterDepth); w.plateId.set(t.plateId); w.crustAge.set(t.crustAge); w.rockType.set(t.rockType);
  w.volcanism.set(t.volcanism); w.seismicity.set(t.seismicity); w.rockOxides.set(t.rockOxides); w.surfaceState.set(t.surfaceState);
  w.seaLevel = t.seaLevel; w.stats = t.stats;
  handleEvents(t.events);
  view.updateTerrain(makeRenderSource(w), display, { plate: w.plateId, volcanism: w.volcanism, seismicity: w.seismicity, age: w.crustAge, rock: w.rockType }, w.grid.center);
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
}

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
  refreshPoint(true);
};
let perfTimer = 0;
view.onFrame = () => { const now = performance.now(); if (now - perfTimer > 500) { perfTimer = now; hud.updatePerf(view.stats); } };
view.start();

async function showWorld(w: WorldState, r: WorldlineRecord, savedView?: unknown) {
  world = w; record = r;
  view.setPlanet(makeRenderSource(w), display, w.derived.surfacePressure);
  view.setMode(mode);
  sim.start(r, encodeFields(w));
  setSpeed(speed);
  const v = savedView as { camera?: Parameters<typeof view.cam.fromJSON>[0]; display?: DisplaySettings; presetId?: string } | undefined;
  if (v?.camera) view.cam.fromJSON(v.camera);
  hud.updateGlobal(w, r);
  hud.hidePoint();
}

async function createPlanet(canCancel: boolean) {
  const res = await openSetup(uiRoot, { presetId, seed: record?.seed, params: canCancel && world ? world.params : undefined }, canCancel, hud.expert, v => { hud.expert = v; hud.setExpert(v); });
  if (!res) return;
  presetId = res.presetId;
  hud.setLoading('惑星が生まれています…');
  await nextFrame();
  try {
    const w = generateWorld(res.seed, res.params);
    const r = newRecord(w);
    await cloud.close();
    await showWorld(w, r);
    cloud.detachWorld(worldName());
    const msg = hud.expert ? `生成しました（${w.grid.cellCount.toLocaleString()} セル・${Math.round(w.stats.generationMs)} ms）` : '惑星が生まれました 🌍';
    hud.toast(cloud.status.connected ? msg : `${msg}（Dropbox 未接続のため保存されていません）`, cloud.status.connected ? 2600 : 5000);
  } catch (e) {
    console.error(e);
    hud.toast(hud.expert ? '生成に失敗しました：' + (e as Error).message : '惑星をつくれませんでした。もう一度お試しください', 5000);
  } finally { hud.setLoading(null); }
}

/** RAM（Worker が持つ倍精度の最新状態）から、保存する物理量と記録を取り出す */
async function captureState() {
  if (!world || !record) throw new Error('惑星がありません');
  const snap = await sim.snapshot();
  const fields = snap?.fields ?? encodeFields(world);
  record.savedAt = new Date().toISOString();
  record.simTime = snap?.simTime ?? world.simTime;
  record.rng = snap?.rng ?? world.rng;
  const meta = { time: record.simTime, hash: fnv1a(SNAPSHOT_FIELDS.map(f => fields[f].data)), fields: [...SNAPSHOT_FIELDS] };
  record.snapshots = [record.snapshots[0], ...(record.simTime > 0 ? [meta] : [])].filter(Boolean);
  if (record.events.length > 500) record.events = [record.events[0], ...record.events.slice(-499)];
  return { record, fields, view: { camera: view.cam.toJSON(), display, presetId, speed } };
}

async function snapshot(): Promise<SaveData> {
  const c = await captureState();
  return { record: c.record, fields: await packFields(c.fields), view: c.view };
}

/** Dropbox に保存する。未接続なら接続画面を開く（ブラウザ内には保存しない） */
async function persist(kind: 'manual' | 'snapshot' | 'backup', label?: string) {
  if (!world || !record) return;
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
  const c = await captureState();
  return {
    name: cloud.status.worldName ?? worldName(), worldlineId: c.record.worldlineId, simTime: c.record.simTime, record: c.record,
    view: c.view, domains: { environment: { version: ENV_DOMAIN_VERSION, fields: c.fields } }
  };
}

async function load(data: SaveData, label: string) {
  await loadRaw(data.record, await unpackFields(data.fields), data.view, label);
}

async function loadRaw(rec: WorldlineRecord, fields: Record<string, { type: string; data: Uint8Array }>, savedView: unknown, label: string) {
  hud.setLoading('惑星を復元しています…');
  await nextFrame();
  try {
    rec.params = normalizeParams(rec.params);
    const { world: w, regeneratedMatches } = restore(rec, fields);
    const v = savedView as { display?: DisplaySettings; presetId?: string; speed?: string | null } | undefined;
    if (v && 'speed' in v) speed = v.speed ?? null;
    if (v?.display) { display = { ...DEFAULT_DISPLAY, ...v.display }; hud.setDisplay(display); }
    if (v?.presetId) presetId = v.presetId;
    await showWorld(w, rec, savedView);
    const ok = physicsHash(w) === rec.snapshots[rec.snapshots.length - 1]?.hash;
    const mismatch = !(regeneratedMatches && ok);
    hud.toast(`${label}${mismatch && hud.expert ? '（注意：エンジンの版が異なるため初期状態が一致しません）' : ''}`, mismatch && hud.expert ? 6000 : 2200);
  } finally { hud.setLoading(null); }
}

/** Dropbox から読み込んだデータを RAM に展開する */
async function applyPayload(p: WorldPayload, label: string) {
  const env = p.domains.environment;
  if (!env) throw new Error('地球環境のデータがありません');
  if (env.version > ENV_DOMAIN_VERSION) throw new Error('新しい版のアプリで保存された地球です。アプリを更新してください');
  await loadRaw(p.record as WorldlineRecord, env.fields, p.view, label);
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

async function importFile(f: File) {
  try {
    const data = fromFileJSON(await f.text());
    await cloud.close();
    await load(data, '保存ファイルを読み込みました（Dropbox にはまだ保存されていません）');
    cloud.detachWorld(worldName());
  } catch (e) { hud.toast('読み込めませんでした：' + (e as Error).message, 5000); }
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
  }
};

// ───────── Dropbox 保存 ─────────
/** 地球環境の領域（environment）のデータ形式の版。encodeFields の形を変えたら上げる */
const ENV_DOMAIN_VERSION = 9;  // 2: プレート、3: 水蒸気・土壌・降水、4: 陸の水、5: 塩分・海流、6: 大気の CO₂、7: 堆積物、8: 災害の状態、9: 元素・鉱床・気候の見張り。古い版の地球は足りない量を生成時の値で補って読み込む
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
let legacyPending = false;


const cloudPanel = new CloudPanel(uiRoot, cloud, {
  appKey: getAppKey,
  appKeyFromBuild: () => !!buildAppKey(),
  redirectUri,
  setAppKey,
  connect(remember) { beginLogin(remember).catch(e => hud.toast((e as Error).message, 5000)); },
  async disconnect() {
    await cloud.close();
    await auth.disconnect();
    cloud.setBackend(null);
    if (world) cloud.detachWorld(worldName());
    hud.toast('Dropbox との接続を解除しました（この地球は未保存になります）', 4000);
  },
  save(kind, label) { void persist(kind, label); },
  openWorld(id, opt) { void openCloudWorld(id, opt); },
  async restoreBackup(id, path) {
    if (!confirmDiscard()) return;
    try { await applyPayload(await cloud.restoreBackup(id, path), 'バックアップから復元しました（まだ保存されていません）'); }
    catch (e) { hud.toast('復元できませんでした：' + (e as Error).message, 6000); }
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
  if (!opt.force && !confirmDiscard()) return;
  hud.setLoading('Dropbox から読み込んでいます…');
  try {
    const r = await cloud.open(id, { takeOver: opt.takeOver, seq: opt.seq });
    await applyPayload(r.payload, r.skipped.length ? `読み込みました（注意：${r.skipped[0]}）` : opt.seq ? `保存 #${r.seq} を読み込みました` : 'おかえりなさい 🌍');
    local?.setItem(LAST_WORLD_KEY, id);
    if (cloudPanel.isOpen) void cloudPanel.refresh();
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === 'locked') { cloudPanel.rememberLocked(id); cloudPanel.open(); }
    else hud.toast('読み込めませんでした：' + (e as Error).message, 6000);
    return false;
  } finally { hud.setLoading(null); }
}

cloud.onStatus(s => {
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

/** 出来事（地震・津波・噴火・洪水・干ばつ・衝突）を記録し、大きなものは画面に印を出す */
function handleEvents(events: HistoryEvent[]) {
  if (!record) return;
  let shown = 0;
  for (const e of events) {
    record.events.push(e);
    const big = (e.kind === 'earthquake' && (e.magnitude ?? 0) >= 8) || e.kind === 'impact' || (e.kind === 'eruption' && (e.magnitude ?? 0) >= 6) || e.kind === 'tsunami' || (e.kind === 'cyclone' && (e.magnitude ?? 0) >= 4);
    if (big && e.location && shown < 2) {
      shown++;
      const la = e.location.lat * Math.PI / 180, lo = e.location.lon * Math.PI / 180;
      view.showQuake(new THREE.Vector3(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)), e.kind === 'earthquake' ? e.magnitude! : 9);
    }
  }
  hud.noteEvents(events);
  if (record.events.length > 500) record.events = [record.events[0], ...record.events.slice(-499)];
}
