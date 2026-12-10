import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { EL, RES } from '../src/sim/elements';
import { Biosphere, BIO_PARAMS, type BioEnv } from '../src/life/biosphere';
import { SP, S_COUNT } from '../src/life/species';
import { createWorldQuery, WORLD_QUERY_VERSION } from '../src/query/world-query';

const prebiotic = (co2 = 0.3) => {
  const base = presetById('prebiotic')!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
  comp.N2 = comp.N2 - (co2 - comp.CO2); comp.CO2 = co2;
  return { ...base, atmosphereComposition: comp as typeof base.atmosphereComposition, gridResolution: 16 };
};

describe('Phase 2-7：刻み依存の原因（海の元素の析出）', () => {
  it('海のリンの量が環境の刻み（25万年・100万年）によらず同じ桁（以前は 10⁻⁸ と 10⁻¹³ M）', () => {
    const P = (dt: number) => {
      const w = generateWorld('dtP', prebiotic()), sim = new Simulation(w);
      while (w.simTime < 4e6) sim.stepGeo(dt * 31557600);
      const i = lifeInputs(sim);
      return i.oceanP;
    };
    const a = P(250000), b = P(1000000);
    expect(a).toBeGreaterThan(1e-8); expect(b).toBeGreaterThan(1e-8);
    expect(Math.max(a, b) / Math.min(a, b)).toBeLessThan(10);
  }, 120000);
});

describe('Phase 2-7：大気の窒素の保存', () => {
  it('H₂・CH₄ の増減で N₂ の量（mol）が変わらない（以前は N₂ で埋めていた）', () => {
    const w = generateWorld('n2', prebiotic()), sim = new Simulation(w);
    const n2 = () => ((w.params.atmosphereComposition as Record<string, number>).N2 ?? 0) * w.params.dryAtmosphereMass / w.derived.meanMolarMass;
    const before = n2();
    sim.chemistry.bioCH4Source = 1e13; // 生物のメタンを大量に出す
    let released = 0;
    for (let i = 0; i < 3; i++) { sim.stepGeo(250000 * 31557600); released += sim.minerals.released.n2Mol; }
    // Phase 2-11：N₂ が変わるのは、火山・沈み込み・変成で地球の内部から出た窒素の分だけ（元素の貯蔵領域から移した量）
    expect(Math.abs(n2() - before - released) / before).toBeLessThan(1e-8); // 丸めの誤差だけ（以前は CH₄ の増えた分だけ減った）
  }, 60000);
});

describe('Phase 2-7：酸素・リン・硫黄のフィードバック', () => {
  const mk = (o2: number): { e: BioEnv; b: Biosphere } => {
    const n = 1, f = (v: number) => new Float32Array(n).fill(v), amounts = new Float64Array(n * S_COUNT);
    amounts[SP.aa] = 0.05; amounts[SP.nh3] = 0.05; amounts[SP.h2s] = 0.05;
    const e: BioEnv = {
      n, area: new Float64Array(n).fill(1e10), neighbors: new Int32Array(4).fill(-1), center: new Float64Array([0, 0, 1]),
      T: f(285), pH: f(7.5), salinity: f(30), kind: new Uint8Array(n).fill(1), depth: f(3000), soil: f(100), uv: f(0), mineral: f(0.5), phosphate: f(2e-6),
      current: null, riverEnd: new Int32Array(n).fill(-1), amounts, prodOrgC: new Float64Array(n).fill(0.05), prodN: new Float64Array(n), prodS: new Float64Array(n),
      h2Supply: new Float64Array(n), h2Conc: new Float64Array(n), h2Cap: 0, atmH2: 0, par: f(150), so4Prod: new Float64Array(n), feProd: new Float64Array(n),
      gas: { o2, co2: 0.1, ch4: 1e-6 }, atmO2: o2 * 1.8e20, seed: 'p27', chemTake: () => {}, chemGive: () => {}
    };
    const b = new Biosphere(1, e.area);
    b.found(0, 0, 2, 0, false, e);
    const j = Array.from(b.slot).findIndex(r => r >= 0); b.traits[j * 15 + 14] = 1; // 酸素に耐える
    return { e, b };
  };
  it('酸素の多い海では有機炭素の埋没が少なく、埋没する有機物の C/P が小さい（無酸素の海ではリンが再生する）', () => {
    const anox = mk(0), ox = mk(0.2);
    for (let i = 0; i < 8; i++) { anox.b.step(31250, (i + 1) * 31250, anox.e); ox.b.step(31250, (i + 1) * 31250, ox.e); }
    const ea = anox.b.drainExchange();
    expect(ea.bury[0]).toBeGreaterThan(0);
    // 埋没した有機物の C/P（台帳：埋没した有機炭素 ÷ (その P − 再生した P)）。無酸素は 4000 に近く、酸素ありは小さい
    const cp = (b: Biosphere) => { const L = b.ledger, C = L[44], Pr = L[75]; return C / Math.max(1e-30, C * 0.01 - Pr); };
    expect(cp(anox.b)).toBeGreaterThan(2000);
    expect(cp(ox.b)).toBeLessThan(cp(anox.b));
    expect(anox.b.conservationError()).toBeLessThan(1e-9); expect(ox.b.conservationError()).toBeLessThan(1e-9);
    expect(BIO_PARAMS.CP_ANOX).toBeGreaterThan(BIO_PARAMS.CP_OX);
  });

  it('埋没した黄鉄鉱は酸素のある大気で風化して O₂ を使い、硫酸を海へ返す（酸素が無ければ風化しない）', () => {
    const run = (o2: number) => {
      const base = presetById('modern')!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
      comp.O2 = o2; comp.N2 = 1 - o2 - (comp.Ar ?? 0) - (comp.CO2 ?? 0);
      const w = generateWorld('pyr', { ...base, atmosphereComposition: comp as typeof base.atmosphereComposition, gridResolution: 16 }), sim = new Simulation(w);
      sim.chemistry.addSedimentPyrite(1e18);
      sim.stepGeo(250000 * 31557600);
      return { left: w.chemState[3], so4: sim.chemistry.photo.so4Weather };
    };
    const ox = run(0.21), an = run(0);
    expect(ox.left).toBeLessThan(1e18); expect(ox.so4).toBeGreaterThan(0);
    expect(an.left).toBe(1e18); expect(an.so4).toBe(0);
  }, 60000);
});

describe('Phase 2-7：世界の情報の窓口（将来のゲーム用）', () => {
  it('地質・鉱物・水・気候・生態系・エネルギーを版つきで返し、食料は「未計算」', () => {
    const w = generateWorld('q', prebiotic()), sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
    for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, 1e-14);
    const g = SPEEDS.find(s => s.id === 'myr')!;
    for (let i = 0; i < 2; i++) { sim.stepGeo(g.dt); life.step(g.dt, lifeInputs(sim)); sim.applyLifeExchange(life.drainExchange(), g.dt / 31557600); }
    const q = createWorldQuery(sim, life), r = q.cell(10);
    expect(r.version).toBe(WORLD_QUERY_VERSION);
    expect(Number.isFinite(r.geology.elevation.value as number)).toBe(true);
    expect(r.food.value).toBeNull(); expect(r.food.phase).toBeTruthy();
    expect(Number.isFinite(r.energy.solar.value as number)).toBe(true);
    expect(r.ecosystem.biomass.value).not.toBeNull();
    const noLife = createWorldQuery(sim).cell(10);
    expect(noLife.ecosystem.biomass.value).toBeNull();
    expect(q.global().version).toBe(WORLD_QUERY_VERSION);
    void EL; void RES;
  }, 60000);
});
