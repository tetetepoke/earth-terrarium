import { M_H2O, R_GAS, T_CRIT_WATER, YEAR } from './constants';
import { boilingPoint, saturationVaporPressure } from './planet';
import { elevationOf, type WorldState } from './world';

/**
 * 大気・気象エンジン（Phase 1-4）。地表付近の1層の大気を、熱収支エンジンの地表温度から診断・時間発展させる。
 *
 * - 気温：地表温度 − 気温減率 6.5 K/km × 標高（陸のみ）
 * - 気圧：大気大循環の3細胞（ハドレー・フェレル・極）の地上気圧の型 ＋ 地表温度の東西方向のゆらぎによる熱的低気圧・高気圧
 *   ・ハドレー循環の幅 φ_H は Held & Hou (1980) の角運動量保存の式 φ_H = √(5gHΔ/(3Ω²a²)) から決める（Δ = 年平均の日射による放射平衡温度の赤道と極の差 / 平均）
 *   ・細胞の中心（熱帯収束帯）は ±30°で東西平均の地表温度が熱帯の平均を上回る分の重心の緯度（季節で南北に動く）
 * - 風：気圧傾度力・コリオリの力・地表の摩擦（線形抵抗）のつり合い  f k×v = −∇p/ρ − r v  を解く
 *     v = (−r G + f k×G) / (r² + f² + cβ)、G = ∇p/ρ（cβ は赤道付近の β 効果の拘束、c = 50 m/s）
 * - 水蒸気：鉛直に積算した水蒸気量 W [kg/m²] を、風による移流（上流差分の流束形式で全球の水を厳密に保存）・蒸発・降水で時間発展
 *   ・飽和量 W_sat = ρ_v,sat(T_a) × 水蒸気のスケールハイト H_v = R_v T_a² / (L Γ)（気温減率で上空ほど飽和水蒸気圧が下がるため）
 *   ・蒸発：バルク式 E = ρ_a C_E (|v| + 3 m/s)(q_sat(T_s) − q_a) × 地表の湿り具合 β（海 1、海氷 0.3、陸は土壌の水分/150 mm）
 *   ・降水：相対湿度 RH = W/W_sat が 0.7 を超えると  dW/dt = −W·s/τ、s = ((RH−0.7)/0.3)²、τ = 4日。飽和を超えた分はすぐに降る
 *     山に向かう風では上空ほど W_sat が小さいので雨が増え、風下は乾く（雨陰）
 *   ・地表が沸点より熱い場所に落ちた雨はすぐに蒸発し直す（降水 0 として扱う）
 * - 雲量：相対湿度から Sundqvist (1989) の式  c = 1 − √((1−RH)/(1−0.6))（RH > 0.6）
 * - 潜熱：蒸発で地表から L·E を奪い、降水の凝結熱 L·P はハドレー循環の範囲なら熱帯全体に、外側は同じ緯度帯に一様に配る（弱い温度勾配の近似）→ 熱収支エンジンに W/m² として渡す（L = 2.5×10⁶ J/kg で一定）
 * - 陸の水：陸の降水量・蒸発量を水循環エンジン（hydrology.ts）に渡す。蒸発は湖面・土壌から引く
 *
 * 水蒸気が大気の質量の5%以上ある高温の大気では、薄い水蒸気の近似が成り立たないため水の循環を計算しない（未計算と表示）。
 * 長い時間刻み（3時間より長い）では、水蒸気を3時間ぶんだけ進め、その間の平均の降水・蒸発の速さを刻み全体に使う（長期近似）。
 */
export const LAPSE = 6.5e-3;      // K/m
export const L_V = 2.5e6;         // J/kg
export const R_V = R_GAS / M_H2O; // J/kg/K
export const C_E = 1.3e-3;        // 蒸発のバルク係数
export const GUST = 3;            // m/s（風が弱くても乱流で蒸発する分）
export const RH_RAIN = 0.7;
export const TAU_RAIN = 4 * 86400;
export const RH_CLOUD = 0.6;
export const SOIL_MAX = 150;      // kg/m²（= mm）
export const DRAG_OCEAN = 1.5e-5; // 1/s
export const DRAG_LAND = 3e-5;
export const WIND_MAX = 30;       // m/s
export const ATM_DT_MAX = 3 * 3600;
export const K_EDDY = 1.5e6;      // m²/s（中緯度の渦による水蒸気の拡散係数）      // m²/s（中緯度の渦による水蒸気の拡散係数）
export const P_AMP = 0.07;        // 地上気圧の南北の型の振幅 = P_AMP × 地表気圧 × Δ（現在の地球で ±約10 hPa：東西平均の海面気圧の観測 赤道 1011・亜熱帯 1018・亜寒帯 990〜1010 hPa の平均的な振幅。Phase 1-10 で ±4 hPa から変更）
export const THERMAL_BETA = 0.125; // 熱的低気圧：境界層の厚さ 1 km ÷ 大気のスケールハイト 8 km
const BANDS = 36;

export interface WaterBudget { evaporation: number; precipitation: number; runoff: number; oceanChange: number; time: number }

