import { describe, expect, it } from 'vitest';
import { Biosphere, LMAX, NT, T, BIO_PARAMS, solvePop, type BioEnv } from '../src/life/biosphere';
import { ELEMS, SP, SPECIES, S_COUNT, type Element } from '../src/life/species';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { baseAlbedoField, zenithMoments } from '../src/sim/thermal';

/** 小さな人工の環境。kind：0 乾燥・1 海・2 湖・3 氷 */
function makeEnv(n: number, o: { kind?: number; org?: number; nh3?: number; h2s?: number; h2?: number; par?: number; o2atm?: number; depth?: number; T?: number; prodOrg?: number; connected?: boolean } = {}) {
  const neighbors = new Int32Array(n * 4).fill(-1);
  if (o.connected) for (let c = 0; c < n; c++) { if (c > 0) neighbors[c * 4] = c - 1; if (c < n - 1) neighbors[c * 4 + 1] = c + 1; }
  const f = (v: number) => new Float32Array(n).fill(v);
  const amounts = new Float64Array(n * S_COUNT);
  for (let c = 0; c < n; c++) { amounts[c * S_COUNT + SP.aa] = o.org ?? 0.05; amounts[c * S_COUNT + SP.nh3] = o.nh3 ?? 0.05; amounts[c * S_COUNT + SP.h2s] = o.h2s ?? 0.05; }
  const env: BioEnv = {
    n, area: new Float64Array(n).fill(1e10), neighbors, center: new Float64Array(n * 3).map((_, i) => i % 3 === 2 ? 1 : 0),
    T: f(o.T ?? 293), pH: f(7.5), salinity: f(30), kind: new Uint8Array(n).fill(o.kind ?? 1), depth: f(o.depth ?? 4000), soil: f(100), uv: f(0), mineral: f(0.5), phosphate: f(1e-6),
    current: null, riverEnd: new Int32Array(n).fill(-1), amounts,
    prodOrgC: new Float64Array(n).fill(o.prodOrg ?? 0), prodN: new Float64Array(n), prodS: new Float64Array(n),
    h2Supply: new Float64Array(n).fill(o.h2 ?? 0), h2Conc: new Float64Array(n).fill(o.h2 ? 1e-6 : 0), h2Cap: (o.h2 ?? 0) * 1e10 * n, atmH2: 1e20,
    par: f(o.par ?? 0), so4Prod: new Float64Array(n), feProd: new Float64Array(n),
    gas: { o2: o.o2atm ?? 0, co2: 0.1, ch4: 1e-5 }, atmO2: (o.o2atm ?? 0) * 1.8e20, seed: 'p26-test',
    chemTake: () => {}, chemGive: () => {}
  };
  return env;
}
function found(b: Biosphere, env: BioEnv, mode: number, traits: Partial<Record<keyof typeof T, number>> = {}) {
  const j = b.found(0, 0, 2, mode, false, env);
  for (const [k, v] of Object.entries(traits)) b.traits[j * NT + T[k as keyof typeof T]] = v;
  return j;
}
/** 生物圏 + 化学の量 + 環境との交換の元素（C・H・N・O・P・S）：保存されていれば一定 */
function grand(b: Biosphere, env: BioEnv) {
  const inv = b.inventory(), L = b.ledger, out = new Float64Array(6);
  for (let e = 0; e < 6; e++) {
    let chem = 0;
    for (let c = 0; c < env.n; c++) for (let s = 0; s < S_COUNT; s++) chem += env.amounts[c * S_COUNT + s] * (SPECIES[s].atoms[ELEMS[e] as Element] ?? 0) * env.area[c];
    out[e] = inv[e] + chem + L[6 + e] - L[e];
  }
  return out;
}

