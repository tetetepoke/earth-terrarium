import { AU, DAY, G, L_SUN, MOLAR_MASS, M_SUN, SIGMA, T_CRIT_WATER, YEAR } from './constants';

/**
 * 惑星の初期条件。独立に決められる量だけを持つ。
 * 密度・重力・公転周期・大気圧などの従属量は derive() で計算し、矛盾が生じない。
 */
export interface PlanetParams {
  // --- 天体条件 ---
  planetMass: number;          // kg
  planetRadius: number;        // m（平均半径）
  starMass: number;            // kg
  starLuminosity: number;      // W
  semiMajorAxis: number;       // m
  eccentricity: number;        // -
  rotationPeriod: number;      // s（恒星日）
  axialTilt: number;           // 度
  moonMass: number;            // kg（0で衛星なし）
  moonDistance: number;        // m（軌道長半径）
  // --- 惑星内部 ---
  coreMassFraction: number;    // -
  coreComposition: Record<string, number>;   // 質量%（Fe, Ni, 軽元素）
  mantleComposition: Record<string, number>; // 酸化物 質量%
  continentalCrustThickness: number; // m
  oceanicCrustThickness: number;     // m
  continentalCrustDensity: number;   // kg/m3
  oceanicCrustDensity: number;       // kg/m3
  mantleDensity: number;             // kg/m3（上部マントル、アイソスタシーの基準）
  continentalFraction: number;       // 大陸地殻が覆う面積の割合
  crustThicknessVariation: number;   // 初期の地殻厚さの不均一さ（相対振幅）
  internalHeatFlow: number;          // W（地表から出る内部熱の総量）
  radiogenicHeat: number;            // W（放射性元素による発熱）
  tectonicActivity: number;          // 相対値（1 = 現在の地球）
  bulkComposition: Record<string, number>;   // ケイ酸塩部分の元素 質量%
  // --- 地表環境 ---
  surfaceTemperature: number;  // K（初期値）
  solidusTemperature: number;  // K（これ以上では地表が融解しているとみなす）
  waterMass: number;           // kg（地表＋大気の水の総量）
  dryAtmosphereMass: number;   // kg（水蒸気を除く大気の質量）
  atmosphereComposition: Record<string, number>; // 乾燥大気のモル分率
  surfaceAlbedo: number;       // -（ボンドアルベド。雲を含む惑星全体の値）
  /**
   * 温室効果の強さ：灰色大気の赤外の光学的厚さ τ（Phase 1-2 の近似）。
   * 大気組成から放射伝達で求めるのは Phase 1-7。それまではプリセットごとに「その時代の推定地表温度」に合うよう決めた仮定の値。
   */
  greenhouseOpticalDepth: number;
  /** 計算解像度：キューブ1面あたりのセル数 */
  gridResolution: number;
}

export interface Preset {
  id: string;
  name: string;
  era: string;
  description: string;
  /** 観測で確定できない条件についての仮定 */
  assumptions: string[];
  params: PlanetParams;
}

/** 主要酸化物（質量%）。大陸地殻：Rudnick & Gao (2003) の全地殻平均、海洋地殻：Gale et al. (2013) の MORB 平均（概数） */
export const CONTINENTAL_CRUST_OXIDES: Record<string, number> = { SiO2: 60.6, TiO2: 0.7, Al2O3: 15.9, FeO: 6.7, MgO: 4.7, CaO: 6.4, Na2O: 3.1, K2O: 1.8 };
export const OCEANIC_CRUST_OXIDES: Record<string, number> = { SiO2: 50.5, TiO2: 1.7, Al2O3: 14.7, FeO: 10.4, MgO: 7.6, CaO: 11.4, Na2O: 2.8, K2O: 0.2 };
export const OXIDES = Object.keys(CONTINENTAL_CRUST_OXIDES);