export class Atmosphere {
  readonly n: number;
  private tq: Float64Array;   // 隣への接線方向の単位ベクトル（セル×4×3）
  private dist: Float64Array; // 隣までの距離 m
  private edgeLen: Float64Array;
  private lat: Float64Array;  // 緯度 [rad]
  private band: Uint8Array;
  private bandArea: Float64Array;
  /** 診断量 */
  readonly airTemperature: Float32Array;
  readonly saturation: Float32Array;   // W_sat [kg/m²]
  readonly evaporation: Float32Array;  // kg/m²/s（直前の刻みの平均）
  readonly latent: Float64Array;       // W/m²（熱収支へ：L(P − E)）
  budget: WaterBudget = { evaporation: 0, precipitation: 0, runoff: 0, oceanChange: 0, time: 0 };
  /** 熱帯収束帯の緯度・ハドレー循環の幅 [度]・南北の温度差 [K]（表示と説明用） */
  circulation = { itcz: 0, hadley: 30, ferrel: 60, deltaT: 0, amplitude: 0 };
  lastSubsteps = 0;
  /** 直前の刻みの陸の降水・蒸発の量 [kg/m²]（dtA の間）、海との水のやりとり [kg]（降水 − 蒸発）、水蒸気を進めた時間 [s] */
  readonly landP: Float64Array; readonly landE: Float64Array;
  lastOceanExchange = 0; lastDtA = 0;
  /**
   * 水の循環を計算できる条件か：水蒸気が大気の質量の 5% 未満（薄い水蒸気の近似が成り立つ）。
   * 超えるとき（高温・高圧の水蒸気の多い大気）は蒸発・降水を計算せず「未計算」と表示する。
   */
  moistActive = true;
  private boil: number;
  private omega: number;
  private rhoAir: number;
  private cBeta = 0;
  /** 放射平衡温度の赤道と極の差 [K] と全球平均 [K]（Held & Hou の式に使う。Simulation が年平均の日射から設定） */
  radiativeContrast = { delta: 0, mean: 288 };

  constructor(readonly w: WorldState) {
    const g = w.grid, n = g.cellCount, R = w.params.planetRadius;
    this.n = n;
    this.tq = new Float64Array(n * 12); this.dist = new Float64Array(n * 4); this.edgeLen = new Float64Array(n * 4);
    this.lat = new Float64Array(n); this.band = new Uint8Array(n); this.bandArea = new Float64Array(BANDS);
    for (let c = 0; c < n; c++) {
      const x = g.center[c * 3], y = g.center[c * 3 + 1], z = g.center[c * 3 + 2];
      this.lat[c] = Math.asin(Math.max(-1, Math.min(1, y)));
      this.band[c] = Math.min(BANDS - 1, Math.floor((this.lat[c] / Math.PI + 0.5) * BANDS));
      this.bandArea[this.band[c]] += w.area[c];
      for (let q = 0; q < 4; q++) {
        const j = g.neighbors[c * 4 + q];
        let dx = g.center[j * 3] - x, dy = g.center[j * 3 + 1] - y, dz = g.center[j * 3 + 2] - z;
        const dot = dx * x + dy * y + dz * z;
        dx -= dot * x; dy -= dot * y; dz -= dot * z;
        const l = Math.hypot(dx, dy, dz) || 1;
        this.tq.set([dx / l, dy / l, dz / l], (c * 4 + q) * 3);
        const cosA = Math.max(-1, Math.min(1, x * g.center[j * 3] + y * g.center[j * 3 + 1] + z * g.center[j * 3 + 2]));
        this.dist[c * 4 + q] = R * Math.acos(cosA);
        this.edgeLen[c * 4 + q] = 0.5 * (Math.sqrt(w.area[c]) + Math.sqrt(w.area[j]));
      }
    }
    this.airTemperature = new Float32Array(n); this.saturation = new Float32Array(n);
    this.cloudType = new Float32Array(n * 3);
    this.evaporation = new Float32Array(n); this.latent = new Float64Array(n);
    this.landP = new Float64Array(n); this.landE = new Float64Array(n);
    const d = w.derived;
    this.boil = boilingPoint(d.surfacePressure);
    this.omega = 2 * Math.PI / w.params.rotationPeriod;
    this.cBeta = 50 * 2 * this.omega / w.params.planetRadius;
    // 地上の空気の密度 ρ = pM/(RT)（乾燥大気の平均モル質量、基準温度は全球平均で更新）
    this.rhoAir = d.surfacePressure * Math.max(1e-3, d.meanMolarMass) / (R_GAS * 288);
    this.diagnose();
  }

  /** 地表気圧が変わったら（大気化学）沸点などを計算し直す */
  refreshPressure() { this.boil = boilingPoint(this.w.derived.surfacePressure); }

