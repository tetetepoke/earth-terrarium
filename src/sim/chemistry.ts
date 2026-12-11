import { MOLAR_MASS, YEAR } from './constants';
import { derive, OXIDES } from './planet';
import { interiorAt } from './interior';
import { LAPSE, steamBlend } from './atmosphere';
import { elevationOf, type WorldState } from './world';
import { impactFluxFactor, impactMassFlux } from './bombardment';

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
 *
 * 大気の光化学（Phase 2-2 で追加、酸素の無い大気だけ）：
 * - 水素 H₂：火山・熱水からの放出 S = 3×10¹² mol/年 × 地殻の動きやすさ（Holland 2002 の還元剤の放出の概数）＋ 衝突天体の金属鉄が水を還元してできる分
 *   （Fe + H₂O → FeO + H₂、天体の質量の 30% が金属鉄：Zahnle et al. 2020 の考え方）。宇宙への散逸は拡散律速
 *   Φ = 2.5×10¹³·f_T 分子/cm²/s（Walker 1977、Hunten 1973。f_T = f_H₂ + 2·f_CH₄）。
 *   f は平衡値 S/k へ時定数 N_大気/k（約3万年）で近づく。生命のいない初期の地球では f_H₂ ≈ 10⁻³（Kasting 1993 の推定と同じ桁）
 * - メタン CH₄：熱水（蛇紋岩化）の放出 10¹¹ mol/年 × 地殻の動きやすさ、光分解の寿命 1万年（酸素の無い大気。Kasting 2005 の生物のいない場合の数 ppm）
 *   ＋ 生物のメタン生成（Phase 2-4、生命エンジンとの交換）を放出として、モル分率を平衡値へ時定数（約1万年）で近づける。
 *   分解した CH₄ は CH₄ + 2 H₂O → CO₂ + 4 H₂ として、炭素を大気の CO₂ へ、水素を H₂ の放出へ戻す（物質収支。途中の有機物のもや・CO は未実装）。
 *   Phase 2-3 までは初期条件の CH₄ を保っていた（2026-12-07 ユーザーの選択）。Phase 2-4 でユーザーの指示により解除した。
 *   生物のいない放出だけでは CH₄ 1000 ppm（生命誕生前の惑星の初期条件）は保てず、数万年で数 ppm に下がる（暗い太陽のもとで寒くなる。docs/LIFE_ENGINE.md）
 * - 一酸化炭素・HCN などの光化学、水素の温室効果（H₂–N₂ の衝突誘起吸収）は未実装
 */
export const H2_OUTGAS0 = 3e12;      // mol/年
export const CH4_ABIOTIC0 = 1e11;    // mol/年
export const CH4_LIFETIME = 1e4;     // 年
export const ESCAPE_COEF = 2.5e17;   // 分子/m²/s（× f_T）
/** O₂ と CH₄ の反応の速さの係数（1/年）：現在の大気（f_O₂ 0.21）で CH₄ の寿命 約10年になる値（Phase 2-5） */
export const K_OX0 = 69;
/** オゾンの遮蔽が効き始める O₂ のモル分率（仮定） */
export const O_SHIELD = 1e-5;
/** 酸化的風化の速さ（1/年）：現在の地球の有機炭素の風化 約10¹³ mol/年 ÷ 堆積岩の有機炭素 1.25×10²¹ mol（Berner 1999 の桁） */
export const KW_OX = 8e-9;
/** 岩石の二価鉄の酸化的風化（Phase 2-10）：削られた岩の FeO（全鉄）のうち二価鉄の割合（大陸地殻の Fe³⁺/ΣFe 約0.3 の桁。仮定）と、
 *  酸化が半分になる O₂ のモル分率（古土壌の鉄が O₂ 約10⁻³ PAL 以上で残りはじめる：Rye & Holland 1998 の桁 → 2×10⁻⁴） */