/** 現在の地球の値（出典は docs/SCIENTIFIC_REFERENCES.md） */
const EARTH: PlanetParams = {
  planetMass: 5.9722e24,
  planetRadius: 6.3710e6,
  starMass: M_SUN,
  starLuminosity: L_SUN,
  semiMajorAxis: 1.000001018 * AU,
  eccentricity: 0.0167,
  rotationPeriod: 23.9345 * 3600,
  axialTilt: 23.44,
  moonMass: 7.346e22,
  moonDistance: 3.844e8,
  coreMassFraction: 0.325,
  coreComposition: { Fe: 85.5, Ni: 5.2, 'Si・O・S等の軽元素': 9.3 },
  mantleComposition: { SiO2: 45.0, MgO: 37.8, FeO: 8.1, Al2O3: 4.45, CaO: 3.55, Na2O: 0.36, その他: 0.74 },
  continentalCrustThickness: 35000,
  oceanicCrustThickness: 7000,
  continentalCrustDensity: 2800,
  oceanicCrustDensity: 2900,
  mantleDensity: 3300,
  continentalFraction: 0.41,
  crustThicknessVariation: 0.2,
  internalHeatFlow: 47e12,
  radiogenicHeat: 20e12,
  tectonicActivity: 1,
  bulkComposition: { O: 44.0, Mg: 22.8, Si: 21.0, Fe: 6.26, Ca: 2.53, Al: 2.35, Na: 0.27, その他: 0.79 },
  surfaceTemperature: 288,
  solidusTemperature: 1400,
  waterMass: 1.39e21,
  dryAtmosphereMass: 5.135e18,
  atmosphereComposition: { N2: 0.78078, O2: 0.20946, Ar: 0.00934, CO2: 0.00042 }, // N2はCO2増加分を差し引き合計を100%に
  // 雪と氷を除いた惑星の反射率（Phase 2-6）：観測の 0.294（CERES）から、雪氷の短波の放射効果 約 −3.8 W/m²
  // （陸 −2.6：Singh et al. 2015、海氷 約 −1.2：Hudson 2011 の概数）÷ 340 W/m² を除いた値。雪氷の反射はモデルが計算して加える
  surfaceAlbedo: 0.283,
  greenhouseOpticalDepth: 0.876,
  gridResolution: 64
};

/** 生命誕生前の地球で共通の仮定 */
const PREBIOTIC_NOTES = [
  '生命誕生前なので遊離酸素はほぼ無い（現在の10万分の1未満, Pavlov & Kasting 2002 等）。植生・土壌の有機物も無い。',
  '太陽は若く暗い（約45億年前に現在の約70%の光度, Gough 1981 の標準太陽モデル）。'
];

