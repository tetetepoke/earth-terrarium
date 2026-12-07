import { describe, expect, it } from 'vitest';
import { Biosphere, BIO_PARAMS, LMAX, NT, RK, RMAX, T, type BioEnv } from '../src/life/biosphere';
import { ELEMS, SP, SPECIES, S_COUNT, type Element } from '../src/life/species';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';

/** 小さな人工の環境（n セル、隣どうしをつなぐかどうかを選べる） */
function makeEnv(n: number, opt: { connected?: boolean; T?: number[]; org?: number; h2?: number; seed?: string; par?: number; so4?: number; kind?: number } = {}) {
  const neighbors = new Int32Array(n * 4).fill(-1);
  if (opt.connected) for (let c = 0; c < n; c++) { if (c > 0) neighbors[c * 4] = c - 1; if (c < n - 1) neighbors[c * 4 + 1] = c + 1; }
  const center = new Float64Array(n * 3); for (let c = 0; c < n; c++) { const a = c * 0.02; center[c * 3] = Math.sin(a); center[c * 3 + 2] = Math.cos(a); }
  const f = (v: number) => new Float32Array(n).fill(v);
  const amounts = new Float64Array(n * S_COUNT);
  for (let c = 0; c < n; c++) { amounts[c * S_COUNT + SP.aa] = opt.org ?? 0.05; amounts[c * S_COUNT + SP.nh3] = 0.05; amounts[c * S_COUNT + SP.h2s] = 0.05; }
  const ledger = { take: new Float64Array(6), give: new Float64Array(6) };
  const T0 = f(293); if (opt.T) opt.T.forEach((t, i) => { T0[i] = t; });
  const env: BioEnv = {
    n, area: new Float64Array(n).fill(1e10), neighbors, center,
    T: T0, pH: f(7), salinity: f(1), kind: new Uint8Array(n).fill(opt.kind ?? 2), depth: f(100), soil: f(100), uv: f(0), mineral: f(0.5), phosphate: f(1e-6),
    current: null, riverEnd: new Int32Array(n).fill(-1), amounts,
    prodOrgC: new Float64Array(n), prodN: new Float64Array(n), prodS: new Float64Array(n),
    h2Supply: new Float64Array(n).fill(opt.h2 ?? 0), h2Conc: new Float64Array(n).fill(opt.h2 ? 1e-6 : 0), h2Cap: (opt.h2 ?? 0) * 1e10 * n, atmH2: 1e20, par: f(opt.par ?? 0), so4Prod: new Float64Array(n).fill(opt.so4 ?? 0), seed: opt.seed ?? 'bio-test',
    chemTake: (a, m) => { for (let e = 0; e < 6; e++) ledger.take[e] += (a[ELEMS[e]] ?? 0) * m; },
    chemGive: (a, m) => { for (let e = 0; e < 6; e++) ledger.give[e] += (a[ELEMS[e]] ?? 0) * m; }
  };
  return { env, ledger };
}
/** 化学の量の元素（mol） */
function chemInventory(env: BioEnv) {
  const out = new Float64Array(6);
  for (let c = 0; c < env.n; c++) for (let s = 0; s < S_COUNT; s++) for (let e = 0; e < 6; e++) out[e] += env.amounts[c * S_COUNT + s] * (SPECIES[s].atoms[ELEMS[e] as Element] ?? 0) * env.area[c];
  return out;
}
const total = (b: Biosphere) => b.totals().reduce((a, x) => a + x, 0);
/** biomass で重みをつけた、セル c の形質の平均 */
function meanTrait(b: Biosphere, c: number, t: number) {
  let s = 0, w = 0; for (let j = 0; j < LMAX; j++) if (b.slot[j] >= 0) { const B = b.bio[c * LMAX + j]; s += B * b.traits[j * NT + t]; w += B; }
  return w > 0 ? s / w : NaN;
}

