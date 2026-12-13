import { oxygenBudget } from '../query/oxygen-query';
import type { LifeEngine } from '../life/engine';
import { lifeInputs } from '../life/adapter';
import { tectonicsFields, tectonicsGlobal } from '../query/tectonics-query';
import { samplePoint } from '../sim/timeline';
/// <reference lib="webworker" />
import { encodeFields, type WorldlineRecord } from '../sim/history';
import { SPEEDS, type Simulation } from '../sim/simulation';
import { restoreWorkerWorld } from './world-init';
import { interiorAt } from '../sim/interior';

/**
 * シミュレーションWorker：時間発展をメインスレッドから切り離して進める。
 * - 実時間 × 倍率 ぶんの時間を、速さの段階ごとに固定した刻みで進める
 * - 1回の処理は約12 ms までに抑え、追いつかないときは遅れる（刻みは広げない）。遅れは最大2秒ぶんで打ち切る
 * - 約8回/秒、表示用の状態（地表温度・海氷・日射量・太陽と月の向き・統計）を送る
 */
export type SimRequest =
  | { type: 'init'; epoch: number; record: WorldlineRecord; fields: Record<string, { type: string; data: Uint8Array }>; life?: Record<string, { type: string; data: Uint8Array }>; /** 生命の保存領域の版（分からなければ無し。S12.18） */ lifeVersion?: number }
  | { type: 'lifeSelect'; s: number }
  | { type: 'lifePoint'; reqId: number; cell: number }
  | { type: 'lifeHistory'; reqId: number }
  | { type: 'lifeLambda'; h: number; value: number }
  | { type: 'lifeTree'; reqId: number }
  | { type: 'speed'; epoch: number; id: string | null }
  | { type: 'halt'; epoch: number }
  | { type: 'snapshot'; reqId: number }
  | { type: 'turbo'; on: boolean };

let sim: Simulation | null = null;
/** 生命エンジン（Phase 2-1）。環境を読むだけで、環境エンジンとは別の状態 */
let life: LifeEngine | null = null;
let lifeAcc = 0, lastLife = 0, lifeSelected = 4, lifeCost = 0;
/** 生命エンジンの失敗で環境の計算を止めない：エラーを伝え、生命エンジンだけ止める */
let lifeBroken = false;
/** この地球に生命エンジンがあった（復元・作成できた）。あったのに保存の時点で生命の状態を出せないときは、保存させない（S12.17） */
let lifeExpected = false;
function lifeTry<T>(f: () => T, fallback: T): T {
  if (lifeBroken) return fallback;
  try { return f(); } catch (e) {
    lifeBroken = true;
    const err = e as Error;
    console.error('生命エンジンのエラー', err);
    post({ type: 'error', where: 'life', message: `${err?.message ?? String(e)}\n${(err?.stack ?? '').split('\n').slice(0, 4).join('\n')}` });
    return fallback;
  }
}
function flushLife() {
  if (!(sim && life && lifeAcc > 0)) return;
  const s = sim, l = life, dt = lifeAcc; lifeAcc = 0;
  lifeTry(() => { l.step(dt, lifeInputs(s)); s.bioBurial = l.alive; s.applyLifeExchange(l.drainExchange(), dt / 31557600); }, undefined); // 生物圏が使った・出した物質を環境へ（共通API）
}
let speed: string | null = null;
let backlog = 0;
let last = 0;
let lastPost = 0;
let rateWindow: { real: number; sim: number }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let lastTerrain = 0;
/** 高速計算モード：1回の計算の時間を長くし、時刻の速さの制限をなくす（描画は止まっている） */
let turbo = false;
let pendingEvents: unknown[] = [];
let stateCount = 0;

