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
import { BIO_PARAMS, kineticsOf, mutBase, mutMeta, MUT_KIND } from '../src/life/biosphere';
import { G, GI, PATH_OF_MODE } from '../src/life/genome';
import { Rng } from '../src/sim/rng';
void RK; void RC; void ELEMS; void SPECIES; void S_COUNT;
type El = Element; void (0 as unknown as El);

// Phase 2-12A：チャッピーのレビュー（引き継ぎ・修正指示、対象 f22ddd3）の項目 1〜3 の回帰テスト（項目 5 は tests/phase212a.test.ts）
type Priv = { nCp: Uint8Array; nQ: Float32Array; newRecord(parent: number, t: number, cell: number, mode: number, tr: ArrayLike<number>, hyp: number): number; setSlot(k: number, row: number, mode: number): void; roots(): Float64Array; mergeable(i: number, k: number, root: Float64Array): boolean; mutant(j: number, t: number, r: Rng, e: BioEnv): void };
function seedL(b: Biosphere, e: BioEnv, mode: number, traits: Partial<Record<keyof typeof T, number>> = {}) {
  const j = b.found(0, 0, 2, mode, true, e);
  for (const [k, v] of Object.entries(traits)) b.traits[j * NT + T[k as keyof typeof T]] = v;
  b.syncGenomeFromTraits(j);
  return j;
}
/** 系統 j の子を、部品を書きかえて直接つくる（変異の乱数を通さない検証用） */
function child(b: Biosphere, j: number, edit: (cp: Uint8Array, q: Float32Array) => void) {
  const p = b as unknown as Priv;
  p.nCp.set(b.gcp.subarray(j * G, j * G + G)); p.nQ.set(b.gq.subarray(j * G, j * G + G)); edit(p.nCp, p.nQ);
  let k = -1; for (let x = 0; x < LMAX; x++) if (b.slot[x] < 0) { k = x; break; }
  const row = p.newRecord(b.idOf(j), 0, 0, b.mode[j], b.traits.subarray(j * NT, j * NT + NT), 2);
  p.setSlot(k, row, b.mode[j]);
  return k;
}

describe('項目1：系統をまとめる処理は、遺伝情報と祖先の区別を失わない', () => {
  it('重複の数が違う系統・創始の違う系統はまとめない。同じ創始の子孫で部品のコピー数がすべて同じときだけまとめられる', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }), b = new Biosphere(1, e.area), p = b as unknown as Priv;
    const A = seedL(b, e, 3, { heat: 0.3 });
    const dup = child(b, A, cp => { cp[GI.hsp] = 2; });          // 耐熱の部品が重複した子（有無は同じ）
    const same = child(b, A, (_cp, q) => { q[GI.hsp] += 0.01; }); // 質だけ少し違う子
    const C = seedL(b, e, 3, { heat: 0.3 });                     // 別の場所・時に独立に生まれた系統（部品は A と同じ）
    const root = p.roots();
    expect(root[A]).toBe(b.idOf(A)); expect(root[dup]).toBe(b.idOf(A)); expect(root[C]).toBe(b.idOf(C));
    expect(p.mergeable(A, dup, root)).toBe(false);  // 以前は有無だけを見てまとめ、重複の情報を失った
    expect(p.mergeable(A, same, root)).toBe(true);
    expect(p.mergeable(A, C, root)).toBe(false);    // 以前の最後の手段は、部品も祖先も見ずにまとめた
  });

  it('記録の枠がいっぱいでも、独立に生まれた系統どうしはまとめない（まとめた記録 = 原因 4 が残らない）。まとめた系統の記録は部品・変異の種類を保つ', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150, org: 5 }), b = new Biosphere(1, e.area);
    for (let x = 0; x < LMAX; x++) seedL(b, e, 3, { heat: 0.3 });
    expect(b.slot.every(s => s >= 0)).toBe(true);
    seedL(b, e, 3, { heat: 0.3 }); // 33 番目
    const tree = b.tree();
    expect(tree.filter(r => r.cause === 4).length).toBe(0);
    // 同じ創始の子孫どうしはまとめられ、まとめた記録の部品と種類は残る
    const b2 = new Biosphere(1, e.area);
    const A = seedL(b2, e, 3, { heat: 0.3 });
    for (let x = 1; x < LMAX; x++) child(b2, A, cp => { cp[GI.hsp] = 1 + (x % 3); }); // 3 種類のコピー数
    for (let x = 0; x < LMAX; x++) if (b2.slot[x] >= 0) b2.bio[x] = 1e-6 * (x + 1);
    const p2 = b2 as unknown as Priv;
    p2.mutant(A, 1, new Rng([1, 2, 3, 4]), e);
    const merged = b2.tree().filter(r => r.cause === 4);
    expect(merged.length).toBe(1);
    const into = b2.tree().find(r => r.id === merged[0].mergedInto)!;
    expect(merged[0].genes).toEqual(into.genes); // 同じコピー数の系統にだけまとめた
  });
});

