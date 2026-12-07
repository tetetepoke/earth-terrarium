import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord, physicsHash, restore } from '../src/sim/history';
import { DAY } from '../src/sim/constants';

const geo = SPEEDS.find(s => s.id === 'myr')!;
const at = (id: string, N = 32) => generateWorld('chem', { ...presetById(id)!.params, gridResolution: N });

describe('大気化学エンジン（炭素循環）', () => {
  it('現在の地球：大気の CO₂ は約 3.3×10¹⁵ kg（420 ppm）', () => {
    const sim = new Simulation(at('modern'));
    const s = sim.chemistry.stats();
    expect(s.co2Mass).toBeGreaterThan(3.0e15); expect(s.co2Mass).toBeLessThan(3.6e15);
    expect(s.co2Ppm).toBeGreaterThan(380); expect(s.co2Ppm).toBeLessThan(460);
  });
  it('CO₂ が2倍になると放射強制力 5.35·ln2 ≈ 3.7 W/m²、温室効果 τ が増える', () => {
    const w = at('modern'), sim = new Simulation(w), ch = sim.chemistry;
    const tau0 = ch.tau;
    w.carbon[0] *= 2;
    ch.updateTau();
    expect(ch.stats().forcing).toBeCloseTo(5.35 * Math.LN2, 6);
    expect(ch.tau).toBeGreaterThan(tau0);
  });
  it('温度調節のしくみ：数千万年で風化が火山の放出とつり合い、CO₂ はある値に落ち着く', () => {
    const w = at('modern'), sim = new Simulation(w);
    for (let i = 0; i < 120; i++) sim.stepGeo(geo.dt);
    const s = sim.chemistry.stats();
    expect(Math.abs(s.weathering - s.outgassing) / s.outgassing).toBeLessThan(0.25);
    expect(s.pCO2).toBeGreaterThan(5); expect(s.pCO2).toBeLessThan(5000);
    for (const t of w.surfaceTemperature) expect(Number.isFinite(t)).toBe(true);
  });
  it('CO₂ の多い初期の海：風化で CO₂ が減ると、乾燥大気の量と地表気圧も減り、組成の合計は 1', () => {
    const w = at('early-ocean'), sim = new Simulation(w);
    const p0 = w.derived.surfacePressure, m0 = w.carbon[0];
    for (let i = 0; i < 40; i++) sim.stepGeo(geo.dt);
    expect(w.carbon[0]).toBeLessThan(m0);
    expect(w.derived.surfacePressure).toBeLessThan(p0);
    const sum = Object.values(w.params.atmosphereComposition).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 9);
  });
  it('どのプリセットでも地質の速さで安定（NaN・極端な温度なし）', () => {
    for (const id of ['molten', 'cooled', 'prebiotic']) {
      const w = at(id, 16), sim = new Simulation(w);
      for (let i = 0; i < 30; i++) sim.stepGeo(geo.dt);
      for (const t of w.surfaceTemperature) { expect(Number.isFinite(t)).toBe(true); expect(t).toBeLessThan(5000); }
      expect(Number.isFinite(w.carbon[0])).toBe(true);
    }
  });
  it('1年/秒の速さでは CO₂ はほとんど変わらない（地質の時間尺度）', () => {
    const w = at('modern'), sim = new Simulation(w);
    const m0 = w.carbon[0];
    while (w.simTime < 2) sim.step(10 * DAY);
    expect(Math.abs(w.carbon[0] - m0) / m0).toBeLessThan(1e-3);
  });
  it('保存して復元しても続きが同じ（CO₂ と変わった大気の組成を含む）', () => {
    const w = at('early-ocean', 16), sim = new Simulation(w);
    for (let i = 0; i < 10; i++) sim.stepGeo(geo.dt);
    const rec = newRecord(w); rec.simTime = w.simTime;
    const { world: b } = restore(JSON.parse(JSON.stringify(rec)), encodeFields(w));
    expect(b.params.dryAtmosphereMass).toBeCloseTo(w.params.dryAtmosphereMass, -10);
    const sb = new Simulation(b);
    for (let i = 0; i < 3; i++) { sim.step(10 * DAY); sb.step(10 * DAY); }
    expect(physicsHash(b)).toBe(physicsHash(w));
  });
});
