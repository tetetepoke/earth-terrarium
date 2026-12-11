import { describe, expect, it } from 'vitest';
import { Biosphere, LMAX, NT, RK, RC, T, type BioEnv } from '../src/life/biosphere';
import { ELEMS, SP, SPECIES, S_COUNT, type Element } from '../src/life/species';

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
import { BIO_PARAMS, kineticsOf, MUT_KIND, mutBase } from '../src/life/biosphere';
import { G, GI } from '../src/life/genome';

// Phase 2-12A：遺伝と自然淘汰の検証（小さな人工の環境で、現象が自然に起きるかを見る。結果を強制しない）
void RK; void RC; void ELEMS; void SPECIES; void S_COUNT; void LMAX; void MUT_KIND;
type El = Element; void (0 as unknown as El);

/** 系統 j を創始し、形質を書いて遺伝の部品を作る */
function seed(b: Biosphere, e: BioEnv, mode: number, traits: Partial<Record<keyof typeof T, number>>, cell = 0) {
  const j = b.found(cell, 0, 2, mode, true, e);
  for (const [k, v] of Object.entries(traits)) b.traits[j * NT + T[k as keyof typeof T]] = v;
  b.syncGenomeFromTraits(j);
  return { j, id: b.idOf(j) };
}
/** 記録から、ある系統の子孫（自分を含む）の集まり */
function family(b: Biosphere, rootId: number) {
  const tree = b.tree(), byId = new Map(tree.map(r => [r.id, r]));
  const isDesc = (id: number) => { let cur = id, g = 0; while (cur > 0 && g++ < 5000) { if (cur === rootId) return true; cur = byId.get(cur)?.parent ?? 0; } return false; };
  return new Set(tree.filter(r => isDesc(r.id)).map(r => r.id));
}
/** 生きている系統の、ある集まりのバイオマスの合計 */
function biomassOf(b: Biosphere, ids: Set<number>) {
  const t = b.totals(); let s = 0; for (let j = 0; j < LMAX; j++) if (b.slot[j] >= 0 && ids.has(b.idOf(j))) s += t[j]; return s;
}
const run = (b: Biosphere, e: BioEnv, n: number, dt = 1000, t0 = 0) => { for (let i = 0; i < n; i++) b.step(dt, t0 + i * dt, e); return t0 + n * dt; };

