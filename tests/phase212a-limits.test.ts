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

// S12.10（チャッピーの S12.9 中間レビュー項目1・2）
describe('S12.10：容量の拡張の拒否は何も変えない', () => {
  type Inner = { grow(k: number): void; slot: Int32Array; traits: Float32Array; gcp: Uint8Array; gq: Float32Array; mode: Uint8Array; lastCause: Uint8Array; grows: number; layers: { bio: Float64Array; growth: Float32Array; fit: Float32Array }[] };
  const snap = (b: Biosphere) => {
    const x = b as unknown as Inner;
    const arrs = { slot: x.slot, traits: x.traits, gcp: x.gcp, gq: x.gq, mode: x.mode, lastCause: x.lastCause };
    const lay = x.layers.map((L) => ({ bio: L.bio, growth: L.growth, fit: L.fit }));
    return { cap: b.cap, grows: x.grows, arrs, copies: Object.fromEntries(Object.entries(arrs).map(([k, a]) => [k, Array.from(a)])), lay, layCopies: lay.map((L) => ({ bio: Array.from(L.bio), growth: Array.from(L.growth), fit: Array.from(L.fit) })) };
  };
  it('密な格納：memLimit で拒否されたとき、系統ごとの配列・層の配列の参照・長さ・中身、cap・grows が変わらない', () => {
    const oc = 2, nc = 4, both = capBytes(4, oc, false) + capBytes(4, nc, false);
    const b = new Biosphere(4, area, undefined, oc, { reference: true, memLimit: both - 1 });
    const x = b as unknown as Inner;
    // 中身が 0 だけだと写し間違いを見逃すので、印の値を入れる
    x.slot[0] = 7; x.traits[3] = 0.25; x.gcp[1] = 2; x.gq[2] = 0.5; x.mode[1] = 3; x.lastCause[0] = 4; x.layers[1].bio[5] = 1e-9; x.layers[2].growth[1] = 0.125; x.layers[0].fit[6] = 0.75;
    const before = snap(b);
    let err: unknown = null; try { x.grow(nc); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(CapacityExhausted);
    expect((err as CapacityExhausted).budget).toBe('dense');
    expect((err as CapacityExhausted).need).toBe(both);
    const after = snap(b);
    expect(after.cap).toBe(before.cap); expect(after.grows).toBe(before.grows);
    for (const k of Object.keys(before.arrs) as (keyof typeof before.arrs)[]) {
      expect(after.arrs[k], `${k} の参照`).toBe(before.arrs[k]);
      expect(after.arrs[k].length, `${k} の長さ`).toBe(before.arrs[k].length);
      expect(Array.from(after.arrs[k]), `${k} の中身`).toEqual(before.copies[k]);
    }
    for (let l = 0; l < 3; l++) for (const k of ['bio', 'growth', 'fit'] as const) {
      expect(after.lay[l][k], `層 ${l} ${k} の参照`).toBe(before.lay[l][k]);
      expect(Array.from(after.lay[l][k]), `層 ${l} ${k} の中身`).toEqual(before.layCopies[l][k]);
    }
    expect(b.bio).toBe(x.layers[0].bio); // useLayer の参照も旧いまま
  });
});

describe('S12.10：どの予算に抵触したかの診断', () => {
  it('疎な格納：一時（旧新同時）の予算の超過は peak・maxPeakEntries、定常の超過は steady・maxEntries として報告する', () => {
    const P: SparsePool = { allocated: 0, max: 100, peakMax: 6, peak: 0, peakTransient: 0 };
    const seen: [number, string][] = [];
    const A = new SparseRows(2, false, P, (need, budget) => { seen.push([need, budget]); throw new CapacityExhausted('memory', budget === 'peak' ? P.peakMax : P.max, budget, need); });
    for (let j = 0; j < 4; j++) A.set(0, j, 1); A.set(1, 0, 1);
    let err: unknown = null; try { A.set(1, 1, 1); } catch (e) { err = e; }
    expect(seen).toEqual([[7, 'peak']]);
    expect((err as CapacityExhausted).message).toMatch(/maxPeakEntries/);
    expect((err as CapacityExhausted).message).toMatch(/上限 6/);
    const Q: SparsePool = { allocated: 0, max: 5, peakMax: 100, peak: 0, peakTransient: 0 };
    const B = new SparseRows(2, false, Q, (need, budget) => { seen.push([need, budget]); throw new Error(budget); });
    for (let j = 0; j < 4; j++) B.set(0, j, 1); B.set(1, 0, 1);
    expect(() => B.set(1, 1, 1)).toThrow('steady');
    expect(seen[1]).toEqual([6, 'steady']);
  });
  it('生物圏から投げる CapacityExhausted に予算の種類と上限が入る', () => {
    const b = new Biosphere(4, area, undefined, 2, { sparse: true, maxEntries: 100, maxPeakEntries: 5 });
    const S = b.sB[0];
    for (let j = 0; j < 2; j++) S.set(0, j, 1); // 4 の領域（一時 4）
    let err: unknown = null; try { S.set(1, 0, 1); S.set(1, 1, 1); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(CapacityExhausted);
    expect((err as CapacityExhausted).budget).toBe('peak');
    expect((err as CapacityExhausted).limit).toBe(5);
    expect(() => new Biosphere(4, area, undefined, 2, { memLimit: 10 })).toThrow(/memLimit/);
  });
});

describe('S12.10：疎な格納の上限を密な格納で黙って無視しない', () => {
  it('sparse でないのに maxEntries・maxPeakEntries を指定すると Error', () => {
    expect(() => new Biosphere(4, area, undefined, 2, { maxEntries: 10 })).toThrow(/sparse: true/);
    expect(() => new Biosphere(4, area, undefined, 2, { maxPeakEntries: 10 })).toThrow(/sparse: true/);
    expect(() => LongRun.create(cfg({ sparseMaxEntries: 10 }), 'test')).toThrow(/sparse: true/);
    expect(() => LongRun.create(cfg({ sparse: false, sparseMaxPeakEntries: 10 }), 'test')).toThrow(/sparse: true/);
  });
});

describe('S12.10：−0 と移動の相殺（疎な格納の 0 の扱い）', () => {
  const pool = (): SparsePool => ({ allocated: 0, max: 1e9, peakMax: 1e9, peak: 0, peakTransient: 0 });
  it('float32 の負の微小値は −0 に丸められ、疎な格納は項目を持たず +0 を返す（密な Float32Array は −0 を持つ。違いは −0 が生じたときだけ）', () => {
    const S = new SparseRows(1, true, pool(), () => { throw new Error('limit'); });
    const D = new Float32Array(4);
    S.set(0, 1, -1e-50); D[1] = -1e-50;
    expect(Object.is(D[1], -0)).toBe(true); // 密：−0
    expect(S.len[0]).toBe(0); expect(Object.is(S.get(0, 1), 0)).toBe(true); // 疎：項目なし、+0
    // 既存の項目を −0 に丸める値で上書きしても、項目を除いて +0
    S.set(0, 2, 0.5); S.set(0, 2, -1e-50);
    expect(S.len[0]).toBe(0); expect(Object.is(S.get(0, 2), 0)).toBe(true);
  });
  it('移動の相殺（出と入りがちょうど打ち消す）：x + (−x) は +0 なので、密・疎とも +0（疎は項目を除く）', () => {
    const S = new SparseRows(1, false, pool(), () => { throw new Error('limit'); });
    const D = new Float64Array(2);
    const x = 0.1 + 0.2;
    S.set(0, 0, x); D[0] = x;
    S.set(0, 0, S.get(0, 0) - x); D[0] = D[0] - x;
    expect(Object.is(D[0], 0)).toBe(true);
    expect(S.len[0]).toBe(0); expect(Object.is(S.get(0, 0), 0)).toBe(true);
    // −0 になるのは (−0) + (−0)・負の数との積・符号の反転だけ（IEEE 754 の丸め：最近接）。
    expect(Object.is(-0 + -0, -0)).toBe(true); expect(Object.is(0 * -1, -0)).toBe(true); expect(Object.is(-x + x, 0)).toBe(true);
  });
  it('生物圏の計算で −0 が生じない根拠の一部：表示用の増える速さは、減るとき −(死亡の速さ) で、死亡の速さは基礎の死亡（正）を含む', () => {
    // 生物圏の量・速さ・適応の −0 の数は scripts/sparse-verify.mts で密な格納を毎刻み数えて記録する（docs/data/sparse-verify-S12.10-*.json）。
    // 疎・密の毎刻みのバイト単位の比較（tests/phase212a-sparse.test.ts）でも、密に −0 が生じれば不一致として検出される
    // 基礎の死亡 D0·(1 − 0.8·耐久)·(1 − 0.5·膜) は形質が 0〜1 の範囲で D0·0.1 以上（biosphere.ts の kineticsOf）。その符号の反転の float32 は −0 にならない
    const minDeath = 0.2 * (1 - 0.8) * (1 - 0.5);
    expect(Object.is(Math.fround(-minDeath), -0)).toBe(false);
    expect(Math.fround(-minDeath)).toBeLessThan(0);
  });
});
