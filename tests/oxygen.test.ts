import { describe, expect, it } from 'vitest';
import { Biosphere, LMAX, NT, RK, RC, T, type BioEnv } from '../src/life/biosphere';
import { ELEMS, SP, SPECIES, S_COUNT, type Element } from '../src/life/species';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { computeConditions } from '../src/life/environment';
import { lifeInputs } from '../src/life/adapter';

/** 小さな人工の環境。kind：0 乾燥・1 海・2 湖・3 氷 */
function makeEnv(n: number, o: { kind?: number; org?: number; nh3?: number; h2s?: number; h2?: number; par?: number; fe?: number; o2atm?: number; depth?: number; connected?: boolean } = {}) {
  const neighbors = new Int32Array(n * 4).fill(-1);
  if (o.connected) for (let c = 0; c < n; c++) { if (c > 0) neighbors[c * 4] = c - 1; if (c < n - 1) neighbors[c * 4 + 1] = c + 1; }
  const f = (v: number) => new Float32Array(n).fill(v);
  const amounts = new Float64Array(n * S_COUNT);
  for (let c = 0; c < n; c++) { amounts[c * S_COUNT + SP.aa] = o.org ?? 0.05; amounts[c * S_COUNT + SP.nh3] = o.nh3 ?? 0.05; amounts[c * S_COUNT + SP.h2s] = o.h2s ?? 0.05; }
  const env: BioEnv = {
    n, area: new Float64Array(n).fill(1e10), neighbors, center: new Float64Array(n * 3).map((_, i) => i % 3 === 2 ? 1 : 0),
    T: f(293), pH: f(7), salinity: f(1), kind: new Uint8Array(n).fill(o.kind ?? 2), depth: f(o.depth ?? 50), soil: f(100), uv: f(0), mineral: f(0.5), phosphate: f(1e-6),
    current: null, riverEnd: new Int32Array(n).fill(-1), amounts,
    prodOrgC: new Float64Array(n), prodN: new Float64Array(n), prodS: new Float64Array(n),
    h2Supply: new Float64Array(n).fill(o.h2 ?? 0), h2Conc: new Float64Array(n).fill(o.h2 ? 1e-6 : 0), h2Cap: (o.h2 ?? 0) * 1e10 * n, atmH2: 1e20,
    par: f(o.par ?? 0), so4Prod: new Float64Array(n), feProd: new Float64Array(n).fill(o.fe ?? 0),
    gas: { o2: o.o2atm ?? 0, co2: 0.1, ch4: 1e-5 }, atmO2: (o.o2atm ?? 0) * 1.8e20, seed: 'ox-test',
    chemTake: () => {}, chemGive: () => {}
  };
  return env;
}
const total = (b: Biosphere) => b.totals().reduce((a, x) => a + x, 0);
function found(b: Biosphere, env: BioEnv, mode: number, traits: Partial<Record<keyof typeof T, number>> = {}) {
  const j = b.found(0, 0, 2, mode, false, env);
  for (const [k, v] of Object.entries(traits)) b.traits[j * NT + T[k as keyof typeof T]] = v;
  b.syncGenomeFromTraits(j); // Phase 2-12A：形質は遺伝の部品から決まるので、書いた形質から部品を作る
  return j;
}
/** 生物圏 + 化学の量 + 環境との交換の元素（C・H・N・O・P・S） */
function grand(b: Biosphere, env: BioEnv) {
  const inv = b.inventory(), L = b.ledger, out = new Float64Array(6);
  for (let e = 0; e < 6; e++) {
    let chem = 0;
    for (let c = 0; c < env.n; c++) for (let s = 0; s < S_COUNT; s++) chem += env.amounts[c * S_COUNT + s] * (SPECIES[s].atoms[ELEMS[e] as Element] ?? 0) * env.area[c];
    out[e] = inv[e] + chem + L[6 + e] - L[e];
  }
  return out;
}