export const FE2_FRACTION = 0.7;
export const K_FE_WEATHER = 2e-4;
export const IMPACT_FE = 0.3;        // 衝突天体の質量に占める金属鉄の割合（仮定）
export const F_VOLC0 = 5e11;      // kg CO₂ / 年
/** Phase 2-11：F_VOLC0 のうちマントルから直接出る割合。残り（現在の地球で約 14%）は沈み込んだ堆積物の炭素が火山弧から戻る分で、
 *  元素エンジン（minerals.ts）が堆積物の炭素から計算して足す（Burton et al. 2013 の全火山 約 540 Mt CO₂/年 のうち、
 *  板から戻る火山弧の炭素 約 20 Mt C/年：Kelemen & Manning 2015 の火山弧の放出 18〜43 Mt C/年 の一部） */
export const F_VOLC_MANTLE_SHARE = 0.86;
/** CO の酸化の上限 [mol/年]（OH の供給：Kasting 2014、Batalha et al. 2015 の CO の暴走の境 3×10¹⁰ cm⁻²s⁻¹ × 地球の面積）と、
 *  一次の分解に変わる量（大気の mol に対する割合、仮定：10 ppm） */
export const CO_OH_MAX = 8e12;
export const K_CO = 1e-5;
export const W0 = 4.5e11;         // kg CO₂ / 年（Phase 2-10：海底の風化 W_SF0 = 0.5×10¹¹ と合わせて、現在の地球で放出 5×10¹¹ と釣り合う）
export const LAND_AREA0 = 1.49e14; // m²
export const PCO2_REF = 280e-6 * 101325 * 44.01 / 28.97; // 280 ppm の CO₂ の分圧（質量で数えた柱の重さ）[Pa]
export const OCEAN_BUFFER = 50;
export const T_WEATHER = 13.7;    // K
export const BETA_CO2 = 0.3;
/**
 * 海底の風化（玄武岩の炭酸塩化、Phase 2-10）：W_sf = W_SF0·(地殻の動きやすさ)·(pCO₂/280 ppm)^0.23·exp(−E/R·(1/T_孔 − 1/T_孔0))
 * （Brady & Gíslason 1997 の実験、Krissansen-Totton & Catling 2017 の形。E = 41 kJ/mol、孔の水の温度 = 深層の水温 + 9 K、深層の水温は緯度 50° より極の海の
 * 表面の平均（深層の水ができる所）。W_SF0 は現在の放出の約1割（同論文の事前分布の中ほど。仮定）。陸の少ない惑星でも CO₂ を取り除く
 */
export const W_SF0 = 0.1 * 5e11;   // kg CO₂/年
export const E_SF = 41000;         // J/mol
export const T_PORE0 = 275 + 9;    // K
export const OCEAN_MASS0 = 1.4e21; // kg（現在の地球の海）