/** いま計算している地球の世代（init ごとに画面が決める番号）。送るすべての知らせにつけ、画面は古い世代の知らせを捨てる（S12.16） */
let epoch = 0;
const post = (msg: object, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage({ ...msg, epoch }, transfer);

self.onmessage = (e: MessageEvent<SimRequest>) => {
  const m = e.data;
  if (m.type === 'init') {
    epoch = m.epoch;
    // 復元に失敗したら、前の地球の計算も止める（新しい地球を表示した画面に、前の地球の状態を送らない・保存させない。S12.16）。
    // 速さは画面が準備完了を確かめてから、この世代の番号つきで送り直す（それまで計算しない。S12.17）
    sim = null; life = null; lifeAcc = 0; speed = null; lifeExpected = false; lifeBroken = false;
    let r;
    try { r = restoreWorkerWorld(m.record, m.fields, m.life, m.lifeVersion); }
    catch (e) { const err = e as Error; post({ type: 'error', where: 'init', message: `${err?.message ?? String(e)}\n${(err?.stack ?? '').split('\n').slice(0, 4).join('\n')}` }); return; }
    sim = r.sim; life = r.life; lifeExpected = !!r.life;
    if (r.lifeError) { lifeBroken = true; post({ type: 'error', where: 'life', message: r.lifeError }); }
    backlog = 0; rateWindow = [];
    last = performance.now();
    sendState(0);
    sendTerrain();
    schedule();
  } else if (m.type === 'halt') {
    // 画面が準備の失敗（期限切れなど）を決めた：この地球の計算をやめ、以後の知らせは新しい世代の番号で送る（S12.17）
    epoch = m.epoch; sim = null; life = null; lifeAcc = 0; speed = null; lifeExpected = false;
  } else if (m.type === 'speed') {
    if (m.epoch !== epoch) return;                    // 前の地球への速さの指示：使わない（S12.17）
    speed = m.id; backlog = 0; rateWindow = [];
    last = performance.now();
    sendState(0);
  } else if (m.type === 'turbo') {
    turbo = m.on; backlog = 0; rateWindow = [];
  } else if (m.type === 'snapshot' && sim) {
    flushLife();
    const fields = encodeFields(sim.world), lifeFields = life ? lifeTry(() => life!.encode(), undefined) : undefined;
    // 生命エンジンがあったのに生命の状態を出せない（途中で止まった）：保存すると保存済みの生命が消えるので、画面に保存させない（S12.17）
    const lifeLost = lifeExpected && !lifeFields ? '生命エンジンが止まったため、生命の状態を保存できません' : undefined;
    post({ type: 'snapshot', reqId: m.reqId, fields, life: lifeFields, lifeLost, simTime: sim.world.simTime, rng: sim.world.rng, params: sim.world.params }, [...Object.values(fields), ...Object.values(lifeFields ?? {})].map(f => f.data.buffer));
  } else if (m.type === 'lifeSelect') {
    lifeSelected = m.s;
    // 表示を切り替えたらすぐ送る（次の大気の量の送信を待たない）
    const l = life, f = l ? lifeTry(() => l.displayField(lifeSelected), null) : null;
    if (f) post({ type: 'lifeField', field: f }, [f.buffer]);
  }
  else if (m.type === 'lifePoint') { post({ type: 'lifePoint', reqId: m.reqId, info: lifeTry(() => life?.pointInfo(m.cell) ?? null, null) }); }
  else if (m.type === 'lifeTree') { post({ type: 'lifeTree', reqId: m.reqId, tree: lifeTry(() => life?.bio.tree() ?? [], []) }); }
  else if (m.type === 'lifeHistory') { post({ type: 'lifeHistory', reqId: m.reqId, rows: lifeTry(() => life?.historyRows() ?? [], [] as number[][]), bio: lifeTry(() => life?.bio.historyRows() ?? [], [] as number[][]) }); }
  else if (m.type === 'lifeLambda') { life?.setLambda(m.h, m.value); }
};

function schedule() { if (timer === null) timer = setTimeout(tick, 16); }

function tick() {
  timer = null;
  if (!sim) return;
  const now = performance.now();
  const real = (now - last) / 1000;
  last = now;
  let simulated = 0;
  const tier = SPEEDS.find(s => s.id === speed);
  if (tier) {
    backlog = turbo ? tier.dt * 1000 : Math.min(backlog + real * tier.rate, Math.max(tier.dt, 2 * tier.rate));
    simulated = sim.advance(backlog, tier.dt, turbo ? 250 : 12, tier.geo);
    if (tier.geo) pendingEvents.push(...sim.plates.events);
    pendingEvents.push(...sim.disasters.drainEvents());
    backlog = turbo ? 0 : backlog - simulated;
    // 生命エンジン：たまった時間をまとめて進める（約0.5秒ごと。式はどの刻みでも同じ）
    lifeAcc += simulated;
    // 生命の計算に使う時間を全体の約2割までにする（重いときは間隔を広げる。式は刻みの長さによらない）
    if (now - lastLife > Math.max(500, 4 * lifeCost)) { const t0 = performance.now(); flushLife(); lifeCost = performance.now() - t0; lastLife = performance.now(); }
  }
  rateWindow.push({ real, sim: simulated });
  if (rateWindow.length > 60) rateWindow.shift();
  if (sim.terrainChanged && now - lastTerrain > (turbo ? 5000 : 700)) { sendTerrain(); lastTerrain = now; }
  if (now - lastPost > (turbo ? 1000 : 125)) {
    const r = rateWindow.reduce((a, b) => ({ real: a.real + b.real, sim: a.sim + b.sim }), { real: 0, sim: 0 });
    sendState(r.real > 0 ? r.sim / r.real : 0);
    lastPost = now;
  }
  schedule();
}

/** 地形が変わったときだけ送る：描画の作り直しと、地点情報のための地表の量 */
function sendTerrain() {
  if (!sim) return;
  sim.terrainChanged = false;
  const w = sim.world;
  const pack = <T extends Float32Array | Int16Array | Uint8Array>(a: T) => a.slice() as T;
  const msg = {
    type: 'terrain', seaLevel: w.seaLevel, stats: w.stats,
    surfaceHeight: pack(w.surfaceHeight), continentality: pack(w.continentality), crustThickness: pack(w.crustThickness), crustDensity: pack(w.crustDensity),
    slope: pack(w.slope), waterDepth: pack(w.waterDepth), plateId: pack(w.plateId), crustAge: pack(w.crustAge), rockType: pack(w.rockType),
    volcanism: pack(w.volcanism), seismicity: pack(w.seismicity), rockOxides: pack(w.rockOxides), surfaceState: pack(w.surfaceState),
    events: pendingEvents.splice(0),
    // Phase 2-8：地殻・プレートの量（描画・UI用、src/query/tectonics-query.ts）
    tectonics: tectonicsFields(w, sim.plates), tectonicsGlobal: tectonicsGlobal(w, sim.plates)
  };
  const t = msg.tectonics;
  post(msg, [msg.surfaceHeight, msg.continentality, msg.crustThickness, msg.crustDensity, msg.slope, msg.waterDepth, msg.plateId, msg.crustAge, msg.rockType, msg.volcanism, msg.seismicity, msg.rockOxides, msg.surfaceState, t.velocity, t.boundary, t.convergentRole, t.recycleRate, t.arcRate, t.thickenRate, t.buoyant].map(a => a.buffer));
}

function timelinePoint(s: Simulation) {
  const w = s.world, ch = s.chemistry.stats(), ms = s.minerals.stats();
  return samplePoint(w, { co2Ppm: ch.co2Ppm, o2: (ch.composition as Record<string, number>).O2 ?? 0, precip: s.atmosphere.stats().precipitation, heatFlowW: s.thermal.geo * 4 * Math.PI * w.params.planetRadius ** 2, deposits: ms.deposits, cuKg: ms.oreTotals.Cu ?? 0 });
}

function sendState(actualRate: number) {
  if (!sim) return;
  const w = sim.world, n = w.grid.cellCount;
  const temp = new Float32Array(n), ice = new Float32Array(n), insol = sim.insolation.slice();
  for (let c = 0; c < n; c++) { temp[c] = w.surfaceTemperature[c]; ice[c] = w.seaIce[c]; }
  const c = sim.celestial;
  // 大気の量は約2回/秒（毎回送ると iPhone で転送が重いため）
  const sendAtm = stateCount++ % 4 === 0;
  const atm = sendAtm ? { precipMean: w.precipMean.slice(), cloud: w.cloud.slice(), pressure: w.pressure.slice(), wind: w.wind.slice(), vapor: w.vapor.slice(), soilWater: w.soilWater.slice(),
    snow: w.snow.slice(), glacier: w.glacier.slice(), lake: w.lake.slice(), groundwater: w.groundwater.slice(), discharge: w.discharge.slice(),
    current: w.current.slice(), salinity: w.salinity.slice(), sediment: w.sediment.slice(), erosion: sim.erosion.rate.slice(), disaster: w.disasterField.slice(), deposits: sim.minerals.depositList(), life: (life && lifeTry(() => life!.displayField(lifeSelected), null)) || new Float32Array(n * 4) } : undefined;
  post({
    type: 'state', t: sim.t, simTime: w.simTime, speed, actualRate,
    temp, ice, insol,
    sunDir: c.sunDir, moonDir: c.moonDir, moonPhase: c.moonPhase, solarLongitude: c.solarLongitude, declination: c.declination, flux: c.flux,
    stats: sim.thermal.stats(), audit: sim.thermal.audit, sweeps: sim.thermal.lastSweeps,
    geo: { budget: sim.plates.budget, last: sim.plates.last, plates: sim.plates.count, heatFlow: sim.thermal.geo * 4 * Math.PI * w.params.planetRadius ** 2,
      kin: { axis: Array.from(sim.plates.axis), speed: Array.from(sim.plates.speed), factor: interiorAt(w.params, w.derived, w.simTime).tectonicSpeed } },
    atm, atmStats: { ...sim.atmosphere.stats(), budget: sim.atmosphere.budget }, hydroStats: sim.hydrology.stats(), oceanStats: sim.ocean.stats(), chemStats: sim.chemistry.stats(), erosionStats: sim.erosion.stats(), disasterStats: sim.disasters.stats(), mineralStats: sim.minerals.stats(), tlPoint: sendAtm ? timelinePoint(sim) : undefined, mocPsi: sim.mocPsi, lifeStats: sendAtm && life ? lifeTry(() => life!.stats(), undefined) : undefined, oxygen: sendAtm ? (() => { try { return oxygenBudget(sim!, life); } catch { return undefined; } })() : undefined, events: sim.terrainChanged ? [] : pendingEvents.splice(0), waterOffset: w.waterOffset[0]
  }, [temp.buffer, ice.buffer, insol.buffer, ...(atm ? Object.values(atm).map(a => a.buffer) : [])]);
}