  /** 気温・飽和水蒸気量・気圧・風・雲を今の状態から計算する（状態は変えない） */
  diagnose() {
    const w = this.w, n = this.n, T = w.surfaceTemperature, d = w.derived;
    let Tm = 0, A = 0;
    const bandT = new Float64Array(BANDS), bandO = new Float64Array(BANDS), bandOA = new Float64Array(BANDS);
    for (let c = 0; c < n; c++) {
      if (w.waterDepth[c] > 0) { bandO[this.band[c]] += T[c] * w.area[c]; bandOA[this.band[c]] += w.area[c]; }
      const land = w.waterDepth[c] <= 0;
      const ta = T[c] - (land ? LAPSE * Math.max(0, elevationOf(w, c)) : 0);
      this.airTemperature[c] = ta;
      this.saturation[c] = saturatedColumn(ta);
      bandT[this.band[c]] += T[c] * w.area[c];
      Tm += T[c] * w.area[c]; A += w.area[c];
    }
    Tm /= A;
    for (let b = 0; b < BANDS; b++) bandT[b] = this.bandArea[b] > 0 ? bandT[b] / this.bandArea[b] : Tm;
    this.rhoAir = d.surfacePressure * Math.max(1e-3, d.meanMolarMass) / (R_GAS * Tm);
    // 熱帯収束帯：±30°の中で、東西平均の温度が熱帯の平均を上回る分の重心の緯度（暖かい側へ寄るが、最も暖かい帯へ飛び移らない）。
    // 温度は海の多い帯では海面水温を使う（熱帯収束帯は海面水温の高い所に沿う。陸は季節の温まり方が大きく、重心が動きすぎるため：Phase 1-10）
    const itT = new Float64Array(BANDS);
    for (let b = 0; b < BANDS; b++) itT[b] = bandOA[b] > 0.2 * this.bandArea[b] ? bandO[b] / bandOA[b] : bandT[b];
    let tm = 0, ta2 = 0;
    for (let b = 0; b < BANDS; b++) { const la = ((b + 0.5) / BANDS - 0.5) * 180; if (Math.abs(la) < 30) { tm += itT[b] * this.bandArea[b]; ta2 += this.bandArea[b]; } }
    tm = ta2 > 0 ? tm / ta2 : Tm;
    let num = 0, den0 = 0;
    for (let b = 0; b < BANDS; b++) {
      const la = ((b + 0.5) / BANDS - 0.5) * 180;
      if (Math.abs(la) >= 30) continue;
      const e = Math.max(0, itT[b] - tm) * this.bandArea[b];
      num += la * e; den0 += e;
    }
    const itcz = den0 > 0 ? num / den0 : 0;
    let eq = 0, ea = 0, po = 0, pa = 0;
    for (let b = 0; b < BANDS; b++) {
      const latB = Math.abs(((b + 0.5) / BANDS - 0.5) * 180);
      if (latB < 20) { eq += bandT[b] * this.bandArea[b]; ea += this.bandArea[b]; }
      if (latB > 60) { po += bandT[b] * this.bandArea[b]; pa += this.bandArea[b]; }
    }
    const deltaT = Math.max(1, (ea > 0 ? eq / ea : Tm) - (pa > 0 ? po / pa : Tm));
    // Held & Hou (1980)：対流圏の高さ H ≈ 1.8 × 大気のスケールハイト
    const g = d.gravity, a = w.params.planetRadius;
    const H = 1.8 * R_GAS * Tm / (Math.max(1e-3, d.meanMolarMass) * g);
    // Δ は放射平衡温度の南北差（未設定なら実際の差）
    const rc = this.radiativeContrast, dH = rc.delta > 0 ? rc.delta / rc.mean : deltaT / Tm;
    const phiH = Math.min(90, Math.max(5, Math.sqrt(5 * g * H * dH / (3 * this.omega ** 2 * a * a)) * 180 / Math.PI));
    const phiF = Math.min(90, 2 * phiH);
    const amp = P_AMP * d.surfacePressure * deltaT / Tm;
    this.circulation = { itcz, hadley: phiH, ferrel: phiF, deltaT, amplitude: amp };
    const ps = d.surfacePressure;
    for (let c = 0; c < n; c++) {
      const latD = this.lat[c] * 180 / Math.PI;
      const x = Math.min(90, Math.abs(latD - itcz));
      let pz: number;
      if (x < phiH) pz = -amp * Math.cos(Math.PI * x / phiH);
      else if (x < phiF) pz = amp * Math.cos(Math.PI * (x - phiH) / (phiF - phiH));
      else pz = phiF >= 90 ? amp : -amp * Math.cos(Math.PI * (x - phiF) / Math.max(1e-6, 90 - phiF));
      // 東西平均の温度は帯の中心の間を緯度で線形補間する（帯の境目で気圧が段になり、風が縞になるのを防ぐ）
      const fb = (this.lat[c] / Math.PI + 0.5) * BANDS - 0.5, b0 = Math.max(0, Math.min(BANDS - 1, Math.floor(fb))), b1 = Math.min(BANDS - 1, b0 + 1);
      const wgt = Math.max(0, Math.min(1, fb - b0));
      const pth = -ps * THERMAL_BETA * (T[c] - (bandT[b0] * (1 - wgt) + bandT[b1] * wgt)) / Tm;
      w.pressure[c] = ps + pz + pth;
    }
    // 風：気圧傾度・コリオリ・摩擦のつり合い
    const P = w.pressure, ctr = w.grid.center, nb = w.grid.neighbors;
    for (let c = 0; c < n; c++) {
      let gx = 0, gy = 0, gz = 0;
      for (let q = 0; q < 4; q++) {
        const dp = (P[nb[c * 4 + q]] - P[c]) / this.dist[c * 4 + q] / 2;
        const o = (c * 4 + q) * 3;
        gx += dp * this.tq[o]; gy += dp * this.tq[o + 1]; gz += dp * this.tq[o + 2];
      }
      gx /= this.rhoAir; gy /= this.rhoAir; gz /= this.rhoAir;
      const kx = ctr[c * 3], ky = ctr[c * 3 + 1], kz = ctr[c * 3 + 2];
      const f = 2 * this.omega * Math.sin(this.lat[c]);
      const r = w.waterDepth[c] > 0 ? DRAG_OCEAN : DRAG_LAND;
      // 赤道付近では f → 0 でも β 効果による回転の拘束が残る（赤道変形半径 L = √(c/β)、c = 50 m/s の重力波の速さ）。
      // その大きさ cβ を分母に加える（Matsuno 1966 / Gill 1980 の赤道波の尺度）
      const den = r * r + f * f + this.cBeta * Math.cos(this.lat[c]);
      // k × G
      const cx = ky * gz - kz * gy, cy = kz * gx - kx * gz, cz = kx * gy - ky * gx;
      let vx = (-r * gx + f * cx) / den, vy = (-r * gy + f * cy) / den, vz = (-r * gz + f * cz) / den;
      const s = Math.hypot(vx, vy, vz);
      if (s > WIND_MAX) { vx *= WIND_MAX / s; vy *= WIND_MAX / s; vz *= WIND_MAX / s; }
      w.wind[c * 3] = vx; w.wind[c * 3 + 1] = vy; w.wind[c * 3 + 2] = vz;
    }
    this.updateClouds();
  }