export const PRESETS: Preset[] = [
  {
    id: 'molten', name: '高温の原始惑星', era: '約45億年前（巨大衝突の直後）',
    description: '地表はマグマオーシャン。水はすべて高温の水蒸気大気になっている。',
    assumptions: [
      ...PREBIOTIC_NOTES,
      '地表温度2000 K、地表は融解しているため地殻と起伏は無い（重力の等ポテンシャル面）。',
      '自転周期5時間・月までの距離は地球半径の約10倍は仮定。巨大衝突直後の値は観測で確定できず、モデルによって大きく異なる。',
      '乾燥大気はCO2主体で約100 barと仮定（初期のCO2量は不確実）。'
    ],
    params: {
      ...EARTH, starLuminosity: 0.70 * L_SUN, rotationPeriod: 5 * 3600, axialTilt: 10, moonDistance: 10 * 6.371e6,
      surfaceTemperature: 2000, continentalFraction: 0, internalHeatFlow: 1e15, radiogenicHeat: 1.2e14, tectonicActivity: 0,
      dryAtmosphereMass: 5.3e20, atmosphereComposition: { CO2: 0.9, N2: 0.05, CO: 0.04, H2: 0.01 }, surfaceAlbedo: 0.3
    }
  },
  {
    id: 'cooled', name: '冷却が進んだ岩石惑星', era: '約44.5億年前',
    description: 'マグマが固まり薄い地殻ができた。水の多くは凝結し始めている。',
    assumptions: [
      ...PREBIOTIC_NOTES,
      '地表温度500 K。水の気液の割り振りは飽和水蒸気圧（IAPWSの式）から計算する。',
      '大陸地殻はほとんど無い（面積の3%）と仮定。冥王代の大陸量は研究者によって0〜現在並みまで意見が分かれる。',
      'CO2主体の乾燥大気 約50 bar と仮定。'
    ],
    params: {
      ...EARTH, starLuminosity: 0.70 * L_SUN, rotationPeriod: 8 * 3600, moonDistance: 20 * 6.371e6,
      surfaceTemperature: 500, continentalFraction: 0.03, continentalCrustThickness: 25000, oceanicCrustThickness: 12000,
      crustThicknessVariation: 0.35, internalHeatFlow: 4e14, radiogenicHeat: 1.0e14, tectonicActivity: 3,
      dryAtmosphereMass: 2.6e20, atmosphereComposition: { CO2: 0.92, N2: 0.06, CO: 0.015, H2: 0.005 }, surfaceAlbedo: 0.3
    }
  },
  {
    id: 'early-ocean', name: '海洋形成初期の惑星', era: '約44億年前',
    description: '最初の海ができた。厚いCO2大気のため地表はまだ高温。',
    assumptions: [
      ...PREBIOTIC_NOTES,
      '44億年前には液体の水があったことが砕屑性ジルコンの酸素同位体から示唆される（Wilde et al. 2001; Mojzsis et al. 2001）。',
      '地表温度350 K、CO2主体の乾燥大気 約10 bar は仮定。',
      '大陸地殻は面積の8%と仮定。'
    ],
    params: {
      ...EARTH, starLuminosity: 0.71 * L_SUN, rotationPeriod: 10 * 3600, moonDistance: 25 * 6.371e6,
      surfaceTemperature: 350, continentalFraction: 0.08, continentalCrustThickness: 28000, oceanicCrustThickness: 10000,
      crustThicknessVariation: 0.3, internalHeatFlow: 2e14, radiogenicHeat: 8e13, tectonicActivity: 2.5,
      dryAtmosphereMass: 5.5e19, atmosphereComposition: { CO2: 0.85, N2: 0.14, CO: 0.005, H2: 0.005 }, surfaceAlbedo: 0.3
    }
  },
  {
    id: 'prebiotic', name: '生命誕生前の安定した惑星', era: '約40億年前',
    description: '海と小さな大陸がある、生命誕生直前の静かな惑星。',
    assumptions: [
      ...PREBIOTIC_NOTES,
      '太陽光度は現在の約75%。暗い太陽のもとで地表が凍らなかった理由（暗い太陽のパラドックス）はCO2・CH4などの温室効果と考えられているが、量は未確定。',
      '窒素約1 bar、CO2約0.1 bar（モル分率約10%）は仮定。',
      '自転周期15時間・月までの距離 地球半径の約45倍は仮定。',
      '大陸地殻は面積の15%と仮定。'
    ],
    params: {
      ...EARTH, starLuminosity: 0.75 * L_SUN, rotationPeriod: 15 * 3600, moonDistance: 45 * 6.371e6,
      surfaceTemperature: 300, continentalFraction: 0.15, continentalCrustThickness: 32000, oceanicCrustThickness: 8000,
      crustThicknessVariation: 0.3, internalHeatFlow: 1.2e14, radiogenicHeat: 5e13, tectonicActivity: 1.8,
      dryAtmosphereMass: 6.0e18, atmosphereComposition: { N2: 0.89, CO2: 0.10, Ar: 0.009, CH4: 0.001 }, surfaceAlbedo: 0.3
    }
  },
  {
    id: 'modern', name: '現在の地球に近い惑星', era: '現在（比較・検証用）',
    description: '観測値と比べるための基準。生命エンジンが無いので植生は描かない。',
    assumptions: [
      '天体・大気・水の値は観測値（NASA Earth Fact Sheet 等）。',
      '大陸の形は現実の地球ではなく、シードから作る初期地殻分布。大陸地殻の面積割合だけを地球に合わせている。',
      '酸素21%は生命活動の結果だが、検証用として観測値を入れている。'
    ],
    params: { ...EARTH }
  }
];

/**
 * 灰色大気（エディントン近似）で、全球平均の地表温度 T_s が放射平衡になる光学的厚さ。
 * σT_s⁴ / (1 + 3τ/4) = S̄(1−A)/4 + F_内部  を τ について解く。
 */
export function calibratedOpticalDepth(p: PlanetParams, Ts = p.surfaceTemperature) {
  const S = p.starLuminosity / (4 * Math.PI * p.semiMajorAxis ** 2 * Math.sqrt(1 - p.eccentricity ** 2));
  const absorbed = S * (1 - p.surfaceAlbedo) / 4 + p.internalHeatFlow / (4 * Math.PI * p.planetRadius ** 2);
  return Math.max(0, 4 / 3 * (SIGMA * Ts ** 4 / absorbed - 1));
}
for (const pr of PRESETS) {
  if (pr.id !== 'modern') pr.params.greenhouseOpticalDepth = Math.round(calibratedOpticalDepth(pr.params) * 1000) / 1000;
  pr.assumptions.push(pr.id === 'modern'
    ? '温室効果の強さ（灰色大気の光学的厚さ τ = 0.876）は、外向き放射 239 W/m² ÷ 地表の放射 396 W/m²（Trenberth et al. 2009）の値。反射率 0.283 は雪氷を除いた値で、雪氷の反射はモデルが加える。'
    : `温室効果の強さ τ = ${pr.params.greenhouseOpticalDepth} は、この時代の推定地表温度に全球平均が釣り合うよう決めた仮定。大気組成からの計算は Phase 1-7。`);
}

