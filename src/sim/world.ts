import { initialVapor, SOIL_MAX } from './atmosphere';
import { CubeSphereGrid, dirToLatLon, angleBetween, type Vec3 } from './cubesphere';
import { Noise3 } from './noise';
import { derive, OXIDES, CONTINENTAL_CRUST_OXIDES, OCEANIC_CRUST_OXIDES, type Derived, type PlanetParams } from './planet';
import { RHO_WATER } from './constants';
import { Rng, type RngState } from './rng';
import { ENGINE_VERSION } from './version';
import { Plates } from './tectonics';

/**
 * 惑星の物理状態（描画とは独立）。
 * セルごとの量は構造体の配列ではなく「量ごとの TypedArray」で持つ（SoA, データ指向設計）。
 * 単位：長さ m、密度 kg/m3、面積 m2、時間 年（simTime / lastUpdate）。
 */
export interface WorldState {
  engineVersion: string;
  seed: string;
  params: PlanetParams;
  derived: Derived;
  grid: CubeSphereGrid;
  chunks: ChunkTable;
  /** シミュレーション時刻 [年]（初期状態からの経過） */
  simTime: number;
  rng: RngState;
  /** セル面積 [m2] */
  area: Float64Array;
  /** 基準球（惑星半径）からの固体表面の高さ [m] */
  surfaceHeight: Float32Array;
  /** 地殻の厚さ [m] */
  crustThickness: Float32Array;
  /** 地殻の平均密度 [kg/m3] */
  crustDensity: Float32Array;
  /** 大陸地殻らしさ 0=海洋地殻（玄武岩質）, 1=大陸地殻（花崗岩質〜安山岩質） */
  continentality: Float32Array;
  /** 主要酸化物の質量% （セル数 × OXIDES.length） */
  rockOxides: Float32Array;
  /** 表層の状態 0=固体, 1=融解（マグマオーシャン） */
  surfaceState: Uint8Array;
  /** 地表の水深 [m]（海） */
  waterDepth: Float32Array;
  /** 地表の最大傾斜 [度]（隣接セル間） */
  slope: Float32Array;
  /** セルの最終更新時刻 [年] */
  lastUpdate: Float32Array;
  /** 地表温度 [K]（Phase 1-2 熱収支） */
  surfaceTemperature: Float64Array;
  /** 海氷の厚さ [m]（海の凍結・融解の潜熱で増減） */
  seaIce: Float64Array;
  /** マグマオーシャンの固化で放出した熱の累計 [J/m²]（地殻の形成そのものは Phase 1-3） */
  magmaLatent: Float64Array;
  /** プレート番号（-1：マグマオーシャンなどで持ち主なし）（Phase 1-3） */
  plateId: Int16Array;
  /** 地殻の年齢 [年]（海洋地殻は海嶺でできてからの時間。大陸地殻は 0 のまま扱う） */
  crustAge: Float32Array;
  /** 岩石の種類（tectonics.ts の ROCK） */
  rockType: Uint8Array;
  /** 火山の活動度 0〜1（海嶺・火山弧・ホットスポットで上がり、時間で下がる） */
  volcanism: Float32Array;
  /** 地震モーメント率 [N·m/年]（境界の相対速度から） */
  seismicity: Float32Array;
  /** 鉛直に積算した水蒸気量 [kg/m²]（Phase 1-4） */
  vapor: Float32Array;
  /** 土壌の水分 [kg/m² = mm]（陸のみ、最大 150 mm。Phase 1-4） */
  soilWater: Float32Array;
  /** 降水量の1年の移動平均 [kg/m²/s]（Phase 1-4） */
  precipMean: Float32Array;
  /** 以下は診断量（状態から計算し直せるので保存しない）：地上気圧 Pa、風 m/s（3成分）、雲量 0〜1、直前の降水率 kg/m²/s */
  pressure: Float32Array;
  wind: Float32Array;
  cloud: Float32Array;
  precipitation: Float32Array;
  /** 陸の水（Phase 1-5）：積雪・氷河（水当量 kg/m²）、地下水 kg/m²、湖の水 kg/m²、川の流量（診断、kg/s） */
  snow: Float32Array;
  glacier: Float32Array;
  groundwater: Float32Array;
  lake: Float32Array;
  discharge: Float32Array;
  /** 海（Phase 1-6）：塩分 psu、表層の流速 m/s（3成分、診断）、流線関数 m³/s、[0] 最後に海流を解いた時刻・[1] 海の経過時間 s・[2] 風の回転を積算した時間 s、河口に届いた川の水 kg（刻みの中だけ） */
  salinity: Float32Array;
  current: Float32Array;
  streamfunction: Float64Array;
  oceanState: Float64Array;
  /** 風の回転の時間積分（次に海流を解くまでの間）[N/m³·s]、oceanState[2] がその時間 */
  curlSum: Float64Array;
  /** 大気の CO₂（Phase 1-7）：[0] いまの質量 kg、[1] 生成時の質量 kg、[2] 火山から出た累計 kg */
  carbon: Float64Array;
  /** 堆積物の厚さ [m]（Phase 1-8） */
  sediment: Float32Array;
  /** 侵食の速さ [m/年]（診断、保存しない。地質の速さの直前の刻み） */
  erosionRate: Float32Array;
  /** 海面の値（保存用）：[0] 海面、[1] 1 = 値あり（復元しても海面が丸め誤差で変わらないように） */
  seaLevelState: Float64Array;
  /** 気候の大きな変化の見張り（Phase 1-9）：[0] 1年平均の全球気温 K、[1] 基準の気温、[2] 基準の海面 m、[3] 氷河期なら1、[4] 基準の CO₂ の放射強制力、[7] 初期化済み */
  climateState: Float64Array;
  /** 元素の量（Phase 1-8 後半）：118元素 × 9（置き場所8つ＋開始時の総量）[kg]。sim/minerals.ts */
  elements: Float64Array;
  /** 地質の速さの潜熱の加熱をゆっくり追う値 [W/m²]（[n] は 1 = 値あり）。保存して、復元後も同じ続きになるように */
  geoLatent: Float64Array;
  /** 鉱床の記録（可変長、DEPOSIT_STRIDE ずつ） */
  deposits: Float64Array;
  /** 大気化学の状態（Phase 2-5）：0 堆積物の有機炭素 mol（生命の埋没から。酸化的風化で減る）、1〜7 予備 */
  chemState: Float64Array;
  /** 災害（Phase 1-9）：[0] 成層圏のエアロゾルの光学的厚さ、[1] 刻みの番号（乱数）、[2] 最後の洪水の時刻 年、[3] 最後の干ばつの時刻 年 */
  disasterState: Float64Array;
  /** 川の流量の1年の移動平均 [kg/s]・降水の90日の移動平均 [kg/m²/s]（洪水・干ばつの判定） */
  dischargeMean: Float32Array;
  precip90: Float32Array;
  /** 災害の表示用（診断、保存しない）：セル × 4（津波の高さ m、干ばつ 0〜1、洪水 流量/平年、噴火・衝突の印） */
  disasterField: Float32Array;
  riverMouth: Float64Array;
  /** [0] 生成時から海に加わった（＋）・海から出た（−）水の量 [kg]（陸の氷や湖にたまると海面が下がる）、[1] 今の海面を計算したときの [0] */
  waterOffset: Float64Array;
  /** プレートの状態（プレート座標系の地殻）。保存は history.ts の encodeFields で行う */
  plates?: Plates;
  /** 海面の高さ（基準球から）[m]。液体の水が無ければ null */
  seaLevel: number | null;
  stats: WorldStats;
}

