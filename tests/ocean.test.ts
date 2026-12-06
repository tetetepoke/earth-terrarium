import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { DAY } from '../src/sim/constants';

const modern = { ...presetById('modern')!.params, gridResolution: 32 };

function run(years = 4) {
  const w = generateWorld('ocean', modern);
  const sim = new Simulation(w);
  while (w.simTime < years) sim.step(10 * DAY);
  sim.ocean.solve(400, 1e-7);
  return { w, sim, oc: sim.ocean as unknown as Record<string, unknown> & Simulation['ocean'] };
}
const lat = (w: ReturnType<typeof generateWorld>, c: number) => Math.asin(w.grid.center[c * 3 + 1]) * 180 / Math.PI;

describe('海洋・海流エンジン', () => {
  const r = run();
  const { w } = r;
  const F = (r.oc as unknown as { edgeFlux: Float64Array }).edgeFlux;
  it('辺の輸送は非発散（各セルの出入りの合計が 0）で、陸へは流れない', () => {
    let maxF = 0;
    for (const f of F) maxF = Math.max(maxF, Math.abs(f));
    expect(maxF).toBeGreaterThan(1e5);
    for (let c = 0; c < w.grid.cellCount; c++) {
      let s = 0;
      for (let q = 0; q < 4; q++) {
        s += F[c * 4 + q];
        const j = w.grid.neighbors[c * 4 + q];
        if (w.waterDepth[c] <= 0 || w.waterDepth[j] <= 0) expect(F[c * 4 + q]).toBe(0);
      }
      expect(Math.abs(s)).toBeLessThan(1e-6 * maxF);
    }
  });
  it('亜熱帯の環流：北半球は時計回り（ψ > 0）、南半球は反時計回り（ψ < 0）', () => {
    let n = 0, s = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (w.waterDepth[c] <= 0) continue;
      const la = lat(w, c);
      if (la > 15 && la < 40) n += w.streamfunction[c] * w.area[c];
      if (la < -15 && la > -40) s += w.streamfunction[c] * w.area[c];
    }
    expect(n).toBeGreaterThan(0); expect(s).toBeLessThan(0);
  });
  it('西岸強化：西に陸がある海のセルは、海の内部より流れが速い（メキシコ湾流・黒潮のような流れ）', () => {
    let wb = 0, wn = 0, ib = 0, inn = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (w.waterDepth[c] <= 0) continue;
      const la = Math.abs(lat(w, c));
      if (la < 15 || la > 45) continue;
      const x = w.grid.center[c * 3], z = w.grid.center[c * 3 + 2], rr = Math.hypot(x, z);
      let west = -1, best = 0;
      for (let q = 0; q < 4; q++) {
        const j = w.grid.neighbors[c * 4 + q];
        const dx = w.grid.center[j * 3] - x, dz = w.grid.center[j * 3 + 2] - z;
        const e = (dx * z - dz * x) / rr;
        if (e < best) { best = e; west = j; }
      }
      const coastW = west >= 0 && w.waterDepth[west] <= 0;
      let coastAny = false;
      for (let q = 0; q < 4; q++) if (w.waterDepth[w.grid.neighbors[c * 4 + q]] <= 0) coastAny = true;
      const u = Math.hypot(w.current[c * 3], w.current[c * 3 + 1], w.current[c * 3 + 2]);
      if (coastW) { wb += u; wn++; } else if (!coastAny) { ib += u; inn++; }
    }
    expect(wn).toBeGreaterThan(0);
    expect(wb / wn).toBeGreaterThan(1.3 * ib / inn);
  });
  it('熱の移流は全球の熱を保存し、新しい最高・最低を作らない（単調）', () => {
    const cap = r.sim.thermal.cap, T = w.surfaceTemperature;
    let H0 = 0, hi0 = -Infinity, lo0 = Infinity;
    for (let c = 0; c < w.grid.cellCount; c++) { H0 += cap[c] * T[c] * w.area[c]; if (w.waterDepth[c] > 0) { hi0 = Math.max(hi0, T[c]); lo0 = Math.min(lo0, T[c]); } }
    w.oceanState[0] = w.oceanState[1]; // 解き直さない
    r.sim.ocean.step(10 * DAY, r.sim.atmosphere, cap, true);
    let H1 = 0, hi1 = -Infinity, lo1 = Infinity;
    for (let c = 0; c < w.grid.cellCount; c++) { H1 += cap[c] * T[c] * w.area[c]; if (w.waterDepth[c] > 0) { hi1 = Math.max(hi1, T[c]); lo1 = Math.min(lo1, T[c]); } }
    expect(Math.abs(H1 - H0) / H0).toBeLessThan(1e-12);
    expect(hi1).toBeLessThanOrEqual(hi0 + 1e-9); expect(lo1).toBeGreaterThanOrEqual(lo0 - 1e-9);
  });
  it('塩分：塩の総量が保存され、海の大部分（面積の90%）は 30〜39 psu', () => {
    let s = 0, A = 0;
    const vals: [number, number][] = [];
    for (let c = 0; c < w.grid.cellCount; c++) if (w.waterDepth[c] > 0) { s += w.salinity[c] * w.area[c]; A += w.area[c]; vals.push([w.salinity[c], w.area[c]]); }
    expect(s / A).toBeCloseTo(35, 3);
    vals.sort((a, b) => a[0] - b[0]);
    let acc = 0, p5 = 0, p95 = 0;
    for (const [v, a] of vals) { acc += a; if (!p5 && acc > 0.05 * A) p5 = v; if (!p95 && acc > 0.95 * A) p95 = v; }
    expect(p5).toBeGreaterThan(30); expect(p95).toBeLessThan(39);
  });
  it('亜熱帯（20〜35°）は赤道（±5°）より塩分が高い（蒸発が雨より多い）', () => {
    const band = (lo: number, hi: number) => { let s = 0, a = 0; for (let c = 0; c < w.grid.cellCount; c++) { const l = Math.abs(lat(w, c)); if (w.waterDepth[c] > 0 && l >= lo && l < hi) { s += w.salinity[c] * w.area[c]; a += w.area[c]; } } return s / a; };
    expect(band(20, 35)).toBeGreaterThan(band(0, 5));
  });
  it('マグマオーシャンでは海流を計算しない', () => {
    const m = generateWorld('m', { ...presetById('molten')!.params, gridResolution: 16 });
    const s = new Simulation(m);
    s.step(10 * DAY);
    expect(s.ocean.active).toBe(false);
  });
});
