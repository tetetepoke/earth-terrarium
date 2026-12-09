import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { BIO_PARAMS } from '../src/life/biosphere';
import { EL, RES } from '../src/sim/elements';
import { oxygenBudget, OXYGEN_QUERY_VERSION } from '../src/query/oxygen-query';
import { tectonicsGlobal } from '../src/query/tectonics-query';
import { moistLapse } from '../src/sim/atmosphere';

const params = (id: string, N = 16) => ({ ...presetById(id)!.params, gridResolution: N });
const YR = 31557600;

const withLife = (seed: string, steps: number) => {
  const w = generateWorld(seed, params('prebiotic')), sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
  for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, 1e-14);
  for (let k = 0; k < steps; k++) { sim.stepGeo(1e6 * YR); life.step(1e6 * YR, lifeInputs(sim)); sim.applyLifeExchange(life.drainExchange(), 1e6); }
  return { w, sim, life };
};

describe('Phase 2-10：酸素の循環', () => {
  it('有機物を使う代謝の収率は異化のエネルギーから（Heijnen & van Dijken 1992：Y = E/(E + 236)）。発酵は好気呼吸よりずっと小さい', () => {
    expect(BIO_PARAMS.Y_HET).toBeCloseTo(35 / 271, 2);
    expect(BIO_PARAMS.Y_AER).toBeCloseTo(400 / 636, 2);
    expect(BIO_PARAMS.Y_AER / BIO_PARAMS.Y_HET).toBeGreaterThan(4);
  });

  it('生物は海に無いリンを取れない（以前は元素エンジンが 0 で打ち切り、取った分のリンが生まれていた）。鉄の酸化物はリンを取り込んで沈む', () => {
    const { w, sim, life } = withLife('p210', 22);
    // 海のリンをほとんど無くす（堆積物へ移すので元素は保存）
    const pk = sim.minerals.mass(EL.P, RES.OCEAN); sim.minerals.addOcean(EL.P, -0.999 * pk); sim.minerals.addSediment(EL.P, 0.999 * pk);
    for (let k = 0; k < 3; k++) {
      sim.stepGeo(1e6 * YR); life.step(1e6 * YR, lifeInputs(sim));
      const ex = life.drainExchange(), ap = sim.applyLifeExchange(ex, 1e6);
      if (ex.p < 0) expect(Math.abs(ap.p - ex.p)).toBeLessThanOrEqual(Math.abs(ex.p) * 0.05 + 1);
    }
    // 吸着：二価鉄の酸化 1e12 mol で、海のリンが堆積物へ（全体は保存）
    sim.minerals.addOcean(EL.P, 1e9 * 0.030974);
    const tot0 = sim.minerals.mass(EL.P, RES.OCEAN) + sim.minerals.mass(EL.P, RES.SEDIMENT), oc0 = sim.minerals.mass(EL.P, RES.OCEAN);
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, feox: 1e12 }, 1e6);
    expect(sim.minerals.mass(EL.P, RES.OCEAN)).toBeLessThan(oc0);
    expect(sim.minerals.mass(EL.P, RES.OCEAN) + sim.minerals.mass(EL.P, RES.SEDIMENT)).toBeCloseTo(tot0, -3);
    void w;
  }, 300000);

  it('酸素の収支の窓口：生成・消費・源・たまりを返し、有機炭素の埋没が生産の 10⁻⁴ 以上（以前は死骸の 99.9% が沈む前に分解扱いで約 10⁻⁶）', () => {
    const { sim, life } = withLife('o210', 30);
    const b = oxygenBudget(sim, life);
    expect(b.version).toBe(OXYGEN_QUERY_VERSION);
    for (const v of [b.production, b.toAir, b.sources.organicBurial, b.sources.hydrogenEscape, b.reservoirs.atmosphere, b.reservoirs.ocean, ...Object.values(b.water), ...Object.values(b.air)]) expect(Number.isFinite(v)).toBe(true);
    const R = life.bio.rates, prod = R.growth;
    expect(prod).toBeGreaterThan(0);
    expect(R.bury / prod).toBeGreaterThan(1e-4);
    // 表示用のセルごとの O₂ の生成と消費
    expect(life.bio.o2Prod.length).toBe(sim.world.grid.cellCount);
  }, 300000);

  it('岩石の二価鉄の酸化的風化：O₂ があり侵食があれば O₂ を使い、O₂ が無ければ使わない', () => {
    const w = generateWorld('fe210', params('modern')), sim = new Simulation(w);
    for (let k = 0; k < 3; k++) sim.stepGeo(1e6 * YR);
    expect(sim.chemistry.photo.feWeather).toBeGreaterThan(0);
    const w2 = generateWorld('fe210', params('prebiotic')), sim2 = new Simulation(w2);
    for (let k = 0; k < 3; k++) sim2.stepGeo(1e6 * YR);
    expect(sim2.chemistry.photo.feWeather).toBeLessThan(sim.chemistry.photo.feWeather * 1e-3);
  }, 120000);
});