/** 古い保存データの初期条件を補う（新しい項目を追加したときの互換性） */
export function normalizeParams(p: PlanetParams): PlanetParams {
  const q = cloneParams(p);
  if (!Number.isFinite(q.greenhouseOpticalDepth)) q.greenhouseOpticalDepth = Math.round(calibratedOpticalDepth(q) * 1000) / 1000;
  return q;
}

export function presetById(id: string) { return PRESETS.find(p => p.id === id); }
export function cloneParams(p: PlanetParams): PlanetParams { return JSON.parse(JSON.stringify(p)); }

export interface Derived {
  density: number;            // kg/m3
  gravity: number;            // m/s2
  surfaceArea: number;        // m2
  escapeVelocity: number;     // m/s
  orbitalPeriod: number;      // s（ケプラーの第3法則）
  solarDay: number;           // s（太陽日。逆行・同期では Infinity になり得る）
  meanInsolation: number;     // W/m2（軌道平均の太陽定数）
  perihelionFlux: number;
  aphelionFlux: number;
  equilibriumTemperature: number; // K（温室効果なしの放射平衡温度：参考値）
  greenhouseSurfaceTemperature: number; // K（灰色大気・内部熱を含む全球平均の放射平衡地表温度：参考値）
  moonOrbitalPeriod: number;  // s
  tideSunToMoonRatio: number; // 太陽潮/月潮の起潮力比
  coreRadiusEstimate: number; // m（核密度を仮定した概算）
  // 水と大気
  saturationVaporPressure: number; // Pa（地表温度での飽和水蒸気圧）
  vaporMass: number;          // kg
  liquidWaterMass: number;    // kg（地表温度が0℃未満なら氷）
  waterPhase: 'supercritical-vapor' | 'liquid' | 'ice';
  dryPressure: number;        // Pa
  surfacePressure: number;    // Pa
  meanMolarMass: number;      // kg/mol（乾燥大気）
  boilingPoint: number;       // K（地表気圧での沸点）
  molten: boolean;
  warnings: string[];
}

/**
 * 飽和水蒸気圧 [Pa]。
 * - 273.16 K 以上：Wagner & Pruß (1993) の飽和蒸気圧式（IAPWS、三重点〜臨界点で誤差0.1%未満）
 * - 273.16 K 未満：Wagner et al. (2011) の氷の昇華圧式（IAPWS）
 * - 臨界温度以上：液体は存在しない（Infinity を返す）
 */
