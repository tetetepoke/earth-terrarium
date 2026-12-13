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
  it('欠落は 0 として数え、欠落の回数を記録する', () => {
    const m: Record<string, number> = {};
    const r = exchangeRequest({ co2: 1, h2: 0, p: 0 }, m);
    expect(r.ch4).toBe(0); expect(r.buryC).toBe(0);
    expect(m).toEqual({ ch4: 1, o2: 1, n2: 1, bury: 1 });
  });
  it('NaN・Infinity・文字列・null・空の bury・bury の中の NaN は例外（0 に隠さない）', () => {
    const base = { co2: 0, h2: 0, p: 0, ch4: 0, o2: 0, n2: 0 };
    for (const bad of [{ co2: NaN }, { h2: Infinity }, { p: '1' }, { o2: null }, { bury: [] }, { bury: [1, NaN] }, { bury: null }])
      expect(() => exchangeRequest({ ...base, ...bad } as Record<string, unknown>, {})).toThrow();
  });
  it('適用の値：欠落・非有限は例外', () => {
    expect(appliedValues({ a: 1, b: 0 }, ['a', 'b'])).toEqual({ a: 1, b: 0 });
    expect(() => appliedValues({ a: 1 }, ['a', 'b'])).toThrow();
    expect(() => appliedValues({ a: NaN }, ['a'])).toThrow();
  });
});
