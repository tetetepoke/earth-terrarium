import { MOLAR_MASS, YEAR } from './constants';
import { derive } from './planet';
import { interiorAt } from './interior';
import { LAPSE, moistCycleActive } from './atmosphere';
import { elevationOf, type WorldState } from './world';

/**
 * 大気化学エンジン（Phase 1-7）。二酸化炭素の長い時間の循環（炭酸塩・ケイ酸塩サイクル）と、それによる温室効果の変化を計算する。
 *
 * - 火山からの放出：F_v = 5×10¹¹ kg CO₂/年 × （内部の熱による地殻の動きやすさ）
 *     現在の地球の放出量の推定（約0.3〜0.6 Gt CO₂/年, Burton et al. 2013 など）の中ほど。時代とともに内部の熱が減ると少なくなる
 * - ケイ酸塩の風化：W = W₀ Σ_陸 (a/A₀)·(P/1 m/年)^0.65·exp(min(T − 288 K, 40 K)/13.7 K)·(pCO₂/280 ppm)^0.3（0℃以下の陸は 0）
 *     CO₂ の指数 0.3 は生物のいない風化（Walker et al. 1981）。温度の項は 328 K で頭打ち（観測で確かめられた範囲を大きく超えて外挿しない）
 *     温度・降水・CO₂ が多いほど岩が速く溶け、CO₂ が炭酸塩として海底に固定される（Walker, Hays & Kasting 1981、Berner の GEOCARB の形）
 *     W₀ = 5×10¹¹ kg/年、A₀ = 1.49×10¹⁴ m²（地球の陸の面積）。生物による風化の促進は含まない（現在の地球の設定では W₀ に平均として含まれる）
 * - 海との分配：液体の海があれば、大気と海で交換できる炭素のうち大気にあるのは 1/(1+50·海の量の比)（現在の地球で約2%）。海がなければ全部が大気
 * - 温室効果：CO₂ の放射強制力 ΔF = 5.35·ln(C/C₀) W/m²（Myhre et al. 1998、C₀ は生成時の量）を、灰色大気の光学的厚さに換算する
 *     OLR = σT⁴/(1 + 3τ/4) を基準の釣り合い（吸収 = 放射）で微分して Δτ = ΔF·(1 + 3τ₀/4)/(0.75·S_abs)
 * - 大気の量：CO₂ が減る・増えると乾燥大気の質量・組成・気圧も変わる（0.1% 以上変わったら気圧に依存する量を計算し直す）
 * - 酸素：生命誕生前は光化学で生じるわずかな量のみで、ここでは変化させない（生命は Phase 2）
 *
 * 時間尺度は数十万年（地質の速さで効く）。1年/秒以下の速さでは変化はごくわずか。
 */
export const F_VOLC0 = 5e11;      // kg CO₂ / 年
export const W0 = 5e11;           // kg CO₂ / 年
export const LAND_AREA0 = 1.49e14; // m²
export const PCO2_REF = 280e-6 * 101325 * 44.01 / 28.97; // 280 ppm の CO₂ の分圧（質量で数えた柱の重さ）[Pa]
export const OCEAN_BUFFER = 50;
export const T_WEATHER = 13.7;    // K
export const BETA_CO2 = 0.3;
export const OCEAN_MASS0 = 1.4e21; // kg（現在の地球の海）

export class Chemistry {
  /** 温室効果の光学的厚さ（いまの値） */
  tau: number;
  /** 直前の刻みの放出・風化 [kg/年] */
  outgassing = 0; weathering = 0;
  /** 気圧が変わって熱容量などを計算し直したら true */
  pressureChanged = false;
  private lastDryMass: number;

  constructor(readonly w: WorldState) {
    if (w.carbon[1] === 0) {
      // 生成時：大気の CO₂ の質量（モル分率 → 質量分率）
      const x = w.params.atmosphereComposition.CO2 ?? 0;
      const mfrac = x * MOLAR_MASS.CO2 / Math.max(1e-6, w.derived.meanMolarMass);
      w.carbon[0] = w.params.dryAtmosphereMass * mfrac;
      w.carbon[1] = w.carbon[0];
    }
    this.lastDryMass = w.params.dryAtmosphereMass;
    this.tau = w.params.greenhouseOpticalDepth;
    this.updateTau();
  }

  /** 大気の CO₂ の質量 [kg]、分圧 [Pa] */
  get co2Mass() { return this.w.carbon[0]; }
  get pCO2() { return this.w.carbon[0] * this.w.derived.gravity / (4 * Math.PI * this.w.params.planetRadius ** 2); }

  /** 大気にある割合（海との分配） */
  atmosphereShare() {
    const w = this.w;
    if (w.stats.oceanVolume <= 0 || w.derived.molten) return 1;
    return 1 / (1 + OCEAN_BUFFER * Math.min(3, w.stats.oceanVolume * 1025 / OCEAN_MASS0));
  }

