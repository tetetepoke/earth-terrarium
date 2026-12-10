/**
 * 長期計算の検証（Node.js）。npx vite-node scripts/long-run.mts -- <プリセット> <目標の年> <格子 N> <出力 JSON>
 * 地質の速さ（25万年の刻み）で目標の年まで進め、途中の節目（100万年・1000万年・1億年・10億年・46億年）で次を記録する：
 *   水の総量・元素の総量・エネルギー収支・地殻の体積の収支・乾燥大気の量・気温（平均・最低・最高）・数値の発散・
 *   メモリ・保存の大きさ（gzip）・計算速度・保存→復元の再現性（復元して2刻み進め、続けた場合とハッシュが一致するか）
 * 数値に異常が出たら、その時点で止めて記録する。
 */
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord, physicsHash, restore } from '../src/sim/history';
import { luminosityFactor } from '../src/sim/celestial';
import { healthCheck } from '../pc/earth-pc-dropbox';

const [presetId = 'early-ocean', targetArg = '1e8', nArg = '32', out = '/tmp/long-run.json'] = process.argv.slice(2).filter(a => a !== '--');
const target = Number(targetArg), N = Number(nArg);
const preset = presetById(presetId)!;
const w = generateWorld(`long-${presetId}`, { ...preset.params, gridResolution: N });
const sim = new Simulation(w);
const geo = SPEEDS.find(s => s.id === 'myr')!;

const water = () => {
  let s = 0;
  for (let c = 0; c < w.grid.cellCount; c++) s += (w.vapor[c] + w.soilWater[c] + w.snow[c] + w.glacier[c] + w.groundwater[c] + w.lake[c]) * w.area[c];
  return s + w.stats.oceanVolume * 1025;
};
const tempStats = () => {
  let s = 0, a = 0, mn = Infinity, mx = -Infinity, nan = 0;
  for (let c = 0; c < w.grid.cellCount; c++) { const t = w.surfaceTemperature[c]; if (!Number.isFinite(t)) { nan++; continue; } s += t * w.area[c]; a += w.area[c]; mn = Math.min(mn, t); mx = Math.max(mx, t); }
  return { mean: s / a, min: mn, max: mx, nan };
};
const water0 = water(), vol0 = w.plates!.totalVolume(), dry0 = w.params.dryAtmosphereMass;
const b0 = { ...w.plates!.budget };
const milestones = [1e6, 1e7, 1e8, 1e9, 4.6e9].filter(m => m <= target * 1.0001);
if (!milestones.includes(target)) milestones.push(target);
const rows: Record<string, unknown>[] = [];
const t0 = performance.now();
let steps = 0, stepMs = 0, worstAudit = 0, stopped: string | null = null;
for (const m of milestones) {
  while (w.simTime < m) {
    const a = performance.now();
    sim.stepGeo(geo.dt);
    stepMs += performance.now() - a; steps++;
    worstAudit = Math.max(worstAudit, sim.thermal.audit?.relativeError ?? 0);
    if (steps % 20 === 0) { const bad = healthCheck(sim); if (bad) { stopped = `${w.simTime.toFixed(0)} 年：${bad}`; break; } }
  }
  const fields = encodeFields(w);
  const raw = Object.values(fields).reduce((s, f) => s + f.data.byteLength, 0);
  const gz = Object.values(fields).reduce((s, f) => s + gzipSync(f.data).byteLength, 0);
  // 保存→復元の再現性：復元した地球と、そのまま続けた地球を2刻みずつ進めて比べる
  const rec = newRecord(w); rec.simTime = w.simTime; rec.rng = w.rng;
  const { world: b } = restore(JSON.parse(JSON.stringify(rec)), fields);
  const sb = new Simulation(b);
  for (let i = 0; i < 2; i++) { sim.stepGeo(geo.dt); sb.stepGeo(geo.dt); steps++; }
  const reproducible = physicsHash(b) === physicsHash(w); // 続きはそのまま w で進める（2刻みも計算の一部）
  const T = tempStats(), ch = sim.chemistry.stats(), ms = sim.minerals.stats(), hy = sim.hydrology.stats();
  const row = {
    years: m, simTime: w.simTime, steps, msPerStep: stepMs / Math.max(1, steps), elapsedMin: (performance.now() - t0) / 60000,
    meanC: T.mean - 273.15, minC: T.min - 273.15, maxC: T.max - 273.15, nanCells: T.nan,
    waterError: Math.abs(water() - water0) / water0, elementError: ms.error, energyAuditWorst: worstAudit,
    crustVolumeChange: (w.plates!.totalVolume() - vol0) / vol0,
    crustBudgetClosure: (() => { const b = w.plates!.budget; const expected = (b.created - b0.created) - (b.subducted - b0.subducted) + (b.arc - b0.arc) + (b.hotspot - b0.hotspot); return (w.plates!.totalVolume() - vol0 - expected) / vol0; })(), dryAtmosphereChange: (w.params.dryAtmosphereMass - dry0) / dry0,
    co2ppm: ch.co2Ppm, pressureBar: ch.surfacePressure / 1e5, oceanFraction: w.stats.oceanFraction, landIce1e18: hy.ice / 1e18,
    luminosity: luminosityFactor(w.params, w.simTime), deposits: ms.deposits, cuMt: (ms.oreTotals.Cu ?? 0) / 1e9,
    rssMB: process.memoryUsage().rss / 1048576, saveRawKB: raw / 1024, saveGzipKB: gz / 1024, reproducible, stopped
  };
  rows.push(row);
  console.log(JSON.stringify(row));
  fs.writeFileSync(out, JSON.stringify({ preset: presetId, N, target, rows }, null, 1));
  if (stopped) break;
}