describe('項目2：必須の機能の欠損と繁殖の能力', () => {
  it('細胞分裂・複製・たんぱく質合成・ATP 合成酵素・いまの代謝の主な経路のどれかを失うと増えられない（以前は ATP 合成酵素を失うとかえって速く増えた）', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }), b = new Biosphere(1, e.area);
    const A = seedL(b, e, 3, { fid: 0.6, rate: 0.5, eff: 0.3 });
    const r0 = kineticsOf(b.traits, A * NT, 3, b.gcp, b.gq, A * G).rmax;
    expect(r0).toBeGreaterThan(0);
    for (const g of [GI.div, GI.pol, GI.trl, GI.atp, PATH_OF_MODE[3]]) {
      const k = child(b, A, cp => { cp[g] = 0; });
      b.gq[k * G + g] = 0; b.syncPhenotype(k);
      expect(kineticsOf(b.traits, k * NT, 3, b.gcp, b.gq, k * G).rmax).toBe(0);
      // 質が下がるだけなら増えられる（遅くなる）
      const k2 = child(b, A, (_cp, q) => { q[g] = 0.1; }); b.syncPhenotype(k2);
      const r2 = kineticsOf(b.traits, k2 * NT, 3, b.gcp, b.gq, k2 * G).rmax;
      expect(r2).toBeGreaterThan(0);
    }
    // 潜在の経路（いまの代謝で使わない）を失っても増えられる
    const k3 = child(b, A, cp => { cp[GI.p_ferm] = 0; }); b.syncPhenotype(k3);
    expect(kineticsOf(b.traits, k3 * NT, 3, b.gcp, b.gq, k3 * G).rmax).toBeGreaterThan(0);
  });
});

describe('項目3：水平伝播と光合成の能力の変化が同時に起きても、変異の種類と相手の記録が残る', () => {
  it('酸素を出さない光合成の系統が、水の酸化の部品を水平伝播で受け取って酸素を出す光合成になる：種類は「水平伝播＋代謝の型の変化」、相手の番号も残る', () => {
    const keep = { ...BIO_PARAMS }, P = BIO_PARAMS as unknown as Record<string, number>;
    P.P_DEL = 0; P.P_DUP = 0; P.P_HGT = 1; P.P_NEO = 0; P.P_POINT_GENE = 0;
    try {
      const e = makeEnv(1, { h2: 0.1, par: 150 }), b = new Biosphere(1, e.area), p = b as unknown as Priv;
      const R = seedL(b, e, 3, { heat: 0.3 });
      const D = child(b, R, (cp, q) => { cp[GI.woc] = 1; q[GI.woc] = 0.9; }); // 相手：水の酸化の部品だけが違う
      b.mode[D] = 5; b.syncPhenotype(D);
      b.bio[R] = 1e-3; b.bio[D] = 1e-3;
      const before = new Set(b.tree().map(r => r.id));
      p.mutant(R, 10, new Rng([5, 6, 7, 8]), e);
      const born = b.tree().filter(r => !before.has(r.id));
      expect(born.length).toBe(1);
      const x = born[0];
      expect(x.mode).toBe(5);
      expect(x.kind).toBe(-15);
      expect(mutBase(x.kind!)).toBe(-5); expect(mutMeta(x.kind!)).toBe(true);
      expect(MUT_KIND[x.kind!]).toContain('水平伝播');
      expect(x.donor).toBe(b.idOf(D));
      expect(x.genes![GI.woc]).toBe(1);
      expect(x.parent).toBe(b.idOf(R));
    } finally { Object.assign(BIO_PARAMS, keep); }
  });
});

// ───────── S12.1 再レビュー（対象 5ae23f3）の項目 1・2 の回帰テスト（S12.2） ─────────
import { CAUSE_CAPDROP, CAUSES } from '../src/life/biosphere';
import { F_FUNC, Q_MERGE, essentialGenes, essentialFactor, hasEssentials } from '../src/life/genome';