export interface WorldStats {
  totalArea: number;
  oceanArea: number;
  landArea: number;
  oceanFraction: number;
  oceanVolume: number;      // m3
  waterVolumeTarget: number; // 液体の水の体積 [m3]（質量÷密度）
  waterVolumeError: number;  // 相対誤差
  meanOceanDepth: number;
  maxElevation: number;      // 海面基準 [m]（海が無い場合は平均表面基準）
  minElevation: number;
  meanLandElevation: number;
  generationMs: number;
}

export interface ChunkTable {
  /** 1チャンクの辺のセル数 */
  size: number;
  perFace: number;
  count: number;
  /** セル → チャンク番号 */
  ofCell: Int32Array;
  /** チャンクの中心方向 */
  center: Float64Array;
  /** 隣接チャンク（面の境界をまたぐものを含む）。CSR形式 */
  neighborStart: Int32Array;
  neighborList: Int32Array;
}

export function buildChunks(grid: CubeSphereGrid, size: number): ChunkTable {
  const N = grid.N;
  if (N % size !== 0) throw new Error('grid resolution must be a multiple of chunk size');
  const perFace = N / size;
  const count = 6 * perFace * perFace;
  const ofCell = new Int32Array(grid.cellCount);
  const center = new Float64Array(count * 3);
  for (let c = 0; c < grid.cellCount; c++) {
    const f = grid.faceOf(c), { i, j } = grid.ijOf(c);
    const k = f * perFace * perFace + Math.floor(j / size) * perFace + Math.floor(i / size);
    ofCell[c] = k;
    center[k * 3] += grid.center[c * 3]; center[k * 3 + 1] += grid.center[c * 3 + 1]; center[k * 3 + 2] += grid.center[c * 3 + 2];
  }
  for (let k = 0; k < count; k++) {
    const x = center[k * 3], y = center[k * 3 + 1], z = center[k * 3 + 2], inv = 1 / Math.hypot(x, y, z);
    center[k * 3] = x * inv; center[k * 3 + 1] = y * inv; center[k * 3 + 2] = z * inv;
  }
  // セルの隣接関係からチャンクの隣接を導く（面をまたぐ隣も自動的に得られる）
  const sets: Set<number>[] = Array.from({ length: count }, () => new Set());
  for (let c = 0; c < grid.cellCount; c++) for (let q = 0; q < 4; q++) {
    const a = ofCell[c], b = ofCell[grid.neighbors[c * 4 + q]];
    if (a !== b) sets[a].add(b);
  }
  const neighborStart = new Int32Array(count + 1);
  const list: number[] = [];
  sets.forEach((s, k) => { neighborStart[k] = list.length; list.push(...[...s].sort((x, y) => x - y)); });
  neighborStart[count] = list.length;
  return { size, perFace, count, ofCell, center, neighborStart, neighborList: Int32Array.from(list) };
}

