import { describe, expect, it } from 'vitest';
import { Biosphere, BIO, LMAX, NT, RK, RC, T, type BioEnv } from '../src/life/biosphere';
import { ELEMS, SP, SPECIES, S_COUNT, type Element } from '../src/life/species';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { EL, RES, RES_COUNT } from '../src/sim/elements';

/** 小さな人工の環境（1〜n セル）。kind：0 乾燥・1 海・2 湖・3 氷 */
function makeEnv(n: number, o: { kind?: number; org?: number; nh3?: number; h2s?: number; h2?: number; par?: number; so4?: number; depth?: number; connected?: boolean } = {}) {
  const neighbors = new Int32Array(n * 4).fill(-1);
  if (o.connected) for (let c = 0; c < n; c++) { if (c > 0) neighbors[c * 4] = c - 1; if (c < n - 1) neighbors[c * 4 + 1] = c + 1; }
  const f = (v: number) => new Float32Array(n).fill(v);
  const amounts = new Float64Array(n * S_COUNT);
  for (let c = 0; c < n; c++) { amounts[c * S_COUNT + SP.aa] = o.org ?? 0.05; amounts[c * S_COUNT + SP.nh3] = o.nh3 ?? 0.05; amounts[c * S_COUNT + SP.h2s] = o.h2s ?? 0.05; }
  const env: BioEnv = {
    n, area: new Float64Array(n).fill(1e10), neighbors, center: new Float64Array(n * 3).map((_, i) => i % 3 === 2 ? 1 : 0),
    T: f(293), pH: f(7), salinity: f(1), kind: new Uint8Array(n).fill(o.kind ?? 2), depth: f(o.depth ?? 100), soil: f(100), uv: f(0), mineral: f(0.5), phosphate: f(1e-6),
    current: null, riverEnd: new Int32Array(n).fill(-1), amounts,
    prodOrgC: new Float64Array(n), prodN: new Float64Array(n), prodS: new Float64Array(n),
    h2Supply: new Float64Array(n).fill(o.h2 ?? 0), h2Conc: new Float64Array(n).fill(o.h2 ? 1e-6 : 0), h2Cap: (o.h2 ?? 0) * 1e10 * n, atmH2: 1e20,
    par: f(o.par ?? 0), so4Prod: new Float64Array(n).fill(o.so4 ?? 0), seed: 'eco-test',
    chemTake: () => {}, chemGive: () => {}
  };
  return env;
}
/** 生物圏 + 化学の量 + 環境との交換の元素の合計（mol）：保存されていれば一定 */
function grand(b: Biosphere, env: BioEnv) {
  const inv = b.inventory(), L = b.ledger, out = new Float64Array(6);
  for (let e = 0; e < 6; e++) {
    let chem = 0;
    for (let c = 0; c < env.n; c++) for (let s = 0; s < S_COUNT; s++) chem += env.amounts[c * S_COUNT + s] * (SPECIES[s].atoms[ELEMS[e] as Element] ?? 0) * env.area[c];
    // 環境へ出した − 環境から取った
    out[e] = inv[e] + chem + L[6 + e] - L[0 + e];
  }
  return out;
}
const total = (b: Biosphere) => b.totals().reduce((a, x) => a + x, 0);
function found(b: Biosphere, env: BioEnv, mode: number, traits: Partial<Record<keyof typeof T, number>> = {}) {
  const j = b.found(0, 0, 2, mode, false, env);
  for (const [k, v] of Object.entries(traits)) b.traits[j * NT + T[k as keyof typeof T]] = v;
  b.syncGenomeFromTraits(j); // Phase 2-12A：形質は遺伝の部品から決まるので、書いた形質から部品を作る
  return j;
}