describe('Phase 2-6：気候（原因の修正）', () => {
  it('太陽の高さによる反射率：日射で重みをつけた全球平均は初期条件の値のまま、熱帯は低く高緯度は高い', () => {
    const w = generateWorld('alb', { ...presetById('modern')!.params, gridResolution: 16 });
    const f = baseAlbedoField(w), eps = w.params.axialTilt * Math.PI / 180;
    let num = 0, den = 0, eq = 0, ne = 0, po = 0, np = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      const phi = Math.asin(Math.max(-1, Math.min(1, w.grid.center[c * 3 + 1]))), z = zenithMoments(phi, eps);
      num += f[c] * z.meanMu * w.area[c]; den += z.meanMu * w.area[c];
      if (Math.abs(phi) < 0.2) { eq += f[c]; ne++; } if (Math.abs(phi) > 1.2) { po += f[c]; np++; }
    }
    expect(num / den).toBeCloseTo(w.params.surfaceAlbedo, 3);
    expect(eq / ne).toBeLessThan(w.params.surfaceAlbedo - 0.02);
    expect(po / np).toBeGreaterThan(w.params.surfaceAlbedo + 0.05);
  });

  it('現在の地球：30年後の全球平均が観測（約288 K）の ±2.5 K、赤道（±20°）と極（60°以上）の差が 30 K 以上', () => {
    const w = generateWorld('modern-p26', { ...presetById('modern')!.params, gridResolution: 16 });
    const sim = new Simulation(w), dt = SPEEDS.find(s => s.id === 'year')!.dt;
    while (w.simTime < 30) sim.step(dt);
    let s = 0, A = 0, eq = 0, ea = 0, po = 0, pa = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      const t = w.surfaceTemperature[c], a = w.area[c], lat = Math.abs(Math.asin(Math.max(-1, Math.min(1, w.grid.center[c * 3 + 1])))) * 180 / Math.PI;
      s += t * a; A += a; if (lat < 20) { eq += t * a; ea += a; } if (lat > 60) { po += t * a; pa += a; }
    }
    expect(Math.abs(s / A - 288)).toBeLessThan(2.5);
    expect(eq / ea - po / pa).toBeGreaterThan(30);
  }, 120000);
});

describe('Phase 2-6：時間の刻みによらない進化', () => {
  it('同じ環境なら、25万年×4 と 6.25万年×16 の生物圏が完全に同じ（小刻みは物理的な時間 31,250 年）', () => {
    const run = (dt: number, k: number) => {
      const e = makeEnv(3, { connected: true, h2: 0.3, prodOrg: 1e-3, par: 150, depth: 3000 }), b = new Biosphere(3, e.area);
      found(b, e, 0); found(b, e, 1); found(b, e, 3, { ox: 0.3 });
      for (let i = 0; i < k; i++) b.step(dt, (i + 1) * dt, e);
      return b;
    };
    const a = run(250000, 4), b = run(62500, 16);
    expect(a.regCount).toBe(b.regCount);
    expect(Array.from(a.totals())).toEqual(Array.from(b.totals()));
    expect(a.regCount).toBeGreaterThan(3); // 変異で新しい系統ができている
  });

  it('変異の数は物理的な時間に比例する（100万年の新しい系統の数が、刻み 1万年と 25万年で同じ桁）', () => {
    const run = (dt: number) => {
      const e = makeEnv(2, { connected: true, prodOrg: 1e-3, depth: 50, kind: 2 }), b = new Biosphere(2, e.area);
      found(b, e, 0);
      for (let t = 0; t < 1e6; t += dt) b.step(dt, t + dt, e);
      return b.regCount;
    };
    const fine = run(1e4), coarse = run(2.5e5);
    expect(fine).toBeGreaterThan(1); expect(coarse).toBeGreaterThan(1);
    expect(Math.max(fine, coarse) / Math.min(fine, coarse)).toBeLessThan(4);
  });
});

describe('Phase 2-6：個体群の式', () => {
  it('μ = 0（光が無いなど）なら、資源が多くても増えない（資源で制限される範囲から始まっても、生産は 0 以下）', () => {
    const B0 = 0.034, mu = 0, m = 0.088, d = 0.168, F = 0.00107, h = 31250;
    const r = solvePop(B0, mu, m, d, F, h, 1);
    expect(r.B1).toBeLessThan(B0);
    expect(r.B1 - B0 + d * r.intB).toBeLessThanOrEqual(1e-12); // 総生産
    // μ > δ なら資源の上限 F/(m+δ) へ
    const g = solvePop(1e-6, 5, m, d, F, h, 1);
    expect(g.B1).toBeCloseTo(F / (m + d), 6);
  });
});

