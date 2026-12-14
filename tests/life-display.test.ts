import { describe, expect, it } from 'vitest';
import { habitatValue, effectiveLineages, diversityValue, lifeCellDiag } from '../src/life/engine';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { makeRenderSource, TerrainSampler, DEFAULT_DISPLAY } from '../src/render/terrain-sampler';
import { buildNodeMesh } from '../src/render/mesh-builder';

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

// S12.22（チャッピーの「S12.21 中間レビュー」項目1）：カテゴリを符号化した値が、描画の途中で別の層に化けないこと
describe('生息域の値の 3D 表示での取り出し（S12.22）', () => {
  it('Float32 のテクスチャに入れても、シェーダーと同じ取り出し（floor(3v)）で層が変わらない（層の境目の 0.05 の余白）', () => {
    const f = Math.fround;
    for (let d = 0; d < 3; d++) for (let i = 0; i <= 2000; i++) {
      const s = 1 / 3 + (2 / 3) * i / 2000; // いちばん多い層の割合 1/3〜1
      const rest = (1 - s) / 2, b = [rest, rest, rest]; b[d] = s;
      // s = 1/3 は 3 層が（丸めの範囲で）同じ量になり、どの層が選ばれるかが丸めで決まるので、d の層を少しだけ多くする
      if (i === 0) b[d] *= 1 + 1e-9;
      const v = f(habitatValue(b[0], b[1], b[2])); // テクスチャは FloatType（float32）
      const v3 = f(v * 3); // GPU の float の計算
      expect(Math.floor(v3)).toBe(d);
      expect(v3 - Math.floor(v3)).toBeGreaterThanOrEqual(0.05 - 1e-6);
      expect(v3 - Math.floor(v3)).toBeLessThanOrEqual(0.95 + 1e-6);
    }
  });
  it('地形と水のメッシュの三角形は 3 頂点が同じセル番号（varying の補間で隣のセルや別の層の値が混ざらない）', () => {
    const w = generateWorld('habtex', { ...presetById('prebiotic')!.params, gridResolution: 16 });
    const sampler = new TerrainSampler(makeRenderSource(w), DEFAULT_DISPLAY);
    let tris = 0;
    for (const key of [{ f: 0, level: 2, x: 1, y: 2 }, { f: 3, level: 3, x: 5, y: 0 }, { f: 5, level: 1, x: 0, y: 1 }]) {
      const m = buildNodeMesh(sampler, key, 'habitat');
      for (const part of [m.terrain, m.water]) {
        if (!part) continue;
        const c = part.cells;
        expect(c.length % 3).toBe(0);
        for (let t = 0; t < c.length; t += 3) { expect(c[t + 1]).toBe(c[t]); expect(c[t + 2]).toBe(c[t]); expect(Number.isInteger(c[t])).toBe(true); tris++; }
      }
    }
    expect(tris).toBeGreaterThan(100);
  });
});

describe('生命の表示の診断（S12.22）：非有限・負の値を生命なしと区別し、N₁ は飽和させない生の値', () => {
  it('生命なし・生命あり・不正を区別する', () => {
    expect(lifeCellDiag([[0, 0], [0, 0], [0, 0]], 2).state).toBe('none');
    expect(lifeCellDiag([[1, 0], [0, 0], [0, 0]], 2).state).toBe('alive');
    const bad = lifeCellDiag([[NaN, 1], [-2, 0], [Infinity, 0]], 2);
    expect(bad.state).toBe('invalid'); expect(bad.nonFinite).toBe(2); expect(bad.negative).toBe(1);
    // 表示ではどれも同じ扱い（非有限・負は 0）なので、この区別は診断にしか残らない
    expect(habitatValue(NaN, -2, 0)).toBe(habitatValue(0, 0, 0));
  });
  it('N₁ は 32 を超えても飽和しない（表示の値は 32 で 1 に張りつく）', () => {
    const k = 64, L = [new Float64Array(k).fill(1), new Float64Array(k), new Float64Array(k)];
    const d = lifeCellDiag(L, k);
    expect(d.n1).toBeCloseTo(64, 9);
    expect(diversityValue(d.n1)).toBe(1);
    expect(diversityValue(32)).toBe(1);
  });
  it('S12.23：一つ一つは有限でも合計が overflow すれば不正（N₁ は NaN、生命ありにしない）', () => {
    const big = Number.MAX_VALUE;
    const d1 = lifeCellDiag([[big, 0], [big, 0], [0, 0]], 2); // 系統 0 の 3 層の合計が overflow
    expect(d1.state).toBe('invalid'); expect(d1.overflow).toBeGreaterThan(0); expect(d1.nonFinite).toBe(0); expect(Number.isNaN(d1.n1)).toBe(true);
    const d2 = lifeCellDiag([[big, big], [0, 0], [0, 0]], 2); // 系統ごとは有限、セルの合計が overflow
    expect(d2.state).toBe('invalid'); expect(d2.overflow).toBe(1);
    const d3 = lifeCellDiag([[big / 4, big / 4], [0, 0], [0, 0]], 2); // overflow しない大きな値は生命あり
    expect(d3.state).toBe('alive'); expect(d3.overflow).toBe(0); expect(d3.n1).toBeCloseTo(2, 9);
  });
});

