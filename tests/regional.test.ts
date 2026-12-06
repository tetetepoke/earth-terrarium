import { describe, expect, it } from 'vitest';
import { generateWorld, elevationOf } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { physicsHash } from '../src/sim/history';
import { generateRegion } from '../src/sim/regional';
import { DAY } from '../src/sim/constants';

describe('地域の詳細地形', () => {
  const w = generateWorld('reg', { ...presetById('modern')!.params, gridResolution: 32 });
  const sim = new Simulation(w);
  while (w.simTime < 2) sim.step(10 * DAY);
  it('平均の標高は全球のセルと同じで、全球の状態は書き換えない。同じ条件なら同じ地形', () => {
    const h0 = physicsHash(w);
    let land = -1;
    for (let c = 0; c < w.grid.cellCount; c++) if (w.waterDepth[c] <= 0 && elevationOf(w, c) > 300) { land = c; break; }
    const r = generateRegion(w, land, 65);
    expect(Math.abs(r.meanHeight - elevationOf(w, land))).toBeLessThan(1e-3);
    expect(physicsHash(w)).toBe(h0);
    const r2 = generateRegion(w, land, 65);
    expect(Array.from(r2.height)).toEqual(Array.from(r.height));
    let mn = Infinity, mx = -Infinity; for (const h of r.height) { mn = Math.min(mn, h); mx = Math.max(mx, h); }
    expect(mx - mn).toBeGreaterThan(20); // 細かい起伏がある
  });
  it('大きな川のあるセルでは、川の幅・深さが流量から決まり、川床は周りより低い', () => {
    let best = -1;
    for (let c = 0; c < w.grid.cellCount; c++) if (w.waterDepth[c] <= 0 && (best < 0 || w.discharge[c] > w.discharge[best])) best = c;
    const r = generateRegion(w, best, 129);
    expect(r.river).not.toBeNull();
    const Q = w.discharge[best] / 1000;
    expect(r.river!.width).toBeCloseTo(4.6 * Math.sqrt(Q), 3);
    let rv = 0, rc = 0, lv = 0, lc = 0;
    for (let i = 0; i < r.height.length; i++) { if (r.water[i] === 3) { rv += r.height[i]; rc++; } else if (r.water[i] === 0) { lv += r.height[i]; lc++; } }
    expect(rc).toBeGreaterThan(0);
    expect(rv / rc).toBeLessThan(lv / lc);
  });
  it('海のセルは大部分が海、洞窟は堆積岩の湿った陸にだけできる', () => {
    let sea = -1; for (let c = 0; c < w.grid.cellCount; c++) if (w.waterDepth[c] > 3000) { sea = c; break; }
    const r = generateRegion(w, sea, 65);
    let n = 0; for (const x of r.water) if (x === 1) n++;
    expect(n / r.water.length).toBeGreaterThan(0.9);
    expect(r.caves.length).toBe(0);
  });
});
