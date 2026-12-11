import { describe, expect, it } from 'vitest';
import { NT, T, RK, RC, LMAX } from '../src/life/biosphere';
import { G, GI, GENES, NT_G, T_G, dose, phenotype, genomeFromTraits, genomeCost, COPY_REF } from '../src/life/genome';
import { LongRun } from '../src/runner/long-run';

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
    for (let i = 0; i < bio.regCount; i++) kinds.add(bio.reg[i * RK + RC.MERGED]);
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
    // 保存→復元で同じ続き
    const ck = r.checkpoint();
    const r2 = LongRun.restore(ck, 'test');
    for (let k = 0; k < 3; k++) { r.step(); r2.step(); }
    expect(r2.metrics().biomass).toBe(r.metrics().biomass);
    const b2 = (r2.life as unknown as { bio: { gcp: Uint8Array } }).bio;
    expect(Array.from(b2.gcp)).toEqual(Array.from(bio.gcp));
  }, 400000);
});