describe('再レビュー項目1：質や直近の祖先の違う生きている系統はまとめない。枠の上限で除いた系統は自然の絶滅と区別する', () => {
  it('同じ創始・同じコピー数でも、部品の質の差が Q_MERGE を超える系統、直近の祖先が違う系統（いとこ）はまとめない', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }), b = new Biosphere(1, e.area), p = b as unknown as Priv;
    const A = seedL(b, e, 3, { heat: 0.3 });
    const s1 = child(b, A, (_cp, q) => { q[GI.hsp] += Q_MERGE / 2; });   // 兄弟：質の差が小さい
    const s2 = child(b, A, (_cp, q) => { q[GI.hsp] += 0.1; });           // 兄弟：質の差が大きい（点変異 1 回ぶんの大きさ）
    const g1 = child(b, s1, () => {});                                   // s1 の子（A の孫）
    const g2 = child(b, s2, (_cp, q) => { q[GI.hsp] -= 0.1; });           // s2 の子：部品は A・g1 とまったく同じだが別の枝
    const root = p.roots();
    expect(p.mergeable(A, s1, root)).toBe(true);    // 親と子・質の差が小さい
    expect(p.mergeable(A, s2, root)).toBe(false);   // 質の差が大きい
    expect(p.mergeable(s1, g1, root)).toBe(true);   // 親と子・同じ部品
    expect(p.mergeable(g1, g2, root)).toBe(false);  // いとこ：部品は同じでも直近の祖先が違う
    expect(p.mergeable(A, g1, root)).toBe(false);   // 祖父母と孫：直近の祖先ではない
  });

  it('記録の枠がいっぱいのとき、希少な系統を除くのは原因 10（枠の上限）として記録し、自然の遺伝的浮動（原因 3）と区別する。除いた量は死骸に移り元素は保存される', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150, org: 5 }), b = new Biosphere(1, e.area);
    for (let x = 0; x < LMAX; x++) seedL(b, e, 3, { heat: 0.3 });  // すべて独立に生まれた系統（まとめられない）
    for (let x = 0; x < LMAX; x++) b.bio[x] = 1e-30;               // 少数（除かれる確率 ≈ 1）
    const necro0 = b.necro[0], bio0 = b.bio.reduce((a, v) => a + v, 0);
    seedL(b, e, 3, { heat: 0.3 });
    const tree = b.tree(), dropped = tree.filter(r => r.cause === CAUSE_CAPDROP);
    expect(dropped.length).toBe(1);
    expect(tree.filter(r => r.cause === 3).length).toBe(0);
    expect(CAUSES[CAUSE_CAPDROP]).toContain('枠');
    expect(b.summary(false).cap.drops).toBe(1);
    expect(b.necro[0] - necro0).toBeCloseTo(bio0 / LMAX, 40); // 除いた系統の量は死骸へ（消さない。元素の保存は下の感度のテストで計算の台帳と比べる）
  });

  it('枠の数の感度：枠を 8・16・32 にしても元素は保存され、枠の不足（まとめた・除いた・作れなかった回数）は台帳に残る。使う枠は上限を越えない', () => {
    const res: { lim: number; biomass: number; lineages: number; merges: number; drops: number; full: number; err: number }[] = [];
    for (const lim of [8, 16, 32]) {
      const e = makeEnv(2, { h2: 0.1, par: 150, connected: true }); e.seed = 'cap-sens'; e.prodN.fill(1e-5); e.T[0] = 328; e.T[1] = 293;
      const b = new Biosphere(2, e.area); b.slotLimit = lim;
      seedL(b, e, 1, { heat: 0.8 }); const R = b.found(1, 0, 2, 3, true, e); b.syncGenomeFromTraits(R);
      for (let i = 0; i < 800; i++) { b.step(1000, i * 1000, e); for (let j = lim; j < LMAX; j++) expect(b.slot[j]).toBe(-1); }
      const s = b.summary(true);
      res.push({ lim, biomass: s.biomass, lineages: s.lineages, merges: s.cap.merges, drops: s.cap.drops, full: s.cap.full, err: s.error });
    }
    console.log('枠の数の感度：' + res.map(r => `枠 ${r.lim}：生物量 ${r.biomass.toExponential(3)}・系統 ${r.lineages}・まとめた ${r.merges}・除いた ${r.drops}・作れなかった ${r.full}・元素の誤差 ${r.err.toExponential(1)}`).join(' ／ '));
    for (const r of res) { expect(r.err).toBeLessThan(1e-9); expect(r.lineages).toBeLessThanOrEqual(r.lim); }
    // 枠が少ないほど不足が多い（隠さずに数える）
    const short = (r: typeof res[0]) => r.merges + r.drops + r.full;
    expect(short(res[0])).toBeGreaterThan(0);
    expect(short(res[0])).toBeGreaterThanOrEqual(short(res[2]));
  });
});