  /** いまの気候でのケイ酸塩の風化の速さ（CO₂ の項を除く）[kg/年] */
  weatheringClimateTerm() {
    const w = this.w;
    let s = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (w.waterDepth[c] > 0 || w.surfaceState[c] === 1) continue;
      const T = w.surfaceTemperature[c] - LAPSE * Math.max(0, elevationOf(w, c));
      if (T <= 273.15) continue;
      const P = w.precipMean[c] * YEAR / 1000; // m/年
      if (P <= 0) continue;
      s += w.area[c] / LAND_AREA0 * Math.pow(P, 0.65) * Math.exp(Math.min(T - 288, 40) / T_WEATHER);
    }
    return W0 * s;
  }

  /**
   * dt 秒進める。交換できる炭素 R（大気＋海）について dR/dt = F_v − W(pCO₂) を、小刻み（最大1万年）で解く。
   * 風化の気候の項は刻みの中で一定とする。
   */
  step(dt: number) {
    const w = this.w;
    const years = dt / YEAR;
    const factor = interiorAt(w.params, w.derived, w.simTime).tectonicSpeed;
    const Fv = F_VOLC0 * factor;
    const Wc = this.weatheringClimateTerm();
    const share = this.atmosphereShare();
    let R = w.carbon[0] / share;
    const sub = Math.max(1, Math.ceil(years / 1e4));
    const h = years / sub;
    let wSum = 0;
    for (let i = 0; i < sub; i++) {
      const p = R * share * w.derived.gravity / (4 * Math.PI * w.params.planetRadius ** 2);
      // 風化は CO₂ の 0.3 乗に比例。小刻み（1万年以下）の陽解法で、負にならないようにする
      const Wn = Wc * Math.pow(Math.max(0, p) / PCO2_REF, BETA_CO2);
      const Rn = Math.max(0, R + (Fv - Wn) * h);
      wSum += (R - Rn + Fv * h);
      R = Rn;
    }
    w.carbon[0] = R * share;
    w.carbon[2] += Fv * years; // 累計の放出
    this.outgassing = Fv; this.weathering = years > 0 ? wSum / years : Wc * Math.pow(this.pCO2 / PCO2_REF, BETA_CO2);
    this.updateAtmosphereMass();
    this.updateTau();
  }

  /** CO₂ の増減を乾燥大気の質量と組成に反映し、0.1% 以上変わったら気圧に依存する量を計算し直す */
  private updateAtmosphereMass() {
    const w = this.w, p = w.params;
    const comp = p.atmosphereComposition;
    // CO₂ 以外の気体の質量は変えない
    const others = this.lastDryMassOthers();
    const newMass = others + w.carbon[0];
    this.pressureChanged = false;
    if (Math.abs(newMass - this.lastDryMass) / this.lastDryMass < 1e-3) return;
    // 組成（モル分率）を計算し直す
    const moles: Record<string, number> = {};
    let total = 0;
    const mOld = Math.max(1e-6, w.derived.meanMolarMass);
    for (const [g, x] of Object.entries(comp)) {
      const m = MOLAR_MASS[g]; if (m === undefined) continue;
      const mass = g === 'CO2' ? w.carbon[0] : p.dryAtmosphereMass * x * m / mOld;
      moles[g] = mass / m; total += moles[g];
    }
    if (!('CO2' in moles) && w.carbon[0] > 0) { moles.CO2 = w.carbon[0] / MOLAR_MASS.CO2; total += moles.CO2; }
    const next: Record<string, number> = {};
    for (const g of Object.keys(moles)) next[g] = total > 0 ? moles[g] / total : 0;
    p.atmosphereComposition = next as typeof p.atmosphereComposition;
    p.dryAtmosphereMass = newMass;
    this.lastDryMass = newMass;
    const gen = w.derived;
    const d = derive(p);
    // 水の分け方（初期条件の温度から決まる）は変えない
    w.derived = { ...d, vaporMass: gen.vaporMass, liquidWaterMass: gen.liquidWaterMass, waterPhase: gen.waterPhase, molten: gen.molten };
    this.pressureChanged = true;
  }

  private lastDryMassOthers() {
    const w = this.w, p = w.params;
    const x = p.atmosphereComposition.CO2 ?? 0;
    const co2Now = p.dryAtmosphereMass * x * MOLAR_MASS.CO2 / Math.max(1e-6, w.derived.meanMolarMass);
    return p.dryAtmosphereMass - co2Now;
  }

  /** CO₂ の放射強制力から温室効果の光学的厚さを決める */
  updateTau() {
    const w = this.w, p = w.params, d = w.derived;
    if (!d.molten && moistCycleActive(w)) return this.tau = compositionTau(this.pCO2, this.ch4Ppm());
    // 水蒸気の濃い大気（水蒸気が乾燥大気の 5% 以上）・マグマの惑星：初期条件の τ₀ から CO₂ の変化だけを足す（従来の式）
    const C = Math.max(1e-3, w.carbon[0]), C0 = Math.max(1e-3, w.carbon[1]);
    const dF = C0 > 1 ? 5.35 * Math.log(C / C0) : 0;
    const area = 4 * Math.PI * p.planetRadius ** 2;
    const Sabs = d.meanInsolation * (1 - p.surfaceAlbedo) / 4 + p.internalHeatFlow / area;
    const tau0 = p.greenhouseOpticalDepth;
    this.tau = Math.max(0, tau0 + dF * (1 + 0.75 * tau0) / (0.75 * Math.max(1, Sabs)));
    return this.tau;
  }

  /** CH₄ の濃度 [ppm]（初期条件の組成。いまは変化させない） */
  ch4Ppm() { return (this.w.params.atmosphereComposition.CH4 ?? 0) * 1e6; }

  /** CO₂ のモル分率（いまの CO₂ の質量から） */
  co2MoleFraction() {
    const w = this.w, others = this.lastDryMassOthers();
    const mOthers = Math.max(1e-6, w.derived.meanMolarMass); // CO₂ 以外の平均モル質量の近似（CO₂ が少ないとき正確）
    const nCO2 = w.carbon[0] / MOLAR_MASS.CO2, nOther = Math.max(0, others) / mOthers;
    return nCO2 + nOther > 0 ? nCO2 / (nCO2 + nOther) : 0;
  }

  stats() {
    const w = this.w;
    const total = w.params.dryAtmosphereMass;
    const x = w.params.atmosphereComposition;
    return {
      co2Mass: w.carbon[0], co2Initial: w.carbon[1], pCO2: this.pCO2, co2Ppm: this.co2MoleFraction() * 1e6, composition: x,
      outgassing: this.outgassing, weathering: this.weathering, tau: this.tau, forcing: w.carbon[1] > 1 ? 5.35 * Math.log(Math.max(1e-3, w.carbon[0]) / w.carbon[1]) : 0,
      surfacePressure: w.derived.surfacePressure, dryMass: total, share: this.atmosphereShare(), outgassedTotal: w.carbon[2]
    };
  }
}

