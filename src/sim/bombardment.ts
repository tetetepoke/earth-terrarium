import type { PlanetParams } from './planet';
import { initialSystemAge, SUN_AGE } from './celestial';

/**
 * 天体衝突の頻度の時代変化（後期重爆撃を含む初期の重爆撃、Phase 2-2 で環境エンジンに追加）。
 *
 * 月のクレーターの年代学（Neukum, Ivanov & Hartmann 2001）：直径 1 km 以上のクレーターの累積の数（/km²）
 *   N(T) = 5.44×10⁻¹⁴·(e^(6.93·T) − 1) + 8.38×10⁻⁴·T （T は何十億年前か）
 * その時間微分を現在の値で割った比 R(T) = (3.77×10⁻¹³·e^(6.93·T) + 8.38×10⁻⁴) / (3.77×10⁻¹³ + 8.38×10⁻⁴) を、
 * 地球への衝突の頻度の倍率とする（月と地球は同じ天体の集団に当たる。重力による集束の違いは無視）。
 * - 約38億年前で約130倍、40億年前で約480倍、43.5億年前で上限（約5600倍：これより古い月の表面は残っておらず、式の外挿を避ける）
 * - 約39億年前の一時的な急増（「激変」）があったかは議論が続いている（Bottke & Norman 2017）。ここでは単調に減る形（Neukum の式）を使う
 * - 惑星系の年齢は恒星の明るさから逆算する（太陽に似た恒星だけ。他の恒星は分からないので倍率 1）
 */
export const BOMBARDMENT_MAX_T = 4.35; // Gyr 前（これより古い時代は 4.35 Gyr 前の値）

/** いまから何年前か（太陽系と同じ年代を仮定）。分からなければ null */
export function yearsBeforePresent(p: PlanetParams, simYears: number) {
  const a0 = initialSystemAge(p);
  if (a0 === null) return null;
  return Math.max(0, SUN_AGE - (a0 + Math.max(0, simYears)));
}

/** 衝突の頻度の倍率（現在の地球 = 1） */
export function impactFluxFactor(p: PlanetParams, simYears: number) {
  const ybp = yearsBeforePresent(p, simYears);
  if (ybp === null) return 1;
  const T = Math.min(BOMBARDMENT_MAX_T, ybp / 1e9);
  const now = 3.77e-13 + 8.38e-4;
  return (3.77e-13 * Math.exp(6.93 * T) + 8.38e-4) / now;
}

/**
 * 直径 1〜50 km の衝突天体が運ぶ平均の質量 [kg/年]：N(>d) = 10⁻⁶·R·d⁻²（/年、d は km）、密度 3000 kg/m³ から
 *   ∫ m(d) dN = 2·10⁻⁶·R·(π/6·3000·10⁹)·(50 − 1)
 */
export function impactMassFlux(p: PlanetParams, simYears: number) {
  return 2e-6 * impactFluxFactor(p, simYears) * (Math.PI / 6 * 3000 * 1e9) * 49;
}
