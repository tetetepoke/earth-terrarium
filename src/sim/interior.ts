import type { Derived, PlanetParams } from './planet';

/**
 * 地球内部の簡略モデル（Phase 1-3）。
 * - 層構造：核（質量分率と平均密度 11000 kg/m³ の仮定から半径）・マントル・地殻
 * - 放射性元素の発熱は半減期どおりに減る（²³⁸U・²³⁵U・²³²Th・⁴⁰K）
 * - 内部熱流量 = 放射性発熱 + 冷却（初期値との差が e 倍で減る時定数 2×10⁹ 年＝仮定）
 * - プレートの速さの係数 = 地殻活動の強さ × √(内部熱流量 / 初期値)（対流の強さが熱流量の平方根に比例するとした近似）
 */
export const ISOTOPES = [
  // 名前・半減期 [年]・現在のケイ酸塩地球の発熱に占める割合（Turcotte & Schubert の表の概数）
  { name: '²³⁸U', halfLife: 4.468e9, share: 0.39 },
  { name: '²³⁵U', halfLife: 7.04e8, share: 0.02 },
  { name: '²³²Th', halfLife: 1.405e10, share: 0.40 },
  { name: '⁴⁰K', halfLife: 1.248e9, share: 0.19 }
];
export const SECULAR_COOLING_TIME = 2e9; // 年（仮定）

/** 開始から t 年後の放射性発熱の比（開始時 = 1） */
export function radiogenicFactor(t: number) {
  let s = 0;
  for (const i of ISOTOPES) s += i.share * Math.exp(-Math.LN2 * t / i.halfLife);
  return s;
}

export interface InteriorState {
  radiogenic: number;   // W
  secular: number;      // W
  heatFlow: number;     // W
  tectonicSpeed: number; // 相対値
  coreRadius: number;   // m
  mantleThickness: number; // m
}

export function interiorAt(p: PlanetParams, d: Derived, t: number): InteriorState {
  const r0 = Math.min(p.radiogenicHeat, p.internalHeatFlow);
  const radiogenic = r0 * radiogenicFactor(t);
  const secular = Math.max(0, p.internalHeatFlow - r0) * Math.exp(-t / SECULAR_COOLING_TIME);
  const heatFlow = radiogenic + secular;
  const tectonicSpeed = p.tectonicActivity * Math.sqrt(p.internalHeatFlow > 0 ? heatFlow / p.internalHeatFlow : 0);
  return { radiogenic, secular, heatFlow, tectonicSpeed, coreRadius: d.coreRadiusEstimate, mantleThickness: p.planetRadius - d.coreRadiusEstimate - p.continentalCrustThickness * p.continentalFraction - p.oceanicCrustThickness * (1 - p.continentalFraction) };
}
