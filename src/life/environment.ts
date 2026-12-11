import type { WorldState } from '../sim/world';
import { elevationOf } from '../sim/world';

/**
 * 生命誕生に関係する環境の条件（Phase 2-1）。環境エンジンの状態を読むだけで、書き換えない。
 * 環境エンジンが計算していない量（pH・紫外線・酸化還元・熱水・乾湿・鉱物の表面）は、ここで簡単なモデルで見積もる（仮定。下の説明）。
 */
export interface LifeInputs {
  world: WorldState;
  pCO2: number;                         // Pa（CO₂ の質量から）
  receiver: Int32Array;                 // 川の流れの行き先（水文エンジン：下流のセル、−2 は出口のない窪地、−1 は無し）
  composition: Record<string, number>;  // 乾燥大気のモル分率
  insolation: ArrayLike<number>;        // 年平均の日射 W/m²
  oceanP: number;                       // 海の溶けたリン [mol/kg]（元素エンジン）
  oceanPmol?: number;                   // 海の溶けたリンの総量 [mol]（Phase 2-10：生物が1刻みに取れるリンの上限）
  oceanFe: number;                      // 海の溶けた鉄 [mol/kg]
  heatFlow: number;                     // 内部の熱流量の平均 W/m²
  /** S11.2：風化・熱水で岩石から海に入った窒素 [mol/年]（NH₄⁺ として生命エンジンのたまりへ） */
  nGeo?: number;
  hydrothermalRate: number;             // 海嶺でできる地殻の面積の速さ（現在の地球 = 1 とした比）
  sulfurOutgas: number;                 // 火山の硫黄の放出 [mol/年]
  atmMol?: number;                      // 乾燥大気の mol
  co2Exchangeable?: number;             // 交換できる炭素（大気＋海の CO₂・炭酸、mol）。Phase 2-9：以前は大気の分だけを使っていた
  so4Weather?: number;                  // 黄鉄鉱の酸化的風化で海へ戻る硫酸 [mol/年]（Phase 2-7）
  impactFlux: number;                   // 天体衝突の頻度の倍率（現在の地球 = 1。初期の重爆撃：sim/bombardment.ts）
  atmH2Mol: number;                     // 大気の H₂ の量 [mol]（Phase 2-3：生物圏が使える量の上限）
  h2Outgas: number;                     // H₂ の放出 [mol/年]（大気化学エンジンの光化学）
  surfacePressureAtm: number;           // 地表の気圧 [atm]
}

export const WATER = { DRY: 0, OCEAN: 1, LAKE: 2, ICE: 3 } as const;

export interface Conditions {
  n: number;
  T: Float32Array;          // K（水の温度 ≒ 地表温度）
  kind: Uint8Array;         // 水のかたち
  depth: Float32Array;      // 水の深さ m（1 m² あたりの水の体積）
  pressure: Float32Array;   // Pa
  pH: Float32Array;
  salinity: Float32Array;   // g/kg
  uv: Float32Array;         // 水の中の分子が受ける紫外線（200〜300 nm）W/m²（深さの平均）
  uvSurface: Float32Array;  // 地表の紫外線 W/m²
  solar: Float32Array;      // 日射 W/m²
  volcanic: Float32Array;   // 0〜1
  hydro: Float32Array;      // 海底の高温の熱水（海嶺）0〜1
  alkVent: Float32Array;    // 海嶺から離れたアルカリ性の熱水（かんらん岩の蛇紋岩化）0〜1
  mineral: Float32Array;    // 粘土などの鉱物の表面のある度合い 0〜1
  dryWet: Float32Array;     // 乾燥と湿潤のくり返し 0〜1
  freeze: Float32Array;     // 凍った水の中での濃縮の倍率（1 = 凍っていない）
  phosphate: Float32Array;  // mol/L
  reducing: number;         // 大気の還元的な度合い 0〜1（(H₂+CH₄+CO)/(CO₂+H₂+CH₄+CO)）
  o2: number;               // 酸素のモル分率
  heatFlow: number;
}

/**
 * pH：海は方解石と釣り合った炭酸の緩衝で、pH ≈ 8.2 − 0.5·log₁₀(p_CO₂/p_CO₂,現在)（Krissansen-Totton et al. 2018 の
 * 初期の海（CO₂ 0.1〜1 bar で pH 6.3〜7.2）を大まかに再現する近似。5.5〜9.5）。雨の水たまりは CO₂ と釣り合った雨水：5.6 − 0.5·log₁₀(比)。
 * 乾いた地域の湖（年降水 400 mm 未満）は蒸発でアルカリ性に寄る（+1：ソーダ湖。仮定）。
 * 陸の土の水（Phase 2-4）：酸性の雨水が岩石（ケイ酸塩）を溶かして中和される。水が土にとどまる時間が長い（雨が少ない）ほど中和が進むとし、
 *   pH = 雨水 + (海の pH − 雨水) × 1/(1 + 年降水/500 mm)（風化の速さと滞留時間の比の簡単な近似。仮定。地下水の pH 6〜8 の幅を大まかに再現）。
 * 海氷の下の海は、海の pH と塩分のまま。
 * 紫外線（200〜300 nm）：大気の上で日射の 1.5%（現在の太陽のスペクトルの概数。若い太陽で多かった効果は未実装）。
 * 酸素があればオゾンで弱まる：透過率 = exp(−4.6·√(f_O₂/0.21))（現在の地球で約1%）。水の中は減衰の長さ 3 m で深さ平均（仮定）。
 * 熱水：海嶺（地殻の年代 1000万年未満の海底）で高温の熱水、年代 100万〜5000万年の海底でアルカリ性の熱水（Kelley et al. 2001 のロストシティのような場所。仮定）。
 * 乾湿：陸の水たまり・湖で、降水の季節の変わり方（90日の平均 ÷ 年平均）が大きいほど。水深 10 m 未満の海は潮の満ち引きで 0.5（仮定）。
 * 凍結：0℃未満の水では、氷の間の液体に溶けた物が集まる（共晶凍結：濃縮 100 倍。Miyakawa et al. 2002 の実験の考え方。仮定）。
 */
