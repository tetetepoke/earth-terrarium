import { describe, expect, it } from 'vitest';
import { canon, ckHash, compareRun, parseCli, type CompareOptions } from '../scripts/lib/sparse-compare';
import { LongRun } from '../src/runner/long-run';

// Phase 2-12A S12.11（チャッピーの S12.10 レビュー項目1・2）：疎・密の厳密比較のスクリプトが失敗を検出できることの短い回帰テスト。
// 一致する計算は ok、わざと壊した計算（片方だけの値の変更・非有限値・負の在庫・許容値・未完了の復元・片方だけの停止）は失敗になる。

const base = (over: Partial<CompareOptions> = {}): CompareOptions => ({ label: 't', seed: 'cap-a', reference: false, steps: 2, N: 8, dtYears: 1e6, ...over });

describe('S12.11：比較の直列化とハッシュの対象', () => {
  it('canon は −0 と +0、NaN、±Infinity、配列の型を区別する（JSON.stringify は区別しない）', () => {
    expect(JSON.stringify(-0)).toBe(JSON.stringify(0));
    expect(canon(-0)).not.toBe(canon(0));
    expect(canon(NaN)).not.toBe(canon(null));
    expect(canon(Infinity)).not.toBe(canon(-Infinity));
    expect(canon({ a: [1, -0] })).not.toBe(canon({ a: [1, 0] }));
    expect(canon(new Float32Array([1]))).not.toBe(canon(new Uint8Array(new Float32Array([1]).buffer)));
    expect(canon({ b: 1, a: 2 })).toBe(canon({ a: 2, b: 1 }));
  });
  it('ckHash は配列の型名・長さ・メタのスカラーの −0 を区別し、config・savedAt の違いは除く', () => {
    const r = LongRun.create({ preset: 'prebiotic', seed: 'cap-a', dtYears: 1e6, N: 8, lambda: 1e-14 }, 'test');
    const ck = r.checkpoint(), h0 = ckHash(ck);
    const c1 = structuredClone(ck); c1.meta.savedAt = 'x'; c1.meta.config = { ...c1.meta.config, sparse: true }; c1.record.savedAt = 'y';
    expect(ckHash(c1)).toBe(h0);
    const k = Object.keys(ck.fields)[0];
    const c2 = structuredClone(ck); c2.fields[k] = { ...c2.fields[k], type: c2.fields[k].type + 'x' };
    expect(ckHash(c2)).not.toBe(h0);
    const c3 = structuredClone(ck); c3.meta.simTime = ck.meta.simTime === 0 ? -0 : -ck.meta.simTime;
    expect(ckHash(c3)).not.toBe(h0);
  });
});

