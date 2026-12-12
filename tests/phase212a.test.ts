import { describe, expect, it } from 'vitest';
import { NT, T, RK, RC, LMAX } from '../src/life/biosphere';
import { G, GI, GENES, NT_G, T_G, dose, phenotype, genomeFromTraits, genomeCost, COPY_REF } from '../src/life/genome';
import { LongRun } from '../src/runner/long-run';
import { S_COUNT } from '../src/life/species';

// Phase 2-12A：遺伝の部品（genome.ts）と変異（biosphere.ts の mutant）
describe('Phase 2-12A：遺伝の部品と表現型', () => {
  it('形質の番号は生物圏と同じ（循環の import を避けて写した値）', () => {
    expect(NT_G).toBe(NT);
    expect(T_G).toEqual(T);
    for (const g of GENES) if (g.trait >= 0) expect(g.trait).toBeLessThan(NT);
  });

  it('量の効果：コピー 0 で働かず、重複で増えるが頭打ち。形質は 1 で切る', () => {
    expect(dose(0)).toBe(0); expect(dose(1)).toBe(1); expect(dose(2)).toBe(1.5); expect(dose(4)).toBeLessThan(2);
    const cp = new Uint8Array(G), q = new Float32Array(G), out = new Float32Array(NT);
    cp[GI.hsp] = 1; q[GI.hsp] = 0.4;
    phenotype(cp, q, 0, 0, out, 0); expect(out[T.heat]).toBeCloseTo(0.4, 6);
    cp[GI.hsp] = 2; phenotype(cp, q, 0, 0, out, 0); expect(out[T.heat]).toBeCloseTo(0.6, 6);
    q[GI.hsp] = 0.9; phenotype(cp, q, 0, 0, out, 0); expect(out[T.heat]).toBe(1);
    cp[GI.hsp] = 0; phenotype(cp, q, 0, 0, out, 0); expect(out[T.heat]).toBe(0);
    // 水を分解する部品は光合成の系統でだけ効く
    cp[GI.woc] = 1; q[GI.woc] = 0.7;
    phenotype(cp, q, 0, 0, out, 0); expect(out[T.ox]).toBe(0);
    phenotype(cp, q, 0, 3, out, 0); expect(out[T.ox]).toBeCloseTo(0.7, 6);
  });

  it('形質から作った部品の表現型は元の形質と同じ（創始・古い保存の読み込み）。構造のコストはコピーの総数に比例', () => {
    const tr = new Float32Array(NT); tr[T.rate] = 0.5; tr[T.fid] = 0.6; tr[T.eff] = 0.3; tr[T.upt] = 0.3; tr[T.dur] = 0.2; tr[T.heat] = 0.1;
    const cp = new Uint8Array(G), q = new Float32Array(G), out = new Float32Array(NT);
    genomeFromTraits(tr, 0, 0, cp, q, 0);
    phenotype(cp, q, 0, 0, out, 0);
    for (let x = 0; x < NT; x++) expect(out[x]).toBeCloseTo(tr[x], 6);
    expect(cp[GI.div]).toBe(1); expect(cp[GI.p_ferm]).toBe(1); expect(cp[GI.nif]).toBe(0);
    const n = cp.reduce((a, b) => a + b, 0);
    expect(genomeCost(cp, 0)).toBeCloseTo(1 + 0.01 * (n - COPY_REF), 9);
  });
});