export const CHUNK_SIZE = 8;

/**
 * 初期状態の生成（時間発展ではない）。
 * 1. 初期地殻分布（大陸地殻らしさ・厚さ）をシード付きの確率場として与える（仮定）
 * 2. エアリーのアイソスタシーで地殻厚さと密度から表面の高さを計算する（法則）
 * 3. 水の総量と飽和水蒸気圧から液体の水の量を求め、地形の凹みに満たして海面を決める（法則）
 */
export function generateWorld(seed: string, params: PlanetParams): WorldState {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const derived = derive(params);
  const grid = new CubeSphereGrid(params.gridResolution);
  const chunks = buildChunks(grid, CHUNK_SIZE);
  const n = grid.cellCount;
  const R = params.planetRadius;
  const area = new Float64Array(n);
  for (let c = 0; c < n; c++) area[c] = grid.solidAngle[c] * R * R;

  const continentality = new Float32Array(n);
  const crustThickness = new Float32Array(n);
  const crustDensity = new Float32Array(n);
  const rockOxides = new Float32Array(n * OXIDES.length);
  const surfaceHeight = new Float32Array(n);
  const surfaceState = new Uint8Array(n);
  const crustAge = new Float32Array(n);

  const rng = Rng.fromSeed(seed, 'world');
  if (derived.molten) {
    // マグマオーシャン：固い地殻が無く、表面は重力の等ポテンシャル面（高さ0）
    surfaceState.fill(1);
    for (let c = 0; c < n; c++) {
      crustDensity[c] = params.mantleDensity;
      OXIDES.forEach((ox, k) => { rockOxides[c * OXIDES.length + k] = params.mantleComposition[ox] ?? 0; });
    }
  } else {
    const shape = new Noise3(seed, 'continents');
    const warpN = new Noise3(seed, 'continents-warp');
    const thick = new Noise3(seed, 'crust-thickness');
    const ageN = new Noise3(seed, 'crust-age');
    // 大陸の「もと」になる低周波の場。ドメインワープで形を不規則にする
    const raw = new Float64Array(n);
    for (let c = 0; c < n; c++) {
      const x = grid.center[c * 3], y = grid.center[c * 3 + 1], z = grid.center[c * 3 + 2];
      const wx = warpN.fbm(x * 1.7 + 11, y * 1.7, z * 1.7, 3) * 0.55;
      const wy = warpN.fbm(x * 1.7, y * 1.7 + 23, z * 1.7, 3) * 0.55;
      const wz = warpN.fbm(x * 1.7, y * 1.7, z * 1.7 + 37, 3) * 0.55;
      raw[c] = shape.fbm(x * 1.25 + wx, y * 1.25 + wy, z * 1.25 + wz, 6, 2, 0.52);
    }
    // しきい値は「大陸地殻の面積割合」が指定どおりになるように二分法で決める
    const width = 0.02; // 大陸縁辺（遷移帯）の幅（ノイズ値の単位）
    const target = params.continentalFraction;
    const fractionAt = (th: number) => {
      let s = 0, w = 0;
      for (let c = 0; c < n; c++) { s += smooth(th - width, th + width, raw[c]) * area[c]; w += area[c]; }
      return s / w;
    };
    let lo = -2, hi = 2;
    for (let it = 0; it < 60; it++) { const mid = (lo + hi) / 2; if (fractionAt(mid) > target) lo = mid; else hi = mid; }
    const th = target <= 0 ? Infinity : target >= 1 ? -Infinity : (lo + hi) / 2;
    const v = params.crustThicknessVariation;
    // 大陸の縁（受動的縁辺）は大陸が割れたときに引き伸ばされて薄い（McKenzie 1978 の伸張係数 β）。
    // 海洋地殻からの距離 d で β = 1 + (β_max − 1)·max(0, 1 − d/W)、β_max = 2.5・W = 350 km（観測される縁辺の幅 100〜400 km の範囲：仮定）
    const kOf = (c: number) => target <= 0 ? 0 : target >= 1 ? 1 : smooth(th - width, th + width, raw[c]);
    const marginDist = new Float64Array(n).fill(Infinity);
    const queue: number[] = [];
    for (let c = 0; c < n; c++) if (kOf(c) < 0.5) { marginDist[c] = 0; queue.push(c); }
    const step = 2 * Math.PI * params.planetRadius / (4 * grid.N);
    for (let qi = 0; qi < queue.length; qi++) {
      const c = queue[qi];
      for (let q = 0; q < 4; q++) { const j = grid.neighbors[c * 4 + q]; if (marginDist[j] === Infinity) { marginDist[j] = marginDist[c] + step; queue.push(j); } }
    }
    for (let c = 0; c < n; c++) {
      const x = grid.center[c * 3], y = grid.center[c * 3 + 1], z = grid.center[c * 3 + 2];
      const k = kOf(c);
      continentality[c] = k;
      // 地殻の厚さの不均一：大陸は大きく（造山帯のような厚い地殻）、海洋は小さく揺らぐ
      const t = thick.fbm(x * 2.3, y * 2.3, z * 2.3, 5, 2, 0.55);
      const beta = 1 + 1.5 * Math.max(0, 1 - marginDist[c] / 350e3);
      const hc = params.continentalCrustThickness * (1 + v * t * 1.6) / beta;
      const ho = params.oceanicCrustThickness * (1 + v * 0.3 * t);
      crustThickness[c] = Math.max(1000, ho + (hc - ho) * k);
      crustDensity[c] = params.oceanicCrustDensity + (params.continentalCrustDensity - params.oceanicCrustDensity) * k;
      OXIDES.forEach((ox, q) => {
        rockOxides[c * OXIDES.length + q] = OCEANIC_CRUST_OXIDES[ox] + (CONTINENTAL_CRUST_OXIDES[ox] - OCEANIC_CRUST_OXIDES[ox]) * k;
      });
      // 海洋地殻の初期の年齢（仮定）：平均 60 Myr ÷ 地殻活動の強さ、場所によって 0.4〜1.6 倍にゆらぐ
      const an = ageN.fbm(x * 1.9 + 5, y * 1.9, z * 1.9, 4) * 0.5 + 0.5;
      crustAge[c] = 60e6 / Math.max(0.2, params.tectonicActivity) * (0.4 + 1.2 * an) * (1 - k);
    }
  }
  rng.nextUint32(); // 生成で乱数を1回進めたことを状態に残す（以後の段階で使う乱数列を分けるため）

  const world: WorldState = {
    engineVersion: ENGINE_VERSION, seed, params, derived, grid, chunks, simTime: 0, rng: rng.state(),
    area, surfaceHeight, crustThickness, crustDensity, continentality, rockOxides, surfaceState,
    waterDepth: new Float32Array(n), slope: new Float32Array(n), lastUpdate: new Float32Array(n),
    surfaceTemperature: new Float64Array(n).fill(params.surfaceTemperature), seaIce: new Float64Array(n), magmaLatent: new Float64Array(n),
    plateId: new Int16Array(n).fill(-1), crustAge, rockType: new Uint8Array(n), volcanism: new Float32Array(n), seismicity: new Float32Array(n),
    vapor: new Float32Array(n), soilWater: new Float32Array(n), precipMean: new Float32Array(n),
    snow: new Float32Array(n), glacier: new Float32Array(n), groundwater: new Float32Array(n), lake: new Float32Array(n), discharge: new Float32Array(n), waterOffset: new Float64Array(2),
    salinity: new Float32Array(n), current: new Float32Array(n * 3), streamfunction: new Float64Array(n), oceanState: new Float64Array(3), curlSum: new Float64Array(n), carbon: new Float64Array(3), sediment: new Float32Array(n), erosionRate: new Float32Array(n), disasterState: new Float64Array(4), climateState: new Float64Array(8), seaLevelState: new Float64Array(2), elements: new Float64Array(118 * 9), geoLatent: new Float64Array(n + 1), deposits: new Float64Array(0), chemState: new Float64Array(8), dischargeMean: new Float32Array(n), precip90: new Float32Array(n), disasterField: new Float32Array(n * 4), riverMouth: new Float64Array(n),
    pressure: new Float32Array(n).fill(derived.surfacePressure), wind: new Float32Array(n * 3), cloud: new Float32Array(n), precipitation: new Float32Array(n),
    // ↑ 熱収支の状態は倍精度（単精度だと丸め誤差がエネルギー収支誤差 約1e-4 になるため）
    seaLevel: null, stats: undefined as unknown as WorldStats
  };
  // 表面の高さ：エアリーのアイソスタシー − 海洋底の熱沈降（applyIsostasy の中で海面と傾斜も決まる）
  applyIsostasy(world);
  // 初期のプレート配置（仮定：シード付きの重み付きボロノイ分割）
  world.plates = new Plates(world);
  // 初期の大気の水蒸気（相対湿度 0.7）と土壌の水分（陸で 75 mm＝容量の半分。どちらも仮定）
  initialVapor(world);
  // 海の塩分：一様に 35 psu（現在の地球の平均。初期の海の塩分は不明なので全プリセットで同じ仮定）
  for (let c = 0; c < n; c++) world.salinity[c] = world.waterDepth[c] > 0 ? 35 : 0;
  for (let c = 0; c < n; c++) world.soilWater[c] = world.waterDepth[c] > 0 || world.surfaceState[c] === 1 ? 0 : SOIL_MAX / 2;
  world.stats.generationMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return world;
}