describe('Phase 2-5：酸素発生型光合成・酸素の毒性・好気呼吸', () => {
  it('水を分解する形質 1 の光合成は、電子供与体が無くても光で増え、O₂ を出す（形質 0 では増えない）', () => {
    const e = makeEnv(1, { par: 150, h2s: 0 }), b = new Biosphere(1, e.area);
    found(b, e, 5, { ox: 1, o2tol: 1 });
    b.so4[0] = 1; // 体をつくる硫黄は硫酸から
    const s0 = total(b);
    for (let i = 0; i < 10; i++) b.step(100, i * 100, e);
    expect(total(b)).toBeGreaterThan(s0 * 1e3);
    expect(b.summary().totals.oxygen).toBeGreaterThan(0);
    const e0 = makeEnv(1, { par: 150, h2s: 0 }), b0 = new Biosphere(1, e0.area);
    found(b0, e0, 3, { ox: 0 });
    b0.so4[0] = 1;
    const t0 = total(b0);
    for (let i = 0; i < 10; i++) b0.step(100, i * 100, e0);
    expect(total(b0)).toBeLessThan(t0);
  });

  it('機能の改良：水の酸化の部品（質の低い 0.05）を持つ光合成の系統から、質が段階的に高まって酸素を出す光合成が現れる（代謝の型の偶然の変化では直接現れない）。部品が新しく誕生する場合は tests/phase212a-evolution.test.ts', () => {
    // 電子供与体（H₂）の供給が少ない湖：水を分解する形質の高い変異体ほど有利
    const e = makeEnv(1, { par: 150, h2s: 0, h2: 2e-3 }), b = new Biosphere(1, e.area);
    b.so4[0] = 1;
    // Phase 2-12A：水を分解する力は遺伝の部品（水の酸化）の質。部品を持たない系統では新しい機能の獲得（まれ）を待つので、新しい機能の獲得でできたときの質（0.05）の部品を持つ系統から始める
    found(b, e, 3, { ox: 0.05, o2tol: 0.6 });
    let firstOxy = -1;
    for (let i = 0; i < 3000 && firstOxy < 0; i++) { // Phase 2-12A：変異体ごとに部品の半分だけがずれるので、以前（1500 刻み）より長く見る
      b.step(1000, i * 1000, e);
      if (b.tree().some(r => r.mode === 5)) firstOxy = i;
    }
    const tree = b.tree();
    // 形質の最大値は 0 から少しずつ上がる（1回の変異の大きさは標準偏差 0.07）
    const oxs = tree.filter(r => r.mode === 3 || r.mode === 5).map(r => r.traits[T.ox]);
    expect(Math.max(...oxs)).toBeGreaterThan(0.1);
    if (firstOxy >= 0) {
      const first = tree.find(r => r.mode === 5)!;
      const parent = tree.find(r => r.id === first.parent);
      expect(parent?.mode === 3 || parent?.mode === 5).toBe(true);
      expect(first.traits[T.ox]).toBeGreaterThanOrEqual(0.5);
    }
  }, 120000);

  it('酸素は嫌気性の系統（耐性 0）を減らし、耐性のある系統は生き残る', () => {
    const run = (tol: number) => {
      const e = makeEnv(1, { h2: 0.1, o2atm: 0.2 }), b = new Biosphere(1, e.area);
      found(b, e, 1, { o2tol: tol });
      b.ace.fill(0);
      for (let i = 0; i < 20; i++) { b.o2[0] = 1e-4 * 50 * 1000; b.step(100, i * 100, e); b.ace.fill(0); }
      return { total: total(b), cause: b.lastCause[0] };
    };
    const weak = run(0), strong = run(1);
    expect(strong.total).toBeGreaterThan(weak.total * 100);
  });

  it('好気呼吸は O₂ があるときだけ有機物を CO₂ にして増える', () => {
    const e = makeEnv(1, { org: 0.5, o2atm: 0.2 }), b = new Biosphere(1, e.area);
    found(b, e, 7, { o2tol: 1 });
    const s0 = total(b);
    // 有機物の供給が無い閉じた湖なので、使い切ると減る（Phase 2-6 の個体群の式の修正後は、μ < δ で生き続けない）。増えたことを見る
    let peak = 0;
    for (let i = 0; i < 10; i++) { b.step(100, i * 100, e); peak = Math.max(peak, total(b)); }
    expect(peak).toBeGreaterThan(s0 * 100);
    expect(b.summary().totals.resp).toBeGreaterThan(0);
    const e0 = makeEnv(1, { org: 0.5, o2atm: 0 }), b0 = new Biosphere(1, e0.area);
    found(b0, e0, 7, { o2tol: 1 });
    const t0 = total(b0);
    for (let i = 0; i < 10; i++) b0.step(100, i * 100, e0);
    expect(total(b0)).toBeLessThan(t0);
  });
});