/**
 * 大気組成からの温室効果の光学的厚さ（Phase 1-10）。水蒸気の循環が働く大気（全球平均の水蒸気が乾燥大気の 5% 未満）で使う。
 * 現在の地球（CO₂ の質量から求めた分圧 64.6 Pa＝420 ppm）で外向き放射の割合 k = 1/(1 + 0.75·0.83) = 0.616（観測：外向き 240 W/m² ÷ 地表の放射 390 W/m²）を基準に、
 *   k = 0.616 − (F_CO₂(p) − F_CO₂(64.6 Pa) + F_CH₄) / 390 W/m²
 * F_CO₂ は CO₂ の放射強制力：x = p/64.6 Pa として、x ≤ 1 は 5.32·ln x、x > 1 は 5.32·ln x + 0.39·(ln x)²（濃い CO₂ で対数より強くなる：
 * Byrne & Goldblatt 2014 の形）。CO₂ の温室効果の合計は 0 未満にならない（現在の地球の CO₂ の分 約32 W/m²：Schmidt et al. 2010 の割合の概数）。
 * F_CH₄ = 0.036·(√M − √1.9)（M は ppb。Myhre et al. 1998、最大 30 W/m²）。H₂ の衝突誘起吸収・N₂ の気圧による幅の広がりは未実装。
 * 水蒸気の量の変化は、Simulation の水蒸気のフィードバック（Δτ = 0.17·ln(W̄/20)）で加える。
 * 以前は初期条件ごとの τ₀（推定地表温度に合わせた仮定）から CO₂ の対数の変化だけを足していたため、CO₂ が大きく減っても温室効果が残った。
 */
export const CO2_REF_PA = 64.6; // 現在の地球の CO₂ の質量 × g ÷ 面積（420 ppm × 44/29 × 101325 Pa）
export const F_CO2_REF = 32;
export function co2Forcing(pPa: number) {
  const x = Math.max(1e-12, pPa / CO2_REF_PA), l = Math.log(x);
  return x <= 1 ? 5.32 * l : 5.32 * l + 0.39 * l * l;
}
export function compositionTau(pCO2: number, ch4ppm: number) {
  const fc = Math.max(-F_CO2_REF, co2Forcing(pCO2)); // CO₂ の温室効果の合計（F_CO2_REF + fc）は 0 以上
  const fm = Math.min(30, Math.max(0, 0.036 * (Math.sqrt(ch4ppm * 1000) - Math.sqrt(1.9))));
  const k = Math.min(0.95, Math.max(0.05, 1 / (1 + 0.75 * 0.83) - (fc + fm) / 390));
  return (1 / k - 1) / 0.75;
}
