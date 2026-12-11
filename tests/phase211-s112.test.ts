import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { RES, RES_COUNT, EL } from '../src/sim/elements';
import { LongRun } from '../src/runner/long-run';
import { SPECIES } from '../src/life/species';

// 科学計算 S11.2：窒素の二重計上・リンの埋没の二重計上の修正の単体テスト（地質エンジンだけ・生命との組み合わせ）
const params = (id: string, N = 8) => ({ ...presetById(id)!.params, gridResolution: N });
const COLS = RES_COUNT + 1;
const YR = 31557600;
const mass = (sim: Simulation, e: number, r: number) => sim.world.elements[e * COLS + r];

describe('S11.2：海の窒素とリン', () => {
  it('地質の刻みは海の窒素（生物と溶けた固定窒素）を滞留時間で取り除かない', () => {
    const w = generateWorld('s112n', params('prebiotic')), sim = new Simulation(w);
    for (let k = 0; k < 3; k++) sim.stepGeo(1e6 * YR);
    sim.minerals.moveElement(EL.N, RES.ATMOSPHERE, RES.OCEAN, 1e16);
    const n0 = mass(sim, EL.N, RES.OCEAN);
    for (let k = 0; k < 5; k++) sim.stepGeo(1e6 * YR);
    // 以前（S11.1）は1刻みごとに約 99.99% が堆積物へ移っていた
    expect(mass(sim, EL.N, RES.OCEAN)).toBeGreaterThan(0.99 * n0);
  });

  it('生物圏が生きているとき、リンの非生物的な除去は半分（有機物と鉄の酸化物の分は生命エンジンが数える）', () => {
    const run = (bio: boolean) => {
      const w = generateWorld('s112p', params('prebiotic')), sim = new Simulation(w);
      for (let k = 0; k < 3; k++) sim.stepGeo(1e5 * YR);
      sim.bioBurial = bio;
      const p0 = mass(sim, EL.P, RES.OCEAN);
      sim.stepGeo(1e4 * YR);
      return { p0, p1: mass(sim, EL.P, RES.OCEAN) };
    };
    const a = run(false), b = run(true);
    expect(a.p0).toBe(b.p0);
    expect(b.p1).toBeGreaterThan(a.p1);
  });

  it('生命と地質の組み合わせ：元素の台帳の海の窒素の変化が、生命エンジンの中の窒素の変化と一致する（以前は台帳だけが増減した）', () => {
    const r = LongRun.create({ preset: 'prebiotic', seed: 'n112', dtYears: 1e6, N: 8, lambda: 1e-14 }, 'test');
    const lifeN = () => { const eng = r.life as unknown as { totals(): Float64Array; bio: { inventory(): Float64Array } }; const t = eng.totals(); let n = 0; SPECIES.forEach((sp, k) => { n += t[k] * (sp.atoms.N ?? 0); }); return eng.bio.inventory()[2] + n; };
    const led = () => r.world.elements[EL.N * COLS + RES.OCEAN] / 0.0140067;
    for (let k = 0; k < 30; k++) r.step();
    const l0 = led(), b0 = lifeN();
    for (let k = 0; k < 10; k++) r.step();
    const dl = led() - l0, db = lifeN() - b0;
    expect(Math.abs(dl - db)).toBeLessThan(1e-6 * Math.max(Math.abs(dl), Math.abs(db), l0) + 1e10);
    expect(r.sim.n2Shortfall).toBe(0);
  }, 240000);
});