describe('Phase 2-6：海の3層', () => {
  it('表層の死骸は沈み、深層と堆積物で分解される。埋没は堆積物からだけ。元素（C・H・N・O・P・S・Fe）が保存される', () => {
    const e = makeEnv(1, { par: 150, h2: 0.2, depth: 4000 }), b = new Biosphere(1, e.area);
    found(b, e, 3); found(b, e, 0);
    const g0 = grand(b, e);
    for (let i = 0; i < 20; i++) b.step(50000, (i + 1) * 50000, e);
    const g1 = grand(b, e);
    for (let k = 0; k < 6; k++) expect(Math.abs(g1[k] - g0[k])).toBeLessThan(1e-9 * Math.max(1, Math.abs(g0[k]), b.ledger[k]));
    expect(b.conservationError()).toBeLessThan(1e-9);
    const s = b.summary();
    expect(s.layerOrg[1] + s.layerOrg[2]).toBeGreaterThan(0);  // 深層・堆積物に有機物が届く
    expect(s.byLayer[0]).toBeGreaterThan(0);
    expect(b.drainExchange().bury[0]).toBeGreaterThan(0);       // 堆積物から埋没
  });

  it('酸素のある大気でも、有機物の分解が多いと深層の酸素が表層より薄くなる（深層は入れかわりでしか補給されない）', () => {
    const e = makeEnv(1, { par: 200, h2: 0, depth: 4000, o2atm: 0.2, org: 0.5, prodOrg: 0.5 }), b = new Biosphere(1, e.area);
    found(b, e, 7, { o2tol: 1 }); found(b, e, 0, { o2tol: 1 });
    for (let i = 0; i < 30; i++) b.step(31250, (i + 1) * 31250, e);
    const L = b.layers, eqConc = BIO_PARAMS.HENRY_O2 * 1e-3 * 0.2;
    const deepConc = L[1].o2[0] / ((4000 - BIO_PARAMS.H_SURF) * 1000);
    expect(deepConc).toBeLessThan(eqConc);
    expect(b.conservationError()).toBeLessThan(1e-9);
  });

  it('深層の水温は高緯度の冷たい海の水温（熱帯の表層より冷たい）', () => {
    const e = makeEnv(3, { depth: 4000 }); e.T[0] = 300; e.T[1] = 290; e.T[2] = 272;
    const b = new Biosphere(3, e.area);
    found(b, e, 0);
    b.step(1000, 1000, e);
    const envs = (b as unknown as { layerEnvs(e: BioEnv): BioEnv[] }).layerEnvs(e);
    expect(envs[1].T[0]).toBeLessThan(280);
    expect(envs[0].depth[0]).toBe(BIO_PARAMS.H_SURF);
  });

  it('海が陸になると、深層と堆積物の中身は表層へ移る（取り残さない・量は保存）', () => {
    const e = makeEnv(1, { par: 150, h2: 0.2, depth: 3000 }), b = new Biosphere(1, e.area);
    found(b, e, 3); found(b, e, 0);
    for (let i = 0; i < 4; i++) b.step(31250, (i + 1) * 31250, e);
    const g0 = grand(b, e);
    expect(b.layers[1].bio.some(x => x > 0)).toBe(true);
    e.kind[0] = 0; e.depth[0] = 0; e.soil[0] = 100; // 陸になった
    b.step(31250, 5 * 31250, e);
    expect(b.layers[1].bio.every(x => x === 0) && b.layers[2].bio.every(x => x === 0)).toBe(true);
    expect(b.layers[1].o2[0] + b.layers[2].o2[0] + b.layers[1].doc[0] + b.layers[2].necro[0]).toBe(0);
    expect(b.conservationError()).toBeLessThan(1e-9);
    void g0;
  });

  it('保存→復元で3つの層の量が戻り、続きが同じになる', () => {
    const mk = () => makeEnv(2, { connected: true, par: 150, h2: 0.2, depth: 3000 });
    const e = mk(), b = new Biosphere(2, e.area);
    found(b, e, 3); found(b, e, 0);
    for (let i = 0; i < 5; i++) b.step(31250, (i + 1) * 31250, e);
    const e2 = mk(); e2.amounts.set(e.amounts);
    const c = new Biosphere(2, e.area, b.encode());
    for (const L of [0, 1, 2]) expect(Array.from(c.layers[L].bio)).toEqual(Array.from(b.layers[L].bio));
    b.step(31250, 6 * 31250, e); c.step(31250, 6 * 31250, e2);
    expect(Array.from(c.totals())).toEqual(Array.from(b.totals()));
  });
});

