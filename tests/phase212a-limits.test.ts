import { describe, expect, it } from 'vitest';
import { Biosphere, CapacityExhausted, capBytes } from '../src/life/biosphere';
import { SparseRows, type SparsePool } from '../src/life/sparse-rows';
import { LongRun, type RunConfig } from '../src/runner/long-run';

// Phase 2-12A S12.9：資源の上限の表現の修正（チャッピーの S12.8 中間レビュー項目1）。
// - 疎な格納：行を広げる間は旧い行の配列が生きたまま新しい配列を確保するので、旧新同時の一時の合計を別の予算（peakMax）で保守的に判定する
// - 密な格納：初期化・保存の読み込み（decode が写す保存の配列を含む）・容量の拡張（旧＋新の同時）の確保の前に判定する
// - 不正な上限（NaN・負・0・非整数・無限・安全な整数を超える）を拒否する
// - 低い予算の境界（ちょうど上限は許し、1 つ超えると確保の前に止まる）
// どれも「容量・セル×系統に比例する格納」の予算で、OOM を防ぐ保証ではない（記録・チェックポイント・GC は含まない）。

const cfg = (over: Partial<RunConfig> = {}): RunConfig => ({ preset: 'prebiotic', seed: 'cap-a', dtYears: 1e6, N: 8, lambda: 1e-14, ...over });
const area = new Float64Array(4).fill(1);

describe('S12.9：疎な格納の旧新同時の一時の上限', () => {
  it('行を広げる間の「いまの合計＋新しい行」が peakMax を超えるなら、確保の前に止める（定常の予算に余裕があっても）', () => {
    const P: SparsePool = { allocated: 0, max: 100, peakMax: 6, peak: 0, peakTransient: 0 };
    const A = new SparseRows(2, false, P, (need) => { throw new CapacityExhausted('memory', need); });
    for (let j = 0; j < 4; j++) A.set(0, j, 1); // 行 0：領域 4（一時 0＋4 = 4）
    expect(P.allocated).toBe(4); expect(P.peakTransient).toBe(4);
    A.set(1, 0, 1); // 倍の 4 は一時 8 で超えるので、ちょうど必要な 1（一時 5）
    expect(P.allocated).toBe(5); expect(P.peakTransient).toBe(5);
    // 行 1 を 2 に広げると、定常は 5−1+2 = 6 だが一時は 5+2 = 7 で超える
    expect(() => A.set(1, 1, 1)).toThrow(CapacityExhausted);
    expect(P.allocated).toBe(5); expect(P.peakTransient).toBeLessThanOrEqual(6);
    expect(A.get(1, 1)).toBe(0); expect(A.get(1, 0)).toBe(1); // 止まる前の行は壊していない
  });
  it('ちょうど peakMax は許す', () => {
    const P: SparsePool = { allocated: 0, max: 100, peakMax: 7, peak: 0, peakTransient: 0 };
    const A = new SparseRows(2, false, P, () => { throw new Error('limit'); });
    for (let j = 0; j < 4; j++) A.set(0, j, 1);
    A.set(1, 0, 1); A.set(1, 1, 1); // 一時 5+2 = 7
    expect(P.allocated).toBe(6); expect(P.peakTransient).toBe(7);
  });
});

describe('S12.9：不正な上限の拒否', () => {
  const bad = [NaN, -1, 0, 1.5, Infinity, -Infinity, 2 ** 53, '10' as unknown as number];
  it('maxEntries・maxPeakEntries・memLimit：1 以上の安全な整数でなければ Error（黙って丸めない）', () => {
    for (const v of bad) {
      expect(() => new Biosphere(4, area, undefined, 2, { sparse: true, maxEntries: v }), `maxEntries ${String(v)}`).toThrow(/資源の上限 maxEntries/);
      expect(() => new Biosphere(4, area, undefined, 2, { sparse: true, maxPeakEntries: v }), `maxPeakEntries ${String(v)}`).toThrow(/資源の上限 maxPeakEntries/);
      expect(() => new Biosphere(4, area, undefined, 2, { memLimit: v }), `memLimit ${String(v)}`).toThrow(/資源の上限 memLimit/);
    }
    // 正しい値は通る（省略は上限なし）
    expect(new Biosphere(4, area, undefined, 2, { sparse: true, maxEntries: 1, maxPeakEntries: 1 }).spPool.peakMax).toBe(1);
    expect(new Biosphere(4, area, undefined, 2, { sparse: true, maxEntries: 9 }).spPool.peakMax).toBe(9); // 省略 = 定常の上限
  });
  it('LongRun の設定からも同じく拒否する', () => {
    expect(() => LongRun.create(cfg({ sparse: true, sparseMaxEntries: NaN }), 'test')).toThrow(/資源の上限 maxEntries/);
    expect(() => LongRun.create(cfg({ sparse: true, sparseMaxPeakEntries: -5 }), 'test')).toThrow(/資源の上限 maxPeakEntries/);
    expect(() => LongRun.create(cfg({ denseMemLimit: 0.5 }), 'test')).toThrow(/資源の上限 memLimit/);
  });
});