describe('Phase 2-12A：変異・系統樹・保存則', () => {
  it('生命のいる計算で、点変異・欠損・重複・水平伝播の記録が残り、部品が記録され、共通祖先をたどれる。元素の保存と保存→復元の再現性を保つ', () => {
    const cfg = { preset: 'prebiotic', seed: 'g212', dtYears: 1e6, N: 8, lambda: 1e-14 };
    const r = LongRun.create(cfg, 'test');
    for (let k = 0; k < 60; k++) r.step();
    const bio = (r.life as unknown as { bio: { reg: Float64Array; regCount: number; gcp: Uint8Array; slot: Int32Array; commonAncestor(ids?: number[]): number; depthOf(id: number): number; conservationError(): number } }).bio;
    const kinds = new Set<number>();
    for (let i = 0; i < bio.regCount; i++) kinds.add(bio.reg[i * RK + RC.KIND]);
    expect(kinds.has(-1)).toBe(true);
    expect([-2, -4, -5, -6].some(k => kinds.has(k))).toBe(true);
    // 記録に遺伝の部品が入っている（細胞分裂の部品はどの系統にもある：創始から）
    let withDiv = 0; for (let i = 0; i < bio.regCount; i++) if (bio.reg[i * RK + RC.GCP + GI.div] > 0) withDiv++;
    expect(withDiv).toBeGreaterThan(0);
    // 生きている系統の部品
    let alive = 0; for (let j = 0; j < LMAX; j++) if (bio.slot[j] >= 0) alive++;
    expect(alive).toBeGreaterThan(0);
    // 親のある記録：子と親の共通祖先は親。生命が複数の場所で別々に生まれたときは、すべての生きている系統の共通祖先は無い（0）
    let child = -1; for (let i = bio.regCount - 1; i >= 0; i--) if (bio.reg[i * RK + RC.PARENT] > 0) { child = i; break; }
    expect(child).toBeGreaterThanOrEqual(0);
    const cid = bio.reg[child * RK + RC.ID], pid = bio.reg[child * RK + RC.PARENT];
    expect(bio.commonAncestor([cid, pid])).toBe(pid);
    expect(bio.depthOf(cid)).toBeGreaterThanOrEqual(1);
    expect(bio.commonAncestor()).toBeGreaterThanOrEqual(0);
    expect(bio.conservationError()).toBeLessThan(1e-9);
    // 保存→復元で同じ続き（レビュー項目5：遺伝子のコピー数だけでなく、質・乱数の状態・系統の記録・元素の台帳も比べる）
    type BioS = { gcp: Uint8Array; gq: Float32Array; reg: Float64Array; regCount: number; ledger: Float64Array; slot: Int32Array; layers: Record<string, unknown>[]; rngState(): number[] | null } & Record<string, unknown>;
    // S12.2（再レビュー項目5）：全体量だけでなく、各層の各セルの生物量（系統ごと）・資源（死骸・溶けた有機物・酢酸・硫酸・H₂・鉄・O₂・硝酸など）の配列も比べる
    // 保存する状態の配列（Biosphere.encode と同じ）。growth・fit（表示用の直前の値）や計算の作業用の配列は保存せず、刻みの中で計算し直すので比べない
    const STATE = ['bio', 'doc', 'ace', 'so4', 'necro', 'fe2', 'fe3', 'o2', 'no3', 'bif', 'amt'];
    // S12.3（再レビュー項目4）：以前は存在しないキーを filter で黙って除いていた。必須のキーがあり、長さが合うことを確かめてから比べる
    const n = (bio as unknown as { n: number }).n, cap = (bio as unknown as { cap: number }).cap;
    const LEN: Record<string, number> = { bio: n * cap, amt: n * S_COUNT, buriedC: n, traits: cap * NT, mode: cap, lastCause: cap };
    const arrays = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map(k => {
      if (!ArrayBuffer.isView(o[k])) throw new Error(`必須の配列 ${k} がありません`);
      const a = o[k] as Float64Array, want = LEN[k] ?? n;
      if (!['events', 'hist'].includes(k) && a.length !== want) throw new Error(`配列 ${k} の長さ ${a.length} ≠ ${want}`);
      return [k, Array.from(a)];
    }));
    const snap = (b: BioS) => ({ gcp: Array.from(b.gcp), gq: Array.from(b.gq), reg: Array.from(b.reg.subarray(0, b.regCount * RK)), ledger: Array.from(b.ledger), slot: Array.from(b.slot), rng: b.rngState(),
      layers: b.layers.map((L, l) => arrays(L, l === 0 ? STATE.filter(k => k !== 'amt') : STATE)), cellFields: arrays(b, ['buriedC', 'traits', 'mode', 'lastCause', 'events', 'hist']) });
    expect(Object.keys(snap(bio as unknown as BioS).layers[0]).length).toBe(STATE.length - 1); // 表層の化学の量は生命エンジンが持つ（amt は null。下で amounts を比べる）
    expect(Object.keys(snap(bio as unknown as BioS).layers[2]).length).toBe(STATE.length);
    const ck = r.checkpoint();
    const r2 = LongRun.restore(ck, 'test');
    const b2 = (r2.life as unknown as { bio: BioS }).bio, b1 = bio as unknown as BioS;
    expect(snap(b2)).toEqual(snap(b1)); // 復元した直後
    expect(b1.rngState()).not.toBeNull();
    for (let k = 0; k < 3; k++) { r.step(); r2.step(); }
    expect(r2.metrics().biomass).toBe(r.metrics().biomass);
    expect(snap(b2)).toEqual(snap(b1)); // 続きを計算した後も、部品・質・乱数・記録・台帳・各層の各セルの生物量と資源が一致
    // 生命エンジンの元素の出入りの台帳（L.TAKEN・L.RELEASED など）と、環境の元素の台帳
    expect(Array.from((r2.life as unknown as { ledger: Float64Array }).ledger)).toEqual(Array.from((r.life as unknown as { ledger: Float64Array }).ledger));
    expect(Array.from(r2.world.elements)).toEqual(Array.from(r.world.elements));
    // 化学進化の分子の量（セル × 分子）も、セルごとに一致
    expect(Array.from((r2.life as unknown as { amounts: Float64Array }).amounts)).toEqual(Array.from((r.life as unknown as { amounts: Float64Array }).amounts));
    expect(snap(b2).layers.length).toBe(3);
    expect(Object.keys(snap(b2).layers[1])).toEqual(expect.arrayContaining(['bio', 'necro', 'doc', 'amt']));
  }, 400000);
});

