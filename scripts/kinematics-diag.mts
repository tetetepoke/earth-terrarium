/**
 * プレートの運動学から求めた海嶺の拡大・沈み込みの面積の速さと、計算で起きた海嶺・沈み込みの面積を比べる（離散化の確認、Phase 2-8）。
 * npx vite-node scripts/kinematics-diag.mts -- <preset> <seed> <年> <N>
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
const [preset = 'modern', seed = 's2', yearsArg = '1e8', nArg = '16'] = process.argv.slice(2).filter(a => a !== '--');
const w = generateWorld(seed, { ...presetById(preset)!.params, gridResolution: Number(nArg) }), pl = w.plates!, g = w.grid, n = g.cellCount;
const kin = () => {
  let div = 0, conv = 0;
  for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
    const j = g.neighbors[c * 4 + q]; if (j < c) continue;
    const p = w.plateId[c], pj = w.plateId[j]; if (p < 0 || pj < 0 || p === pj) continue;
    const d = g.center.subarray(c * 3, c * 3 + 3), dj = g.center.subarray(j * 3, j * 3 + 3);
    const a = pl.velocity(p, d, pl.lastFactor), b = pl.velocity(pj, dj, pl.lastFactor);
    const nx = dj[0] - d[0], ny = dj[1] - d[1], nz = dj[2] - d[2], nl = Math.hypot(nx, ny, nz);
    const closing = ((a[0] - b[0]) * nx + (a[1] - b[1]) * ny + (a[2] - b[2]) * nz) / nl; // >0 近づく
    const L = 0.5 * (Math.sqrt(w.area[c]) + Math.sqrt(w.area[j]));
    if (closing > 0) conv += closing * L; else div += -closing * L;
  }
  return { div, conv };
};
let ridge = 0, sub = 0, kd = 0, kc = 0, k = 0, r0 = 0, s0 = 0, kd0 = 0, kc0 = 0;
const T = Number(yearsArg);
for (let t = 0; t < T; t += 1e6) {
  pl.step(1e6); ridge += pl.last.ridgeArea; sub += pl.last.subductedArea;
  const q = kin(); kd += q.div * 1e6; kc += q.conv * 1e6; k++;
  if (k % Number(process.env.EV ?? 20) === 0) { const span = Number(process.env.EV ?? 20) * 1e6; console.log(`${(t / 1e6 + 1).toFixed(0)}Myr  この区間：海嶺（計算）${((ridge - r0) / span / 1e6).toFixed(2)} km²/年  拡大（運動学）${((kd - kd0) / span / 1e6).toFixed(2)}  沈み込み（計算）${((sub - s0) / span / 1e6).toFixed(2)}  収束（運動学）${((kc - kc0) / span / 1e6).toFixed(2)}  plates ${pl.plateAreas().filter(a => a > 0).length}`); r0 = ridge; s0 = sub; kd0 = kd; kc0 = kc; }
}