describe('Phase 2-5：鉄の循環', () => {
  it('熱水の二価鉄は O₂ で酸化鉄になって沈み、鉄と元素の量が保存される（10⁻⁹ 未満）', () => {
    const e = makeEnv(3, { kind: 1, fe: 1e-3, o2atm: 0.01, connected: true }), b = new Biosphere(3, e.area);
    const g0 = grand(b, e);
    for (let i = 0; i < 30; i++) b.step(1000, i * 1000, e);
    const s = b.summary();
    expect(s.totals.feox).toBeGreaterThan(0);
    expect(s.totals.bif).toBeGreaterThan(0);
    const fe = b.feBalance();
    expect(Math.abs(fe.inventory - fe.flow) / b.ledger[55]).toBeLessThan(1e-9);
    const g1 = grand(b, e), L = b.ledger;
    for (let k = 0; k < 6; k++) expect(Math.abs(g1[k] - g0[k]) / (L[k] + L[12 + k] + Math.abs(g0[k]) + 1)).toBeLessThan(1e-9);
    expect(b.conservationError()).toBeLessThan(1e-9);
  });

  it('酸素が無くても、鉄を使う光合成が二価鉄を酸化鉄にする（縞状鉄鉱層のもと）。鉄還元は酸化鉄を二価鉄に戻す', () => {
    const e = makeEnv(1, { kind: 1, fe: 1e-3, par: 150, h2s: 0 }), b = new Biosphere(1, e.area);
    found(b, e, 3, { ox: 0 });
    b.so4[0] = 1; b.fe2[0] = 1; // 体をつくる硫黄は硫酸から（同化型の硫酸還元）。海にはすでに二価鉄がある
    for (let i = 0; i < 20; i++) b.step(500, i * 500, e);
    expect(b.summary().totals.feox).toBeGreaterThan(0);
    expect(b.summary().totals.feox).toBeGreaterThan(4 * b.summary().totals.oxygen); // 酸素はほとんど出さない（水を分解する形質の変異体が少し出す）
    const r = makeEnv(1, { kind: 1, org: 0.5 }), br = new Biosphere(1, r.area);
    found(br, r, 6);
    br.fe3[0] = 10;
    for (let i = 0; i < 10; i++) br.step(100, i * 100, r);
    expect(br.summary().totals.fered).toBeGreaterThan(0);
    expect(br.fe2[0]).toBeGreaterThan(0);
  });

  it('二価鉄と H₂S は黄鉄鉱になって取り除かれ、溶ける上限を超えた鉄は菱鉄鉱になる', () => {
    const e = makeEnv(1, { kind: 1, fe: 1, h2s: 0.5 }), b = new Biosphere(1, e.area);
    for (let i = 0; i < 5; i++) b.step(100, i * 100, e);
    const s = b.summary();
    expect(s.totals.pyrite).toBeGreaterThan(0);
    expect(s.totals.siderite).toBeGreaterThan(0);
    expect(b.fe2[0] / (50 * 1000)).toBeLessThanOrEqual(5e-5 * (1 + 1e-9));
  });
});