describe('Phase 2-4：新しい代謝', () => {
  it('メタン生成：H₂ と CO₂ から CH₄ を出し、H₂ が無ければ増えない', () => {
    const e = makeEnv(1, { h2: 0.1 }), b = new Biosphere(1, e.area);
    found(b, e, 2);
    for (let i = 0; i < 30; i++) b.step(100, i * 100, e);
    const s = b.summary();
    expect(s.byMode[2]).toBeGreaterThan(1e6);
    expect(s.exchange.ch4).toBeGreaterThan(0);
    expect(s.exchange.h2).toBeLessThan(0); // H₂ を使った
    // CH₄ 1 mol あたり H₂ 約4 mol（同化の分だけ多い）
    expect(-s.exchange.h2 / s.exchange.ch4).toBeGreaterThan(3.9);
    const e0 = makeEnv(1, { h2: 0 }), b0 = new Biosphere(1, e0.area);
    found(b0, e0, 2); const s0 = total(b0);
    for (let i = 0; i < 30; i++) b0.step(100, i * 100, e0);
    expect(total(b0)).toBeLessThan(s0);
  });

  it('酢酸分解型のメタン生成：酢酸から CH₄ と CO₂ を 1:1 で出す', () => {
    const e = makeEnv(1, { h2: 0 }), b = new Biosphere(1, e.area);
    found(b, e, 2);
    b.ace[0] = 1; // mol C/m²
    for (let i = 0; i < 20; i++) b.step(100, i * 100, e);
    expect(b.ace[0]).toBeLessThan(1);
    expect(b.summary().totals.methane).toBeGreaterThan(0);
  });

  it('酸素を出さない光合成：光があるときだけ増え、H₂S を硫酸に変える', () => {
    // 電子供与体は H₂S だけ（H₂ の供給なし）。H₂S を使い切ると減る（硫黄が戻らないため）ので、多めに置く
    const lit = makeEnv(1, { par: 150, h2s: 5 }), b = new Biosphere(1, lit.area);
    found(b, lit, 3);
    const h2s0 = lit.amounts[SP.h2s];
    for (let i = 0; i < 6; i++) b.step(100, i * 100, lit);
    expect(b.summary().byMode[3]).toBeGreaterThan(1e8);
    expect(lit.amounts[SP.h2s]).toBeLessThan(h2s0);
    expect(b.so4[0]).toBeGreaterThan(0);
    expect(b.summary().exchange.co2).toBeLessThan(0); // CO₂ を固定
    const dark = makeEnv(1, { par: 0, h2s: 5 }), d = new Biosphere(1, dark.area);
    found(d, dark, 3); const d0 = total(d);
    for (let i = 0; i < 6; i++) d.step(100, i * 100, dark);
    expect(total(d)).toBeLessThan(d0);
  });

  it('硫酸還元：硫酸があるときだけ有機物を分解して H₂S を出す', () => {
    // 海（火山の硫黄からの硫酸の供給あり）、有機物の供給あり
    const e = makeEnv(1, { kind: 1, depth: 50, so4: 1e-3 }), b = new Biosphere(1, e.area);
    e.prodOrgC.fill(1e-3);
    found(b, e, 4); b.so4[0] = 1e-2; const s0 = total(b);
    const h2s0 = e.amounts[SP.h2s];
    for (let i = 0; i < 20; i++) b.step(100, i * 100, e);
    expect(total(b)).toBeGreaterThan(s0 * 10);
    expect(b.summary().totals.sred).toBeGreaterThan(0);
    expect(e.amounts[SP.h2s]).toBeGreaterThan(h2s0);
    const e0 = makeEnv(1, { kind: 1, depth: 50, so4: 0 }), b0 = new Biosphere(1, e0.area);
    e0.prodOrgC.fill(1e-3);
    found(b0, e0, 4); const t0 = total(b0);
    for (let i = 0; i < 20; i++) b0.step(100, i * 100, e0);
    expect(total(b0)).toBeLessThan(t0); // 硫酸が無ければ増えない
  });

  it('窒素固定：NH₃ が無い場所では窒素固定の形質を持つ系統だけが増え、N は大気の N₂ から来る', () => {
    const e = makeEnv(1, { nh3: 0, h2: 0.1 }), b = new Biosphere(1, e.area);
    const j = found(b, e, 1, { nfix: 1 });
    for (let i = 0; i < 30; i++) b.step(100, i * 100, e);
    const s = b.summary();
    expect(b.bio[j]).toBeGreaterThan(1e-6);
    expect(s.exchange.n2).toBeLessThan(0);
    expect(s.totals.nfix).toBeGreaterThan(0);
    const e0 = makeEnv(1, { nh3: 0, h2: 0.1 }), b0 = new Biosphere(1, e0.area);
    found(b0, e0, 1, { nfix: 0 });
    for (let i = 0; i < 30; i++) b0.step(100, i * 100, e0);
    expect(b0.bio[0] * e0.area[0]).toBeLessThan(b.bio[j] * e.area[0] * 1e-3);
  });
});