describe('生物圏（Phase 2-3）：増殖・資源・環境', () => {
  it('資源が無いと増えず、資源があると増える', () => {
    const none = makeEnv(1, { org: 1e-30 });
    const b0 = new Biosphere(1, none.env.area);
    none.env.amounts[SP.aa] = 1e-10; b0.found(0, 0, 2, 0, false, none.env); none.env.amounts[SP.aa] = 0;
    const start0 = total(b0);
    for (let i = 0; i < 20; i++) b0.step(10, i * 10, none.env);
    expect(total(b0)).toBeLessThan(start0); // 資源が無い → 減る（増えない）
    const rich = makeEnv(1, { org: 0.05 });
    const b1 = new Biosphere(1, rich.env.area);
    b1.found(0, 0, 2, 0, false, rich.env);
    const start1 = total(b1);
    for (let i = 0; i < 20; i++) b1.step(10, i * 10, rich.env);
    expect(total(b1)).toBeGreaterThan(start1 * 100);
  });

  it('環境が悪くなると死滅する（150 ℃）', () => {
    const { env } = makeEnv(1);
    const b = new Biosphere(1, env.area);
    b.found(0, 0, 2, 0, false, env);
    for (let i = 0; i < 20; i++) b.step(10, i * 10, env);
    expect(b.alive).toBe(1);
    env.T[0] = 423;
    for (let i = 0; i < 40; i++) b.step(10, 200 + i * 10, env);
    expect(b.alive).toBe(0);
    const rec = b.tree()[0];
    expect(rec.extinct).not.toBeNull();
    expect([1, 2, 7]).toContain(rec.cause);
  });

  it('物質の収支：生物圏と化学の量の元素が保存される（誤差 10⁻⁹ 未満）', () => {
    const { env, ledger } = makeEnv(3, { connected: true, h2: 0.5 });
    const chem0 = chemInventory(env);
    const b = new Biosphere(3, env.area);
    b.found(0, 0, 2, 0, false, env); b.found(2, 0, 0, 1, false, env);
    for (let i = 0; i < 100; i++) b.step(i < 50 ? 5 : 500, i * 10, env);
    expect(b.conservationError()).toBeLessThan(1e-9);
    const chem1 = chemInventory(env);
    for (let e = 0; e < 6; e++) expect(Math.abs(chem1[e] - chem0[e] - (ledger.take[e] - ledger.give[e]))).toBeLessThan(1e-9 * Math.max(1, chem0[e]));
    expect(b.summary().energy).toBeGreaterThan(0); // 化学エネルギーを使った（熱として散逸）
  });
});

describe('生物圏：遺伝・変異・選択・隔離', () => {
  it('突然変異は親の形質を少しずつ変えて遺伝し、変異体の形質は保たれる', () => {
    const { env } = makeEnv(1);
    env.prodOrgC.fill(1e-3); // 有機物が供給され続ける（集団が保たれ、複製が続く）
    const b = new Biosphere(1, env.area);
    b.found(0, 0, 2, 0, false, env);
    // 変異は物理的な時間あたりの確率（Phase 2-6）。新しい系統ができるまで進める
    for (let i = 0; i < 5000 && b.regCount < 2; i++) b.step(1000, i * 1000, env);
    const tr = b.tree();
    expect(tr.length).toBeGreaterThanOrEqual(2);
    const child = tr.find(x => x.parent === tr[0].id)!;
    expect(child).toBeTruthy();
    const d = child.traits.reduce((a, v, i) => a + Math.abs(v - tr[0].traits[i]), 0);
    expect(d).toBeGreaterThan(0); expect(d).toBeLessThan(3);
    // 生きている間は形質が変わらない（変異は新しい系統としてだけ起こる）
    const j = Array.from(b.slot).findIndex(r => r >= 0 && b.reg[r * RK] === child.id);
    if (j >= 0) { const before = Array.from(b.traits.subarray(j * NT, j * NT + NT)); b.step(1, 1e6, env); expect(Array.from(b.traits.subarray(j * NT, j * NT + NT))).toEqual(before); }
  });

  it('環境によって違う形質が選ばれる（熱いセルでは耐熱性、冷たいセルでは低いまま）', () => {
    const { env } = makeEnv(2, { T: [343, 278], h2: 0.5 });
    const b = new Biosphere(2, env.area);
    b.found(0, 0, 0, 1, false, env); b.found(1, 0, 0, 1, false, env);
    // 2つの系統の形質を同じにする（どちらの場所にも合わせない）
    for (let j = 0; j < 2; j++) { const o = j * NT; b.traits[o + T.heat] = 0.35; b.traits[o + T.cold] = 0.2; }
    // 酢酸は流れ去るとする（Phase 2-5 の熱力学の制限：閉じた水で酢酸がたまると酢酸生成は止まる）
    for (let i = 0; i < 600; i++) { b.step(1000, i * 1000, env); b.ace.fill(0); }
    const hot = meanTrait(b, 0, T.heat), cold = meanTrait(b, 1, T.heat);
    expect(hot).toBeGreaterThan(cold);
  }, 60000);

  it('地理的に隔てられた2つの集団は別々の系統に分かれる', () => {
    const { env } = makeEnv(2, { h2: 0.5 });
    const b = new Biosphere(2, env.area);
    b.found(0, 0, 0, 1, false, env); b.found(1, 0, 0, 1, false, env);
    for (let i = 0; i < 300; i++) b.step(1000, i * 1000, env);
    const idsIn = (c: number) => new Set(Array.from({ length: LMAX }, (_, j) => j).filter(j => b.slot[j] >= 0 && b.bio[c * LMAX + j] > 0).map(j => b.idOf(j)));
    const A = idsIn(0), B = idsIn(1);
    expect(A.size).toBeGreaterThan(0); expect(B.size).toBeGreaterThan(0);
    for (const id of A) expect(B.has(id)).toBe(false);
  }, 60000);

  it('つながった水では生命が隣へ広がる', () => {
    const { env } = makeEnv(5, { connected: true });
    const b = new Biosphere(5, env.area);
    b.found(0, 0, 2, 0, false, env);
    for (let i = 0; i < 50; i++) b.step(10, i * 10, env);
    expect(b.cellTotal(4)).toBeGreaterThan(0);
  });
});