describe('Phase 2-10：海底の風化（高温の原因の1つ：陸が少ないと CO₂ を取り除く場所が無かった）', () => {
  it('液体の海があれば海底の風化があり、深層が暖かいほど速い（E = 41 kJ/mol）', () => {
    const w = generateWorld('sf210', params('prebiotic')), sim = new Simulation(w);
    sim.stepGeo(1e6 * YR);
    const a = sim.chemistry.seafloorTerm(1);
    expect(a).toBeGreaterThan(0);
    for (let c = 0; c < w.grid.cellCount; c++) w.surfaceTemperature[c] += 10;
    expect(sim.chemistry.seafloorTerm(1)).toBeGreaterThan(a * 1.5);
  }, 60000);
});

describe('Phase 2-10：雲と対流', () => {
  it('湿潤断熱減率は暖かいほど小さい（約 3.5 K/km @ 30 ℃、乾燥 9.8 に近づく @ −30 ℃）', () => {
    expect(moistLapse(303) * 1000).toBeGreaterThan(3); expect(moistLapse(303) * 1000).toBeLessThan(4.5);
    expect(moistLapse(243) * 1000).toBeGreaterThan(8);
  });
  it('現在の地球：全球の雲量 0.4〜0.75、熱帯の雨の多い所で対流の雲、冷たい亜熱帯の海で下層雲', () => {
    const w = generateWorld('cl210', params('modern')), sim = new Simulation(w);
    const sp = SPEEDS.find(x => x.id === 'year')!;
    while (w.simTime < 25) sim.step(sp.dt);
    const n = w.grid.cellCount, at = sim.atmosphere;
    let s = 0, A = 0, conv = 0, low = 0;
    for (let c = 0; c < n; c++) { s += w.cloud[c] * w.area[c]; A += w.area[c]; conv = Math.max(conv, at.cloudType[c * 3 + 1] * w.cloud[c]); low = Math.max(low, at.cloudType[c * 3 + 2] * w.cloud[c]); }
    expect(s / A).toBeGreaterThan(0.4); expect(s / A).toBeLessThan(0.75);
    expect(conv).toBeGreaterThan(0.2); expect(low).toBeGreaterThan(0.1);
  }, 240000);
});

describe('Phase 2-10：大陸', () => {
  it('堆積物と大陸地殻の区別：堆積物の厚い海洋地殻は大陸に数えず、密度は堆積物の層を含む', () => {
    const w = generateWorld('sd210', params('modern')), pl = w.plates!;
    pl.step(1e6);
    // 海洋地殻のセルに 3 km の堆積物を（大陸らしさ 0.9 で）のせる
    let ocean = -1; for (let c = 0; c < w.grid.cellCount; c++) if (w.continentality[c] < 0.05 && w.plateId[c] >= 0) { ocean = c; break; }
    const p = pl.claimP[ocean], L = pl.claimL[ocean], i = p * w.grid.cellCount + L, d = 3000;
    pl.cont[i] = (pl.cont[i] * pl.thick[i] + 0.9 * d) / (pl.thick[i] + d); pl.thick[i] += d; pl.sed[i] += d;
    expect(pl.cont[i]).toBeGreaterThan(0.2);
    pl.rebuild();
    expect(w.continentality[ocean]).toBeLessThan(0.1);
    expect(w.crustDensity[ocean]).toBeLessThan(w.params.oceanicCrustDensity);
    const g = tectonicsGlobal(w, pl);
    expect(g.landFraction).toBeGreaterThan(0.1); expect(g.meanLandHeight).toBeGreaterThan(0); expect(g.continentalThickness).toBeGreaterThan(20000);
  }, 60000);
});