export function smooth(e0: number, e1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** 隣接セル間の勾配の最大値を傾斜角にする */
export function computeSlope(w: WorldState) {
  const { grid } = w;
  const R = w.params.planetRadius;
  const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0];
  for (let c = 0; c < grid.cellCount; c++) {
    a[0] = grid.center[c * 3]; a[1] = grid.center[c * 3 + 1]; a[2] = grid.center[c * 3 + 2];
    let g = 0;
    for (let q = 0; q < 4; q++) {
      const d = grid.neighbors[c * 4 + q];
      b[0] = grid.center[d * 3]; b[1] = grid.center[d * 3 + 1]; b[2] = grid.center[d * 3 + 2];
      const dist = angleBetween(a, b) * R;
      g = Math.max(g, Math.abs(w.surfaceHeight[d] - w.surfaceHeight[c]) / dist);
    }
    w.slope[c] = Math.atan(g) * 180 / Math.PI;
  }
}

/**
 * 水の重さによる沈み込みの倍率 k = ρm/(ρm − ρw)（Phase 1-10）。海水がのると海底はアイソスタシーで沈み、
 * 水がないときの高さ z より下の深さが k 倍になる：水深 W = k·(海面 − z)。
 */
export function waterLoadFactor(w: WorldState) { return w.params.mantleDensity / Math.max(1, w.params.mantleDensity - RHO_WATER); }

