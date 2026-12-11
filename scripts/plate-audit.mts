/**
 * 検証用（Phase 2-11 / S11.3）：プレート運動の量を、格子の解像度ごとに地球の推定値と比べる（地質エンジンだけ）。
 * - 海嶺で実際につくった海洋地殻の面積の速さ（budget.created ÷ 厚さ）と、プレートの回転から計算した「離れる境界の長さ×離れる速さ」（運動学的な期待値）を比べる
 * - 境界の総延長（離れる・近づく）、平均のプレートの速さ
 * npx vite-node scripts/plate-audit.mts -- <preset> <seed> <N> <開始の刻み> <測る刻み>
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { interiorAt } from '../src/sim/interior';
import { boundaryNormal } from '../src/sim/tectonics';

const [preset = 'prebiotic', seed = 's1', Ns = '16', warm = '150', meas = '50', dtS = '1e6'] = process.argv.slice(2).filter(a => a !== '--');
const N = Number(Ns), YR = 31557600, dt = Number(dtS);
const w = generateWorld(seed, { ...presetById(preset)!.params, gridResolution: N });
const sim = new Simulation(w);
const pl = sim.plates as unknown as { axis: Float64Array; speed: Float64Array; count: number; budget: { created: number; subducted: number; arc: number }; last: { ridgeArea: number; subductedArea: number } };
const g = w.grid as unknown as { center: Float64Array; neighbors: Int32Array }, n = w.grid.cellCount, R = w.params.planetRadius;
for (let k = 0; k < Number(warm); k++) sim.stepGeo(dt * YR);

function kin() {
  const f = interiorAt(w.params, w.derived, w.simTime).tectonicSpeed;
  let div = 0, conv = 0, Ldiv = 0, Lconv = 0, Lall = 0, vsum = 0, asum = 0;
  let smDiv = 0, smConv = 0;
  const pairPos = new Map<number, number>(), pairNeg = new Map<number, number>(), pairNet = new Map<number, number>();
  const vel = (p: number, x: number, y: number, z: number) => { const s = pl.speed[p] / R * f, ax = pl.axis[p * 3] * s, ay = pl.axis[p * 3 + 1] * s, az = pl.axis[p * 3 + 2] * s; return [ay * z - az * y, az * x - ax * z, ax * y - ay * x]; };
  for (let c = 0; c < n; c++) {
    const pc = w.plateId[c]; if (pc < 0 || !(pl.speed[pc] >= 0)) continue; const cx = g.center[c * 3] * R, cy = g.center[c * 3 + 1] * R, cz = g.center[c * 3 + 2] * R;
    const v0 = vel(pc, cx, cy, cz); vsum += Math.hypot(v0[0], v0[1], v0[2]) * w.area[c]; asum += w.area[c];
    for (let q = 0; q < 4; q++) {
      const d = g.neighbors[c * 4 + q]; if (d <= c) continue; const pd = w.plateId[d]; if (pd === pc || pd < 0 || !(pl.speed[pd] >= 0)) continue;
      const dx = g.center[d * 3] * R, dy = g.center[d * 3 + 1] * R, dz = g.center[d * 3 + 2] * R;
      let mx = cx + dx, my = cy + dy, mz = cz + dz; const ml = Math.hypot(mx, my, mz) / R; mx /= ml; my /= ml; mz /= ml;
      let nx = dx - cx, ny = dy - cy, nz = dz - cz; const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
      const a = vel(pc, mx, my, mz), b = vel(pd, mx, my, mz);
      const rel = (b[0] - a[0]) * nx + (b[1] - a[1]) * ny + (b[2] - a[2]) * nz;
      const L = Math.sqrt(0.5 * (w.area[c] + w.area[d]));
      const key = Math.min(pc, pd) * 1000 + Math.max(pc, pd), sg = pc < pd ? 1 : -1; // 向きをそろえる（小さい番号のプレートから見て離れる＝+）
      pairNet.set(key, (pairNet.get(key) ?? 0) + rel * L);
      if (rel > 0) pairPos.set(key, (pairPos.get(key) ?? 0) + rel * L); else pairNeg.set(key, (pairNeg.get(key) ?? 0) - rel * L);
      void sg;
      // 境界の向きをまわりの配置から決めた（boundaryNormal）離れる速さ × 境界の長さ（階段の辺の長さをその向きへ射影）
      const ns = boundaryNormal(sim.plates, c, pc, pd);
      if (ns) { const rs = (b[0] - a[0]) * ns[0] + (b[1] - a[1]) * ns[1] + (b[2] - a[2]) * ns[2], proj = Math.abs(nx * ns[0] + ny * ns[1] + nz * ns[2]); if (rs > 0) smDiv += rs * L * proj; else smConv -= rs * L * proj; }
      Lall += L; if (rel > 0) { div += rel * L; Ldiv += L; } else { conv += -rel * L; Lconv += L; }
    }
  }
  // プレートの組ごとに、離れる量の正味（境界に沿った和）と、格子の階段で生じた見かけの離れる・近づく量（＝ 総量 − 正味）
  let netDiv = 0, netConv = 0; for (const [k, v] of pairNet) { if (v > 0) netDiv += v; else netConv -= v; void k; }
  return { div, conv, Ldiv, Lconv, Lall, vmean: vsum / asum, f, netDiv, netConv, smDiv, smConv };
}

const b0 = { ...pl.budget }, t0 = w.simTime;
let K = { div: 0, conv: 0, Ldiv: 0, Lconv: 0, Lall: 0, vmean: 0, f: 0, netDiv: 0, netConv: 0, smDiv: 0, smConv: 0 }, ridgeA = 0, subA = 0;
const M = Number(meas);
for (let k = 0; k < M; k++) {
  const q = kin(); for (const key of Object.keys(K) as (keyof typeof K)[]) K[key] += q[key] / M;
  sim.stepGeo(dt * YR); ridgeA += pl.last.ridgeArea; subA += pl.last.subductedArea;
}
const yrs = w.simTime - t0, h = w.params.oceanicCrustThickness;
const km2 = (x: number) => (x / 1e6).toFixed(2);
console.log(`N=${N} 刻み ${dt.toExponential(0)} 年 cells ${n} 平均のセルの幅 ${(Math.sqrt(4 * Math.PI * R * R / n) / 1e3).toFixed(0)} km プレート ${pl.count} 地質の速さ ${K.f.toFixed(2)} 時刻 ${(t0 / 1e9).toFixed(2)}→${(w.simTime / 1e9).toFixed(2)} Gyr`);
console.log(`  平均のプレートの速さ ${(K.vmean * 100).toFixed(2)} cm/年（地球 約 4〜5）`);
console.log(`  境界の総延長 ${(K.Lall / 1e3).toFixed(0)} km（離れる ${(K.Ldiv / 1e3).toFixed(0)}・近づく ${(K.Lconv / 1e3).toFixed(0)}）。地球：海嶺 約 6.5万 km・沈み込み帯 約 5.5万 km（ずれる境界を含め、境界の総延長 約 18万 km）`);
console.log(`  運動学的な期待値：離れる ${km2(K.div)} km²/年・近づく ${km2(K.conv)} km²/年（地球の海洋底の生成 約 3.0〜3.4 km²/年）`);
console.log(`  実際：海嶺でつくった海洋地殻 ${km2((pl.budget.created - b0.created) / h / yrs)} km²/年（${((pl.budget.created - b0.created) / yrs / 1e9).toFixed(1)} km³/年）、沈み込んだ地殻 ${((pl.budget.subducted - b0.subducted) / yrs / 1e9).toFixed(1)} km³/年、海嶺のセルの面積 ${km2(ridgeA / yrs)} km²/年・沈み込みの面積 ${km2(subA / yrs)} km²/年`);
console.log(`  プレートの組ごとの正味：離れる ${km2(K.netDiv)}・近づく ${km2(K.netConv)} km²/年 → 格子の階段による見かけの離れる量 ${km2(K.div - K.netDiv)} km²/年（${((1 - K.netDiv / K.div) * 100).toFixed(0)}%）`);
console.log(`  境界の向きをまわりの配置から決めたときの離れる量 ${km2(K.smDiv)}・近づく ${km2(K.smConv)} km²/年 → 実際 ÷ これ ${((pl.budget.created - b0.created) / h / yrs / K.smDiv).toFixed(2)}`);
console.log(`  実際 ÷ 期待値：${((pl.budget.created - b0.created) / h / yrs / K.div).toFixed(2)}`);