describe('S12.9：密な格納の初期化・拡張・読み込みの確保の前の判定', () => {
  it('初期化：容量に比例する配列の見積もりが上限を超えるなら確保せずに止める（ちょうど上限は許す）', () => {
    const need = capBytes(4, 2, false);
    expect(() => new Biosphere(4, area, undefined, 2, { memLimit: need - 1 })).toThrow(CapacityExhausted);
    expect(new Biosphere(4, area, undefined, 2, { memLimit: need }).cap).toBe(2);
    // 疎な格納は密な配列を確保しないので、この判定の対象ではない（疎は項目の予算で判定）
    expect(new Biosphere(4, area, undefined, 2, { sparse: true, memLimit: 1 }).cap).toBe(2);
  });
  it('容量の拡張：旧＋新が同時に生きている大きさで保守的に判定する（新しい大きさだけなら収まる上限でも止める）', () => {
    const oc = 2, nc = 4, both = capBytes(4, oc, false) + capBytes(4, nc, false);
    const b = new Biosphere(4, area, undefined, oc, { reference: true, memLimit: both - 1 });
    expect(capBytes(4, nc, false)).toBeLessThan(both - 1); // 新しい大きさだけなら収まる
    expect(() => (b as unknown as { grow(k: number): void }).grow(nc)).toThrow(CapacityExhausted);
    expect(b.cap).toBe(oc); // 確保していない
    const ok = new Biosphere(4, area, undefined, oc, { reference: true, memLimit: both });
    (ok as unknown as { grow(k: number): void }).grow(nc);
    expect(ok.cap).toBe(nc);
  });
  it('保存の読み込み：decode が写す保存の配列の合計も足して判定する', () => {
    const r = LongRun.create(cfg({ reference: true }), 'test');
    for (let k = 0; k < 2; k++) r.step();
    const ck = r.checkpoint();
    const b = r.life.bio, n = b.n, cap = b.cap;
    let copy = 0; for (const k in ck.life) if (k.startsWith('bio')) copy += ck.life[k].data.byteLength;
    // 容量に比例する配列だけの見積もりちょうどの上限：写す保存の配列（copy > 0）を足すと超えるので止まる
    const only = capBytes(n, cap, false);
    expect(copy).toBeGreaterThan(0);
    const re = (lim: number) => LongRun.restore({ ...structuredClone(ck), meta: { ...structuredClone(ck.meta), config: { ...ck.meta.config, denseMemLimit: lim } } }, 'test');
    expect(() => re(only)).toThrow(CapacityExhausted); // 配列だけなら収まる上限でも、写す分を足すと超える
    expect(re(only * 4 + 64 * 1024 * 1024).life.bio.cap).toBe(cap);
  }, 120000);
  it('疎な格納の読み込みも項目の予算で止まる（確保の前）', () => {
    const r = LongRun.create(cfg({ reference: true }), 'test');
    for (let k = 0; k < 2; k++) r.step();
    const ck = r.checkpoint();
    const re = (lim: number) => LongRun.restore({ ...structuredClone(ck), meta: { ...structuredClone(ck.meta), config: { ...ck.meta.config, sparse: true, sparseMaxEntries: lim } } }, 'test');
    let err: unknown = null; try { re(100); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(CapacityExhausted);
    expect((err as CapacityExhausted).what).toBe('memory');
    const ok = re(10_000_000).life.bio;
    expect(ok.spPool.allocated).toBeLessThanOrEqual(10_000_000);
    expect(ok.spPool.peakTransient).toBeLessThanOrEqual(10_000_000);
  }, 120000);
});
