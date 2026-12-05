/**
 * 物理定数と単位の取り決め。
 * シミュレーション内部はすべてSI単位（m, kg, s, K, W, Pa）で扱う。
 * 角度は内部ではラジアン、UIと保存データの緯度経度・地軸傾斜は度。
 */

/** 万有引力定数 [m^3 kg^-1 s^-2]（CODATA 2018） */
export const G = 6.6743e-11;
/** シュテファン＝ボルツマン定数 [W m^-2 K^-4] */
export const SIGMA = 5.670374419e-8;
/** 気体定数 [J mol^-1 K^-1] */
export const R_GAS = 8.314462618;
/** 1天文単位 [m]（IAU 2012） */
export const AU = 1.495978707e11;
/** 太陽質量 [kg]（NASA Sun Fact Sheet） */
export const M_SUN = 1.9885e30;
/** 太陽の公称光度 [W]（IAU 2015 Resolution B3） */
export const L_SUN = 3.828e26;
/** 1年（ユリウス年）[s] */
export const YEAR = 365.25 * 86400;
/** 1日 [s] */
export const DAY = 86400;

/** 地表の液体の水の密度 [kg m^-3]。海水の平均（約1025）を使う。塩分・水温による変化は Phase 1-6 で計算する。 */
export const RHO_WATER = 1025;
/** 水の蒸発潜熱（モル当たり、100℃）[J mol^-1] */
export const L_VAP_MOLAR = 40650;
/** 水の臨界温度 [K] */
export const T_CRIT_WATER = 647.096;
/** 水のモル質量 [kg mol^-1] */
export const M_H2O = 0.018015;

/** 気体のモル質量 [kg mol^-1] */
export const MOLAR_MASS: Record<string, number> = {
  N2: 0.0280134,
  O2: 0.0319988,
  Ar: 0.039948,
  CO2: 0.0440095,
  CH4: 0.0160425,
  H2: 0.00201588,
  SO2: 0.0640638,
  H2O: M_H2O,
  CO: 0.0280101,
  NH3: 0.0170305,
  He: 0.0040026
};

/** 表示用の惑星半径（描画単位）。物理半径とは独立している。 */
export const DISPLAY_RADIUS = 1000;