describe('生物圏：保存・刻み・メモリ・生命のいない世界', () => {
  it('保存→復元で同じ計算結果になる', () => {
    const a = makeEnv(3, { connected: true }), bEnv = makeEnv(3, { connected: true });
    const b = new Biosphere(3, a.env.area);
    b.found(0, 0, 2, 0, false, a.env);
    for (let i = 0; i < 30; i++) b.step(100, i * 100, a.env);
    bEnv.env.amounts.set(a.env.amounts);
    const b2 = new Biosphere(3, a.env.area, b.encode());
    for (let i = 0; i < 30; i++) { b.step(100, 3000 + i * 100, a.env); b2.step(100, 3000 + i * 100, bEnv.env); }
    expect(Array.from(b2.bio)).toEqual(Array.from(b.bio));
    expect(b2.tree()).toEqual(b.tree());
  });

  it('時間の刻みによる差：1万年を1回と100回で、生命の量が同じ桁', () => {
    const run = (steps: number) => {
      const { env } = makeEnv(1, { seed: 'dt', h2: 0.5 });
      const b = new Biosphere(1, env.area);
      b.found(0, 0, 0, 1, false, env);
      BIO_PARAMS.MUT_MAX = 0; // 変異の乱数の違いを除く
      for (let i = 0; i < steps; i++) b.step(1e4 / steps, i * 1e4 / steps, env);
      BIO_PARAMS.MUT_MAX = 1e-3;
      return total(b);
    };
    const one = run(1), many = run(100);
    expect(one).toBeGreaterThan(0); expect(many).toBeGreaterThan(0);
    const ratio = one / many;
    console.log(`刻みの比較（1万年）：1回 ${one.toExponential(3)} / 100回 ${many.toExponential(3)} mol C（比 ${ratio.toFixed(3)}）`);
    expect(ratio).toBeGreaterThan(1 / 3); expect(ratio).toBeLessThan(3);
  });

  it('長期の計算でメモリが増え続けない（系統の記録は上限まで、配列の大きさは一定）', () => {
    const { env } = makeEnv(4, { connected: true, h2: 0.5 });
    const b = new Biosphere(4, env.area);
    b.found(0, 0, 0, 1, false, env);
    const lens = [b.bio.length, b.reg.length, b.traits.length];
    const m0 = BIO_PARAMS.MUT_MAX;
    BIO_PARAMS.MUT_MAX = 1;
    for (let i = 0; i < 3000; i++) b.step(100, i * 100, env);
    BIO_PARAMS.MUT_MAX = m0;
    expect(b.regCount).toBeLessThanOrEqual(RMAX);
    expect([b.bio.length, b.reg.length, b.traits.length]).toEqual(lens);
    expect(b.conservationError()).toBeLessThan(1e-9);
  }, 60000);

  it('生命が誕生しない世界でも正常に動く（マグマの惑星・既定の Λ）', () => {
    for (const id of ['molten', 'prebiotic']) {
      const w = generateWorld('nolife', { ...presetById(id)!.params, gridResolution: 16 });
      const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
      const g = SPEEDS.find(s => s.id === 'myr')!;
      for (let i = 0; i < 3; i++) { sim.stepGeo(g.dt); life.step(g.dt, lifeInputs(sim)); sim.applyLifeExchange(life.drainExchange(), g.dt / 31557600); }
      const s = life.stats();
      expect(s.bio.lineages).toBe(0);
      expect(Number.isFinite(s.bio.biomass)).toBe(true);
    }
  }, 120000);
});