  /**
   * 雲量（Phase 2-10 で3種類に）。どれも観測から作られた、大きな格子の気候モデルの診断の式：
   * - 層状の雲：柱の相対湿度から（Sundqvist 1989、しきい値 0.6）
   * - 対流の雲（熱帯の積乱雲とかなとこ雲）：降水の強さ P（mm/日）から C = −0.006 + 0.125·ln P、最大 0.8（Slingo 1987）。緯度 30° まで
   * - 海の下層雲（層積雲）：下層の安定度 LTS = θ₇₀₀ − θ_地表 から C = 0.057·LTS − 0.557（Klein & Hartmann 1993）。熱帯の上空の気温は
   *   どこでも深い対流の所とほぼ同じ（弱い温度勾配：Sobel et al. 2001）なので、θ₇₀₀ は熱帯のいちばん暖かい海から湿潤断熱で上げた値
   *   （Wood & Bretherton 2006 の考え方）。冷たい海流の上で下層雲が多くなる。緯度 45° まで
   * 合計は重なりを乱数として 1 − Π(1 − C_i)。種類ごとの割合は cloudType に入れる（0 層状・1 対流・2 下層）
   */
  updateClouds() {
    const w = this.w, n = this.n;
    // 熱帯のいちばん暖かい海（±20° の海の上位 10%）の平均の気温 → 700 hPa の温位
    const warm: number[] = [];
    for (let c = 0; c < n; c++) if (w.waterDepth[c] > 0 && Math.abs(this.lat[c]) < 0.35) warm.push(w.surfaceTemperature[c]);
    warm.sort((a, b) => b - a);
    let tw = 0; const m = Math.max(1, Math.floor(warm.length * 0.1)); for (let i = 0; i < Math.min(m, warm.length); i++) tw += warm[i]; tw = warm.length ? tw / Math.min(m, warm.length) : 0;
    const theta700 = tw > 0 ? (tw - moistLapse(tw - 10) * 3000) * Math.pow(1000 / 700, 0.2857) : 0;
    for (let c = 0; c < n; c++) {
      const rh = this.saturation[c] > 0 && isFinite(this.saturation[c]) ? w.vapor[c] / this.saturation[c] : 0;
      const cs = rh > RH_CLOUD ? 1 - Math.sqrt(Math.max(0, (1 - Math.min(1, rh)) / (1 - RH_CLOUD))) : 0;
      const al = Math.abs(this.lat[c]);
      const pmm = Math.max(0, w.precipMean[c]) * 86400;
      const cc = al < 0.524 && pmm > 0 ? Math.max(0, Math.min(0.8, -0.006 + 0.125 * Math.log(pmm))) : 0;
      let cl = 0;
      // 層積雲は下降気流の乾いた所の雲（雨の多い所には出ない：雨 3 mm/日 で 0）。観測の季節平均の最大 約0.8 で頭打ち（Klein & Hartmann 1993 の範囲）
      if (theta700 > 0 && al < 0.785 && w.waterDepth[c] > 0 && w.seaIce[c] < 0.5) cl = Math.max(0, Math.min(0.8, 0.057 * (theta700 - w.surfaceTemperature[c]) - 0.557)) * Math.max(0, Math.min(1, 1 - pmm / 3));
      const tot = 1 - (1 - cs) * (1 - cc) * (1 - cl);
      w.cloud[c] = tot;
      const sum = cs + cc + cl;
      this.cloudType[c * 3] = sum > 0 ? cs / sum : 1; this.cloudType[c * 3 + 1] = sum > 0 ? cc / sum : 0; this.cloudType[c * 3 + 2] = sum > 0 ? cl / sum : 0;
    }
  }
  /** 雲の種類の割合（セル × 3：層状・対流・下層。表示・診断用） */
  cloudType = new Float32Array(0);

