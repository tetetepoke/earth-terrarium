/// <reference lib="webworker" />
import { restore, encodeFields, type WorldlineRecord } from '../sim/history';
import { Simulation, SPEEDS } from '../sim/simulation';

/**
 * シミュレーションWorker：時間発展をメインスレッドから切り離して進める。
 * - 実時間 × 倍率 ぶんの時間を、速さの段階ごとに固定した刻みで進める
 * - 1回の処理は約12 ms までに抑え、追いつかないときは遅れる（刻みは広げない）。遅れは最大2秒ぶんで打ち切る
 * - 約8回/秒、表示用の状態（地表温度・海氷・日射量・太陽と月の向き・統計）を送る
 */
export type SimRequest =
  | { type: 'init'; record: WorldlineRecord; fields: Record<string, { type: string; data: Uint8Array }> }
  | { type: 'speed'; id: string | null }
  | { type: 'snapshot'; reqId: number };

let sim: Simulation | null = null;
let speed: string | null = null;
let backlog = 0;
let last = 0;
let lastPost = 0;
let rateWindow: { real: number; sim: number }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = (e: MessageEvent<SimRequest>) => {
  const m = e.data;
  if (m.type === 'init') {
    const { world } = restore(m.record, m.fields);
    sim = new Simulation(world);
    backlog = 0; rateWindow = [];
    last = performance.now();
    sendState(0);
    schedule();
  } else if (m.type === 'speed') {
    speed = m.id; backlog = 0; rateWindow = [];
    last = performance.now();
    sendState(0);
  } else if (m.type === 'snapshot' && sim) {
    const fields = encodeFields(sim.world);
    post({ type: 'snapshot', reqId: m.reqId, fields, simTime: sim.world.simTime, rng: sim.world.rng }, Object.values(fields).map(f => f.data.buffer));
  }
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
    backlog = Math.min(backlog + real * tier.rate, Math.max(tier.dt, 2 * tier.rate));
    simulated = sim.advance(backlog, tier.dt, 12);
    backlog -= simulated;
  }
  rateWindow.push({ real, sim: simulated });
  if (rateWindow.length > 60) rateWindow.shift();
  if (now - lastPost > 125) {
    const r = rateWindow.reduce((a, b) => ({ real: a.real + b.real, sim: a.sim + b.sim }), { real: 0, sim: 0 });
    sendState(r.real > 0 ? r.sim / r.real : 0);
    lastPost = now;
  }
  schedule();
}

function sendState(actualRate: number) {
  if (!sim) return;
  const w = sim.world, n = w.grid.cellCount;
  const temp = new Float32Array(n), ice = new Float32Array(n), insol = sim.insolation.slice();
  for (let c = 0; c < n; c++) { temp[c] = w.surfaceTemperature[c]; ice[c] = w.seaIce[c]; }
  const c = sim.celestial;
  post({
    type: 'state', t: sim.t, simTime: w.simTime, speed, actualRate,
    temp, ice, insol,
    sunDir: c.sunDir, moonDir: c.moonDir, moonPhase: c.moonPhase, solarLongitude: c.solarLongitude, declination: c.declination, flux: c.flux,
    stats: sim.thermal.stats(), audit: sim.thermal.audit, sweeps: sim.thermal.lastSweeps
  }, [temp.buffer, ice.buffer, insol.buffer]);
}