/** 4×4 の連立一次方程式（ガウスの消去法、部分ピボット） */
function solve4(A: number[][], b: number[]) {
  const n = 4, M = A.map((r, i) => [...r, b[i]]);
  for (let k = 0; k < n; k++) {
    let pi = k; for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[pi][k])) pi = i;
    [M[k], M[pi]] = [M[pi], M[k]];
    const d = M[k][k] || 1e-300;
    for (let i = k + 1; i < n; i++) { const f = M[i][k] / d; for (let j = k; j <= n; j++) M[i][j] -= f * M[k][j]; }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / (M[i][i] || 1e-300); }
  return x;
}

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
  /** Phase 2-11：沈み込んだ堆積物の炭素を元素エンジンが火山弧から戻すとき true（マントルから直接出る分だけを F_VOLC0 から） */
  recycledCarbonFn: () => boolean = () => false;
  get recycledCarbon() { return this.recycledCarbonFn(); }
  atmosphereShare() {
    const w = this.w;
    if (w.stats.oceanVolume <= 0 || w.derived.molten) return 1;
    return 1 / (1 + OCEAN_BUFFER * Math.min(3, w.stats.oceanVolume * 1025 / OCEAN_MASS0));
  }

  /** 直前の海底の風化の係数（CO₂ の項を除く）[kg CO₂/年] */
  seafloorFactor = 0;
  /** 海底の風化の CO₂ の項を除いた速さ [kg CO₂/年]（液体の海が無ければ 0） */
  seafloorTerm(tect: number) {
    const w = this.w;
    if (w.stats.oceanVolume <= 0 || w.derived.molten) return 0;
    let t = 0, a = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (!(w.waterDepth[c] > 0)) continue;
      if (Math.abs(w.grid.center[c * 3 + 1]) < 0.766) continue; // 緯度 50° より極
      t += Math.max(271.2, w.surfaceTemperature[c]) * w.area[c]; a += w.area[c];
    }
    const tDeep = a > 0 ? t / a : 275;
    const tp = tDeep + 9;
    return W_SF0 * tect * Math.exp(-E_SF / 8.314 * (1 / tp - 1 / T_PORE0));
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
    const Fv = F_VOLC0 * factor * (this.recycledCarbon ? F_VOLC_MANTLE_SHARE : 1);
    const Wc = this.weatheringClimateTerm();
    const share = this.atmosphereShare();
    let R = w.carbon[0] / share;
    const sub = Math.max(1, Math.ceil(years / 1e4));
    const h = years / sub;
    let wSum = 0;
    const sfT = this.seafloorTerm(factor); this.seafloorFactor = sfT;
    for (let i = 0; i < sub; i++) {
      const p = R * share * w.derived.gravity / (4 * Math.PI * w.params.planetRadius ** 2);
      // 風化は CO₂ の 0.3 乗に比例。小刻み（1万年以下）の陽解法で、負にならないようにする。海底の風化は 0.23 乗（Phase 2-10）
      const Wn = Wc * Math.pow(Math.max(0, p) / PCO2_REF, BETA_CO2) + sfT * Math.pow(Math.max(0, p) / PCO2_REF, 0.23);
      const Rn = Math.max(0, R + (Fv - Wn) * h);
      wSum += (R - Rn + Fv * h);
      R = Rn;
    }
    w.carbon[0] = R * share;
    w.carbon[2] += Fv * years; // 累計の放出
    this.outgassing = Fv; this.weathering = years > 0 ? wSum / years : Wc * Math.pow(this.pCO2 / PCO2_REF, BETA_CO2);
    this.photochemistry(years, factor);
    this.updateAtmosphereMass();
    this.updateTau();
  }

  /** 微量の気体を mol だけ増減する（生命エンジンとの交換。負にはしない。増減の分は N₂ で埋める）。実際に変えた mol を返す */
  addTraceGas(gas: 'H2', mol: number) {
    const w = this.w, p = w.params, comp = p.atmosphereComposition as Record<string, number>;
    const nAtm = p.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass);
    if (!(nAtm > 0)) return 0;
    const x0 = comp[gas] ?? 0, x1 = Math.max(0, x0 + mol / nAtm), dx = x1 - x0;
    if (!dx || (comp.N2 ?? 0) - dx < 0) return 0;
    p.atmosphereComposition = { ...comp, [gas]: x1, N2: (comp.N2 ?? 0) - dx } as typeof p.atmosphereComposition;
    const gen = w.derived, d = derive(p);
    w.derived = { ...d, vaporMass: gen.vaporMass, liquidWaterMass: gen.liquidWaterMass, waterPhase: gen.waterPhase, molten: gen.molten };
    return dx * nAtm;
  }

  /** 大気の N₂ を mol だけ増減する（生物の窒素固定は −）。大気の質量と組成に反映する */
  addN2(mol: number) {
    const w = this.w, p = w.params;
    const nAtm = p.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass);
    if (!(nAtm > 0) || !mol) return;
    const comp = p.atmosphereComposition as Record<string, number>;
    const d = mol, n1 = nAtm + d;
    if (!(n1 > 0)) return;
    const next: Record<string, number> = {};
    for (const [g, x] of Object.entries(comp)) next[g] = x * nAtm / n1;
    next.N2 = ((comp.N2 ?? 0) * nAtm + d) / n1;
    if (next.N2 < 0) return;
    p.atmosphereComposition = next as typeof p.atmosphereComposition;
    p.dryAtmosphereMass += d * 0.0280134;
    this.lastDryMass += d * 0.0280134; this.massTouched = true;
    const gen = w.derived, dd = derive(p);
    w.derived = { ...dd, vaporMass: gen.vaporMass, liquidWaterMass: gen.liquidWaterMass, waterPhase: gen.waterPhase, molten: gen.molten };
  }

  /** 生物圏が使う H₂ の速さ [mol/年]（生命エンジンとの交換。負なら生物圏が出している） */
  get bioH2Sink() { return this.w.climateState[5]; }
  set bioH2Sink(v: number) { this.w.climateState[5] = v; }
  /** 生物圏が出す CH₄ の速さ [mol/年]（メタン生成。前の値と半分ずつ混ぜる。保存して復元で同じ結果にするため世界の状態に置く） */
  get bioCH4Source() { return this.w.climateState[6]; }
  /** 生物圏が大気へ出す O₂ の速さ [mol/年]（負なら大気から取る。chemState[1]） */
  get bioO2Source() { return this.w.chemState[1]; }
  set bioO2Source(v: number) { this.w.chemState[1] = v; }
  set bioCH4Source(v: number) { this.w.climateState[6] = v; }
  /** 直前の光化学の値（表示用） */
  photo = { h2Source: 0, h2Escape: 0, ch4Source: 0, ch4Bio: 0, ch4Sink: 0, ch4Equilibrium: 0, ch4Lifetime: 0, impactFlux: 1, active: false, o2Sink: 0, weatherOx: 0, pyrWeather: 0, so4Weather: 0, feWeather: 0, ch4Ox: 0, h2Ox: 0, coOx: 0 };

  /** 酸素の無い大気の H₂・CH₄（モル分率を平衡値へ近づける。増減の分は N₂ で埋めて合計を保つ） */
  private photochemistry(years: number, tect: number) {
    const w = this.w, p = w.params, comp = p.atmosphereComposition as Record<string, number>;
    const flux = impactFluxFactor(p, w.simTime);
    this.photo.impactFlux = flux;
    this.photo.active = !(w.derived.molten || years <= 0 || !(p.dryAtmosphereMass > 0));
    if (!this.photo.active) return;
    const n = p.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass); // mol
    const area = 4 * Math.PI * p.planetRadius ** 2;
    const kEsc = ESCAPE_COEF * area / 6.02214076e23 * YEAR; // mol/年（× f_T）
    const H0 = (comp.H2 ?? 0) * n, M0 = (comp.CH4 ?? 0) * n, O0 = (comp.O2 ?? 0) * n;
    // 生物が使った H₂ は宇宙へ逃げる前に減る。放出より多く使ったら大気にたまっている H₂ を減らす（Phase 2-6：以前は 0 で打ち切り、
    // 足りない分の H がどこからも引かれなかった）。それでも足りない分（大気に無い H₂ を使った分）は記録して既知の問題とする
    const sH2raw = H2_OUTGAS0 * tect + impactMassFlux(p, w.simTime) * IMPACT_FE / 0.055845 - this.bioH2Sink;
    const sH2 = Math.max(-0.5 * H0 / years, sH2raw);
    w.chemState[2] += Math.max(0, sH2 - sH2raw) * years; // 大気に無かった H₂ の累計（mol）
    const sAbio = CH4_ABIOTIC0 * tect, sCH4 = Math.max(0, sAbio + this.bioCH4Source);
    const cs = w.chemState, landF = this.landFraction();
    // O₂ との反応の速さ（mol/年）。オゾンができると光化学が弱まる（k が √f_O₂ に反比例して小さくなる：Goldblatt et al. 2006 の考え方の簡単な形。仮定）
    const kOx = (O: number) => K_OX0 / (1 + Math.sqrt(Math.max(0, O / n) / O_SHIELD));
    // 酸化的風化：堆積物の有機炭素（生命が埋めた分）が陸で O₂ と反応する（Berner 2006 の √(O₂) の依存。速さは陸の割合・地殻の動きやすさに比例）
    const kW = KW_OX * tect * landF;
    // 削られた岩の二価鉄が酸化される（4 Fe²⁺ + O₂ → 2 Fe₂O₃）。O₂ の流れは侵食の速さから（Phase 2-10）
    // 二価鉄の量は直前の侵食の刻みで決めて世界の状態（chemState[4]）に置く（保存→復元で同じ結果にするため。侵食の速さの配列は保存しない）
    const feO2 = (w.chemState[4] ?? 0) / 4; // mol O₂/年（O₂ が十分あるとき）
    const fFe = (o: number) => feO2 * o / (o + K_FE_WEATHER);
    const f = (H: number, M: number, O: number, C: number) => {
      const o = Math.max(0, O) / n, k = kOx(O);
      const rMO = k * o * Math.max(0, M), rHO = 5 * k * o * Math.max(0, H), wox = kW * Math.max(0, C) * Math.sqrt(o / 0.21);
      return [
        sH2 + 4 * M / CH4_LIFETIME - kEsc * H / n - 2 * rHO,
        sCH4 - M / CH4_LIFETIME - 2 * kEsc * M / n - rMO,
        this.bioO2Source * (O > 0 || this.bioO2Source > 0 ? 1 : 0) - 2 * rMO - rHO - wox - fFe(o),
        -wox
      ];
    };
    // 陰的オイラー法（小刻み）＋ニュートン法：反応はとても速いので、長い刻みでも安定に釣り合いへ近づく
    const nsub = years > 1e3 ? 24 : years > 1 ? 4 : 1, tau = years / nsub;
    let H = H0, M = M0, O = O0, C = cs[0], destroyed = 0, oxidizedC = 0, rmoSum = 0, rhoSum = 0, feSum = 0;
    for (let s = 0; s < nsub; s++) {
      const x0 = [H, M, O, C];
      let x = [...x0];
      for (let it = 0; it < 40; it++) {
        const fx = f(x[0], x[1], x[2], x[3]);
        const F = x.map((v, i) => v - x0[i] - tau * fx[i]);
        const J: number[][] = [];
        for (let jx = 0; jx < 4; jx++) {
          const hdx = Math.max(1e-6 * Math.abs(x[jx]), 1e-3 * n * 1e-12 + 1);
          const xp = [...x]; xp[jx] += hdx;
          const fp = f(xp[0], xp[1], xp[2], xp[3]);
          for (let i = 0; i < 4; i++) { J[i] = J[i] ?? []; J[i][jx] = (i === jx ? 1 : 0) - tau * (fp[i] - fx[i]) / hdx; }
        }
        const dx = solve4(J, F.map(v => -v));
        let worst = 0;
        for (let i = 0; i < 4; i++) { const nx = Math.max(0, x[i] + dx[i]); worst = Math.max(worst, Math.abs(nx - x[i]) / Math.max(1, Math.abs(x[i]))); x[i] = nx; }
        if (worst < 1e-10) break;
      }
      const o = x[2] / n, k = kOx(x[2]);
      const rMO = k * o * x[1], rHO = 5 * k * o * x[0], wox = kW * x[3] * Math.sqrt(o / 0.21);
      destroyed += tau * (x[1] / CH4_LIFETIME + 2 * kEsc * x[1] / n + rMO);
      oxidizedC += tau * wox; rmoSum += tau * rMO; rhoSum += tau * rHO; feSum += tau * fFe(o);
      [H, M, O, C] = x;
    }
    // 炭素：分解・酸化した CH₄ と、風化で酸化した有機炭素は CO₂ へ
    // 交換できる炭素 R（大気＋海）に足す：大気の量 carbon[0] は R × 大気の割合（Phase 2-5 で修正：以前は大気の量に直接足し、R としては 1/割合 倍になっていた）
    w.carbon[0] += (destroyed + oxidizedC) * 0.0440095 * this.atmosphereShare();
    cs[0] = C;
    this.photo.ch4Sink = destroyed / years; this.photo.ch4Bio = this.bioCH4Source;
    const kCH4 = n / CH4_LIFETIME + 2 * kEsc + kOx(O) * (O / n) * n;
    this.photo.ch4Equilibrium = sCH4 / kCH4; this.photo.ch4Lifetime = n / kCH4;
    this.photo.o2Sink = (2 * rmoSum + rhoSum + oxidizedC + feSum) / years; this.photo.weatherOx = oxidizedC / years;
    this.photo.feWeather = feSum / years; this.photo.ch4Ox = 2 * rmoSum / years; this.photo.h2Ox = rhoSum / years;
    // 組成：H₂・CH₄・O₂ は mol をそのまま増減し、乾燥大気の質量も変える（Phase 2-7：以前は H₂・CH₄ の増減を N₂ で埋めており、
    // 窒素の量が H₂・CH₄ の変化の分だけ増減していた＝窒素の保存の誤り）
    const moles: Record<string, number> = {};
    for (const [g, x] of Object.entries(comp)) moles[g] = x * n;
    // 黄鉄鉱の酸化的風化（Phase 2-7）：FeS₂ + 15/4 O₂ + 7/2 H₂O → Fe(OH)₃ + 2 H₂SO₄。速さは有機炭素の風化と同じ形
    //（陸の割合・地殻の動きやすさ・√(f_O₂/0.21)：Berner 2006、Bolton et al. 2006）。O₂ は大気から、硫酸は海へ（生命の硫酸のたまりへ）
    const pyr = cs[3] ?? 0, oEnd = Math.max(0, O) / n;
    let wpy = pyr > 0 && oEnd > 0 ? Math.min(pyr, kW * pyr * Math.sqrt(oEnd / 0.21) * years) : 0;
    wpy = Math.min(wpy, 0.5 * Math.max(0, O) / 3.75);
    if (wpy > 0) { cs[3] = pyr - wpy; O -= 3.75 * wpy; }
    this.photo.pyrWeather = wpy / years; this.photo.so4Weather = 2 * wpy / years;
    // CO（Phase 2-11）：水蒸気の光分解でできる OH と反応して CO₂ になる（正味 CO + H₂O → CO₂ + H₂：Kasting 1990・2014）。
    // OH の供給（≈ 水の光分解の速さ）が上限で、CO の放出がそれを超えると CO がたまる（CO の暴走：Kasting 2014、Batalha et al. 2015 の
    // 約 3×10¹⁰ 分子/cm²/s ＝ 全球 約 8×10¹² mol/年）。少ないときは一次の分解（半飽和の量 K_CO は仮定）。陰的に解く
    let coOx = 0;
    const co0 = moles.CO ?? 0;
    if (co0 > 0) {
      const S = CO_OH_MAX * years, K = K_CO * n, bq = K - co0 + S;
      const x = (-bq + Math.sqrt(bq * bq + 4 * co0 * K)) / 2;
      coOx = Math.max(0, co0 - Math.max(0, x));
      moles.CO = co0 - coOx;
      w.carbon[0] += coOx * 0.0440095 * this.atmosphereShare();
    }
    this.photo.coOx = coOx / Math.max(1e-30, years);
    moles.H2 = H + coOx; moles.CH4 = M; moles.O2 = O;
    this.setMoles(moles, (O - O0) * 0.031998 + (H - H0) * 0.0020159 + (M - M0) * 0.0160425 + coOx * (0.0020159 - 0.0280101));
    this.photo.h2Source = sH2; this.photo.h2Escape = kEsc * H / n; this.photo.ch4Source = sAbio;
  }

  /** 削られた岩の二価鉄の量 [mol Fe/年]（侵食の速さ × 面積 × 密度 × FeO の割合 × 二価鉄の割合。Phase 2-10） */
  /** 侵食の刻みのあとに呼ぶ：削られた岩の二価鉄の量を世界の状態に置く（Phase 2-10） */
  updateErodedFe2() { this.w.chemState[4] = this.erodedFe2(); }
  private erodedFe2() {
    const w = this.w, nOx = OXIDES.length, iFe = OXIDES.indexOf('FeO');
    let s = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      const r = w.erosionRate[c];
      if (!(r > 0)) continue;
      const rho = w.crustDensity[c] > 0 ? w.crustDensity[c] : 2800;
      s += r * w.area[c] * rho * (w.rockOxides[c * nOx + iFe] / 100) / 0.071844 * FE2_FRACTION;
    }
    return s;
  }
  /** 陸の割合（酸化的風化の面積） */
  private landFraction() {
    const w = this.w; let land = 0, all = 0;
    for (let c = 0; c < w.grid.cellCount; c++) { all += w.area[c]; if (!(w.waterDepth[c] > 0)) land += w.area[c]; }
    return all > 0 ? land / all / 0.29 : 1; // 現在の地球（陸 29%）= 1
  }
  /** 各気体の mol から組成を作り直す（dMass：乾燥大気の質量の変化 kg） */
  private setMoles(moles: Record<string, number>, dMass: number) {
    const w = this.w, p = w.params;
    let total = 0; for (const v of Object.values(moles)) total += Math.max(0, v);
    if (!(total > 0)) return;
    const next: Record<string, number> = {};
    for (const [g, v] of Object.entries(moles)) { const x = Math.max(0, v) / total; if (x >= 1e-12 || g === 'N2') next[g] = x; }
    p.atmosphereComposition = next as typeof p.atmosphereComposition;
    if (dMass) { p.dryAtmosphereMass += dMass; this.lastDryMass += dMass; this.massTouched = true; }
    const gen = w.derived, d = derive(p);
    w.derived = { ...d, vaporMass: gen.vaporMass, liquidWaterMass: gen.liquidWaterMass, waterPhase: gen.waterPhase, molten: gen.molten };
  }
  private massTouched = false;
  /** 大気の O₂ を mol だけ増減する（生命エンジンとの交換。負にはしない）。実際に変えた mol を返す */
  addO2(mol: number) {
    const w = this.w, p = w.params, comp = p.atmosphereComposition as Record<string, number>;
    const n = p.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass);
    if (!(n > 0) || !mol) return 0;
    const moles: Record<string, number> = {};
    for (const [g, x] of Object.entries(comp)) moles[g] = x * n;
    const o0 = moles.O2 ?? 0, o1 = Math.max(0, o0 + mol);
    moles.O2 = o1;
    this.setMoles(moles, (o1 - o0) * 0.031998);
    return o1 - o0;
  }
  /** 堆積物の有機炭素（mol）を増やす（生命の有機炭素の埋没） */
  addSedimentOrganic(mol: number) { if (mol > 0) this.w.chemState[0] += mol; }
  /** 生命が埋めた黄鉄鉱（FeS₂ の mol）。酸化的風化で O₂ を使う元（chemState[3]。Phase 2-7） */
  addSedimentPyrite(mol: number) { if (mol > 0) this.w.chemState[3] += mol; }

  /** CO₂ の増減を乾燥大気の質量と組成に反映し、0.1% 以上変わったら気圧に依存する量を計算し直す */
  private updateAtmosphereMass() {
    const w = this.w, p = w.params;
    const comp = p.atmosphereComposition;
    // CO₂ 以外の気体の質量は変えない
    const others = this.lastDryMassOthers();
    const newMass = others + w.carbon[0];
    // 光化学・生命との交換で乾燥大気の質量が少しでも変わったら、気圧に依存する量も計算し直す（保存→復元で同じ結果にするため）
    this.pressureChanged = this.massTouched; this.massTouched = false;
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
    // 水蒸気の濃い大気・マグマの惑星：初期条件の τ₀ から CO₂ の変化だけを足す（従来の式）
    const C = Math.max(1e-3, w.carbon[0]), C0 = Math.max(1e-3, w.carbon[1]);
    const dF = C0 > 1 ? 5.35 * Math.log(C / C0) : 0;
    const area = 4 * Math.PI * p.planetRadius ** 2;
    const Sabs = d.meanInsolation * (1 - p.surfaceAlbedo) / 4 + p.internalHeatFlow / area;
    const tau0 = p.greenhouseOpticalDepth;
    const steamTau = Math.max(0, tau0 + dF * (1 + 0.75 * tau0) / (0.75 * Math.max(1, Sabs)));
    if (d.molten) return this.tau = steamTau;
    // S11.4：水蒸気のモル比 r が 0.25〜1、または全球平均の地表の温度が 353〜373 K のあいだは、組成からの式と水蒸気の濃い大気の式を線形に混ぜる（以前は境で光学的厚さが跳ねた）
    const sb = steamBlend(w); // 水蒸気のモル比と温度から（atmosphere.steamBlend）
    if (sb >= 1) return this.tau = steamTau;
    const tc = compositionTau(this.pCO2, this.ch4Ppm(), pressureFactor(w));
    return this.tau = (1 - sb) * tc + sb * steamTau;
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
      surfacePressure: w.derived.surfacePressure, dryMass: total, share: this.atmosphereShare(), outgassedTotal: w.carbon[2], photo: { ...this.photo }
    };
  }
}