  /**
   * dt 秒進める。水蒸気・土壌の水分を更新し、潜熱の加熱率（this.latent）と降水率（w.precipitation）を決める。
   * 降水・蒸発は刻みの中で数回に分けて計算する（移流の安定条件：1回の移動が隣のセルまでの 1/4 以下）。
   */
  private kEdge: Float64Array | null = null;
  /** 辺ごとの K·辺の長さ/距離 [m²/s × m/m]。1刻みの拡散の安定のため、面積で割った値の最大も使う */
  private eddyK() {
    if (this.kEdge) return this.kEdge;
    const w = this.w, n = this.n, nb = w.grid.neighbors, g = w.grid.center, area = w.area;
    const kd = new Float64Array(n * 4);
    const Kof = (c: number) => { const lat = Math.abs(Math.asin(g[c * 3 + 1])) * 180 / Math.PI; return K_EDDY * Math.exp(-(((lat - 45) / 20) ** 2)); };
    this.kEdgeRate = new Float64Array(n * 4);
    for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
      const j = nb[c * 4 + q];
      const dist = 0.5 * (Math.sqrt(area[c]) + Math.sqrt(area[j]));
      kd[c * 4 + q] = 0.5 * (Kof(c) + Kof(j)) * this.edgeLen[c * 4 + q] / dist;
    }
    // 安定条件用：K·辺/距離 ÷ 面積（1/s）に置き換えた配列を返す代わりに、ここでは最大値の計算に使う値を別に持つ
    for (let i = 0; i < kd.length; i++) { const c = Math.floor(i / 4), j = nb[i]; this.kEdgeRate[i] = kd[i] / Math.min(area[c], area[j]); }
    return this.kEdge = kd;
  }
  private kEdgeRate: Float64Array = new Float64Array(0);
  private upBuf = new Float64Array(0);
  /** 辺 c→j（c*4+q）の逆向きの辺の j の中での番号 */
  private get back() {
    if (this.backBuf) return this.backBuf;
    const nb = this.w.grid.neighbors, b = new Uint8Array(this.n * 4);
    for (let c = 0; c < this.n; c++) for (let q = 0; q < 4; q++) { const j = nb[c * 4 + q]; for (let r = 0; r < 4; r++) if (nb[j * 4 + r] === c) { b[c * 4 + q] = r; break; } }
    return this.backBuf = b;
  }
  private backBuf: Uint8Array | null = null;

  step(dt: number, heatCapacity?: Float64Array, meanWeight?: number, moistWindow = ATM_DT_MAX) {
    this.diagnose();
    const dryColumn = this.w.params.dryAtmosphereMass / (4 * Math.PI * this.w.params.planetRadius ** 2);
    void dryColumn;
    this.moistActive = moistCycleActive(this.w); // S11.3：判定の式を moistCycleActive にまとめた（地点の情報・温室効果と同じ）
    if (!this.moistActive) { this.latent.fill(0); this.w.precipitation.fill(0); this.evaporation.fill(0); this.landP.fill(0); this.landE.fill(0); this.lastOceanExchange = 0; this.lastDtA = Math.min(dt, moistWindow); this.lastSubsteps = 0; return this.lastDtA; }
    const w = this.w, n = this.n, nb = w.grid.neighbors, area = w.area, W = w.vapor, soil = w.soilWater;
    const dtA = Math.min(dt, moistWindow);
    const T = w.surfaceTemperature, d = w.derived;
    // 1. 移流の安定条件から小刻みの回数
    let cmax = 0;
    const un = new Float64Array(n * 4);
    for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
      const j = nb[c * 4 + q];
      if (j < c) continue;
      const o = (c * 4 + q) * 3;
      const u = 0.5 * ((w.wind[c * 3] + w.wind[j * 3]) * this.tq[o] + (w.wind[c * 3 + 1] + w.wind[j * 3 + 1]) * this.tq[o + 1] + (w.wind[c * 3 + 2] + w.wind[j * 3 + 2]) * this.tq[o + 2]);
      un[c * 4 + q] = u;
      cmax = Math.max(cmax, Math.abs(u) * this.edgeLen[c * 4 + q] / Math.min(area[c], area[j]));
    }
    // 中緯度の渦（温帯低気圧）による水蒸気の運搬を、濃い所から薄い所への拡散で表す（Phase 1-10）。
    // K(φ) = K_EDDY·exp(−((|φ| − 45°)/20°)²)、K_EDDY = 1.5×10⁶ m²/s（湿った静的エネルギーの拡散係数 約10⁶ m²/s：Frierson et al. 2007 の範囲）
    const kd = this.eddyK();
    let dmax = 0;
    for (let i = 0; i < this.kEdgeRate.length; i++) if (this.kEdgeRate[i] > dmax) dmax = this.kEdgeRate[i];
    const sub = Math.max(1, Math.ceil(cmax * dtA / 0.25), Math.ceil(dmax * dtA / 0.2));
    const h = dtA / sub;
    this.lastSubsteps = sub;
    // 蒸発の係数（刻みの中では一定）
    const coefE = new Float64Array(n), qsS = new Float64Array(n), hv = new Float64Array(n), beta = new Float64Array(n);
    const pFrac = d.surfacePressure;
    for (let c = 0; c < n; c++) {
      const ts = T[c], ta = this.airTemperature[c];
      const wet = w.surfaceState[c] !== 1 && ts < this.boil;
      const es = ts >= T_CRIT_WATER ? Infinity : saturationVaporPressure(ts);
      qsS[c] = Math.min(1, M_H2O / Math.max(1e-3, d.meanMolarMass) * es / pFrac); // 比湿 q_sat = (M_水/M_空気)·e_sat/p
      hv[c] = Math.max(100, R_V * ta * ta / (L_V * LAPSE));
      const speed = Math.hypot(w.wind[c * 3], w.wind[c * 3 + 1], w.wind[c * 3 + 2]) + GUST;
      coefE[c] = wet ? this.rhoAir * C_E * speed : 0;
      // 数値の安定化：蒸発の冷却で1刻みのうちに露点を越えて冷えすぎないよう、交換係数を
      // 0.5·C·R_v·T²/(L²·q_sat·Δt) 以下にする（クラウジウス・クラペイロンで線形化した陰的な扱いと同じ減衰。Δt は最大30日）
      if (heatCapacity && coefE[c] > 0 && qsS[c] > 0) {
        const lim = 0.5 * heatCapacity[c] * R_V * ts * ts / (L_V * L_V * qsS[c] * Math.min(dt, 30 * 86400));
        if (coefE[c] > lim) coefE[c] = lim;
      }
      beta[c] = w.waterDepth[c] > 0 ? (w.seaIce[c] > 0.05 ? 0.3 : 1) : -1; // −1 = 陸（湖・土壌から）
    }
    // 水蒸気の鉛直の分布（Phase 2-9）：水蒸気の密度は高さとともに尺度高 H_v（= R_v·T²/(L·Γ) 約2 km、クラウジウス・クラペイロンと気温減率から）で減る。
    // 高い地面のセルへ水平に入れるのは、その地面より上にある水蒸気だけ（低い所の空気は山にせき止められて回り込む：
    // 156 km の格子の 1 km 以上の山ではフルード数 U/(N·h) ≪ 1、Smith 1979）。せき止められた水蒸気は風上に残り、風上の斜面で雨になる。
    // 以前は柱の水蒸気がすべて山のセルに入り、そこで飽和の量まで一度に降って、亜熱帯の高い山に年数 m の雪が積もっていた
    const back = this.back;
    const up = this.upBuf.length === n * 4 ? this.upBuf : (this.upBuf = new Float64Array(n * 4));
    {
      const z = (c: number) => w.waterDepth[c] > 0 ? 0 : Math.max(0, elevationOf(w, c));
      for (let c = 0; c < n; c++) { const zc = z(c); for (let q = 0; q < 4; q++) { const dz = z(nb[c * 4 + q]) - zc; up[c * 4 + q] = dz > 0 ? Math.exp(-dz / hv[c]) : 1; } }
    }
    const Pacc = new Float64Array(n), Eacc = new Float64Array(n);
    this.landP.fill(0); this.landE.fill(0);
    const lake = w.lake;
    for (let s = 0; s < sub; s++) {
      // 移流（流束形式：隣どうしでやり取りするので全球の水は厳密に保存）
      for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
        const j = nb[c * 4 + q];
        if (j < c) continue;
        const u = un[c * 4 + q];
        if (u === 0) continue;
        const F = u * this.edgeLen[c * 4 + q] * h * (u > 0 ? W[c] * up[c * 4 + q] : W[j] * up[j * 4 + back[c * 4 + q]]); // kg（c → j が正）
        W[c] -= F / area[c]; W[j] += F / area[j];
      }
      // 渦の拡散（流束形式で全球の水を保存）
      for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
        const j = nb[c * 4 + q];
        if (j < c) continue;
        const k = kd[c * 4 + q];
        if (k <= 0) continue;
        const F = k * (W[c] * up[c * 4 + q] - W[j] * up[j * 4 + back[c * 4 + q]]) * h; // kg（それぞれ相手の地面より上の水蒸気どうしで混ざる）
        W[c] -= F / area[c]; W[j] += F / area[j];
      }
      for (let c = 0; c < n; c++) {
        // 蒸発
        if (coefE[c] > 0) {
          const qa = W[c] / hv[c] / this.rhoAir;
          let e = coefE[c] * Math.max(0, qsS[c] - qa) * h;
          if (beta[c] >= 0) e *= beta[c];
          else {
            // 陸：湖があれば湖面から（β = 1）、なければ土壌の湿り具合に応じて土壌から。雪・氷河の上は昇華を小さく（β = 0.2）
            const b = lake[c] > 0 ? 1 : (w.snow[c] + w.glacier[c] > 1 ? 0.2 : Math.min(1, soil[c] / SOIL_MAX));
            e = Math.min(e * b, lake[c] + soil[c]);
            const fromLake = Math.min(e, lake[c]); lake[c] -= fromLake; soil[c] -= e - fromLake;
            this.landE[c] += e;
          }
          W[c] += e; Eacc[c] += e;
        }
        // 降水
        const ws = this.saturation[c];
        if (isFinite(ws) && ws > 0 && T[c] < this.boil) {
          let p = 0;
          if (W[c] > ws) { p = W[c] - ws; }
          const rh = (W[c] - p) / ws;
          if (rh > RH_RAIN) {
            const sr = ((Math.min(1, rh) - RH_RAIN) / (1 - RH_RAIN)) ** 2;
            p += (W[c] - p) * (1 - Math.exp(-sr * h / TAU_RAIN));
          }
          if (p > 0) {
            W[c] -= p; Pacc[c] += p;
            if (beta[c] < 0) this.landP[c] += p; // 陸の降水は水循環エンジンが雪・土壌・川に分ける
          }
        }
        if (W[c] < 0) W[c] = 0;
      }
    }
    // 速さ（kg/m²/s）と潜熱
    let pr0 = 0, ev0 = 0;
    for (let c = 0; c < n; c++) { pr0 += Pacc[c] * area[c]; ev0 += Eacc[c] * area[c]; }
    let ev = 0, pr = 0, oceanIn = 0;
    // 降水の年平均：ふつうは時定数1年の移動平均。地質の速さでは3時間の様子が刻みごとに大きく揺れるので、刻みをまたいで重み meanWeight で平均する
    const alpha = meanWeight ?? 1 - Math.exp(-dt / YEAR);
    // 凝結熱は自由対流圏を暖め、重力波・渦によって水平に広がる（弱い温度勾配の近似, Sobel et al. 2001）。
    // ここでは、ハドレー循環の範囲の降水の潜熱は熱帯全体に、その外は同じ緯度帯に一様に配り、蒸発の冷却はその場所に与える。
    // 長い刻み（dt > dtA）では、速さ（rate）の分布で輸送の形を決めつつ、全球の正味の潜熱は実際に凝結・蒸発した水蒸気の量
    // −L·ΔW（dtA の間）に合わせる（速さを dt 全体に使うと、水蒸気の変化と熱がずれてエネルギーが保存されないため）。
    // さらに長い刻みでは、dtA の間の一時的な変化（集まった水蒸気が一度に降るなど）を何十日・何年も続く速さとして扱わないよう、
    // 降水の熱を全球で蒸発の熱と同じ量に縮めて「蒸発した熱の再配分」だけにする（水蒸気の増減の熱は一度だけ加える）。
    const pScale = dt > dtA ? (pr0 > 0 ? ev0 / pr0 : 0) : 1;
    let netRate = 0, Atot = 0;
    for (let c = 0; c < n; c++) { netRate += (Pacc[c] * pScale - Eacc[c]) / dtA * area[c]; Atot += area[c]; }
    const fix = (L_V * (pr0 - ev0) / dt - L_V * netRate) / Atot; // W/m²（dt = dtA なら 0）
    // ハドレー循環の中（熱帯収束帯から ±φ_H）で降った雨の凝結熱は熱帯全体に、外側は同じ緯度帯に配る
    const { itcz, hadley } = this.circulation;
    const tropic = (c: number) => Math.abs(this.lat[c] * 180 / Math.PI - itcz) < hadley;
    const bandHeat = new Float64Array(BANDS), bandOut = new Float64Array(BANDS);
    let tropHeat = 0, tropArea = 0;
    for (let c = 0; c < n; c++) {
      const q = L_V * Pacc[c] * pScale / dtA * area[c];
      if (tropic(c)) { tropHeat += q; tropArea += area[c]; } else { bandHeat[this.band[c]] += q; bandOut[this.band[c]] += area[c]; }
    }
    for (let b = 0; b < BANDS; b++) bandHeat[b] = bandOut[b] > 0 ? bandHeat[b] / bandOut[b] : 0;
    const tropMean = tropArea > 0 ? tropHeat / tropArea : 0;
    for (let c = 0; c < n; c++) {
      const P = Pacc[c] / dtA, E = Eacc[c] / dtA;
      w.precipitation[c] = P; this.evaporation[c] = E;
      this.latent[c] = (tropic(c) ? tropMean : bandHeat[this.band[c]]) - L_V * E + fix;
      w.precipMean[c] += (P - w.precipMean[c]) * alpha;
      ev += Eacc[c] * area[c]; pr += Pacc[c] * area[c];
      if (beta[c] >= 0) oceanIn += (Pacc[c] - Eacc[c]) * area[c];
    }
    const b = this.budget;
    b.evaporation += ev; b.precipitation += pr; b.oceanChange += oceanIn; b.time += dtA;
    this.lastOceanExchange = oceanIn; this.lastDtA = dtA;
    // 雲・飽和量を新しい水蒸気で更新
    this.updateClouds();
    return dtA;
  }

  /** 年平均の日射から放射平衡温度 T_E = ((1−A)Q/(kσ))^¼ の赤道（±20°）と極（60°以上）の差を求める */
  setRadiativeEquilibrium(annualQ: Float32Array, k: number) {
    const w = this.w;
    let eq = 0, ea = 0, po = 0, pa = 0, m = 0, A = 0;
    for (let c = 0; c < this.n; c++) {
      const te = Math.pow(Math.max(0, (1 - w.params.surfaceAlbedo) * annualQ[c] + 1e-9) / (k * 5.670374419e-8), 0.25);
      const la = Math.abs(this.lat[c]) * 180 / Math.PI, a = w.area[c];
      if (la < 20) { eq += te * a; ea += a; }
      if (la > 60) { po += te * a; pa += a; }
      m += te * a; A += a;
    }
    this.radiativeContrast = { delta: Math.max(0, eq / ea - po / pa), mean: m / A };
  }

  /** 全球の水蒸気・土壌の水 [kg] */
  vaporMass() { let s = 0; for (let c = 0; c < this.n; c++) s += this.w.vapor[c] * this.w.area[c]; return s; }
  soilMass() { let s = 0; for (let c = 0; c < this.n; c++) s += this.w.soilWater[c] * this.w.area[c]; return s; }

  stats() {
    const w = this.w;
    let A = 0, p = 0, cl = 0, wv = 0, sp = 0;
    for (let c = 0; c < this.n; c++) {
      const a = w.area[c]; A += a;
      p += w.precipMean[c] * a; cl += w.cloud[c] * a; wv += w.vapor[c] * a;
      sp += Math.hypot(w.wind[c * 3], w.wind[c * 3 + 1], w.wind[c * 3 + 2]) * a;
    }
    return { moistActive: this.moistActive, precipitation: p / A * YEAR, cloud: cl / A, vapor: wv / A, wind: sp / A, circulation: this.circulation, substeps: this.lastSubsteps };
  }
}