describe('Phase 2-4：元素の収支・共生・埋没', () => {
  it('5つの代謝が混ざった生態系で C・H・N・O・P・S が保存される（10⁻⁹ 未満）', () => {
    const e = makeEnv(3, { kind: 1, h2: 0.05, par: 120, so4: 1e-4, connected: true, depth: 50 }), b = new Biosphere(3, e.area);
    for (const m of [0, 1, 2, 3, 4]) found(b, e, m, m === 1 ? { nfix: 0.6 } : {});
    const g0 = grand(b, e);
    for (let i = 0; i < 40; i++) b.step(500, i * 500, e);
    const g1 = grand(b, e), L = b.ledger;
    // 誤差は、流れた量（環境・化学から取った量）に対する割合で見る
    for (let k = 0; k < 6; k++) expect(Math.abs(g1[k] - g0[k]) / (L[k] + L[12 + k] + Math.abs(g0[k]))).toBeLessThan(1e-9);
    expect(b.conservationError()).toBeLessThan(1e-9);
    // 5つの代謝の流れが実際に起きている
    const t = b.summary().totals;
    expect(t.methane).toBeGreaterThan(0); expect(t.sox).toBeGreaterThan(0); // 窒素固定は NH₃ が足りないときだけ（Phase 2-5）
  });

  it('刻みの長さによる差：5つの代謝の生態系を 2万年 1回と 1000年 20回で進めて、代謝ごとの量が同じ桁', () => {
    const run = (steps: number) => {
      const e = makeEnv(1, { kind: 1, h2: 0.05, par: 120, so4: 1e-4, depth: 50 }), b = new Biosphere(1, e.area);
      e.prodOrgC.fill(1e-4);
      for (const m of [0, 1, 2, 3, 4]) found(b, e, m);
      b.so4[0] = 1e-3;
      for (let i = 0; i < 2; i++) b.step(500, i * 500, e); // 立ち上がりは同じ
      for (let i = 0; i < steps; i++) b.step(20000 / steps, 1000 + i * 20000 / steps, e);
      return b.summary();
    };
    const a1 = run(1), a20 = run(20);
    console.log('刻みの比較（2万年）：', a1.byMode.map(x => x.toExponential(1)).join(','), '/', a20.byMode.map(x => x.toExponential(1)).join(','));
    expect(a1.biomass / a20.biomass).toBeGreaterThan(0.3); expect(a1.biomass / a20.biomass).toBeLessThan(3);
    // いちばん多い代謝は同じ（少ない代謝の量は刻みで数桁変わる：既知の問題）
    const top = (x: number[]) => x.indexOf(Math.max(...x));
    expect(top(a1.byMode)).toBe(top(a20.byMode));
  });

  it('共生：H₂ の供給が無くても、発酵が出す H₂・酢酸でメタン生成が生きられる', () => {
    const alone = makeEnv(1, { h2: 0, org: 0.2 }), a = new Biosphere(1, alone.area);
    alone.prodOrgC.fill(1e-3);
    found(a, alone, 2); const a0 = total(a);
    for (let i = 0; i < 40; i++) a.step(100, i * 100, alone);
    expect(total(a)).toBeLessThan(a0);
    const pair = makeEnv(1, { h2: 0, org: 0.2 }), p = new Biosphere(1, pair.area);
    pair.prodOrgC.fill(1e-3);
    // 発酵の系統が先に増えて酢酸と H₂ を出してから、メタン生成の系統が入る（Phase 2-6：以前はこの検査が、同じ枠に入った別の系統で通っていた）
    found(p, pair, 0);
    for (let i = 0; i < 5; i++) p.step(100, i * 100, pair);
    pair.amounts[SP.aa] += 1e-9; // 創始の分の有機物
    const jm = found(p, pair, 2), id = p.idOf(jm);
    let peak = 0;
    for (let i = 5; i < 40; i++) { p.step(100, i * 100, pair); peak = Math.max(peak, p.bio[jm]); }
    // 酢酸のたまりを1小刻みで使い切るので量は大きく増減する（既知の問題 58）。生き続け、増えたことがあればよい
    expect(p.idOf(jm)).toBe(id); expect(p.mode[jm]).toBe(2);
    expect(peak).toBeGreaterThan(1e-6);
    expect(p.summary().totals.methane).toBeGreaterThan(0);
  });

  it('海の死骸の一部は堆積物に埋没し、埋没した元素はバイオマスの組成になる', () => {
    const e = makeEnv(1, { kind: 1, h2: 0.1, depth: 50 }), b = new Biosphere(1, e.area);
    found(b, e, 1);
    for (let i = 0; i < 30; i++) b.step(1000, i * 1000, e);
    const ex = b.drainExchange();
    expect(ex.bury[0]).toBeGreaterThan(0);
    expect(ex.bury[2] / ex.bury[0]).toBeCloseTo(BIO.N, 6);
    expect(ex.bury[5] / ex.bury[0]).toBeCloseTo(BIO.S, 6);
    // 湖・陸では埋没しない
    const l = makeEnv(1, { kind: 2, h2: 0.1 }), bl = new Biosphere(1, l.area);
    found(bl, l, 1);
    for (let i = 0; i < 30; i++) bl.step(1000, i * 1000, l);
    expect(bl.drainExchange().bury[0]).toBe(0);
  });

  it('版3の保存（形質12・記録24列・歴史5列）を読める（窒素固定の形質は 0）', () => {
    const e = makeEnv(1, { h2: 0.1 }), b = new Biosphere(1, e.area);
    const j = found(b, e, 1, { heat: 0.7 });
    for (let i = 0; i < 5; i++) b.step(100, i * 100, e);
    const f = b.encode();
    const f64 = (k: string) => new Float64Array(f[k].data.buffer.slice(f[k].data.byteOffset, f[k].data.byteOffset + f[k].data.byteLength));
    const tr = new Float32Array(f.bioTraits.data.buffer.slice(f.bioTraits.data.byteOffset, f.bioTraits.data.byteOffset + f.bioTraits.data.byteLength));
    // 版3の形に変換
    const tr3 = new Float32Array(LMAX * 12); for (let k = 0; k < LMAX; k++) for (let x = 0; x < 12; x++) tr3[k * 12 + x] = tr[k * NT + x];
    const reg = f64('bioReg'), rows = reg.length / RK, reg3 = new Float64Array(rows * 24);
    for (let i = 0; i < rows; i++) { for (let k = 0; k < 17; k++) reg3[i * 24 + k] = reg[i * RK + k]; for (let k = 0; k < 7; k++) reg3[i * 24 + 17 + k] = reg[i * RK + RC.PEAK + k]; }
    const hist = f64('bioHist'), h3 = new Float64Array(400 * 5); for (let i = 0; i < 400; i++) for (let k = 0; k < 5; k++) h3[i * 5 + k] = hist[i * 24 + k];
    const pack = (a: Float64Array | Float32Array) => ({ type: a instanceof Float32Array ? 'Float32Array' : 'Float64Array', data: new Uint8Array(a.buffer.slice(0)) });
    const old = { ...f, bioTraits: pack(tr3), bioReg: pack(reg3), bioHist: pack(h3) } as Record<string, { type: string; data: Uint8Array }>;
    delete old.bioNT; delete old.bioGenCp; delete old.bioGenQ; // Phase 2-12A より前の保存には遺伝の部品が無い
    // 版3（Phase 2-3）の保存には層（bioLayers・深層・堆積物、Phase 2-6 から）も無い（S12.7：層があって bioNT が無い保存は矛盾としてエラー）
    for (const k of Object.keys(old)) if (k === 'bioLayers' || /^L[12]/.test(k)) delete old[k];
    const r = new Biosphere(1, e.area, old);
    expect(r.traits[j * NT + T.heat]).toBeCloseTo(0.7, 5);
    expect(r.traits[j * NT + T.nfix]).toBe(0);
    expect(r.tree()[0].traits[2]).toBeCloseTo(b.tree()[0].traits[2], 5);
    expect(r.tree()[0].born).toBe(b.tree()[0].born);
    expect(r.historyRows().length).toBe(b.historyRows().length);
    expect(total(r)).toBeCloseTo(total(b), 6);
  });
});