/**
 * 大気組成からの温室効果の光学的厚さ（Phase 1-10）。水蒸気の循環が働く大気（全球平均の水蒸気が乾燥大気の 5% 未満）で使う。
 * 現在の地球（CO₂ の質量から求めた分圧 64.6 Pa＝420 ppm）で外向き放射の割合 k₀ = 1/(1 + 0.75·τ₀) = 0.6035（TAU_REF）を基準に、
 *   k = k₀ − (F_CO₂(p) − F_CO₂(64.6 Pa) + F_CH₄) / 396 W/m²
 * F_CO₂ は CO₂ の放射強制力：x = p/64.6 Pa として、x ≤ 1 は 5.32·ln x、x > 1 は 5.32·ln x + 0.39·(ln x)²（濃い CO₂ で対数より強くなる：
 * Byrne & Goldblatt 2014 の形）。CO₂ の温室効果の合計は 0 未満にならない（現在の地球の CO₂ の分 約32 W/m²：Schmidt et al. 2010 の割合の概数）。
 * F_CH₄ = 0.036·(√M − √1.9)（M は ppb。Myhre et al. 1998、最大 30 W/m²）。H₂ の衝突誘起吸収・N₂ の気圧による幅の広がりは未実装。
 * 水蒸気の量の変化は、Simulation の水蒸気のフィードバック（Δτ = 0.17·ln(W̄/20)）で加える。
 * 以前は初期条件ごとの τ₀（推定地表温度に合わせた仮定）から CO₂ の対数の変化だけを足していたため、CO₂ が大きく減っても温室効果が残った。
 */