/** 海の体積 V(s) = Σ a_i · k · max(0, s − z_i)（z は水がないときの高さ） */
export function oceanVolumeAt(w: WorldState, s: number, dry?: ArrayLike<number>) {
  const k = waterLoadFactor(w);
  let v = 0;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const z = dry ? dry[c] : w.surfaceHeight[c] + w.waterDepth[c] * (1 - 1 / k); // 省略時は今の高さと水深から水がないときの高さを戻す
    const d = s - z; if (d > 0) v += k * d * w.area[c];
  }
  return v;
}

/**
 * 液体の水を地形の低い所から満たし、海面を求める（二分法、体積の相対誤差 1e-9 以下）。
 * Phase 1-1 では地球全体で一つの水面とする（内陸の閉じた凹地に分かれた湖は Phase 1-5 で扱う）。
 */
export function fillOceans(w: WorldState) {
  const n = w.grid.cellCount;
  // 海の水 = 初期条件の液体の水 ＋ その後に海へ出入りした水（陸の氷・湖・地下水にたまった分は海から減る）
  const V = Math.max(0, w.derived.liquidWaterMass + (w.waterOffset?.[1] ?? 0)) / RHO_WATER;
  // 水がないときの高さ：今の海底の高さ + 今の水深 × (1 − 1/k)（前回の水の重さによる沈みを戻す。同じ地形なら何度呼んでも同じ結果）
  const k = waterLoadFactor(w);
  const dry = new Float64Array(n);
  for (let c = 0; c < n; c++) dry[c] = w.surfaceHeight[c] + w.waterDepth[c] * (1 - 1 / k);
  let zmin = Infinity, zmax = -Infinity, total = 0;
  for (let c = 0; c < n; c++) { zmin = Math.min(zmin, dry[c]); zmax = Math.max(zmax, dry[c]); total += w.area[c]; }
  let sea: number | null = null;
  if (V > 0) {
    let lo = zmin, hi = zmax + V / total; // 上限では必ず V 以上になる
    for (let it = 0; it < 200; it++) {
      const mid = (lo + hi) / 2;
      if (oceanVolumeAt(w, mid, dry) < V) lo = mid; else hi = mid;
      if (hi - lo < 1e-7) break;
    }
    sea = (lo + hi) / 2;
  }
  w.seaLevel = sea;
  if (w.seaLevelState) { w.seaLevelState[0] = sea ?? 0; w.seaLevelState[1] = sea === null ? 0 : 1; }
  let oceanArea = 0, oceanVolume = 0, landArea = 0, landSum = 0, emax = -Infinity, emin = Infinity;
  const ref = sea ?? 0;
  for (let c = 0; c < n; c++) {
    w.waterDepth[c] = sea === null ? 0 : k * Math.max(0, sea - dry[c]);
    w.surfaceHeight[c] = w.waterDepth[c] > 0 ? sea! - w.waterDepth[c] : dry[c];
    const d = w.waterDepth[c]; // 保存される値（Float32）で数える（復元したときと同じ統計になるように）
    if (d > 0) { oceanArea += w.area[c]; oceanVolume += d * w.area[c]; }
    else { landArea += w.area[c]; landSum += (w.surfaceHeight[c] - ref) * w.area[c]; }
    emax = Math.max(emax, w.surfaceHeight[c] - ref); emin = Math.min(emin, w.surfaceHeight[c] - ref);
  }
  w.stats = {
    totalArea: total, oceanArea, landArea, oceanFraction: oceanArea / total, oceanVolume, waterVolumeTarget: V,
    waterVolumeError: V > 0 ? Math.abs(oceanVolume - V) / V : 0, meanOceanDepth: oceanArea > 0 ? oceanVolume / oceanArea : 0,
    maxElevation: emax, minElevation: emin, meanLandElevation: landArea > 0 ? landSum / landArea : 0,
    generationMs: w.stats?.generationMs ?? 0
  };
}