export function saturationVaporPressure(T: number) {
  if (T >= T_CRIT_WATER) return Infinity;
  if (T < 273.16) {
    const th = T / 273.16;
    return 611.657 * Math.exp(-13.928169 * (1 - th ** -1.5) + 34.7078238 * (1 - th ** -1.25));
  }
  const tau = 1 - T / T_CRIT_WATER;
  const s = -7.85951783 * tau + 1.84408259 * tau ** 1.5 - 11.7866497 * tau ** 3 + 22.6807411 * tau ** 3.5 - 15.9618719 * tau ** 4 + 1.80122502 * tau ** 7.5;
  return 22.064e6 * Math.exp(T_CRIT_WATER / T * s);
}
/** 気圧 P での沸点 [K]（飽和蒸気圧式を二分法で逆に解く。臨界圧以上は臨界温度で頭打ち） */
export function boilingPoint(P: number) {
  if (!(P > 0)) return 0;
  if (P >= 22.064e6) return T_CRIT_WATER;
  let lo = 150, hi = T_CRIT_WATER - 1e-9;
  for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (saturationVaporPressure(m) < P) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

export function derive(p: PlanetParams): Derived {
  const warnings: string[] = [];
  const R = p.planetRadius, M = p.planetMass;
  const volume = 4 / 3 * Math.PI * R ** 3;
  const density = M / volume;
  const gravity = G * M / (R * R);
  const area = 4 * Math.PI * R * R;
  const a = p.semiMajorAxis, e = p.eccentricity;
  const orbitalPeriod = 2 * Math.PI * Math.sqrt(a ** 3 / (G * (p.starMass + M)));
  const solarDay = 1 / (1 / p.rotationPeriod - 1 / orbitalPeriod);
  const meanInsolation = p.starLuminosity / (4 * Math.PI * a * a * Math.sqrt(1 - e * e));
  const perihelionFlux = p.starLuminosity / (4 * Math.PI * (a * (1 - e)) ** 2);
  const aphelionFlux = p.starLuminosity / (4 * Math.PI * (a * (1 + e)) ** 2);
  const equilibriumTemperature = (meanInsolation * (1 - p.surfaceAlbedo) / (4 * SIGMA)) ** 0.25;
  const greenhouseSurfaceTemperature = ((meanInsolation * (1 - p.surfaceAlbedo) / 4 + p.internalHeatFlow / (4 * Math.PI * R * R)) * (1 + 0.75 * Math.max(0, p.greenhouseOpticalDepth ?? 0)) / SIGMA) ** 0.25;
  const moonOrbitalPeriod = p.moonMass > 0 ? 2 * Math.PI * Math.sqrt(p.moonDistance ** 3 / (G * (M + p.moonMass))) : 0;
  const tideSunToMoonRatio = p.moonMass > 0 ? (p.starMass / a ** 3) / (p.moonMass / p.moonDistance ** 3) : Infinity;
  const coreDensity = 11000; // 仮定（地球の外核〜内核の代表値）
  const coreRadiusEstimate = Math.cbrt(3 * p.coreMassFraction * M / (4 * Math.PI * coreDensity));

  // 水の相：大気中の水蒸気は飽和水蒸気圧が上限、残りが地表の液体（または氷）
  const molten = p.surfaceTemperature >= p.solidusTemperature;
  const pSat = saturationVaporPressure(p.surfaceTemperature);
  const vaporCap = pSat * area / gravity;
  const vaporMass = Math.min(p.waterMass, vaporCap);
  const liquidWaterMass = molten ? 0 : p.waterMass - vaporMass;
  const waterPhase = p.surfaceTemperature >= T_CRIT_WATER || molten ? 'supercritical-vapor' : p.surfaceTemperature < 273.15 ? 'ice' : 'liquid';
  const vapor = molten ? p.waterMass : vaporMass;
  const dryPressure = p.dryAtmosphereMass * gravity / area;
  const surfacePressure = (p.dryAtmosphereMass + vapor) * gravity / area;
  let molSum = 0, massSum = 0;
  for (const [gas, x] of Object.entries(p.atmosphereComposition)) {
    const m = MOLAR_MASS[gas];
    if (m === undefined) { warnings.push(`未知の気体 ${gas} のモル質量が分からないため平均分子量から除外しました`); continue; }
    molSum += x; massSum += x * m;
  }
  const meanMolarMass = molSum > 0 ? massSum / molSum : 0;
  if (Math.abs(molSum - 1) > 0.01) warnings.push(`大気組成の合計が ${(molSum * 100).toFixed(1)}% です（100%になるように調整してください）`);

  // 物理的な妥当性の確認
  const hill = a * (1 - e) * Math.cbrt(M / (3 * p.starMass));
  if (p.moonMass > 0 && p.moonDistance > hill / 2) warnings.push('月の軌道がヒル球の半分より外側で、長期的に不安定です');
  const roche = 2.44 * R * Math.cbrt(density / 3344); // 流体ロッシュ限界（月の密度3344 kg/m3を仮定）
  if (p.moonMass > 0 && p.moonDistance < roche) warnings.push('月がロッシュ限界より内側で、潮汐力で壊れてしまいます');
  if (e < 0 || e >= 1) warnings.push('離心率は 0 以上 1 未満にしてください');
  if (p.continentalFraction < 0 || p.continentalFraction > 1) warnings.push('大陸地殻の面積割合は 0〜1 にしてください');
  if (p.continentalCrustDensity >= p.mantleDensity || p.oceanicCrustDensity >= p.mantleDensity) warnings.push('地殻がマントルより重いと浮かびません（アイソスタシーが成り立ちません）');
  if (p.radiogenicHeat > p.internalHeatFlow) warnings.push('放射性発熱が内部熱流量を上回っています（惑星が温まり続ける状態です）');
  if (density < 500 || density > 20000) warnings.push('密度が岩石惑星として極端です');
  if (p.atmosphereComposition.O2 && p.atmosphereComposition.O2 > 0.01 && p.surfaceTemperature > 273 && (p.continentalFraction < 0.2))
    warnings.push('生命誕生前の惑星では遊離酸素はほぼ存在しません（現在の地球の比較用以外では注意）');

  return {
    density, gravity, surfaceArea: area, escapeVelocity: Math.sqrt(2 * G * M / R), orbitalPeriod, solarDay,
    meanInsolation, perihelionFlux, aphelionFlux, equilibriumTemperature, greenhouseSurfaceTemperature, moonOrbitalPeriod, tideSunToMoonRatio,
    coreRadiusEstimate, saturationVaporPressure: pSat, vaporMass: vapor, liquidWaterMass, waterPhase,
    dryPressure, surfacePressure, meanMolarMass, boilingPoint: boilingPoint(surfacePressure), molten, warnings
  };
}

export const UNITS = { DAY, YEAR, AU, M_SUN, L_SUN };