describe('Phase 2-12A：観察の画面（計算の結果だけを表示する）', () => {
  it('系統の観察の表示に、26 の部品・速さ・耐性・祖先・水平伝播の相手が出る。絶滅した系統と古い記録も表示できる', async () => {
    const { inspectorHtml, organismSvg } = await import('../src/ui/life-observe');
    const { GENES } = await import('../src/life/genome');
    const tr = new Array(15).fill(0.3); tr[11] = 1;
    const genes: number[] = GENES.map((g, i) => (i < 8 ? 1 : 0)); const gq = GENES.map(() => 0.6);
    const base = { born: 0, cell: 0, mode: 3, traits: tr, peak: 1, abundance: 0.5, cells: 2, extinct: null as number | null, cause: 0, hypothesis: 1, mergedInto: 0, alive: true, genes, geneQuality: gq, donor: 0, kind: 0 };
    const donorGenes: number[] = genes.slice(); donorGenes[8] = 2;
    const tree = [
      { ...base, id: 1, parent: 0 },
      { ...base, id: 2, parent: 0, mode: 1, genes: donorGenes },
      { ...base, id: 3, parent: 1, kind: -5, donor: 2, genes: genes.map((v, i) => (i === 8 ? 1 : v)) },
      { ...base, id: 4, parent: 3, kind: -2, alive: false, extinct: 5e6, cause: 1 }
    ];
    const h = inspectorHtml(tree[2] as never, tree as never);
    expect((h.match(/<tr class="/g) ?? []).length).toBe(26);
    expect(h).toContain('水平伝播'); expect(h).toContain('相手 #2'); expect(h).toContain('#1');
    expect(h).toContain('生きられる温度'); expect(h).toContain('維持のエネルギー');
    expect(inspectorHtml(tree[3] as never, tree as never)).toContain('絶滅');
    const old = { ...base, id: 9, parent: 0, genes: undefined, geneQuality: undefined, kind: undefined };
    expect(inspectorHtml(old as never, [old] as never)).toContain('古い記録');
    expect(organismSvg(tree[0] as never)).toContain('<polygon');
  });
});

describe('Phase 2-12A：古い保存を「読める」ことと「同じ科学の結果になる」ことは別', () => {
  it('遺伝の部品の無い保存（S11.4 以前）も読めて計算を続けられるが、科学計算の版が違うので長期計算の続きとしては引き継がない', async () => {
    const { LongRun, compatible } = await import('../src/runner/long-run');
    const cfg = { preset: 'early-ocean' as const, seed: 'g212old', dtYears: 1e6, N: 8, lambda: 1e-14 };
    const r = LongRun.create(cfg, 'test');
    for (let k = 0; k < 3; k++) r.step();
    // 読める：部品の列を消した（古い形の）生物圏を復元すると、形質から部品を作って続きを計算できる
    const bio = (r.life as unknown as { bio: InstanceType<typeof import('../src/life/biosphere').Biosphere> }).bio;
    const enc = bio.encode() as Record<string, { type: string; data: Uint8Array }>; delete enc.bioGenCp; delete enc.bioGenQ;
    const { Biosphere, NT, RK } = await import('../src/life/biosphere');
    // S12.5：現行の形式（bioNT に部品の数がある）のまま部品だけ無い保存は壊れた保存としてエラー。旧形式は bioNT に部品の数が無く、記録の行に部品の列が無い
    expect(() => new Biosphere(bio.n, bio.area, enc)).toThrow(/必須の項目が無い/);
    const f64 = (a: Float64Array) => new Float64Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength));
    const rg = f64(new Float64Array(enc.bioReg.data.buffer.slice(enc.bioReg.data.byteOffset, enc.bioReg.data.byteOffset + enc.bioReg.data.byteLength)));
    const k0 = NT + 12, rows = rg.length / RK, old = new Float64Array(rows * k0);
    for (let i = 0; i < rows; i++) old.set(rg.subarray(i * RK, i * RK + k0), i * k0);
    enc.bioReg = { type: 'Float64Array', data: new Uint8Array(old.buffer) };
    enc.bioNT = { type: 'Float64Array', data: new Uint8Array(Float64Array.of(NT, 48).buffer) };
    const b = new Biosphere(bio.n, bio.area, enc);
    expect(b.alive).toBe(bio.alive);
    expect(b.totals().reduce((x, y) => x + y, 0)).toBeCloseTo(bio.totals().reduce((x, y) => x + y, 0), 6);
    // 同じ結果とは限らない：保存の科学計算の版が古ければ、理由を示して引き継がない（混ぜた計算は再現できないため）
    const m = r.checkpoint().meta;
    const why = compatible({ ...m, scienceVersion: 'S11.4' }, cfg);
    expect(why).toContain('科学計算の版が違います');
    expect(why).toContain('S12.0');
    expect(compatible(m, cfg)).toBeNull();
  }, 240000);
});