/** 湿潤断熱減率 [K/m]（気温 T、1000 hPa の近く。Γ_m = g(1 + L·r/(R_d T)) / (c_p + L²·r·ε/(R_d T²))） */
export function moistLapse(T: number) {
  const g = 9.81, Rd = 287, cp = 1004, eps = 0.622;
  const es = T >= T_CRIT_WATER ? 1e9 : saturationVaporPressure(T), r = eps * es / Math.max(1, 1e5 - es);
  return g * (1 + L_V * r / (Rd * T)) / (cp + L_V * L_V * r * eps / (Rd * T * T));
}

/** 気温 T の空気の柱が持てる水蒸気の量 [kg/m²]（ρ_v,sat × H_v）。臨界温度以上は上限なし */
export function saturatedColumn(T: number) {
  if (T >= T_CRIT_WATER) return Infinity;
  const es = saturationVaporPressure(T);
  return es / (R_V * T) * Math.max(100, R_V * T * T / (L_V * LAPSE));
}

/** 生成時の水蒸気：相対湿度 0.7（気温減率を含む飽和量）。全球の量が初期条件の水蒸気量を超えないよう縮める */
export function initialVapor(w: WorldState) {
  const n = w.grid.cellCount;
  let tot = 0;
  for (let c = 0; c < n; c++) {
    const land = w.waterDepth[c] <= 0;
    const ta = w.surfaceTemperature[c] - (land ? LAPSE * Math.max(0, elevationOf(w, c)) : 0);
    const ws = saturatedColumn(ta);
    w.vapor[c] = isFinite(ws) ? 0.7 * ws : 0;
    tot += w.vapor[c] * w.area[c];
  }
  const cap = w.derived.vaporMass;
  const area = 4 * Math.PI * w.params.planetRadius ** 2;
  // 臨界温度以上（水蒸気の大気）：初期条件の水蒸気をそのまま一様に
  if (tot === 0) { for (let c = 0; c < n; c++) w.vapor[c] = cap / area; return; }
  if (tot > cap) { const k = cap / tot; for (let c = 0; c < n; c++) w.vapor[c] *= k; }
}

