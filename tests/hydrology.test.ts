import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord, physicsHash, restore } from '../src/sim/history';
import { DAY } from '../src/sim/constants';

const modern = { ...presetById('modern')!.params, gridResolution: 32 };

function run(params = modern, years = 6, dt = 10 * DAY, seed = 'hyd') {
  const w = generateWorld(seed, params);
  const sim = new Simulation(w);
  const total = () => sim.atmosphere.vaporMass() + sim.hydrology.landWater() + w.waterOffset[0];
  const t0 = total();
  while (w.simTime < years) sim.step(dt);
  return { w, sim, hyd: sim.hydrology, t0, total };
}

describe('水循環エンジン', () => {
  it('流れの向き：陸のすべてのセルは、たどると海か出口のない窪地に着く（循環しない）', () => {
    const w = generateWorld('route', modern);
    const sim = new Simulation(w);
    const r = sim.hydrology.receiver;
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (w.waterDepth[c] > 0) continue;
      let x = c, steps = 0;
      while (x >= 0 && w.waterDepth[x] <= 0 && steps < w.grid.cellCount) { x = r[x]; steps++; }
      expect(steps).toBeLessThan(w.grid.cellCount);
    }
  });
  it('窪地を埋めた高さは元の高さ以上で、下流へ向かって下がる', () => {
    const w = generateWorld('fill', modern);
    const h = new Simulation(w).hydrology;
    const sea = w.seaLevel ?? 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (w.waterDepth[c] > 0) continue;
      expect(h.filled[c]).toBeGreaterThanOrEqual(w.surfaceHeight[c] - sea - 1e-9);
      const r = h.receiver[c];
      if (r >= 0 && w.waterDepth[r] <= 0) expect(h.filled[r]).toBeLessThan(h.filled[c]);
    }
  });

  const r = run();
  it('水の総量（大気・土壌・地下水・雪・氷河・湖・海）が保存される（誤差 1e-6 未満）', () => {
    expect(Math.abs(r.total() - r.t0) / (r.sim.atmosphere.vaporMass() + r.hyd.landWater())).toBeLessThan(1e-6);
  });
  it('川ができて海へ流れ、最大の流量は 1,000〜1,000,000 m³/s（地球最大のアマゾン川は約20万）', () => {
    const s = r.hyd.stats();
    expect(s.maxDischarge).toBeGreaterThan(1000); expect(s.maxDischarge).toBeLessThan(1e6);
    expect(s.budget.toOcean).toBeGreaterThan(0);
  });
  it('寒い所に雪が積もり、雪の上の反射率が上がる', () => {
    const { w } = r;
    let found = false;
    for (let c = 0; c < w.grid.cellCount; c++) if (w.waterDepth[c] <= 0 && w.snow[c] + w.glacier[c] > 60) {
      found = true;
      expect(r.sim.thermal.albedo(c)).toBeGreaterThan(w.params.surfaceAlbedo + 0.1);
      break;
    }
    expect(found).toBe(true);
  });
  it('どの量も負にならず有限、湖は窪地の容量を超えない', () => {
    const { w, hyd } = r;
    for (let c = 0; c < w.grid.cellCount; c++) {
      for (const a of [w.snow, w.glacier, w.groundwater, w.lake, w.soilWater, w.discharge]) { expect(Number.isFinite(a[c])).toBe(true); expect(a[c]).toBeGreaterThanOrEqual(0); }
      if (w.waterDepth[c] <= 0 && hyd.receiver[c] !== -2) expect(w.lake[c]).toBeLessThanOrEqual(hyd.lakeCapacity(c) + 1e-3);
    }
  });
  it('海面：陸に水がたまった分だけ海の水が減ったとして計算し直せる', () => {
    const { w } = r;
    const before = w.seaLevel!;
    w.waterOffset[0] -= 3.6e18; // 約10 m ぶん
    const h = r.sim.hydrology;
    h.step(DAY, r.sim.atmosphere);
    expect(h.seaChanged).toBe(true);
    expect(w.seaLevel!).toBeLessThan(before - 5);
  });
  it('保存して復元しても続きが同じ（陸の水を含む）', () => {
    const a = run(modern, 0.3, 10 * DAY, 'det');
    const rec = newRecord(a.w); rec.simTime = a.w.simTime;
    const { world: b } = restore(rec, encodeFields(a.w));
    const sb = new Simulation(b);
    for (let i = 0; i < 4; i++) { a.sim.step(10 * DAY); sb.step(10 * DAY); }
    expect(physicsHash(b)).toBe(physicsHash(a.w));
  });
  it('地質の速さ（プレートが動き海岸線が変わる）でも水が保存され、安定している', () => {
    const w = generateWorld('geo', modern);
    const sim = new Simulation(w);
    const tot = () => sim.atmosphere.vaporMass() + sim.hydrology.landWater() + w.waterOffset[0];
    const t0 = tot();
    const geo = SPEEDS.find(s => s.id === 'myr')!;
    for (let i = 0; i < 15; i++) sim.stepGeo(geo.dt);
    expect(Math.abs(tot() - t0) / (sim.atmosphere.vaporMass() + sim.hydrology.landWater() + 1)).toBeLessThan(1e-5);
    for (const t of w.surfaceTemperature) expect(Number.isFinite(t)).toBe(true);
  });
});
