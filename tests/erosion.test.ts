import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord, physicsHash, restore } from '../src/sim/history';
import { DAY, YEAR } from '../src/sim/constants';
import { ROCK } from '../src/sim/tectonics';

const modern = { ...presetById('modern')!.params, gridResolution: 32 };
const geo = SPEEDS.find(s => s.id === 'myr')!;

function spunUp() {
  const w = generateWorld('ero', modern);
  const sim = new Simulation(w);
  while (w.simTime < 3) sim.step(10 * DAY); // 川の流量ができるまで
  return { w, sim };
}

describe('風化・侵食・堆積エンジン', () => {
  it('削った質量とためた質量が等しい（Phase 2-11：体積ではなく質量を保存。堆積物は密度 RHO_SED なので体積は増える）', () => {
    const { w, sim } = spunUp();
    const pl = w.plates!;
    const v0 = pl.totalVolume();
    const L0 = { ...pl.budget.crust! };
    let moved = 0;
    for (let i = 0; i < 5; i++) moved += sim.erosion.step(1e6 * YEAR, sim.hydrology, pl);
    const b = sim.erosion.budget, L = pl.budget.crust!;
    expect(moved).toBeGreaterThan(0);
    expect(Math.abs(b.eroded - b.deposited) / b.eroded).toBeLessThan(1e-9); // 流れの上で運んだ岩くずの体積
    const em = L.erodedM - L0.erodedM, dm = L.depositedM - L0.depositedM;
    expect(em).toBeGreaterThan(0);
    expect(Math.abs(em - dm) / em).toBeLessThan(1e-9);
    // 体積は、結晶質の岩（2700〜3000 kg/m³）が堆積物（2500）になる分だけ増える（減らない）
    const dv = pl.totalVolume() - v0;
    expect(dv).toBeGreaterThanOrEqual(0);
    expect(dv).toBeLessThan(em / 2500 * 0.25);
  });
  it('山は削られて低くなり、海や湖に堆積物がたまる（プレートを止めた場合）', () => {
    const { w, sim } = spunUp();
    const max0 = w.stats.maxElevation;
    for (let i = 0; i < 20; i++) { sim.erosion.step(1e6 * YEAR, sim.hydrology, w.plates!); sim.hydrology.rebuild(); }
    expect(w.stats.maxElevation).toBeLessThan(max0);
    let seaSed = 0, sedRock = 0;
    for (let c = 0; c < w.grid.cellCount; c++) { if (w.waterDepth[c] > 0) seaSed += w.sediment[c] * w.area[c]; if (w.rockType[c] === ROCK.SEDIMENT) sedRock++; }
    expect(seaSed).toBeGreaterThan(0);
    expect(sedRock).toBeGreaterThan(0);
  });
  it('アイソスタシー：削った厚さより地表の下がり方は小さい（下から押し上げられる）', () => {
    const { w, sim } = spunUp();
    const before = Float64Array.from(w.surfaceHeight), thick = Float64Array.from(w.crustThickness);
    sim.erosion.step(2e6 * YEAR, sim.hydrology, w.plates!);
    let checked = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      const dT = thick[c] - w.crustThickness[c];
      if (dT > 10 && w.waterDepth[c] <= 0) {
        // 海面は岩くずが海を埋める分だけ上がるので、海面ではなく地表の高さそのもの（全球の平均が基準）で比べる
        const dz = before[c] - w.surfaceHeight[c];
        expect(dz).toBeLessThan(dT);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
  it('侵食の速さは陸の平均で 0.001〜1 mm/年（地球の平均は約0.05〜0.1 mm/年）', () => {
    const { w, sim } = spunUp();
    sim.erosion.step(geo.dt, sim.hydrology, w.plates!);
    const m = sim.erosion.stats().meanLandRate * 1000;
    expect(m).toBeGreaterThan(0.001); expect(m).toBeLessThan(1);
  });
  it('地質の速さ（プレート＋気候＋侵食）で安定し、保存→復元を挟んでも続きが同じ', () => {
    const w = generateWorld('ero2', { ...modern, gridResolution: 16 });
    const sim = new Simulation(w);
    for (let i = 0; i < 15; i++) sim.stepGeo(geo.dt);
    for (const t of w.surfaceTemperature) expect(Number.isFinite(t)).toBe(true);
    for (const s of w.sediment) expect(Number.isFinite(s)).toBe(true);
    const rec = newRecord(w); rec.simTime = w.simTime;
    const { world: b } = restore(JSON.parse(JSON.stringify(rec)), encodeFields(w));
    const sb = new Simulation(b);
    for (let i = 0; i < 3; i++) { sim.step(10 * DAY); sb.step(10 * DAY); }
    expect(physicsHash(b)).toBe(physicsHash(w));
  });
});