/**
 * 水の循環を計算できる大気か（S11.3 で見直し）。水蒸気が乾燥大気に比べて少ない「薄い水蒸気」の近似（dilute approximation：
 * Pierrehumbert 2010, Principles of Planetary Climate §2.7）が成り立つ範囲：釣り合いの水蒸気（相対湿度 0.7 の飽和量）の全球平均の
 * モル数が、乾燥大気のモル数より少ない（STEAM_MOLAR＝1：S11.4。S11.3 は 0.25）。0.25〜1 では温室効果を「水蒸気の濃い大気」の式へ連続に混ぜる（chemistry.updateTau）。
 * 水蒸気が乾燥大気より多い大気（暴走温室に近い）でだけ、水の循環の近似をやめる。
 * 以前は「いまの水蒸気の質量が乾燥大気の 5% 未満」だったため、(1) 窒素が減って乾燥大気が薄くなると（0.2 気圧）ふつうの気温（約 22 ℃）で境を越え、
 * 温室効果が初期条件の値の式に切り替わり（光学的厚さ +0.5）雲の効果が消えて、1刻みで 21 → 31 ℃に跳ねた（18.9億年）。
 * (2) 越えると水の循環を止めるので水蒸気が変わらず、冷えても戻れなかった（いまの水蒸気でなく、気温から決まる釣り合いの水蒸気で判定する）。
 */
