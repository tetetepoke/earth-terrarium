import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord, physicsHash, restore } from '../src/sim/history';
import { ELEMENTS, ELEMENT_COUNT, EL, RES } from '../src/sim/elements';
import { DEPOSIT_TYPES, DEPOSIT_STRIDE, parseFormula } from '../src/sim/minerals';
import { DAY } from '../src/sim/constants';

const modern = { ...presetById('modern')!.params, gridResolution: 32 };
const geo = SPEEDS.find(s => s.id === 'myr')!;

function geoRun(seed: string, steps: number) {
  const w = generateWorld(seed, modern);
  const sim = new Simulation(w);
  while (w.simTime < 2) sim.step(10 * DAY);
  for (let i = 0; i < steps; i++) sim.stepGeo(geo.dt);
  return { w, sim };
}

describe('元素・鉱物エンジン', () => {
  it('118元素すべてに名前と原子量があり、文献値のない元素は量 0（データなし）として扱う', () => {
    expect(ELEMENT_COUNT).toBe(118);
    expect(ELEMENTS[0].symbol).toBe('H'); expect(ELEMENTS[117].symbol).toBe('Og');
    expect(ELEMENTS[EL.Au].ja).toBe('金'); expect(ELEMENTS[EL.Fe].mass).toBeCloseTo(55.845, 3);
    for (const e of ELEMENTS) { expect(e.mass).toBeGreaterThan(0); expect(e.ja.length).toBeGreaterThan(0); }
    expect(ELEMENTS[EL.Og].bse).toBeNull();
    expect(parseFormula('CO2')).toEqual({ C: 1, O: 2 });
    expect(parseFormula('CH4')).toEqual({ C: 1, H: 4 });
  });

  it('開始時の量：マントルの酸素は約44%、大陸地殻は Rudnick & Gao の組成、海の塩は塩分に比例', () => {
    const w = generateWorld('el', modern);
    const sim = new Simulation(w);
    const m = sim.minerals;
    expect(m.initialized).toBe(true);
    const mantle = m.reservoirMass(RES.MANTLE);
    expect(mantle).toBeGreaterThan(3e24); expect(mantle).toBeLessThan(5e24);
    expect(m.mass(EL.O, RES.MANTLE) / mantle).toBeGreaterThan(0.42);
    expect(m.mass(EL.O, RES.MANTLE) / mantle).toBeLessThan(0.46);
    const cc = m.reservoirMass(RES.CONTINENTAL);
    expect(m.mass(EL.Si, RES.CONTINENTAL) / cc).toBeCloseTo(0.283, 2);
    // 海の塩素：海の質量 × 19.35 g/kg
    const oceanMass = w.stats.oceanVolume * 1025;
    expect(m.mass(EL.Cl, RES.OCEAN) / oceanMass).toBeCloseTo(0.01935, 3);
    // 大気の窒素は乾燥大気の 75%（質量）程度
    expect(m.mass(EL.N, RES.ATMOSPHERE) / w.params.dryAtmosphereMass).toBeGreaterThan(0.7);
    expect(m.conservationError()).toBe(0);
  });

  it('地質の速さで 1000万年：元素の総量が保存され、地質環境に応じた鉱床ができる', () => {
    const { w, sim } = geoRun('ore', 40);
    const m = sim.minerals;
    expect(m.conservationError()).toBeLessThan(1e-9);
    const s = m.stats();
    expect(s.counts[0]).toBeGreaterThan(0); // 斑岩銅（火山弧）
    expect(s.counts[3]).toBeGreaterThan(0); // 蒸発岩
    // 鉱床の置き場所の量 = 鉱床の記録の合計
    let cu = 0;
    const d = w.deposits;
    for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) {
      const t = DEPOSIT_TYPES[d[i + 2]], k = t.els.indexOf('Cu');
      if (k >= 0) cu += d[i + 7 + k];
      expect(d[i + 5]).toBeGreaterThanOrEqual(0);    // 深さ
      expect(d[i + 3]).toBeLessThanOrEqual(w.simTime); // できた時刻
    }
    expect(Math.abs(cu - m.mass(EL.Cu, RES.ORE)) / Math.max(1, cu)).toBeLessThan(1e-9);
    // 斑岩銅鉱床は火山弧の地下深くにでき（2 km）、海底熱水鉱床は海底
    const pc = sim.plates;
    for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) if (d[i + 2] === 1) expect(w.waterDepth[pc.cellOf(d[i], d[i + 1])]).toBeGreaterThanOrEqual(0);
  });

  it('生命のいない惑星なので、石炭・石油・縞状鉄鉱層はつくらない', () => {
    for (const t of DEPOSIT_TYPES) expect(['coal', 'oil', 'gas', 'bif']).not.toContain(t.key);
  });

  it('マグマの惑星でも元素は保存され（炭素の出入りだけ）、鉱床はできない', () => {
    const w = generateWorld('lava', { ...presetById('molten')!.params, gridResolution: 16 });
    const sim = new Simulation(w);
    for (let i = 0; i < 3; i++) sim.stepGeo(geo.dt);
    expect(w.deposits.length).toBe(0);
    expect(sim.minerals.conservationError()).toBeLessThan(1e-9);
  });

  it('保存→復元しても、元素と鉱床が同じように進む', () => {
    const { w: a, sim: sa } = geoRun('det', 8);
    const rec = newRecord(a); rec.simTime = a.simTime; rec.rng = a.rng;
    const { world: b } = restore(JSON.parse(JSON.stringify(rec)), encodeFields(a));
    const sb = new Simulation(b);
    expect(physicsHash(b)).toBe(physicsHash(a));
    for (let i = 0; i < 3; i++) { sa.stepGeo(geo.dt); sb.stepGeo(geo.dt); }
    expect(physicsHash(b)).toBe(physicsHash(a));
    expect(Array.from(b.elements)).toEqual(Array.from(a.elements));
  });
});