export function computeConditions(inp: LifeInputs, out?: Conditions): Conditions {
  const w = inp.world, n = w.grid.cellCount;
  const c0 = out ?? {
    n, T: new Float32Array(n), kind: new Uint8Array(n), depth: new Float32Array(n), pressure: new Float32Array(n), pH: new Float32Array(n),
    salinity: new Float32Array(n), uv: new Float32Array(n), uvSurface: new Float32Array(n), solar: new Float32Array(n), volcanic: new Float32Array(n),
    hydro: new Float32Array(n), alkVent: new Float32Array(n), mineral: new Float32Array(n), dryWet: new Float32Array(n), freeze: new Float32Array(n),
    phosphate: new Float32Array(n), reducing: 0, o2: 0, heatFlow: 0
  } as Conditions;
  const x = inp.composition;
  const red = (x.H2 ?? 0) + (x.CH4 ?? 0) + (x.CO ?? 0);
  c0.reducing = red / Math.max(1e-12, red + (x.CO2 ?? 0));
  c0.o2 = x.O2 ?? 0;
  c0.heatFlow = inp.heatFlow;
  const ratio = Math.max(1e-6, inp.pCO2 / 64.6);
  const pHsea = Math.min(9.5, Math.max(5.5, 8.2 - 0.5 * Math.log10(ratio)));
  const pHrain = Math.min(7, Math.max(3.5, 5.6 - 0.5 * Math.log10(ratio)));
  const tO3 = Math.exp(-4.6 * Math.sqrt(Math.max(0, c0.o2) / 0.21));
  const ps = w.derived.surfacePressure;
  const P_ocean = inp.oceanP * 1.025; // mol/L
  for (let c = 0; c < n; c++) {
    const T = w.surfaceTemperature[c];
    c0.T[c] = T;
    let kind: number = WATER.DRY, depth = Math.max(1e-3, w.soilWater[c] / 1000);
    if (w.waterDepth[c] > 0) { kind = WATER.OCEAN; depth = w.waterDepth[c]; }
    else if (w.lake[c] > 50) { kind = WATER.LAKE; depth = w.lake[c] / 1000; }
    const sea = kind === WATER.OCEAN;
    if ((kind === WATER.OCEAN && w.seaIce[c] > 0.5) || (kind !== WATER.OCEAN && T < 273.15)) kind = kind === WATER.DRY ? WATER.DRY : WATER.ICE;
    c0.kind[c] = kind; c0.depth[c] = depth;
    const elev = Math.max(0, elevationOf(w, c));
    c0.pressure[c] = ps * Math.exp(-elev / 8000) + (kind === WATER.OCEAN ? 1025 * 9.81 * depth * 0.5 : 0);
    const precipYr = w.precipMean[c] * 31557600;
    const pHland = pHrain + (pHsea - pHrain) / (1 + precipYr / 500);
    c0.pH[c] = sea ? pHsea : kind === WATER.LAKE ? Math.min(10, pHsea + (precipYr < 400 ? 1 : 0)) : pHland;
    c0.salinity[c] = sea ? w.salinity[c] : kind === WATER.LAKE ? (precipYr < 400 ? 30 : 0.5) : 0.1;
    const Q = inp.insolation[c] ?? 0;
    c0.solar[c] = Q;
    const uvS = 0.015 * Q * tO3;
    c0.uvSurface[c] = uvS;
    const L = 3;
    const ice = kind === WATER.ICE ? 0.05 : 1;
    c0.uv[c] = uvS * ice * (depth > 0.01 ? L / depth * (1 - Math.exp(-depth / L)) : 1);
    c0.volcanic[c] = Math.min(1, w.volcanism[c]);
    const ageMyr = w.crustAge[c] / 1e6;
    c0.hydro[c] = kind === WATER.OCEAN || kind === WATER.ICE ? (w.waterDepth[c] > 0 ? Math.max(0, 1 - ageMyr / 10) * Math.min(1, inp.hydrothermalRate) : 0) : 0;
    c0.alkVent[c] = w.waterDepth[c] > 0 && ageMyr > 1 && ageMyr < 50 ? 0.1 * Math.min(1, inp.hydrothermalRate) : 0; // 蛇紋岩化の噴出孔（Lost City 型）がある海底の割合 0.1（仮定：遅い海嶺のかんらん岩が出ている所に限られる）
    c0.mineral[c] = Math.min(1, w.sediment[c] / 200 + 0.5 * c0.volcanic[c] + (kind === WATER.DRY || kind === WATER.LAKE ? 0.2 : 0));
    const p90 = w.precip90[c], pm = Math.max(1e-12, w.precipMean[c]);
    const seasonal = Math.min(1, Math.abs(p90 - pm) / pm);
    c0.dryWet[c] = kind === WATER.DRY || kind === WATER.LAKE ? (precipYr > 50 ? seasonal : 0) : kind === WATER.OCEAN && depth < 10 ? 0.5 : 0;
    c0.freeze[c] = T < 273.15 && kind !== WATER.DRY ? 100 : 1;
    c0.phosphate[c] = kind === WATER.OCEAN || kind === WATER.ICE ? P_ocean : 1e-7 * (1 + 5 * c0.volcanic[c]); // 陸の水：岩の風化（仮定）
  }
  return c0;
}
