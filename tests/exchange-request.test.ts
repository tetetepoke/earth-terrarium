import { describe, expect, it } from 'vitest';
import { exchangeRequest, appliedValues } from '../scripts/lib/exchange-request';

// S12.21（チャッピーの「S12.20 中間レビュー」項目3）：診断の交換の取り出しが NaN・欠落を隠さないこと
describe('結合の診断の交換の取り出し', () => {
  it('有限の値はそのまま、bury は全球の 7 要素で buryC = bury[0]', () => {
    const m: Record<string, number> = {};
    const r = exchangeRequest({ co2: -1, h2: 2, p: 0, ch4: 3, o2: 4, n2: 5, bury: [6, 1, 1, 1, 1, 1, 1] }, m);
    expect(r).toEqual({ co2: -1, h2: 2, p: 0, ch4: 3, o2: 4, n2: 5, buryC: 6 });
    expect(m).toEqual({});
  });
  it('必須キー（co2・h2・p・ch4・o2・n2・bury）の欠落は診断の失敗（例外）', () => {
    const full = { co2: 1, h2: 0, p: 0, ch4: 0, o2: 0, n2: 0, bury: [0, 0, 0, 0, 0, 0, 0] };
    for (const k of Object.keys(full)) {
      const ex: Record<string, unknown> = { ...full }; delete ex[k];
      expect(() => exchangeRequest(ex, {})).toThrow(k);
    }
  });
  it('任意キーとして挙げたものだけ、欠落を明示的に 0 として数え、回数を記録する', () => {
    const m: Record<string, number> = {};
    const r = exchangeRequest({ co2: 1, h2: 0, p: 0, o2: 0, n2: 0 }, m, ['ch4', 'bury']);
    expect(r.ch4).toBe(0); expect(r.buryC).toBe(0);
    expect(m).toEqual({ ch4: 1, bury: 1 });
  });
  it('bury はちょうど 7 要素：長さ違い・疎配列（b[0] の欠落を含む）・不正な型・非有限は例外', () => {
    const base = { co2: 0, h2: 0, p: 0, ch4: 0, o2: 0, n2: 0 };
    const sparse0 = new Array(7); for (let i = 1; i < 7; i++) sparse0[i] = 1; // b[0] だけ穴
    const sparse3 = [1, 1, 1, , 1, 1, 1]; // eslint-disable-line no-sparse-arrays
    const bads: unknown[] = [[1], [1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1], sparse0, sparse3, [1, 1, 1, 1, 1, 1, '1'], [1, 1, 1, 1, 1, 1, Infinity],
      [undefined, 1, 1, 1, 1, 1, 1], { length: 7, 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 }, 'abcdefg', new DataView(new ArrayBuffer(56)), 7];
    for (const bury of bads) expect(() => exchangeRequest({ ...base, bury }, {}), String(bury)).toThrow();
    // 型付き配列（drainExchange の Float64Array）は受け付ける
    expect(exchangeRequest({ ...base, bury: Float64Array.from([2, 0, 0, 0, 0, 0, 0]) }, {}).buryC).toBe(2);
  });
  it('NaN・Infinity・文字列・null・空の bury・bury の中の NaN は例外（0 に隠さない）', () => {
    const base = { co2: 0, h2: 0, p: 0, ch4: 0, o2: 0, n2: 0 };
    for (const bad of [{ co2: NaN }, { h2: Infinity }, { p: '1' }, { o2: null }, { bury: [] }, { bury: [1, NaN, 0, 0, 0, 0, 0] }, { bury: null }])
      expect(() => exchangeRequest({ ...base, ...bad } as Record<string, unknown>, {})).toThrow();
  });
  it('適用の値：欠落・非有限は例外', () => {
    expect(appliedValues({ a: 1, b: 0 }, ['a', 'b'])).toEqual({ a: 1, b: 0 });
    expect(() => appliedValues({ a: 1 }, ['a', 'b'])).toThrow();
    expect(() => appliedValues({ a: NaN }, ['a'])).toThrow();
  });
  it('S12.23：負の bury（埋没は生命 → 堆積物の一方向）は例外。−0 と 0 は受け付ける', () => {
    const base = { co2: 0, h2: 0, p: 0, ch4: 0, o2: 0, n2: 0 };
    for (let i = 0; i < 7; i++) { const b = [1, 1, 1, 1, 1, 1, 1]; b[i] = -1e-300; expect(() => exchangeRequest({ ...base, bury: b }, {})).toThrow(/負/); }
    expect(() => exchangeRequest({ ...base, bury: new Float64Array([0, -5, 0, 0, 0, 0, 0]) }, {})).toThrow(/負/);
    expect(exchangeRequest({ ...base, bury: [-0, 0, 0, 0, 0, 0, 0] }, {}).buryC).toBe(-0);
  });
});