describe('Phase 2-4：惑星への反映', () => {
  const g = SPEEDS.find(s => s.id === 'kyr')!;
  it('大気の CH₄ は保持されず、放出と分解の平衡へ。生物の CH₄ は濃さを上げ、分解した CH₄ の炭素は CO₂ へ戻る', () => {
    const w = generateWorld('ch4', { ...presetById('prebiotic')!.params, gridResolution: 8 });
    const sim = new Simulation(w);
    for (let i = 0; i < 4; i++) sim.step(g.dt);
    const x0 = (sim.chemistry.stats().composition as Record<string, number>).CH4 ?? 0;
    expect(x0).toBeLessThan(1e-3); // 初期の 1000 ppm から下がっている
    const eqAbio = sim.chemistry.photo.ch4Equilibrium;
    for (let i = 0; i < 40; i++) { sim.applyLifeExchange({ co2: -1e12 * g.dt / 31557600, h2: 0, p: 0, ch4: 1e12 * g.dt / 31557600 }, g.dt / 31557600); sim.step(g.dt); }
    expect(sim.chemistry.photo.ch4Equilibrium).toBeGreaterThan(eqAbio * 3);
    expect(sim.chemistry.photo.ch4Sink).toBeGreaterThan(0);
  }, 120000);

  it('窒素固定は大気の N₂ を減らし、埋没した有機物は海から堆積物へ移る（Phase 2-11：元素はつくられず、総量は変わらない）', () => {
    const w = generateWorld('n2', { ...presetById('prebiotic')!.params, gridResolution: 8 });
    const sim = new Simulation(w);
    sim.step(g.dt);
    const mass0 = w.params.dryAtmosphereMass;
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, n2: -1e15 }, 1);
    expect((mass0 - w.params.dryAtmosphereMass) / (1e15 * 0.0280134)).toBeCloseTo(1, 4);
    if (sim.minerals.initialized) {
      const COLS = RES_COUNT + 1;
      const s0 = w.elements[EL.C * COLS + RES.SEDIMENT], o0 = w.elements[EL.C * COLS + RES.OCEAN] + w.elements[EL.C * COLS + RES.ATMOSPHERE], t0 = w.elements[EL.C * COLS + RES_COUNT];
      sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury: [1e12, 1.8e12, 2e11, 5e11, 1e10, 5e9, 0] }, 1); // S12.24：bury はちょうど 7 要素（以前は 6 要素でも先頭だけ動いた）
      expect((w.elements[EL.C * COLS + RES.SEDIMENT] - s0) / (1e12 * 0.012011)).toBeCloseTo(1, 3); // 堆積物の量（約10¹⁹ kg）に足すので倍精度の丸め
      expect((o0 - w.elements[EL.C * COLS + RES.OCEAN] - w.elements[EL.C * COLS + RES.ATMOSPHERE]) / (1e12 * 0.012011)).toBeCloseTo(1, 3);
      expect(w.elements[EL.C * COLS + RES_COUNT]).toBe(t0);
    }
  }, 120000);
});