describe('Phase 2-12A：自然淘汰', () => {
  it('環境に適応した生物が増える（70 ℃の湖で耐熱性の高い系統の子孫が多くなる）', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }); e.T.fill(343); const b = new Biosphere(1, e.area);
    const A = seed(b, e, 3, { heat: 0.8 }), B = seed(b, e, 3, { heat: 0.05 });
    run(b, e, 300);
    expect(biomassOf(b, family(b, A.id))).toBeGreaterThan(10 * biomassOf(b, family(b, B.id)));
  });

  it('不要な機能を失った生物が有利になる（使わない部品のコピーを多く持つ系統より、持たない系統の子孫が多くなる）', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }); const b = new Biosphere(1, e.area);
    const A = seed(b, e, 3, {}), B = seed(b, e, 3, {});
    // B：紫外線の無い湖で、紫外線への耐性・アルカリ・浸透圧の部品を 4 コピーずつ（質 1）持つ
    for (const g of [GI.uvr, GI.alk, GI.osmo]) { b.gcp[B.j * G + g] = 4; b.gq[B.j * G + g] = 1; }
    b.syncPhenotype(B.j);
    run(b, e, 300);
    expect(biomassOf(b, family(b, A.id))).toBeGreaterThan(biomassOf(b, family(b, B.id)));
    // 子孫の部品のコピーの総数は、B の初め（14＋9）より減る方向（欠損が有利）
    const kb = kineticsOf(b.traits, B.j * NT, 3, b.gcp, b.gq, B.j * G), ka = kineticsOf(b.traits, A.j * NT, 3, b.gcp, b.gq, A.j * G);
    expect(kb.maint).toBeGreaterThan(ka.maint);
  });

  it('環境が変わると優勢な生物が入れ替わる（冷たい湖 → 熱い湖）', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }); e.T.fill(278); const b = new Biosphere(1, e.area);
    const C = seed(b, e, 3, { cold: 0.8 }), H = seed(b, e, 3, { heat: 0.8 });
    let t = run(b, e, 300);
    const fc = family(b, C.id), fh = family(b, H.id);
    expect(biomassOf(b, fc)).toBeGreaterThan(biomassOf(b, fh));
    e.T.fill(345);
    t = run(b, e, 300, 1000, t);
    expect(biomassOf(b, family(b, H.id))).toBeGreaterThan(biomassOf(b, family(b, C.id)));
  });

  // 次の2つは、変異の乱数で結果が変わる現象（1つの乱数の種で起きる・起きないを確かめるのは再現性の確認で、自然淘汰の検証にならない）。
  // S12.2（チャッピーの再レビュー項目4）：判定の基準は結果を見る前に決めた（docs/LIFE_ENGINE.md「確率的な現象の判定」）。
  // ・校正に使った 16 通りの種（SEEDS）とは別の、独立した 64 通りの種（div-ind-0〜63・hgt-ind-0〜63）で判定する
  // ・判定：起きた割合の Wilson の信頼区間（片側 95%）の下限が、事前に決めた値（分かれる 0.10・水平伝播で広がる 0.40）を超える
  // ・これは「起きる割合が十分ある」ことの検定で、修正の前後で割合が同じ（同等性）ことの証明ではない（前後の比較は scripts/compare-evolution-rates.mts）
  // ・仕組みそのもの（環境に合う系統が増える・不要な部品を失う方が有利など）は、上の固定の条件のテストで確かめる
  const N_IND = 64;
  const DIV_SEEDS = Array.from({ length: N_IND }, (_, i) => `div-ind-${i}`), HGT_SEEDS = Array.from({ length: N_IND }, (_, i) => `hgt-ind-${i}`);
  /** Wilson のスコア信頼区間の下限（片側 95%：z = 1.645） */
  const wilsonLo = (k: number, n: number, z = 1.645) => { const p = k / n, d = 1 + z * z / n; return (p + z * z / (2 * n) - z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; };
  it('同じ祖先から、違う環境で違う特徴の子孫に分かれる（一つの湖に広がった後、二つに分かれて片方だけゆっくり熱くなる）：独立した乱数の種 64 通りで、起きる割合の下限が事前の基準を超える', () => {
    // 25 ℃の湖でつながっている間に広がり、その後、地形で二つの湖に隔てられて、温度が変わる（地理的な隔離。隣のセルの拡散は約1年で混ざるので、
    // つながったままでは同じ集団になる）
    const trial = (sd: string) => {
      const e = makeEnv(2, { h2: 0.1, par: 150, connected: true }); e.T.fill(298); e.seed = sd; const b = new Biosphere(2, e.area);
      const F = seed(b, e, 3, { heat: 0.3, cold: 0.15 });
      run(b, e, 20);
      e.neighbors.fill(-1);
      // 温度は 100 万年かけてゆっくり変わる（片方 25 → 70 ℃、もう片方 25 → 15 ℃）。その後 50 万年そのまま
      let t = 20000;
      for (let k = 1; k <= 100; k++) { e.T[0] = 298 + 45 * k / 100; e.T[1] = 298 - 10 * k / 100; t = run(b, e, 10, 1000, t); }
      run(b, e, 500, 1000, t);
      const heatAt = (c: number) => { let s = 0, w = 0; for (let j = 0; j < LMAX; j++) { if (b.slot[j] < 0) continue; const v = b.bio[c * LMAX + j]; s += v * b.traits[j * NT + T.heat]; w += v; } return s / Math.max(1e-300, w); };
      const top = (c: number) => { let jb = -1, vb = 0; for (let j = 0; j < LMAX; j++) if (b.slot[j] >= 0 && b.bio[c * LMAX + j] > vb) { vb = b.bio[c * LMAX + j]; jb = j; } return jb < 0 ? 0 : b.idOf(jb); };
      const fam = family(b, F.id), t0 = top(0), t1 = top(1);
      // 熱い湖では耐熱性が創始（0.3）より上がり、涼しい湖より高い。どちらの湖のいちばん多い系統も創始の系統の子孫で、別の系統。共通祖先をたどれる
      // （熱い湖の集団が適応できずに絶滅することもある：変異は環境に合わせて起きないため）
      return heatAt(0) > 0.4 && heatAt(0) > heatAt(1) && t0 > 0 && t1 > 0 && fam.has(t0) && fam.has(t1) && t0 !== t1 && fam.has(b.commonAncestor([t0, t1]));
    };
    const ok = DIV_SEEDS.filter(trial).length;
    console.log(`分かれた割合（独立の種）：${ok}/${N_IND}・片側95%の下限 ${wilsonLo(ok, N_IND).toFixed(3)}（事前の基準 > 0.10）`);
    // 熱い湖の集団は、耐熱の変異が間に合わずに絶滅することも多い。分かれるのは確率的な現象なので、起きる割合が十分あること（下限 > 0.10）を見る
    expect(wilsonLo(ok, N_IND)).toBeGreaterThan(0.10);
  });

  it('水平伝播で新しい能力が広がる（熱い湖と涼しい湖：熱い湖のアセトゲン型から耐熱の部品を受け取った光合成の系統が、熱い湖で増える）：独立した乱数の種 64 通りで、起きる割合の下限が事前の基準を超える', () => {
    const P0 = BIO_PARAMS.P_HGT;
    (BIO_PARAMS as { P_HGT: number }).P_HGT = 0.5; // 仕組みの検証のため、変異体のうち水平伝播の割合を上げる（既定 0.1）
    try {
      let recorded = 0;
      const trial = (sd: string) => {
        const e = makeEnv(2, { h2: 0.1, par: 150, connected: true }); e.seed = sd; e.prodN.fill(1e-5); e.T[0] = 328; e.T[1] = 293;
        const b = new Biosphere(2, e.area);
        const D = seed(b, e, 1, { heat: 0.8 }, 0); // 熱い湖：耐熱性の高いアセトゲン型
        const R = seed(b, e, 3, { heat: 0 }, 1);   // 涼しい湖：耐熱の部品を持たない光合成の系統
        run(b, e, 1500);
        const tree = b.tree(), byId = new Map(tree.map(r => [r.id, r])), fr = family(b, R.id), fd = family(b, D.id);
        // 受け手の系統で、親が持たない耐熱の部品を、供与側の系統から水平伝播で受け取った記録（代謝の型の変化と同時のときも水平伝播として数える）
        const got = tree.filter(r => fr.has(r.id) && mutBase(r.kind ?? 0) === -5 && byId.has(r.parent) && (r.genes?.[GI.hsp] ?? 0) > 0 && (byId.get(r.parent)!.genes?.[GI.hsp] ?? 0) === 0);
        if (got.some(r => fd.has(r.donor ?? 0))) recorded++;
        // 熱い湖で、耐熱の部品を持つ受け手の子孫が、持たない子孫より多い
        let withH = 0, withoutH = 0;
        for (let j = 0; j < LMAX; j++) { if (b.slot[j] < 0 || !fr.has(b.idOf(j))) continue; const v = b.bio[0 * LMAX + j]; if (b.gcp[j * G + GI.hsp] > 0) withH += v; else withoutH += v; }
        return got.some(r => fd.has(r.donor ?? 0)) && withH > withoutH && withH > 0;
      };
      const ok = HGT_SEEDS.filter(trial).length;
      console.log(`水平伝播で広がった割合（独立の種）：${ok}/${N_IND}・下限 ${wilsonLo(ok, N_IND).toFixed(3)}（受け取りの記録 ${recorded}/${N_IND}・下限 ${wilsonLo(recorded, N_IND).toFixed(3)}。事前の基準 > 0.40）`);
      expect(wilsonLo(recorded, N_IND)).toBeGreaterThan(0.40);
      expect(wilsonLo(ok, N_IND)).toBeGreaterThan(0.40);
    } finally { (BIO_PARAMS as { P_HGT: number }).P_HGT = P0; }
  });

  it('栄養が足りないとき、系統の並び順で有利・不利が決まらない（先に創始した系統が N を先取りしない）', () => {
    const win = (fitFirst: boolean) => {
      const e = makeEnv(1, { h2: 0.1, par: 150 }); e.T.fill(343); const b = new Biosphere(1, e.area);
      const a = seed(b, e, 3, { heat: fitFirst ? 0.45 : 0.35, cold: 0.2 }), c = seed(b, e, 3, { heat: fitFirst ? 0.35 : 0.45, cold: 0.2 });
      run(b, e, 50);
      const fa = biomassOf(b, family(b, a.id)), fc = biomassOf(b, family(b, c.id));
      return fitFirst ? fa > fc : fc > fa; // 耐熱性の高い（70 ℃に合う）系統が勝つか
    };
    expect(win(true)).toBe(true);
    expect(win(false)).toBe(true);
  });

  it('有害な突然変異は繁殖の能力を下げる（複製の精度が下がる・細胞分裂の部品を失う）', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }); const b = new Biosphere(1, e.area);
    const A = seed(b, e, 3, { fid: 0.9, rate: 0.5 });
    const k0 = kineticsOf(b.traits, A.j * NT, 3, b.gcp, b.gq, A.j * G).rmax;
    b.gq[A.j * G + GI.pol] = 0.3; b.syncPhenotype(A.j);
    const k1 = kineticsOf(b.traits, A.j * NT, 3, b.gcp, b.gq, A.j * G).rmax;
    expect(k1).toBeLessThan(k0);
    b.gcp[A.j * G + GI.div] = 0; b.gq[A.j * G + GI.div] = 0; b.syncPhenotype(A.j);
    expect(kineticsOf(b.traits, A.j * NT, 3, b.gcp, b.gq, A.j * G).rmax).toBe(0);
    // 細胞分裂の部品の無い系統は増えられない
    const before = b.totals()[A.j];
    run(b, e, 20);
    expect(b.totals()[A.j]).toBeLessThanOrEqual(before);
  });
});