/**
 * 基準の外向き放射の割合 k₀ = 外向き 239 W/m² ÷ 地表の放射 396 W/m²（Trenberth, Fasullo & Kiehl 2009）= 0.6035 → τ₀ = 0.876。
 * Phase 2-6 で修正：以前は k₀ を一様な 288 K の放射 390 W/m² で決めていた（τ₀ = 0.83）。地表の温度は場所ごとに違い、
 * σT⁴ の全球平均は σ(平均T)⁴ より大きい（396 > 390：ジェンセンの不等式）ため、同じ平均気温で外向き放射が約1.5%多く、約 1.5 K 冷えていた。
 */
export const TAU_REF = 0.876, SURF_LW_REF = 396;
export const CO2_REF_PA = 64.6; // 現在の地球の CO₂ の質量 × g ÷ 面積（420 ppm × 44/29 × 101325 Pa）
export const F_CO2_REF = 32;
export function co2Forcing(pPa: number) {
  const x = Math.max(1e-12, pPa / CO2_REF_PA), l = Math.log(x);
  return x <= 1 ? 5.32 * l : 5.32 * l + 0.39 * l * l;
}
/**
 * S11.4：気圧による吸収線の広がり（圧力広がり）。吸収係数は全体の気圧にほぼ比例するので（ローレンツ形の線の裾：Pierrehumbert 2010 §4.4）、
 * 温室効果の気体の「効く量」を全体の気圧 ÷ 1 気圧（P/P₀）倍にする：CO₂ は分圧 × P/P₀、CH₄ は混合比 × (P/P₀)²（柱の量 ∝ 混合比 × P）、
 * 水蒸気は柱の量 × P/P₀（Simulation の水蒸気の温室効果）。確かめ：窒素を2倍（約 1.8 気圧）にすると現在の地球で約 +4 K
 * （Goldblatt et al. 2009, Nature Geosci. 2, 891 の +4.4 K とおおよそ合う）。以前は全体の気圧によらず、0.1〜0.2 気圧でも 1 気圧と同じ温室効果だった
 */
export function pressureFactor(w: { derived: { surfacePressure: number } }) {
  const P = w.derived.surfacePressure;
  return P > 0 ? P / 101325 : 1;
}
export function compositionTau(pCO2: number, ch4ppm: number, pf = 1) {
  const fc = Math.max(-F_CO2_REF, co2Forcing(pCO2 * pf)); // CO₂ の温室効果の合計（F_CO2_REF + fc）は 0 以上
  const fm = Math.min(30, Math.max(0, 0.036 * (Math.sqrt(ch4ppm * pf * pf * 1000) - Math.sqrt(1.9))));
  const k = Math.min(0.95, Math.max(0.05, 1 / (1 + 0.75 * TAU_REF) - (fc + fm) / SURF_LW_REF));
  return (1 / k - 1) / 0.75;
}