/** 復元のとき：保存された高さと水深をそのまま使い、海面と統計だけを作り直す（fillOceans の丸め誤差で状態が変わらないように） */
export function restoreOceanStats(w: WorldState) {
  const n = w.grid.cellCount;
  let sea: number | null = w.seaLevelState?.[1] === 1 ? w.seaLevelState[0] : null;
  if (sea === null) { fillOceans(w); return; }
  w.seaLevel = sea;
  const V = Math.max(0, w.derived.liquidWaterMass + (w.waterOffset?.[1] ?? 0)) / RHO_WATER;
  let total = 0, oceanArea = 0, oceanVolume = 0, landArea = 0, landSum = 0, emax = -Infinity, emin = Infinity;
  for (let c = 0; c < n; c++) {
    const a = w.area[c], d = w.waterDepth[c];
    total += a;
    if (d > 0) { oceanArea += a; oceanVolume += d * a; } else { landArea += a; landSum += (w.surfaceHeight[c] - sea) * a; }
    emax = Math.max(emax, w.surfaceHeight[c] - sea); emin = Math.min(emin, w.surfaceHeight[c] - sea);
  }
  w.stats = {
    totalArea: total, oceanArea, landArea, oceanFraction: oceanArea / total, oceanVolume, waterVolumeTarget: V,
    waterVolumeError: V > 0 ? Math.abs(oceanVolume - V) / V : 0, meanOceanDepth: oceanArea > 0 ? oceanVolume / oceanArea : 0,
    maxElevation: emax, minElevation: emin, meanLandElevation: landArea > 0 ? landSum / landArea : 0,
    generationMs: w.stats?.generationMs ?? 0
  };
}

