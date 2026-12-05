import './style.css';
import * as THREE from 'three';
import { generateWorld, type WorldState } from './sim/world';
import { newRecord, restore, encodeFields, physicsHash, SNAPSHOT_FIELDS, type WorldlineRecord } from './sim/history';
import { normalizeParams } from './sim/planet';
import { fnv1a } from './sim/hash';
import { celestialAt, equilibriumTide } from './sim/celestial';
import { SimClient, type SimState } from './sim-client';
import { createEnvironmentAPI } from './sim/api';
import { PlanetView } from './render/planet-view';
import { DEFAULT_DISPLAY, makeRenderSource, type DisplaySettings } from './render/terrain-sampler';
import type { MapMode } from './render/palette';
import { Hud } from './ui/hud';
import { openSetup } from './ui/setup';
import { fromFileJSON, loadCurrent, packFields, saveCurrent, toFileJSON, unpackFields, type SaveData } from './storage/save-store';

/**
 * アプリの組み立て。シミュレーション（sim/）・描画（render/）・保存（storage/）・UI（ui/）をつなぐだけで、
 * 物理の計算はここでは行わない。
 */
const canvas = document.getElementById('planet') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui') as HTMLElement;
makeStars(document.getElementById('stars') as HTMLElement);

let world: WorldState | null = null;
let record: WorldlineRecord | null = null;
let presetId = 'prebiotic';
let display: DisplaySettings = { ...DEFAULT_DISPLAY };
let mode: MapMode = 'normal';
let selected: THREE.Vector3 | null = null;
let speed: string | null = 'x1000';
const sim = new SimClient();

const view = new PlanetView(canvas);
const hud = new Hud(uiRoot, {
  mode(m) { mode = m; view.setMode(m); },
  north() { view.cam.northUp(); },
  overview() { view.overview(); },
  save() { void persist(true); },
  exportFile() { void exportFile(); },
  importFile(f) { void importFile(f); },
  newPlanet() { void createPlanet(true); },
  display(d) { display = d; view.setDisplay(d); },
  descend() { if (selected) view.descendTo(selected); },
  closePoint() { selected = null; view.showMarker(null); },
  expertChanged() { selected = null; view.showMarker(null); },
  speed(id) { setSpeed(id); },
  sunlight(v) { view.setSunlight(v); }
}, display);

function setSpeed(id: string | null) {
  speed = id;
  sim.setSpeed(id);
  if (world && record) record.events.push({ time: world.simTime, kind: 'speed', cause: 'ユーザーの操作', detail: { speed: id } });
  // 1日/秒より速いと昼と夜が点滅するので、観察用の光に切り替える（物理計算は日平均の日射で進む）
  view.setSunlight(hud.sunlightWanted && (id === null || id.startsWith('x')));
  hud.setSpeed(id);
}

let lastHud = 0, lastCard = 0;
sim.onState = (s: SimState) => {
  if (!world || !record) return;
  for (let c = 0; c < world.grid.cellCount; c++) { world.surfaceTemperature[c] = s.temp[c]; world.seaIce[c] = s.ice[c]; }
  world.simTime = s.simTime;
  view.setSimState(s.temp, s.ice, s.insol, { sunDir: s.sunDir, moonDir: s.moonDir, moonPhase: s.moonPhase, hasMoon: world.params.moonMass > 0 });
  const now = performance.now();
  if (now - lastHud > 240) { lastHud = now; hud.updateTime(s, world); }
  if (now - lastCard > 1000) { lastCard = now; hud.updateGlobal(world, record, s); if (selected) refreshPoint(false); }
};

function refreshPoint(open: boolean) {
  if (!world || !record || !selected) return;
  const api = createEnvironmentAPI(world);
  const c = world.grid.cellAt(selected.x, selected.y, selected.z);
  const st = sim.last;
  const extra = st ? {
    insolation: st.insol[c],
    tide: equilibriumTide(world.params, celestialAt(world.params, world.derived, st.t), [selected.x, selected.y, selected.z])
  } : undefined;
  hud.showPoint(api.sampleCell(c), record, extra, open);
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
    await showWorld(w, r);
    await persist(false);
    hud.toast(hud.expert ? `生成しました（${w.grid.cellCount.toLocaleString()} セル・${Math.round(w.stats.generationMs)} ms）` : '惑星が生まれました 🌍');
  } catch (e) {
    console.error(e);
    hud.toast(hud.expert ? '生成に失敗しました：' + (e as Error).message : '惑星をつくれませんでした。もう一度お試しください', 5000);
  } finally { hud.setLoading(null); }
}

async function snapshot(): Promise<SaveData> {
  if (!world || !record) throw new Error('惑星がありません');
  // Worker が持つ倍精度の最新状態を使う（届かないときはメイン側の写し）
  const snap = await sim.snapshot();
  const fields = snap?.fields ?? encodeFields(world);
  record.savedAt = new Date().toISOString();
  record.simTime = snap?.simTime ?? world.simTime;
  record.rng = snap?.rng ?? world.rng;
  const meta = { time: record.simTime, hash: fnv1a(SNAPSHOT_FIELDS.map(f => fields[f].data)), fields: [...SNAPSHOT_FIELDS] };
  record.snapshots = [record.snapshots[0], ...(record.simTime > 0 ? [meta] : [])].filter(Boolean);
  if (record.events.length > 500) record.events = [record.events[0], ...record.events.slice(-499)];
  return { record, fields: await packFields(fields), view: { camera: view.cam.toJSON(), display, presetId, speed } };
}

async function persist(manual: boolean) {
  if (!world || !record) return;
  try {
    if (manual) hud.toast('💾 保存しています…', 10000);
    await saveCurrent(await snapshot());
    if (manual) hud.toast('保存しました 💾');
  } catch (e) {
    console.error(e);
    hud.toast(hud.expert ? '保存できませんでした：' + (e as Error).message : '保存できませんでした', 5000);
  }
}

async function load(data: SaveData, label: string) {
  hud.setLoading('惑星を復元しています…');
  await nextFrame();
  try {
    const fields = await unpackFields(data.fields);
    data.record.params = normalizeParams(data.record.params);
    const { world: w, regeneratedMatches } = restore(data.record, fields);
    const v = data.view as { display?: DisplaySettings; presetId?: string; speed?: string | null } | undefined;
    if (v && 'speed' in v) speed = v.speed ?? null;
    if (v?.display) { display = { ...DEFAULT_DISPLAY, ...v.display }; hud.setDisplay(display); }
    if (v?.presetId) presetId = v.presetId;
    await showWorld(w, data.record, data.view);
    const ok = physicsHash(w) === data.record.snapshots[data.record.snapshots.length - 1]?.hash;
    const mismatch = !(regeneratedMatches && ok);
    hud.toast(`${label}${mismatch && hud.expert ? '（注意：エンジンの版が異なるため初期状態が一致しません）' : ''}`, mismatch && hud.expert ? 6000 : 2200);
  } finally { hud.setLoading(null); }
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
    await load(data, '保存ファイルを読み込みました');
    await persist(false);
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

// 起動：保存があれば復元、なければ初期設定画面
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void persist(false); });
(async () => {
  try {
    const saved = await loadCurrent();
    if (saved) { await load(saved.data, saved.fromPrevious ? '直前の正常な保存から復元しました' : 'おかえりなさい 🌍'); return; }
  } catch (e) { console.warn('保存の読み込みに失敗', e); }
  await createPlanet(false);
})();