describe('再レビュー項目2：必須の機能の働き（質）と、機能の喪失・効率のトレードオフの区別。代謝の型ごとの必須の部品', () => {
  it('ATP 合成酵素は化学浸透の型でだけ必須（発酵は基質レベルのリン酸化で ATP を得る）', () => {
    expect(essentialGenes(0)).not.toContain(GI.atp);
    for (let m = 1; m < 10; m++) expect(essentialGenes(m)).toContain(GI.atp);
    for (let m = 0; m < 10; m++) for (const g of [GI.div, GI.pol, GI.trl, PATH_OF_MODE[m]]) expect(essentialGenes(m)).toContain(g);
  });

  it('どの代謝の型でも、各必須の部品の質 0 で増えられず、微小な質（F_FUNC の 1/5）で大きく遅く、ふつうの質で元の速さ。維持のエネルギーは機能を失っても払う', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 });
    for (let m = 0; m < 10; m++) {
      const b = new Biosphere(1, e.area);
      const A = seedL(b, e, m, { fid: 0.6, rate: 0.5, eff: 0.3 });
      b.mode[A] = m; b.syncPhenotype(A);
      const k0 = kineticsOf(b.traits, A * NT, m, b.gcp, b.gq, A * G);
      expect(k0.rmax).toBeGreaterThan(0);
      expect(hasEssentials(b.gcp, A * G, m)).toBe(true);
      for (const g of essentialGenes(m)) {
        const at = (qv: number) => { const k = child(b, A, (_cp, q) => { q[g] = qv; }); b.mode[k] = m; b.syncPhenotype(k); const r = kineticsOf(b.traits, k * NT, m, b.gcp, b.gq, k * G); b.slot[k] = -1; return r; };
        const z = at(0), tiny = at(F_FUNC / 5);
        expect(z.rmax).toBe(0);                                  // 機能の喪失（以前は質 0 でもコピーがあれば増えられた）
        expect(tiny.rmax).toBeGreaterThan(0);
        expect(tiny.rmax).toBeLessThan(0.25 * k0.rmax);          // 最低限の働きを下回ると比例して失われる
        expect(z.maint).toBeGreaterThan(0.5 * k0.maint);         // 増えられなくても維持のエネルギーは払う（減っていく。形質の投資の分だけ少し変わる）
        expect(z.death).toBeGreaterThan(0);
      }
    }
  });

  it('ATP 合成酵素の質が下がると：最低限以上では速さと収率のトレードオフ（速いが収率が低い）、最低限未満では化学浸透の型は増えられなくなる。発酵は増えられる', () => {
    const e = makeEnv(1, { h2: 0.1, par: 150 }), b = new Biosphere(1, e.area);
    for (const m of [3, 0]) {
      const A = seedL(b, e, m, { fid: 0.6, rate: 0.5, eff: 0.3 });
      const at = (qv: number) => { const k = child(b, A, (_cp, q) => { q[GI.atp] = qv; }); b.syncPhenotype(k); const r = kineticsOf(b.traits, k * NT, m, b.gcp, b.gq, k * G); b.slot[k] = -1; return r; };
      const hi = at(0.3), mid = at(0.1), lo = at(0.01), z = at(0);
      expect(mid.rmax).toBeGreaterThan(hi.rmax); expect(mid.Y).toBeLessThan(hi.Y); // 効率の違い（Pfeiffer et al. 2001）
      if (m === 3) { expect(lo.rmax).toBeLessThan(mid.rmax); expect(z.rmax).toBe(0); }
      else { expect(z.rmax).toBeGreaterThan(0); expect(essentialFactor(b.gcp, b.gq, A * G, 0)).toBe(1); }
    }
  });

  it('計算の中で：化学浸透の型（酸素を出さない光合成）は ATP 合成酵素の質 0 で減り、ふつうの質では増える（代謝の流れ：取り込んだ炭素）', () => {
    const grow = (qAtp: number) => {
      const e = makeEnv(1, { h2: 0.1, par: 150 }); e.prodN.fill(1e-5); const b = new Biosphere(1, e.area);
      const A = seedL(b, e, 3, { fid: 0.9, rate: 0.5, eff: 0.3 });
      b.gq[A * G + GI.atp] = qAtp; b.syncPhenotype(A);
      const B0 = b.totals()[A];
      for (let i = 0; i < 5; i++) b.step(10, i * 10, e);
      return { ratio: b.totals()[A] / B0, growth: b.rates.growth, err: b.conservationError() };
    };
    const ok = grow(0.3), lost = grow(0);
    expect(ok.ratio).toBeGreaterThan(1);
    expect(lost.ratio).toBeLessThan(1);
    expect(lost.growth).toBe(0);
    expect(ok.err).toBeLessThan(1e-9); expect(lost.err).toBeLessThan(1e-9);
  });
});