/** 海面（無ければ平均表面）を基準にした標高 [m] */
export function elevationOf(w: WorldState, c: number) { return w.surfaceHeight[c] - (w.seaLevel ?? 0); }

export function cellLatLon(w: WorldState, c: number) {
  const g = w.grid.center;
  return dirToLatLon(g[c * 3], g[c * 3 + 1], g[c * 3 + 2]);
}

/** 地点の重力ベクトル（球対称近似：中心向き、大きさ g）。地上を歩く段階で使う */
export function gravityAt(w: WorldState, dir: Vec3): Vec3 {
  const g = w.derived.gravity;
  return [-dir[0] * g, -dir[1] * g, -dir[2] * g];
}

/**
 * 海洋底の熱沈降（Parsons & Sclater 1977）：海嶺からの深さ d(t) = 2500 + 350√t（t < 70 Myr）、
 * それより古いと d = 6400 − 3200·exp(−t/62.8)（60〜80 Myr は線形につなぐ）。平均年齢 60 Myr を基準（0）にした差を返す [m]。
 */
export function thermalSubsidence(ageYears: number) {
  const t = ageYears / 1e6;
  // 2つの式は 70 Myr で約80 m ずれるため、60〜80 Myr でなめらかにつなぐ
  const young = (x: number) => 2500 + 350 * Math.sqrt(x), old = (x: number) => 6400 - 3200 * Math.exp(-x / 62.8);
  const d = (x: number) => x <= 60 ? young(x) : x >= 80 ? old(x) : young(x) + (old(x) - young(x)) * (x - 60) / 20;
  return d(Math.max(0, t)) - d(60);
}

/** アイソスタシー＋海洋底の熱沈降で表面の高さを決め、平均を0に合わせ、傾斜と海面を更新する */
export function applyIsostasy(w: WorldState, rhoMantle = w.params.mantleDensity) {
  const n = w.grid.cellCount, k = waterLoadFactor(w);
  let mean = 0, A = 0;
  w.waterDepth.fill(0); // 新しい高さは水がないときの値（水は fillOceans で入れ直す）
  for (let c = 0; c < n; c++) {
    if (w.surfaceState[c] === 1) { w.surfaceHeight[c] = 0; continue; }
    // エアリーのアイソスタシー：浮力のつり合いから、マントル上に出る高さ = h(1 − ρc/ρm)
    const e = w.crustThickness[c] * (1 - w.crustDensity[c] / rhoMantle);
    // 熱沈降の式（観測の水深）は水の重さを含むので、水がないときの量に直す（÷ k。水の重さは fillOceans でのせる）
    w.surfaceHeight[c] = e - thermalSubsidence(w.crustAge[c]) * (1 - w.continentality[c]) / k;
    mean += w.surfaceHeight[c] * w.area[c]; A += w.area[c];
  }
  if (A > 0) { mean /= A; for (let c = 0; c < n; c++) if (w.surfaceState[c] !== 1) w.surfaceHeight[c] -= mean; }
  computeSlope(w);
  const gen = w.stats?.generationMs ?? 0;
  fillOceans(w);
  w.stats.generationMs = gen;
}