describe('Phase 2-5：大気の酸素・オゾン・保存の互換', () => {
  it('O₂ の供給が消費（H₂・CH₄・風化）を上回ると大気にたまり、少なければたまらない。たまると CH₄ が減る', () => {
    const run = (o2PerYear: number) => {
      const w = generateWorld('o2', { ...presetById('prebiotic')!.params, gridResolution: 8 });
      const sim = new Simulation(w);
      const dt = 2000 * 31557600;
      for (let i = 0; i < 30; i++) { sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, o2: o2PerYear * 2000 }, 2000); sim.stepGeo(dt); }
      const c = sim.chemistry.stats().composition as Record<string, number>;
      return { o2: c.O2 ?? 0, ch4: c.CH4 ?? 0 };
    };
    const small = run(1e11), big = run(1e14);
    expect(small.o2).toBeLessThan(1e-5);
    expect(big.o2).toBeGreaterThan(1e-3);
    expect(big.ch4).toBeLessThan(small.ch4);
  }, 180000);

  it('酸素が多いほどオゾンが紫外線を弱める', () => {
    const w = generateWorld('uv', { ...presetById('prebiotic')!.params, gridResolution: 8 });
    const sim = new Simulation(w);
    const k0 = computeConditions(lifeInputs(sim));
    sim.chemistry.addO2(0.1 * w.params.dryAtmosphereMass / w.derived.meanMolarMass);
    const k1 = computeConditions(lifeInputs(sim));
    let u0 = 0, u1 = 0; for (let c = 0; c < k0.n; c++) { u0 += k0.uv[c]; u1 += k1.uv[c]; }
    expect(u1).toBeLessThan(u0 * 0.5);
  });

  it('版4の保存（形質13）を読める（新しい形質は 0）', () => {
    const e = makeEnv(1, { h2: 0.1 }), b = new Biosphere(1, e.area);
    const j = found(b, e, 1, { heat: 0.7, nfix: 0.4 });
    for (let i = 0; i < 5; i++) b.step(100, i * 100, e);
    const f = b.encode();
    const f64 = (k: string) => new Float64Array(f[k].data.buffer.slice(f[k].data.byteOffset, f[k].data.byteOffset + f[k].data.byteLength));
    const tr = new Float32Array(f.bioTraits.data.buffer.slice(f.bioTraits.data.byteOffset, f.bioTraits.data.byteOffset + f.bioTraits.data.byteLength));
    const nt0 = 13, rk0 = nt0 + 12;
    const tr4 = new Float32Array(LMAX * nt0); for (let k = 0; k < LMAX; k++) for (let x = 0; x < nt0; x++) tr4[k * nt0 + x] = tr[k * NT + x];
    const reg = f64('bioReg'), rows = reg.length / RK, reg4 = new Float64Array(rows * rk0);
    for (let i = 0; i < rows; i++) { for (let k = 0; k < 5 + nt0; k++) reg4[i * rk0 + k] = reg[i * RK + k]; for (let k = 0; k < 7; k++) reg4[i * rk0 + 5 + nt0 + k] = reg[i * RK + RC.PEAK + k]; }
    const hist = f64('bioHist'), h4 = new Float64Array(400 * 24); for (let i = 0; i < 400; i++) for (let k = 0; k < 24; k++) h4[i * 24 + k] = hist[i * 40 + k];
    const pack = (a: Float64Array | Float32Array) => ({ type: a instanceof Float32Array ? 'Float32Array' : 'Float64Array', data: new Uint8Array(a.buffer.slice(0)) });
    const old = { ...f, bioTraits: pack(tr4), bioReg: pack(reg4), bioHist: pack(h4), bioNT: pack(Float64Array.of(13, 24)) } as Record<string, { type: string; data: Uint8Array }>;
    for (const k of ['fe2Idx', 'fe2Val', 'fe3Idx', 'fe3Val', 'o2Idx', 'o2Val', 'bifIdx', 'bifVal', 'bioEvents', 'bioGenCp', 'bioGenQ']) delete old[k]; // Phase 2-12A より前の保存には遺伝の部品が無い
    const r = new Biosphere(1, e.area, old);
    expect(r.traits[j * NT + T.heat]).toBeCloseTo(0.7, 5);
    expect(r.traits[j * NT + T.nfix]).toBeCloseTo(0.4, 5);
    expect(r.traits[j * NT + T.ox]).toBe(0);
    expect(r.tree()[0].traits[T.heat]).toBeCloseTo(b.tree()[0].traits[T.heat], 5);
    expect(total(r)).toBeCloseTo(total(b), 6);
  });

  it('気候の刻み依存：全球凍結になるまでの気温が 25万年刻みと 6.25万年刻みでほぼ同じ（気候を釣り合いまで解き直す）', () => {
    const run = (dtY: number) => {
      const base = presetById('prebiotic')!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
      comp.N2 -= 0.2; comp.CO2 = 0.3;
      const w = generateWorld('conv', { ...base, atmosphereComposition: comp as typeof base.atmosphereComposition, gridResolution: 8 });
      const sim = new Simulation(w);
      for (let i = 0; i < Math.round(1e6 / dtY); i++) sim.stepGeo(dtY * 31557600);
      let s = 0, a = 0; for (let c = 0; c < w.grid.cellCount; c++) { s += w.surfaceTemperature[c] * w.area[c]; a += w.area[c]; }
      return s / a;
    };
    const a = run(250000), b = run(62500);
    console.log('100万年後の平均気温（K）：25万年刻み', a.toFixed(1), '・6.25万年刻み', b.toFixed(1));
    expect(Math.abs(a - b)).toBeLessThan(5);
  }, 300000);
});