describe('S12.11：比較のスクリプトの失敗の検出', () => {
  it('一致する計算（保存→復元の交差を含む）は失敗なし・続けた 3 刻みを毎刻み比べる', () => {
    const r = compareRun(base({ steps: 4, restoreAt: 1 }));
    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.compared).toBe(4);
    const c = r.crosses[0] as { completed: boolean; continued: { step: number; ok: boolean }[] };
    expect(c.completed).toBe(true);
    expect(c.continued.map(x => x.step)).toEqual([2, 3, 4]);
    expect(c.continued.every(x => x.ok)).toBe(true);
  }, 600000);
  it('片方だけの値の変更は比較の不一致', () => {
    const r = compareRun(base({ inject: (k, _d, s) => { if (k === 1) { const a = s.life.bio.layers[0].doc; a[0] = a[0] * 1.000001 + 1e-6; } } }));
    expect(r.ok).toBe(false);
    expect(r.failures.some(f => f.startsWith('比較の不一致'))).toBe(true);
  }, 600000);
  it('両方に同じ非有限値・負の値を入れても検出する（比較は一致しても失敗）', () => {
    const nan = compareRun(base({ steps: 1, inject: (_k, d, s) => { d.life.bio.layers[0].doc[3] = NaN; s.life.bio.layers[0].doc[3] = NaN; } }));
    expect(nan.mismatch).toBeNull();
    expect(nan.failures.some(f => f.startsWith('非有限値 doc[0]'))).toBe(true);
    const neg = compareRun(base({ steps: 1, inject: (_k, d, s) => { d.life.bio.layers[1].so4[2] = -1; s.life.bio.layers[1].so4[2] = -1; } }));
    expect(neg.mismatch).toBeNull();
    expect(neg.failures.some(f => f.startsWith('負の値 so4[1]'))).toBe(true);
  }, 600000);
  it('元素の残差の許容値超過・保存→復元の比較の未完了は失敗', () => {
    // 実際の残差を注入する：両方の生物圏の台帳の炭素の取り込みの累計を 1% ずらす（比較は一致するが、残差が許容値を超える）
    const bump = (r: LongRun) => { const L = (r.life.bio as unknown as { ledger: Float64Array }).ledger; L[0] *= 1.01; };
    const tol = compareRun(base({ steps: 1, inject: (_k, d, s) => { bump(d); bump(s); } }));
    expect(tol.mismatch).toBeNull();
    expect(tol.failures.some(f => f.startsWith('許容値超過：生物圏の台帳の残差 C'))).toBe(true);
    // 鉄の取り込みの累計を 0 にする：Biosphere.conservationError は鉄の残差を 0 とするが、在庫と正味の流れの差を隠さず失敗にする
    const fe0 = (r: LongRun) => { const b = r.life.bio, L = (b as unknown as { ledger: Float64Array }).ledger; L[55] = 0; if (!(b.feBalance().inventory > 0)) b.layers[0].fe2[0] += 1; };
    const fe = compareRun(base({ steps: 1, inject: (_k, d, s) => { fe0(d); fe0(s); } }));
    expect(fe.failures.some(f => f.startsWith('鉄：取り込みの累計が 0'))).toBe(true);
    const inc = compareRun(base({ steps: 2, restoreAt: 1 }));
    expect(inc.failures.some(f => f.includes('保存→復元の比較が未完了'))).toBe(true);
    const never = compareRun(base({ steps: 1, restoreAt: 5 }));
    expect(never.failures.some(f => f.includes('届かなかった'))).toBe(true);
  }, 600000);
  it('設定の検証：許容値は有限の非負、刻みの数などは整数、dt は有限の正の値（空の実行・Infinity・NaN を成功にしない）', () => {
    for (const t of [-1, NaN, Infinity]) expect(() => compareRun(base({ tolerance: t }))).toThrow(RangeError);
    for (const over of [{ steps: 0 }, { steps: 1.5 }, { steps: Infinity }, { steps: NaN }, { N: 0 }, { every: 0 }, { restoreAt: -1 }, { dtYears: 0 }, { dtYears: Infinity }, { dtYears: NaN }])
      expect(() => compareRun(base(over as Partial<CompareOptions>))).toThrow(RangeError);
    expect(parseCli(['a', 'sv-e', 'fixed', '3', '8', '1e6', '--restoreAt', '1'])).toMatchObject({ steps: 3, N: 8, dtYears: 1e6, restoreAt: 1, reference: false });
    for (const args of [['a', 'sv-e', 'fixed', 'Infinity'], ['a', 'sv-e', 'fixed', 'NaN'], ['a', 'sv-e', 'fixed', ''], ['a', 'sv-e', 'fixed', '2.5'], ['a', 'sv-e', 'fixed'], ['a', 'sv-e', 'x', '3'],
      ['a', 'sv-e', 'fixed', '3', '8', '-5'], ['a', 'sv-e', 'fixed', '3', '--every', 'x'], ['a', 'sv-e', 'fixed', '3', '--evry', '2'], ['a', 'sv-e', 'fixed', '3', '8', '1e6', 'extra']])
      expect(() => parseCli(args)).toThrow(RangeError);
  });
  it('期待された容量の停止（同じ刻み・種類・上限・予算・必要量・保存）は打ち切り、片方だけの停止は失敗', () => {
    const exp = compareRun(base({ reference: true, steps: 12, over: { refCapLimit: 64 } }));
    expect(exp.truncated).not.toBeNull();
    expect(exp.truncated!.what).toBe('lineage');
    expect(exp.truncated!.limit).toBe(64);
    expect(exp.ok).toBe(true);
    const one = compareRun(base({ reference: true, steps: 12, overSparse: { sparseMaxEntries: 20000 } }));
    expect(one.truncated).toBeNull();
    expect(one.ok).toBe(false);
    expect(one.failures.some(f => f.startsWith('想定外の停止'))).toBe(true);
  }, 900000);
});