describe('Phase 2-6：窒素の循環', () => {
  it('硝化：O₂ があるとアンモニアを硝酸に変えて増え、O₂ が無いと増えない', () => {
    const run = (o2: number) => {
      const e = makeEnv(1, { kind: 2, depth: 50, o2atm: o2, nh3: 0.5 }), b = new Biosphere(1, e.area);
      { const eq = BIO_PARAMS.HENRY_O2 * 1e-3 * o2 * 50 * 1000; b.o2[0] = eq; b.ledger[3] += 2 * eq * e.area[0]; } // 湖の水は大気の O₂ と釣り合っている
      const j = found(b, e, 8, { o2tol: 1 }); const B0 = b.bio[j];
      b.step(100, 100, e);
      const B1 = b.bio[j];
      for (let i = 1; i < 5; i++) b.step(100, (i + 1) * 100, e);
      return { b, j, B0, B1 };
    };
    const ox = run(0.2), an = run(0);
    expect(ox.B1).toBeGreaterThan(ox.B0 * 1e3);
    expect(ox.b.summary().pools.no3).toBeGreaterThan(0.4 * 0.5 * 1e10); // アンモニアの大部分が硝酸になった
    expect(ox.b.summary().totals.nitr).toBeGreaterThan(0);
    expect(an.B1 || 0).toBeLessThan(an.B0);
    expect(ox.b.conservationError()).toBeLessThan(1e-9);
  });

  it('脱窒：酸素の無い水で硝酸を使って有機物を分解し N₂ を大気へ返す。O₂ が多いと抑えられる', () => {
    const run = (o2: number) => {
      const e = makeEnv(1, { kind: 2, depth: 50, o2atm: o2, org: 0.3, prodOrg: 1e-2 }), b = new Biosphere(1, e.area);
      { const eq = BIO_PARAMS.HENRY_O2 * 1e-3 * o2 * 50 * 1000; b.o2[0] = eq; b.ledger[3] += 2 * eq * e.area[0]; } // 湖の水は大気の O₂ と釣り合っている
      b.no3[0] = 0.5; b.ledger[0 + 2] += 0.5 * e.area[0]; b.ledger[0 + 1] += 0.5 * e.area[0]; b.ledger[0 + 3] += 1.5 * e.area[0]; // 硝酸を外から入れたことにする
      const j = found(b, e, 9, { o2tol: 1 });
      b.step(100, 100, e); // 最初の 100 年の脱窒の量を比べる（硝酸のたまりは限られ、長く進めるとどちらも使い切る）
      return { b, j };
    };
    const an = run(0), ox = run(0.2);
    expect(an.b.summary().totals.denit).toBeGreaterThan(0);
    expect(an.b.summary().exchange.n2).toBeGreaterThan(0);      // N₂ を大気へ
    expect(ox.b.summary().totals.denit).toBeLessThan(0.1 * an.b.summary().totals.denit);
    expect(an.b.conservationError()).toBeLessThan(1e-9);
  });

  it('アンモニアが無いと硝酸を取り込み、どちらも無いときだけ窒素固定をする', () => {
    const e = makeEnv(1, { kind: 2, depth: 50, nh3: 0, org: 1e-6, prodOrg: 1e-2 }), b = new Biosphere(1, e.area);
    b.no3[0] = 0.2; b.ledger[2] += 0.2 * e.area[0]; b.ledger[1] += 0.2 * e.area[0]; b.ledger[3] += 0.6 * e.area[0];
    b.doc[0] = 1; b.ledger[0] += e.area[0]; b.ledger[1] += 2 * e.area[0]; b.ledger[3] += e.area[0]; // 硝酸を還元する有機物（DOC）
    found(b, e, 0, { nfix: 1 });
    for (let i = 0; i < 3; i++) b.step(100, (i + 1) * 100, e);
    const s = b.summary();
    expect(s.totals.no3Assim).toBeGreaterThan(0);
    expect(b.conservationError()).toBeLessThan(1e-9);
  });
});

describe('Phase 2-6：メモリ', () => {
  it('3つの層でも配列の大きさは一定（N=64 で生物圏の配列 約 80 MB 以下）', () => {
    const n = 24576, b = new Biosphere(n, new Float64Array(n).fill(1));
    let bytes = 0;
    for (const L of b.layers) for (const v of Object.values(L)) if (v && typeof v === 'object' && 'byteLength' in v) bytes += (v as ArrayBufferView).byteLength;
    expect(bytes).toBeLessThan(80 * 2 ** 20);
    expect(LMAX).toBe(32);
  });
});