describe('Phase 2-12A：水の酸化（複雑な機能は一度に完成しない）', () => {
  it('新しく誕生する：水の酸化の部品を持たない光合成の系統では、部品は新しい機能の獲得（質 0.05）か水平伝播でしか現れず、生まれた時点で酸素を出す光合成にはならない', () => {
    const P0 = BIO_PARAMS.P_NEO;
    (BIO_PARAMS as { P_NEO: number }).P_NEO = 0.6; // 仕組みの検証のため、新しい機能の獲得の割合を上げる（既定 0.03）
    try {
      const e = makeEnv(1, { par: 150, h2s: 0, h2: 2e-3 }), b = new Biosphere(1, e.area);
      b.so4[0] = 1;
      seed(b, e, 3, { ox: 0, o2tol: 0.6 });
      run(b, e, 1500);
      const tree = b.tree(), byId = new Map(tree.map(r => [r.id, r]));
      const born = tree.filter(r => byId.has(r.parent) && (r.genes?.[GI.woc] ?? 0) > 0 && (byId.get(r.parent)!.genes?.[GI.woc] ?? 0) === 0); // 親の記録が残っているものだけ
      expect(born.length).toBeGreaterThan(0);
      for (const r of born) {
        expect([-6, -5]).toContain(r.kind);
        if (r.kind === -6) expect(r.geneQuality![GI.woc]).toBeCloseTo(0.05, 6);
        expect(r.mode).not.toBe(5);
      }
      // どの記録も、親より水の酸化の質が大きく跳ねない（点変異の標準偏差 0.07 の 6 倍まで）
      for (const r of tree) { const p = byId.get(r.parent); if (!p || r.kind === -5) continue; expect((r.geneQuality?.[GI.woc] ?? 0) - (p.geneQuality?.[GI.woc] ?? 0)).toBeLessThan(6 * BIO_PARAMS.MUT_SD + 1e-6); }
    } finally { (BIO_PARAMS as { P_NEO: number }).P_NEO = P0; }
  });
});