export const STEAM_MOLAR = 1;
/** S11.4：温室効果を「水蒸気の濃い大気」の式へ連続につなぎ始める比（0.25〜1 で線形に混ぜる） */
export const STEAM_BLEND_START = 0.25;
export function equilibriumVaporColumn(w: WorldState) {
  let v = 0, A = 0;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const land = w.waterDepth[c] <= 0;
    const ta = w.surfaceTemperature[c] - (land ? LAPSE * Math.max(0, elevationOf(w, c)) : 0);
    const ws = saturatedColumn(ta);
    if (!isFinite(ws)) return Infinity;
    v += 0.7 * ws * w.area[c]; A += w.area[c];
  }
  return v / A;
}
/** 釣り合いの水蒸気のモル数 ÷ 乾燥大気のモル数（S11.4） */
export function vaporMolarRatio(w: WorldState) {
  const dryColumn = w.params.dryAtmosphereMass / (4 * Math.PI * w.params.planetRadius ** 2);
  const M = w.derived.meanMolarMass > 0 ? w.derived.meanMolarMass : 0.029;
  const v = equilibriumVaporColumn(w);
  return isFinite(v) && dryColumn > 0 ? (v / M_H2O) / (dryColumn / M) : Infinity;
}
/**
 * S11.4：水の循環（雲・降水）の式は、現在の地球に近い温度で作ったもの。全球平均の地表の温度が MOIST_T_MAX（373 K：1 気圧の沸点）以上では使わない
 * （高温の水蒸気大気：例 初期条件「冷えた原始惑星」の 500 K）。MOIST_T_BLEND（353 K）から温室効果を水蒸気の濃い大気の式へ連続に混ぜる
 */
export const MOIST_T_MAX = 373.15, MOIST_T_BLEND = 353.15;
export function meanSurfaceTemperature(w: WorldState) {
  let t = 0, A = 0; for (let c = 0; c < w.grid.cellCount; c++) { t += w.surfaceTemperature[c] * w.area[c]; A += w.area[c]; }
  return A > 0 ? t / A : 0;
}
/** 温室効果を水蒸気の濃い大気の式へ混ぜる割合（0〜1。水蒸気のモル比と温度の大きい方） */
export function steamBlend(w: WorldState) {
  const r = vaporMolarRatio(w), T = meanSurfaceTemperature(w);
  const sr = Math.min(1, Math.max(0, (r - STEAM_BLEND_START) / (STEAM_MOLAR - STEAM_BLEND_START)));
  const sT = Math.min(1, Math.max(0, (T - MOIST_T_BLEND) / (MOIST_T_MAX - MOIST_T_BLEND)));
  return isFinite(r) ? Math.max(sr, sT) : 1;
}
export function moistCycleActive(w: WorldState) {
  return vaporMolarRatio(w) < STEAM_MOLAR && meanSurfaceTemperature(w) < MOIST_T_MAX;
}
