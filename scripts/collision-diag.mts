/**
 * 大陸衝突の診断（Phase 2-11）：衝突として処理された下のプレートの地殻の面積・体積を、境界の種類ごと・同じ地表のセルでの繰り返しごとに数え、
 * 近づく境界の相対速度 × 境界の長さ × 刻み から見積もる「実際に近づいた面積」と比べる。
 * npx vite-node scripts/collision-diag.mts -- <preset> <seed> <years> <dtYears> [ckpt.json]
 */
import fs from 'node:fs';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { restore } from '../src/sim/history';
import { boundaryType, buoyantThickness, H_BUOY } from '../src/sim/tectonics';
const a = process.argv.slice(2).filter(x => x !== '--');
const [preset = 'prebiotic', seed = 's2', yrs = '1e8', dtA = '1e6'] = a;
const dec = (f: Record<string, { type: string; data: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, data: new Uint8Array(Buffer.from(v.data, 'base64')) }]));
const w = a[4] ? (() => { const j = JSON.parse(fs.readFileSync(a[4], 'utf8')); return restore(j.record, dec(j.fields)).world; })() : generateWorld(seed, { ...presetById(preset)!.params, gridResolution: 16 });
const sim = new Simulation(w);
const pl = sim.plates as any;
const dt = Number(dtA) * 31557600;
const byType = [0, 0, 0, 0], areaByType = [0, 0, 0, 0];
let hits = new Map<number, number>(), repeat = 0, events = 0, physArea = 0, eventArea = 0, eventVol = 0, cc = 0;
const orig = pl.conflict.bind(pl);
pl.conflict = (i: number, L: number, ti: number, topL: number, c: number, sc: number[]) => {
  const coll = buoyantThickness(pl.thick[i], pl.cont[i]) >= H_BUOY;
  if (coll) {
    const t = boundaryType(pl, c); byType[t] += pl.thick[i] * w.area[L]; areaByType[t] += w.area[L];
    events++; eventArea += w.area[L]; eventVol += pl.thick[i] * w.area[L];
    hits.set(c, (hits.get(c) ?? 0) + 1); if (hits.get(c)! > 1) repeat++;
  }
  return orig(i, L, ti, topL, c, sc);
};
const g = w.grid;
const t0 = w.simTime;
let next = t0;
while (w.simTime < t0 + Number(yrs) - 1) {
  // 近づく大陸どうしの境界（両側が大陸らしさ 0.5 以上）の、近づく速さ × 辺の長さ × 刻み
  for (let c = 0; c < g.cellCount; c++) {
    const p = w.plateId[c]; if (p < 0 || w.continentality[c] < 0.5) continue;
    const d = g.center.subarray(c * 3, c * 3 + 3);
    for (let q = 0; q < 4; q++) {
      const j = g.neighbors[c * 4 + q], pj = w.plateId[j];
      if (pj < 0 || pj === p || w.continentality[j] < 0.5 || j < c) continue;
      const va = pl.velocity(p, d, 1), vb = pl.velocity(pj, d, 1);
      const dj = g.center.subarray(j * 3, j * 3 + 3);
      const nx = dj[0] - d[0], ny = dj[1] - d[1], nz = dj[2] - d[2], nl = Math.hypot(nx, ny, nz);
      const closing = ((va[0] - vb[0]) * nx + (va[1] - vb[1]) * ny + (va[2] - vb[2]) * nz) / nl; // m/s（velocity の単位に依存）
      if (closing > 0) { physArea += closing * pl.lastFactor * dt * Math.sqrt((w.area[c] + w.area[j]) / 2); cc++; }
    }
  }
  hits = new Map();
  sim.stepGeo(dt);
  if (w.simTime >= next) {
    next += 2e7;
    const y = w.simTime - t0 || 1;
    console.log(`${(w.simTime / 1e6).toFixed(0)}Myr collision events ${events} area ${(eventArea / 1e12).toFixed(1)}e6km2 vol ${(eventVol / y / 1e9).toFixed(2)} km3/yr | by boundary type (0 内部 1 離 2 近 3 横) vol km3/yr ${byType.map(v => (v / y / 1e9).toFixed(2)).join(' ')} | 同じセルで同じ刻みに2回以上 ${repeat} | 大陸どうしの近づく境界の面積 ${(physArea / 1e12).toFixed(1)}e6km2 (${cc} 辺・刻み) | loss ${((pl.budget.collisionLoss) / y / 1e9).toFixed(2)} delam ${((pl.budget.delaminatedContinental ?? 0) / y / 1e9).toFixed(2)}`);
  }
}
