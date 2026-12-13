import { describe, expect, it } from 'vitest';
import { habitatValue, effectiveLineages, diversityValue } from '../src/life/engine';

// S12.21：生命の分布の表示（生息域・系統の多様さ）の値の決め方。表示だけで、計算の状態は変えない（coupling-determinism の readOnly で確認）。
const decode = (v: number) => ({ d: Math.floor(v * 3), s: (v * 3 - Math.floor(v * 3) - 0.05) / 0.9 });

describe('生息域の表示の値（S12.21）', () => {
  it('生命がいない・非有限・負の量は 0（無し）', () => {
    expect(habitatValue(0, 0, 0)).toBe(0);
    expect(habitatValue(NaN, -1, 0)).toBe(0);
    expect(habitatValue(Infinity, 0, 0)).toBe(0);
  });
  it('いちばん多い層とその割合を取り出せる', () => {
    for (const [b, d, s] of [[[1, 0, 0], 0, 1], [[0, 5, 0], 1, 1], [[0, 0, 2], 2, 1], [[1, 1, 1], 0, 0], [[1, 3, 0], 1, (0.75 - 1 / 3) / (2 / 3)]] as [number[], number, number][]) {
      const v = habitatValue(b[0], b[1], b[2]);
      expect(v).toBeGreaterThan(0); expect(v).toBeLessThan(1);
      const r = decode(v);
      expect(r.d).toBe(d);
      expect(r.s).toBeCloseTo(s, 9);
    }
  });
  it('同じ量の層は番号の小さい層（決定論的）', () => {
    expect(decode(habitatValue(0, 2, 2)).d).toBe(1);
  });
});

describe('系統の多様さ（実効の系統数 N₁ = exp(H)、S12.21）', () => {
  it('N₁ の値：1 系統 = 1、k 系統が同量 = k、生命なし = 0、非有限・負は数えない', () => {
    expect(effectiveLineages([0, 0])).toBe(0);
    expect(effectiveLineages([3, 0, 0])).toBeCloseTo(1, 12);
    expect(effectiveLineages([2, 2, 2, 2])).toBeCloseTo(4, 12);
    expect(effectiveLineages([2, NaN, -5, 2])).toBeCloseTo(2, 12);
    const n = effectiveLineages([9, 1]);
    expect(n).toBeGreaterThan(1); expect(n).toBeLessThan(2);
  });
  it('表示の値：0 = 生命なし、1 系統 = 0.05、32 以上 = 1、単調', () => {
    expect(diversityValue(0)).toBe(0);
    expect(diversityValue(1)).toBeCloseTo(0.05, 12);
    expect(diversityValue(32)).toBeCloseTo(1, 12);
    expect(diversityValue(200)).toBe(1);
    expect(diversityValue(4)).toBeGreaterThan(diversityValue(2));
  });
});
