import { EL, RES, RES_COUNT } from './elements';
import { YEAR } from './constants';
import { celestialAt, luminosityFactor, type CelestialState } from './celestial';
import { dailyMeanInsolation, instantInsolation } from './insolation';
import { interiorAt } from './interior';
import { Atmosphere } from './atmosphere';
import { Hydrology } from './hydrology';
import { Ocean, seawaterDensity } from './ocean';
import { Chemistry, W0, co2Forcing, pressureFactor } from './chemistry';
import { Minerals } from './minerals';
import { Erosion } from './erosion';
import { Disasters } from './disasters';
import { Plates } from './tectonics';
import { ThermalModel } from './thermal';
import type { WorldState } from './world';
import { validateLifeExchange, InvalidLifeExchange, LifeExchangeApplyFailed, type LifeExchangeInput } from './life-exchange';
import { failureReason } from './failure-reason';

/**
 * 時間発展のまとめ役。天体（解析解）→ 日射量 → 大気（水蒸気・降水・潜熱）→ 熱収支 の順に進める。
 *
 * 速さの段階ごとに時間刻みを固定する（同じ段階の選び方なら同じ結果になる）。
 * 刻みが太陽日の 1/4 より短いときは瞬間の日射量（昼と夜が出る）、長いときは日平均を使う。
 * 倍率は目標値で、処理が追いつかないときは刻みを広げずに遅くなる（実際の速さを表示する）。
 */
export interface SpeedTier { id: string; label: string; rate: number; dt: number; geo?: boolean }
export const SPEEDS: SpeedTier[] = [
  { id: 'x1', label: '×1', rate: 1, dt: 10 },
  { id: 'x10', label: '×10', rate: 10, dt: 30 },
  { id: 'x100', label: '×100', rate: 100, dt: 120 },
  { id: 'x1000', label: '×1000', rate: 1000, dt: 900 },
  { id: 'day', label: '1日/秒', rate: 86400, dt: 6 * 3600 },
  { id: 'year', label: '1年/秒', rate: YEAR, dt: 10 * 86400 },
  // 地質の速さ：プレートが動く。気候は年平均の日射で、ほぼ釣り合った状態として解く（長期近似）
  { id: 'kyr', label: '1万年/秒', rate: 1e4 * YEAR, dt: 2000 * YEAR, geo: true },
  { id: 'myr', label: '100万年/秒', rate: 1e6 * YEAR, dt: 250000 * YEAR, geo: true }
];
/** 地質の速さで気候を解くときの時間刻み（海の混合層が釣り合うのに十分な長さ） */
export const GEO_CLIMATE_DT = 100 * YEAR;
/** 地質の速さで1刻みに熱収支を解き直す最大の回数（Phase 2-5） */
export let GEO_THERMAL_ITERS = 8;
/** S11.3：地質の速さで、雲の放射に使う雲量を診断した値へ近づける割合（1回の気候の解き直しごと。潜熱の加熱の不足緩和 0.15 と同じ） */
export const GEO_CLOUD_RELAX = 0.15;
export function setGeoThermalIters(k: number) { GEO_THERMAL_ITERS = k; }
/** 水蒸気・雲の放射の基準（説明は updateLocalRadiation） */
export const W_REF = 20;
export const K_MOC = 1.2e10;
export const C_REF = 0.449;
/** リンの鉄の酸化物への分配係数 K_D [1/(mol/L)]（約 0.1 µM⁻¹：現在の熱水の噴煙の値の桁 Feely et al. 1998、Bjerrum & Canfield 2002。Phase 2-10） */
export const P_FE_KD = 1e5;
/** 水蒸気（＋気温減率）のフィードバックの係数・雲の係数 */
export const WV_MIN = 0.3; // kg/m²（場所ごとの水蒸気の温室効果の下限。とても乾いた所で対数が発散しないように）
export const WV_K = 0.17, CL_K = 1; // Phase 2-10：雲量の式を見直し（atmosphere.ts の updateClouds）、雲の放射をセルごとに使う
/** 雲 1 あたりの反射率と光学的厚さ（観測の全球の雲の放射 短波 −47 W/m²・長波 +26 W/m²：Loeb et al. 2009 を、このモデルの現在の地球の雲量 C_REF で割った値） */
export const CLOUD_ALB = 0.138 / C_REF, CLOUD_TAU = 0.235 / C_REF;

export class Simulation {
  readonly thermal: ThermalModel;
  readonly insolation: Float32Array;
  celestial: CelestialState;
  /** 経過時間 [s] */
  t: number;
  readonly plates: Plates;
  readonly atmosphere: Atmosphere;
  readonly hydrology: Hydrology;
  readonly ocean: Ocean;
  readonly chemistry: Chemistry;
  readonly erosion: Erosion;
  readonly disasters: Disasters;
  readonly minerals: Minerals;
  private heat: Float64Array;
  private annual: Float32Array | null = null;
  /** 地形が変わったら true（描画の作り直しの合図） */
  terrainChanged = false;

  constructor(readonly world: WorldState) {
    this.plates = world.plates ?? (world.plates = new Plates(world));
    this.thermal = new ThermalModel(world);
    this.atmosphere = new Atmosphere(world);
    this.atmosphere.setRadiativeEquilibrium(this.annualBase(), this.thermal.k); // 開始時の明るさの分布（時刻によらない形。保存→復元しても同じ）
    this.atmosphere.diagnose();
    this.hydrology = new Hydrology(world);
    this.ocean = new Ocean(world);
    this.chemistry = new Chemistry(world);
    this.erosion = new Erosion(world);
    this.disasters = new Disasters(world, this.plates);
    this.minerals = new Minerals(world, this.plates);
    this.chemistry.recycledCarbonFn = () => this.minerals.initialized;
    const [exch, atm] = this.co2Pools();
    if (!this.minerals.initialized) this.minerals.init(exch, atm); else this.minerals.syncCarbon(exch, atm);
    this.updateInteriorHeat();
    this.thermal.setOpticalDepth(this.chemistry.tau);
    this.heat = new Float64Array(world.grid.cellCount);
    this.insolation = new Float32Array(world.grid.cellCount);
    this.t = world.simTime * YEAR;
    this.celestial = celestialAt(world.params, world.derived, this.t);
    instantInsolation(world.grid, this.celestial, this.insolation);
  }

  /** dt 秒を1ステップ進める */
  step(dt: number) {
    this.nGeoOcean = 0; // 地質の刻みでないときは岩石から海への窒素は無い（保存から戻したときと同じ結果にする）
    const w = this.world;
    const mid = celestialAt(w.params, w.derived, this.t + dt / 2);
    const solarDay = Math.abs(w.derived.solarDay);
    const daily = !(dt < solarDay / 4);
    if (daily) dailyMeanInsolation(w.grid, mid, this.insolation);
    else instantInsolation(w.grid, mid, this.insolation);
    this.updateInteriorHeat();
    this.stepChemistry(dt);
    this.atmosphere.step(dt, this.thermal.cap);
    this.updateLocalRadiation();
    this.hydrology.step(dt, this.atmosphere);
    this.afterWater();
    this.stepDisasters(dt, false);
    const mh = this.moc();
    for (let c = 0; c < this.heat.length; c++) this.heat[c] += mh[c];
    const err = this.thermal.step(dt, this.insolation, 1e-8, this.heat);
    this.ocean.step(dt, this.atmosphere, this.thermal.cap);
    this.watchClimate(dt, false);
    this.t += dt;
    w.simTime = this.t / YEAR;
    this.celestial = celestialAt(w.params, w.derived, this.t);
    // 表示用：今の瞬間の日射量（日平均で進めたときも、表示は今の昼夜）
    if (daily) instantInsolation(w.grid, this.celestial, this.insolation);
    return err;
  }

  /** 内部からの熱流量（放射性元素の減衰と長期冷却）をいまの時刻の値にする */
  private updateInteriorHeat() {
    const w = this.world;
    this.thermal.geo = interiorAt(w.params, w.derived, w.simTime).heatFlow / (4 * Math.PI * w.params.planetRadius ** 2);
  }

  /** 大気＋海の CO₂ と、そのうち大気の CO₂ [kg] */
  private co2Pools(): [number, number] {
    const atm = this.world.carbon[0];
    return [atm / this.chemistry.atmosphereShare(), atm];
  }

  /** 大気の CO₂ を進め、温室効果と（変わったら）気圧に依存する量を更新する。元素の数え方にも炭素の出入りを渡す */
  private stepChemistry(dt: number, geo = false) {
    this.chemistry.step(dt);
    // 黄鉄鉱の風化で海へ戻った硫黄（元素の数え方：堆積物 → 海水。Phase 2-7）
    { const sw = this.chemistry.photo.so4Weather * dt / YEAR; if (sw > 0 && this.minerals.initialized) this.minerals.moveElement(EL.S, RES.SEDIMENT, RES.OCEAN, sw * 0.03206); }
    if (!geo) {
      const years = dt / YEAR, [exch, atm] = this.co2Pools();
      this.minerals.carbonOnly(this.chemistry.outgassing * years, this.chemistry.weathering * years, exch, atm);
    }
    this.thermal.setOpticalDepth(this.chemistry.tau);
    if (this.chemistry.pressureChanged) { this.thermal.setPressure(); this.atmosphere.refreshPressure(); }
  }

  /** 災害を起こし、エアロゾルの冷却を熱に加える。衝突で地形が変わったら流れの向き・熱容量・海を更新する */
  private stepDisasters(dt: number, geo: boolean) {
    const f = this.disasters.step(dt, geo);
    const eh = this.disasters.extraHeat;
    for (let c = 0; c < this.heat.length; c++) this.heat[c] += f + eh[c];
    if (this.disasters.cratered) {
      this.disasters.cratered = false;
      this.hydrology.rebuild(); this.thermal.refreshCaps(); this.ocean.updateMask(); this.disasters.refresh();
      this.terrainChanged = true;
    }
  }

  /**
   * 水蒸気と雲の放射（Phase 1-10）。全球の温室効果 τ₀ と反射率は、現在の地球の平均の水蒸気と雲を含む値なので、
   * その平均からのずれだけを加える（水蒸気・雲のフィードバック）。
   *   Δτ = 0.17·ln(W̄/W_REF) + 0.35·(C̄ − C_REF)、Δα = 0.21·(C̄ − C_REF)（W̄・C̄ は全球平均の水蒸気量と雲量）
   * 係数：水蒸気＋気温減率のフィードバック 約1.3 W/m²/K（IPCC AR6。気温減率は1層の大気では表せないので合わせた値）と、
   * 水蒸気の 7%/K の増加、τ に対する外向き放射の感度（約 −111 W/m²）から 0.17。セルごとの水蒸気で変えると極が強く冷えすぎるため全球平均で使う。
   * 雲の効果：短波 −47 W/m²・長波 +26 W/m²（雲量 0.67 のとき、Loeb et al. 2009）を雲量あたりに直して、短波は反射率 0.21、長波は τ 0.35。
   * W_REF = 20 kg/m²・C_REF = 0.25 は、このモデルの現在の地球の全球平均の水蒸気量と雲量（τ₀ の基準の状態）
   */
  private updateLocalRadiation(geo = false) {
    const w = this.world, n = w.grid.cellCount;
    if (!this.atmosphere.moistActive) { this.thermal.setLocalRadiation(null, null); return; }
    if (!this.dTau) { this.dTau = new Float64Array(n); this.dAlb = new Float64Array(n); }
    let Wm = 0, Cm = 0, A = 0, Lm = 0;
    for (let c = 0; c < n; c++) {
      Wm += w.vapor[c] * w.area[c]; Cm += w.cloud[c] * w.area[c]; A += w.area[c];
      Lm += Math.log(Math.max(WV_MIN, w.vapor[c])) * w.area[c];
    }
    // S11.4：水蒸気の吸収も気圧で広がる（効く量 ＝ 柱の量 × P/P₀：chemistry.pressureFactor）
    const wv = WV_K * Math.log(Math.max(0.05, Wm / A * pressureFactor(w)) / W_REF);
    Lm /= A;
    // 雲：全球平均の雲量の、現在の地球の値（C_REF）からのずれ（Phase 2-10：雲量の式を見直し、係数 0 で止めていた雲の放射のフィードバックを入れた）。
    // セルごとに使うと、このモデルの極の雲が観測より少ない（約0.2、観測 約0.7）ため極が暖まり赤道が冷えるので（試した結果：赤道 −1.6 K）、全球平均で使う
    // S11.3：地質の速さ（100年〜100万年の刻み）では、雲の放射に使う全球平均の雲量を、診断した雲量へゆっくり近づける（不足緩和 0.15。潜熱の加熱と同じ）。
    // 雲量は前の気温から決まり、その雲で次の気温を解くので、雲の短波の効果が強い状態（低い気圧・暖かい海）では刻みごとに雲量 0.3 ↔ 0.9、
    // 気温 16 ↔ 31 ℃の振動が起きた（18.9億年：scripts/trace の結果、docs/SIMULATION_MODELS.md §36.9）。釣り合いの状態（不動点）は変わらない。
    // 値は chemState[7] に保存する（保存→復元で同じ続きになる）。日・時間の刻みではそのまま使い、値を合わせておく
    const cDiag = Cm / A, cs = w.chemState;
    let cUse = cDiag;
    if (geo && cs.length > 7 && cs[7] > 0) cUse = cs[7] + GEO_CLOUD_RELAX * (cDiag - cs[7]);
    if (cs.length > 7) cs[7] = Math.max(1e-9, cUse);
    const dc = cUse - C_REF;
    for (let c = 0; c < n; c++) {
      // 場所ごとの水蒸気の温室効果（Phase 2-6）：湿った熱帯は τ が大きく、乾いた極は小さい。全球平均は 0（全球の量は wv が決める）。
      // 観測の k = 外向き放射/σT⁴ は熱帯 約0.55・北極 約0.73・南極 約0.85（CERES）で、同じ 0.17/ln W でおおよそ表せる
      const loc = WV_K * (Math.log(Math.max(WV_MIN, w.vapor[c])) - Lm);
      this.dTau[c] = Math.max(-0.6, Math.min(3, wv + loc + CL_K * CLOUD_TAU * dc));
      this.dAlb![c] = CL_K * CLOUD_ALB * dc;
    }
    this.thermal.setLocalRadiation(this.dTau, this.dAlb);
  }
  private dTau: Float64Array | null = null;
  private dAlb: Float64Array | null = null;

  /**
   * 深層の循環（熱塩循環、Phase 1-10）：Stommel (1961) の箱モデル。半球ごとに、低緯度（0〜30°）と高緯度（50〜75°）の海の表面の
   * 平均の密度の差から、沈み込みの強さ ψ = K_MOC·max(0, ρ_高 − ρ_低)/ρ₀ を決め、熱 Q = ρc_p·ψ·(T_低 − T_高) を低緯度から高緯度の海へ運ぶ
   * （全球の熱は保存）。K_MOC = 1.2×10¹⁰ m³/s は現在の地球の密度差（約1.5 kg/m³）で ψ ≈ 18 Sv（北大西洋の沈み込み 約17 Sv）になる値（仮定）。
   * 深層の水の動き（湧昇の場所・深層の温度）は計算しない
   */
  private moc() {
    const w = this.world, n = w.grid.cellCount, g = w.grid.center;
    const out = this.mocHeat ?? (this.mocHeat = new Float64Array(n));
    out.fill(0);
    this.mocPsi = [0, 0];
    if (w.derived.molten || (w.stats.oceanVolume ?? 0) <= 0) return out;
    for (let hemi = 0; hemi < 2; hemi++) {
      let aL = 0, tL = 0, sL = 0, aH = 0, tH = 0, sH = 0;
      for (let c = 0; c < n; c++) {
        if (w.waterDepth[c] <= 0) continue;
        const y = g[c * 3 + 1];
        if ((hemi === 0) !== (y >= 0)) continue;
        const lat = Math.abs(Math.asin(y)) * 180 / Math.PI, a = w.area[c];
        if (lat < 30) { aL += a; tL += w.surfaceTemperature[c] * a; sL += w.salinity[c] * a; }
        else if (lat >= 50 && lat <= 75) { aH += a; tH += w.surfaceTemperature[c] * a; sH += w.salinity[c] * a; }
      }
      if (aL <= 0 || aH <= 0) continue;
      tL /= aL; sL /= aL; tH /= aH; sH /= aH;
      const dRho = seawaterDensity(Math.max(271, tH), sH) - seawaterDensity(tL, sL);
      // 南極の周りのように、ある緯度で海が地球をぐるりと一周していると、東西の岸がないため南北の地衡流（上層の戻りの流れ）が
      // 支えられず、表層の暖かい水を高緯度へ運ぶ循環は弱い（ドレーク海峡の効果：Toggweiler & Samuels 1995）。その場合は 0.2 倍
      const psi = K_MOC * Math.max(0, dRho) / 1025 * (this.oceanRing(hemi) ? 0.2 : 1);
      this.mocPsi[hemi] = psi;
      const Q = 1025 * 3990 * psi * Math.max(0, tL - tH); // W
      for (let c = 0; c < n; c++) {
        if (w.waterDepth[c] <= 0) continue;
        const y = g[c * 3 + 1];
        if ((hemi === 0) !== (y >= 0)) continue;
        const lat = Math.abs(Math.asin(y)) * 180 / Math.PI;
        if (lat < 30) out[c] -= Q / aL; else if (lat >= 50 && lat <= 75) out[c] += Q / aH;
      }
    }
    return out;
  }
  private mocHeat: Float64Array | null = null;
  /** 半球の緯度 40〜65° のどこかに、陸のセルが1つもない 2.5° の帯（海が地球を一周している所）があるか */
  private oceanRing(hemi: number) {
    const w = this.world, g = w.grid.center, n = w.grid.cellCount;
    const landInBand = new Uint8Array(10);
    for (let c = 0; c < n; c++) {
      const y = g[c * 3 + 1];
      if ((hemi === 0) !== (y >= 0)) continue;
      const lat = Math.abs(Math.asin(y)) * 180 / Math.PI;
      if (lat < 40 || lat >= 65) continue;
      if (w.waterDepth[c] <= 0) landInBand[Math.floor((lat - 40) / 2.5)] = 1;
    }
    return landInBand.some(v => v === 0);
  }
  /** 深層の循環の強さ [m³/s]（北半球、南半球） */
  mocPsi: [number, number] = [0, 0];

  /** 気候の大きな変化（寒冷化・温暖化・氷河期・海面）を見張る */
  private watchClimate(dt: number, geo: boolean) {
    const w = this.world;
    let ice = 0;
    for (let c = 0; c < w.grid.cellCount; c++) ice += w.glacier[c] * w.area[c];
    const f = co2Forcing(this.chemistry.pCO2);
    this.disasters.climate(dt, geo, f, ice, w.waterOffset[0] / 1025 / Math.max(1, w.stats.oceanArea));
  }

  /** 潜熱（大気の蒸発・凝結＋雪の凝固・融解）を合わせる。海面が変わったら熱容量を更新する */
  private afterWater() {
    const a = this.atmosphere.latent, h = this.hydrology.latent;
    for (let c = 0; c < this.heat.length; c++) this.heat[c] = a[c] + h[c];
    if (this.hydrology.seaChanged) { this.thermal.refreshCaps(); this.ocean.updateMask(); this.ocean.solve(); this.terrainChanged = true; }
  }

  /**
   * 年平均の日射量（軌道上の36点の日平均を平均。形は一度だけ計算し、恒星の明るさの変化（luminosityFactor）をかける）
   */
  /**
   * 生命エンジンとの物質交換の共通API（Phase 2-3）。mol で、+ は環境へ返す・− は環境から取る。
   * 環境の量が負にならないよう、取る量は今ある量までにし、実際に反映した量を返す（元素の二重計上・消失を防ぐ）。
   * - co2：大気（と交換できる海）の CO₂（w.carbon[0]）
   * - h2：H₂（使った分は大気化学の H₂ の放出の速さから引く。出した分も同じく速さとして足す）
   * - p：海の溶けたリン（元素・鉱物エンジンの海の貯蔵庫）
   */
  /** Phase 2-11（S11.2）：生物圏が生きているか（刻みのはじめに生命エンジンの状態から呼び出し側が入れる。保存しない＝保存した生命の状態から決まる） */
  bioBurial = false;
  /** 直前の生物の交換で、元素の帳簿に足りず動かせなかった窒素 [kg]（診断用） */
  n2Shortfall = 0;
  /** 直前の地質の刻みで岩石から海に入った窒素 [mol/年]（S11.2。生命エンジンへの入力。保存しない：同じ刻みの中で使う） */
  nGeoOcean = 0;
  applyLifeExchange(f: LifeExchangeInput, dtYears = 1) {
    // S12.24（チャッピー S12.23 項目2）：交換の全体を状態を変える前に検証する。不正なら何も変えずに InvalidLifeExchange を投げる
    // （部分適用をしない。呼び出し側：Worker は生命を止めて保存を拒否、LongRun は broken にして続き・保存を拒否）。診断だけで続けない
    // S12.25（チャッピー S12.24 項目2）：診断の値（req・moved・short・carbon）は「反映した交換」のもの。拒否は別の欄（rejected）と
    // 刻みの番号（seq・appliedSeq・status）で区別し、拒否したときに前の値を 0 で上書きして成功と取り違えさせない
    const seq = ++this.lastBury.seq;
    const reasons = validateLifeExchange(f, dtYears, P_FE_KD);
    if (!reasons.length) reasons.push(...this.lifeExchangeOverflow(f));
    if (reasons.length) { const lb0 = this.lastBury; lb0.status = 'rejected'; lb0.rejected = reasons; lb0.invalid = reasons.length; throw new InvalidLifeExchange(reasons); }
    // S12.26（チャッピー S12.25 項目2）：status・appliedSeq は全部の適用が終わってから確定する。適用の途中で例外が出たら（検証を通った後の
    // 想定外の失敗）、状態は途中まで変わっているので status = 'failed'（appliedSeq は前のまま）にして例外をそのまま伝える。成功の表示は残さない
    // S12.27（チャッピー S12.26 項目1）：診断の値（req・moved・short・ledgerReady・carbon・n2Shortfall・pScavenged）は別の置き場（stage）へ書き、
    // 全部の適用が成功したときだけ lastBury などへ写して確定する。以前は applyLifeExchangeInner が lastBury を直接 0 に戻して書いていたので、
    // 途中の例外では appliedSeq が前の交換のままなのに、値は今回の交換の途中まで（部分適用）になっていた（番号と値の不一致）。
    // 失敗したときは値も appliedSeq も前に成功した交換のまま（status = 'failed' と rejected で失敗を示す）
    this.lastBury.status = 'applying';
    const st = this.exchangeStage;
    try {
      const applied = this.applyLifeExchangeInner(f, dtYears, st, seq);
      const lb = this.lastBury;
      lb.req.set(st.req); lb.moved.set(st.moved); lb.short.set(st.short); lb.ledgerReady = st.ledgerReady; Object.assign(lb.carbon, st.carbon);
      this.n2Shortfall = st.n2Shortfall; this.pScavenged = st.pScavenged; this.pScavengedSeq = st.pScavengedSeq;
      lb.rejected = null; lb.invalid = 0; lb.status = 'applied'; lb.appliedSeq = seq;
      return applied;
    } catch (err) {
      this.lastBury.status = 'failed'; // S12.28：理由の文字列化より先に失敗を確定する（文字列化が失敗しても成功の表示を残さない）
      const msg = failureReason(err);
      this.lastBury.rejected = [`適用の途中の例外（状態は途中まで変わっている）：${msg}`];
      throw new LifeExchangeApplyFailed(msg, err);
    }
  }
  /** S12.27：適用中の診断の値の置き場（成功したときだけ lastBury・n2Shortfall・pScavenged へ写す。保存しない） */
  private readonly exchangeStage = {
    req: new Float64Array(7), moved: new Float64Array(7), short: new Float64Array(7), ledgerReady: false, n2Shortfall: 0, pScavenged: 0, pScavengedSeq: 0,
    carbon: { orgReq: 0, sidReq: 0, fromOcean: 0, fromAtm: 0, orgShortMin: 0, orgShortMax: 0, sidShortMin: 0, sidShortMax: 0, orgToChem: 0 },
  };

  /** 検証を通った交換を状態へ反映する（applyLifeExchange からだけ呼ぶ） */
  private applyLifeExchangeInner(f: LifeExchangeInput, dtYears: number, lb: Simulation['exchangeStage'], seq: number) {
    const w = this.world;
    // buryC は実際に堆積物へ動いた炭素（S12.22。以前は要求の bury[0] をそのまま返していた）。buryReqC・buryShortC は要求と未充足（診断用）
    const applied = { co2: 0, h2: 0, p: 0, ch4: 0, n2: 0, buryC: 0, o2: 0, buryReqC: 0, buryShortC: 0 };
    // pScavenged は以前と同じく、feox があって吸着が 0 のときは前の値のまま（S12.28：その値を計算した交換の番号 pScavengedSeq も前のまま。今回の値と取り違えない）
    lb.n2Shortfall = 0; lb.pScavenged = this.pScavenged; lb.pScavengedSeq = this.pScavengedSeq;
    lb.req.fill(0); lb.moved.fill(0); lb.short.fill(0); lb.ledgerReady = this.minerals.initialized;
    const lc = lb.carbon; lc.orgReq = 0; lc.sidReq = 0; lc.fromOcean = 0; lc.fromAtm = 0; lc.orgShortMin = 0; lc.orgShortMax = 0; lc.orgToChem = 0; lc.sidShortMin = 0; lc.sidShortMax = 0;
    // CO₂ は交換できる炭素 R（大気＋海）との出入り。大気の量 carbon[0] は R × 大気の割合なので、割合をかけて足す（Phase 2-5 で修正：以前は 1/割合 倍に効いていた）
    if (f.co2) { const sh = this.chemistry.atmosphereShare(), kg = f.co2 * 0.0440095 * sh; const next = Math.max(0, w.carbon[0] + kg); applied.co2 = (next - w.carbon[0]) / 0.0440095 / sh; w.carbon[0] = next; }
    // H₂：大気の量から直接引かず、放出の速さから引く（生物圏が使った H₂ は宇宙へ逃げる前の H₂。大気の H₂ は光化学で新しい平衡へ近づく）
    // 長い刻みで振動しないよう、前の値と半分ずつ混ぜる（大気の H₂ が、生物の増える速さと死ぬ速さが釣り合う濃さへ近づく：Tilman の R*）
    const sink = dtYears > 0 ? -f.h2 / dtYears : 0;
    this.chemistry.bioH2Sink = 0.5 * this.chemistry.bioH2Sink + 0.5 * sink;
    applied.h2 = f.h2;
    if (f.p && this.minerals.initialized) applied.p = this.minerals.addOcean(EL.P, f.p * 0.030974) / 0.030974;
    // リンの鉄の酸化物への吸着・共沈（Phase 2-10）：埋没する Fe(III) の酸化水酸化物は、溶けたリン酸を
    // P/Fe = K_D·[P] の割合で取り込んで沈む（鉄還元で溶ける酸化鉄のリンは海に戻るので、埋没する分だけ）（分配係数のモデル：現在の熱水の噴煙 Feely et al. 1998、太古代の縞状鉄鉱層 Bjerrum & Canfield 2002）。
    // 鉄の多い海ではリンが減り、生産と有機炭素の埋没（O₂ の源）が抑えられる
    if (f.feox && f.feox > 0 && this.minerals.initialized) {
      const oceanKg = Math.max(1, (w.stats.oceanVolume ?? 0) * 1025);
      const pKg = this.minerals.mass(EL.P, RES.OCEAN), pM = pKg / 0.030974 / oceanKg; // mol/L（海水 1 kg ≈ 1 L）
      const take = Math.min(0.5 * pKg, f.feox * P_FE_KD * pM * 0.030974);
      if (take > 0) { this.minerals.addOcean(EL.P, -take); this.minerals.addSediment(EL.P, take); lb.pScavenged = take / 0.030974 / Math.max(1e-9, dtYears); lb.pScavengedSeq = seq; }
    } else { lb.pScavenged = 0; lb.pScavengedSeq = seq; }
    // CH₄：大気の量に直接足さず、放出の速さとして光化学に渡す（大気の CH₄ は放出と分解が釣り合う濃さへ近づく。H₂ と同じく半分ずつ混ぜる）
    const src = dtYears > 0 ? (f.ch4 ?? 0) / dtYears : 0;
    this.chemistry.bioCH4Source = 0.5 * this.chemistry.bioCH4Source + 0.5 * src;
    applied.ch4 = f.ch4 ?? 0;
    // N₂：窒素固定（−）は大気の N₂ から
    // Phase 2-11：元素の貯蔵領域でも、固定した窒素は大気 → 海（生物と溶けた窒素）、脱窒は海 → 大気へ動かし、大気の N₂ と一致させる
    if (f.n2) {
      let mol = f.n2;
      if (this.minerals.initialized) {
        const kg = Math.abs(mol) * 0.0280134;
        const moved = mol < 0 ? this.minerals.moveElement(EL.N, RES.ATMOSPHERE, RES.OCEAN, kg) : this.minerals.moveElement(EL.N, RES.OCEAN, RES.ATMOSPHERE, kg);
        // 帳簿の海・大気に足りずに動かせなかった窒素（S11.1 までの二重計上で起きていた。異常の検出に使う。物理には使わない）
        lb.n2Shortfall = Math.max(0, kg - moved);
        mol = Math.sign(mol) * moved / 0.0280134;
      }
      this.chemistry.addN2(mol); applied.n2 = mol;
    }
    // Phase 2-11（S11.2）：化学進化のたまり（NH₃・HCN など）の窒素の出入りを元素の台帳と大気の N₂ に反映する（S11.3：N の原子量は 0.0140067 kg/mol＝N₂ の半分。以前の 0.014007 では N₂ との換算が 4×10⁻⁵ ずれた）
    if (f.nchem && this.minerals.initialized) {
      const kg = (i: number) => Math.max(0, f.nchem![i] ?? 0) * 0.0140067;
      const tin = this.minerals.moveElement(EL.N, RES.ATMOSPHERE, RES.OCEAN, kg(0)); this.chemistry.addN2(-tin / 0.0280134);
      this.minerals.moveElement(EL.N, RES.OCEAN, RES.SEDIMENT, kg(1));
      const air = this.minerals.moveElement(EL.N, RES.OCEAN, RES.ATMOSPHERE, kg(2)); this.chemistry.addN2(air / 0.0280134);
      this.minerals.moveElement(EL.N, RES.OCEAN, RES.OCEANIC, kg(3));
    }
    // 埋没した有機物（元素 C,H,N,O,P,S の mol）→ 堆積物
    // S12.23：要求は台帳の初期化の前でも記録する（以前は未初期化だと要求 0 に見えた）。未初期化なら何も動かず全部が未充足。
    // S12.24：長さ・型・有限・非負・orgC との整合は入口で検証済み（不正ならここへ来ない）
    if (f.bury) {
      const els = [EL.C, EL.H, EL.N, EL.O, EL.P, EL.S, EL.Fe], mm = [0.012011, 0.001008, 0.0140067, 0.015999, 0.030974, 0.03206, 0.055845];
      const ready = this.minerals.initialized;
      // Phase 2-11：埋没は海（炭素は大気＋海の CO₂）から堆積物への移動（以前は堆積物に足すだけで、元素がつくられていた）
      for (let k = 0; k < 7; k++) {
        const v = f.bury[k];
        if (!(v > 0)) continue;
        lb.req[k] = v;
        if (!ready) { lb.short[k] = v; continue; }
        const kg = v * mm[k];
        let movedKg = kg;
        if (els[k] === EL.C) {
          const got = this.minerals.moveElement(EL.C, RES.OCEAN, RES.SEDIMENT, kg);
          const air = got < kg ? this.minerals.moveElement(EL.C, RES.ATMOSPHERE, RES.SEDIMENT, kg - got) : 0;
          movedKg = got + air; lc.fromOcean = got / mm[0]; lc.fromAtm = air / mm[0];
        }
        // S11.3：リンと鉄は、生物が取り込んだときに元素の台帳から出ている（addOcean・海洋地殻から：総量の基準も動かした）。埋没は「生命 → 堆積物」で、
        // 台帳の海からは引かない（以前は海の溶けたリンを2回引いていた：取り込みと埋没。12〜19億年の海のリンの枯渇と絶滅の引き金）。
        // 窒素・硫黄・炭素・水素・酸素は、台帳の海に生物の分も含めて数えている（窒素は S11.2 で確認）ので、海 → 堆積物
        else if (els[k] === EL.P || els[k] === EL.Fe) movedKg = this.minerals.addSediment(els[k], kg);
        else movedKg = this.minerals.moveElement(els[k], RES.OCEAN, RES.SEDIMENT, kg);
        lb.moved[k] = movedKg === kg ? v : movedKg / mm[k]; lb.short[k] = Math.max(0, v - lb.moved[k]); // 全部動いたときは kg ↔ mol の丸めを入れない
      }
      // S12.23：bury[0] は有機炭素（f.orgC）＋菱鉄鉱（FeCO₃）の炭素。台帳は C を 1 つの元素として動かすので、未充足がどちらの分かは決まらない。
      // 比で按分せず（チャッピー S12.22 項目3）、有機炭素・菱鉄鉱それぞれの未充足の取りうる範囲（下限・上限）だけを記録する（診断用）
      lc.orgReq = Math.max(0, Math.min(lb.req[0], f.orgC ?? 0)); lc.sidReq = Math.max(0, lb.req[0] - lc.orgReq);
      const sC = lb.short[0];
      lc.orgShortMin = Math.max(0, sC - lc.sidReq); lc.orgShortMax = Math.min(lc.orgReq, sC);
      lc.sidShortMin = Math.max(0, sC - lc.orgReq); lc.sidShortMax = Math.min(lc.sidReq, sC);
      applied.buryReqC = lb.req[0]; applied.buryC = lb.moved[0]; applied.buryShortC = lb.short[0];
    }
    // 熱水が海洋地殻から溶かし出した二価鉄（FeO として Fe・O）
    if (f.crust && this.minerals.initialized) { this.minerals.addReservoir(EL.Fe, RES.OCEANIC, -f.crust[0] * 0.055845); this.minerals.addReservoir(EL.O, RES.OCEANIC, -f.crust[1] * 0.015999); }
    // O₂：生命の光合成・呼吸・鉄や硫化水素の酸化で海と大気のあいだを出入りした O₂ を大気へ
    // O₂ も H₂・CH₄ と同じく、刻みの終わりにまとめて足さず、光化学の放出の速さとして渡す（まとめて足すと、反応で消えるはずの
    // 1刻みぶんの O₂ が大気に残ってしまう）。前の値と半分ずつ混ぜる
    const o2src = dtYears > 0 ? (f.o2 ?? 0) / dtYears : 0;
    this.chemistry.bioO2Source = 0.5 * this.chemistry.bioO2Source + 0.5 * o2src;
    applied.o2 = f.o2 ?? 0;
    // 埋没した有機炭素は、酸化的風化で O₂ を使う元として大気化学が数える
    // （S12.23 の記録：台帳の C の未充足に関係なく要求の f.orgC がそのまま足される。lb.carbon.orgToChem と orgShortMin/Max で差を見る。式は変えていない。
    //  S12.24：orgC は入口で 0 ≤ orgC ≤ bury[0] を検証済み。未充足のときの扱いは科学式の問題として未解決（S12.23 項目4、docs/DEVELOPMENT_STATUS.md））
    if (f.orgC) { this.chemistry.addSedimentOrganic(f.orgC); lc.orgToChem = f.orgC; }
    // 埋没した黄鉄鉱は、酸化的風化で O₂ を使う元として大気化学が数える（Phase 2-7）
    if (f.pyr) this.chemistry.addSedimentPyrite(f.pyr);
    // Phase 2-11：変わった CO₂・CH₄ で温室効果の光学的厚さを決め直す（以前は次の刻みまで古い値のままで、保存→復元すると値が変わり、続きが同じにならなかった）
    this.chemistry.updateTau(); this.thermal.setOpticalDepth(this.chemistry.tau);
    return applied;
  }

  /**
   * S12.25（チャッピー S12.24 項目2）・S12.26（S12.25 項目2）：入力は有限でも、状態との和が overflow する交換を、状態を変える前に見つける（理由の一覧、空なら正常）。
   * S12.25 は各フラックスを元の在庫に 1 つずつ足して調べていたので、同じ貯蔵庫へ入る複数のフラックス（例：堆積物の N へ bury[2] と nchem[1]、
   * 台帳の海の N へ n2 の固定と nchem[0]、総量の基準の P へ p と bury[4]）の累積の overflow を見逃した。
   * S12.26 から：applyLifeExchangeInner が状態へ足す順のとおりに、各貯蔵庫の「影の値」へ要求量（実際に動く量の上限）を順に足していき、
   * どこかで有限でなくなったら拒否する。上限であることの根拠：
   *  - 実際に動く量は要求量以下（moveElement は min(kg, 元の在庫)、addSediment は kg、addOcean の正の分は kg、リンの吸着は 0.5×(海のリン＋p) 以下、
   *    addN2 に渡す N₂ は台帳で動いた量か n2 そのもの）
   *  - 減る向きの変化（元として引かれる・crust・負の p/co2）は影の値に入れない（a − d ≤ a）
   *  - IEEE 754 の丸めは単調（x ≤ X なら fl(a + x) ≤ fl(a + X)、a ≤ b なら fl(a + x) ≤ fl(b + x)）なので、同じ順に足した影の値は実際の値以上
   * したがって影の値がすべて有限なら、適用の途中と後の値もすべて有限。逆は保証しない（要求量が元の在庫より大きく、実際は動かない分まで数えるので、
   * MAX_VALUE 付近の極端な要求は、実際には有限で済む場合も拒否する。現実の値からは遠い境界の検出のための保守的な検査）
   */
  private lifeExchangeOverflow(f: LifeExchangeInput): string[] {
    const r: string[] = [], w = this.world, m = this.minerals, M = w.elements, COLS = RES_COUNT + 1, ok = (v: number) => Number.isFinite(v);
    const pos = (v: number | undefined) => (v !== undefined && v > 0 ? v : 0);
    // 大気化学の在庫（それぞれ入るフラックスは 1 つ）
    if (f.co2) { const kg = f.co2 * 0.0440095 * this.chemistry.atmosphereShare(); if (!ok(kg) || !ok(w.carbon[0] + kg)) r.push(`大気の炭素 + co2 が有限でない（${f.co2}）`); }
    if (pos(f.orgC) && !ok(w.chemState[0] + f.orgC!)) r.push(`堆積物の有機炭素 + orgC が有限でない（${f.orgC}）`);
    if (pos(f.pyr) && !ok(w.chemState[3] + f.pyr!)) r.push(`堆積物の黄鉄鉱 + pyr が有限でない（${f.pyr}）`);
    // 大気の N₂（乾燥大気の質量・前の質量）：n2 の正の分 → nchem[2]（N₂ に換算）の順に足す
    {
      const chem = this.chemistry as unknown as { lastDryMass: number };
      const inc: [string, number][] = [];
      if (pos(f.n2)) inc.push(['n2', f.n2! * 0.0280134]);
      if (f.nchem && m.initialized && pos(f.nchem[2])) inc.push(['nchem[2]', f.nchem[2] * 0.0140067]);
      let dry = w.params.dryAtmosphereMass, last = chem.lastDryMass;
      for (const [name, kg] of inc) { dry += kg; last += kg; if (!ok(dry) || !ok(last)) { r.push(`乾燥大気の質量 + ${name}（累積）が有限でない（${kg} kg）`); break; } }
    }
    if (!m.initialized) return r;
    // 元素の台帳：影の値（添字 → 値）。初めて触るときに今の値から始める
    const shadow = new Map<number, number>(), failed = new Set<number>();
    const add = (e: number, res: number, kg: number, name: string) => {
      if (!(kg > 0)) return;
      const i = e * COLS + res, v = (shadow.get(i) ?? M[i]) + kg;
      shadow.set(i, v);
      if (!ok(v) && !failed.has(i)) { failed.add(i); r.push(`台帳の元素 ${e}・貯蔵庫 ${res === RES_COUNT ? '総量の基準' : res} + ${name}（累積）が有限でない（${kg} kg）`); }
    };
    const mmP = 0.030974;
    // 適用の順：p → リンの吸着 → n2 → nchem[0..3] → bury[0..6] →（crust は減るだけ）
    if (pos(f.p)) { add(EL.P, RES.OCEAN, f.p * mmP, 'p'); add(EL.P, RES_COUNT, f.p * mmP, 'p'); }
    if (pos(f.feox)) add(EL.P, RES.SEDIMENT, 0.5 * (shadow.get(EL.P * COLS + RES.OCEAN) ?? M[EL.P * COLS + RES.OCEAN]), 'リンの吸着（feox）');
    if (f.n2) add(EL.N, f.n2 < 0 ? RES.OCEAN : RES.ATMOSPHERE, Math.abs(f.n2) * 0.0280134, 'n2');
    if (f.nchem) {
      const dest = [RES.OCEAN, RES.SEDIMENT, RES.ATMOSPHERE, RES.OCEANIC];
      for (let i = 0; i < 4; i++) add(EL.N, dest[i], pos(f.nchem[i]) * 0.0140067, `nchem[${i}]`);
    }
    if (f.bury) {
      const els = [EL.C, EL.H, EL.N, EL.O, EL.P, EL.S, EL.Fe], mm = [0.012011, 0.001008, 0.0140067, 0.015999, 0.030974, 0.03206, 0.055845];
      for (let k = 0; k < 7; k++) {
        const kg = pos(f.bury[k]) * mm[k];
        add(els[k], RES.SEDIMENT, kg, `bury[${k}]`);
        if (els[k] === EL.P || els[k] === EL.Fe) add(els[k], RES_COUNT, kg, `bury[${k}]`); // addSediment は総量の基準も動かす
      }
    }
    if (f.crust) {
      // 減る向き（addReservoir は 0 で止める）。crust は入口で有限・0 以上を検証済みだが、積の有限を確かめる
      if (!ok(M[EL.Fe * COLS + RES.OCEANIC] - f.crust[0] * 0.055845)) r.push(`海洋地殻の Fe − crust[0] が有限でない（${f.crust[0]}）`);
      if (!ok(M[EL.O * COLS + RES.OCEANIC] - f.crust[1] * 0.015999)) r.push(`海洋地殻の O − crust[1] が有限でない（${f.crust[1]}）`);
    }
    return r;
  }

  /**
   * 直前の生物の交換の埋没（S12.22、診断用。保存しない・物理には使わない）：元素 C,H,N,O,P,S,Fe の順の mol。
   * req＝生命が求めた量、moved＝台帳で実際に堆積物へ動いた量、short＝台帳の海（炭素は大気も）に足りず動かせなかった量（req − moved）
   */
  readonly lastBury = {
    req: new Float64Array(7), moved: new Float64Array(7), short: new Float64Array(7),
    /** 物理的に不正な要求の件数（S12.23）。S12.24 から不正な交換は入口で全体を拒否する：反映した交換では 0、拒否したときは理由の数（他の値は前の交換のまま） */
    invalid: 0,
    /** S12.25：交換の番号（applyLifeExchange を呼ぶたびに 1 増える。拒否も数える） */
    seq: 0,
    /** S12.25：req・moved・short・carbon・ledgerReady が表す交換の番号（反映した最後の交換。0 は未反映）。seq と違えば、最新の交換は拒否された */
    appliedSeq: 0,
    /** S12.25：最新の交換の結果（none＝まだ無い、applied＝反映、rejected＝拒否して状態を変えていない）。S12.26：applying＝適用中、failed＝検証を通った後の適用の途中で例外（状態は途中まで変わっている。appliedSeq は前のまま） */
    status: 'none' as 'none' | 'applying' | 'applied' | 'rejected' | 'failed',
    /** 直前に拒否した交換の理由（S12.24。拒否したときだけ。反映した交換では null） */
    rejected: null as readonly string[] | null,
    /** 元素の台帳が初期化済みだったか（false なら要求は全部が未充足） */
    ledgerReady: false,
    /**
     * 炭素の内訳（mol C、S12.23）：orgReq＝有機炭素の要求（f.orgC）、sidReq＝菱鉄鉱の炭素の要求（bury[0] − orgC）、
     * fromOcean・fromAtm＝台帳の海・大気から動いた量（大気から動いても大気化学の w.carbon[0] は減らない：既知の不一致）、
     * orgShortMin/Max・sidShortMin/Max＝それぞれの未充足の取りうる範囲（按分しない）、orgToChem＝大気化学の埋没有機炭素に足した量
     */
    carbon: { orgReq: 0, sidReq: 0, fromOcean: 0, fromAtm: 0, orgShortMin: 0, orgShortMax: 0, sidShortMin: 0, sidShortMax: 0, orgToChem: 0 },
  };

  /**
   * 鉄の酸化物とともに沈んだリン [mol P/年]（表示用。物理には使わない）。
   * 注意（S12.28 で意味を明記）：「直前の交換の値」ではなく「最後に値を決めた交換の値」。feox があって吸着が 0 の交換（take = 0）では
   * 前の値のまま残る（以前からの動作。数値は変えていない）。どの交換の値かは pScavengedSeq（lastBury.seq の番号）で見る
   */
  pScavenged = 0;
  /** S12.28：pScavenged を決めた交換の番号（0 は未決定）。lastBury.appliedSeq と違えば、pScavenged は前の交換の値 */
  pScavengedSeq = 0;

  /**
   * S12.28（チャッピー S12.27 項目1）：交換の診断の値が「どの交換のものか」を明示した読み出し（表示・報告用。状態を変えない）。
   * valuesFrom：latest＝最新の交換（seq）が成功し、値はその交換のもの／previous-success＝最新の交換は拒否・失敗・適用中で、
   * 値は前に成功した交換（appliedSeq）のもの／none＝成功した交換がまだ無い（値は初期値）。
   * pScavengedFrom：this-exchange＝値を出す交換（appliedSeq）で決めた値／earlier-exchange＝それより前の交換の値が残っている（feox があり吸着が 0 のとき）／none
   */
  exchangeDiagnostics() {
    const lb = this.lastBury;
    const valuesFrom: 'latest' | 'previous-success' | 'none' = lb.appliedSeq === 0 ? 'none' : lb.status === 'applied' && lb.appliedSeq === lb.seq ? 'latest' : 'previous-success';
    const pScavengedFrom: 'this-exchange' | 'earlier-exchange' | 'none' = this.pScavengedSeq === 0 ? 'none' : this.pScavengedSeq === lb.appliedSeq ? 'this-exchange' : 'earlier-exchange';
    const label = valuesFrom === 'latest' ? `最新の交換（#${lb.seq}）の値`
      : valuesFrom === 'none' ? 'まだ成功した交換がありません（値は初期値）'
      : `最新の交換（#${lb.seq}）は${lb.status === 'failed' ? '適用の途中で失敗' : lb.status === 'rejected' ? '拒否' : lb.status === 'applying' ? '適用中' : '未確定'}。表示は前回成功した交換（#${lb.appliedSeq}）の値`;
    const pLabel = pScavengedFrom === 'earlier-exchange' ? `リンの共沈は交換 #${this.pScavengedSeq} の値（その後の交換では吸着が 0 で、値を決め直していない）` : pScavengedFrom === 'none' ? 'リンの共沈はまだ決まっていない' : `リンの共沈は交換 #${this.pScavengedSeq} の値`;
    return { status: lb.status, seq: lb.seq, appliedSeq: lb.appliedSeq, valuesFrom, label, pScavenged: this.pScavenged, pScavengedSeq: this.pScavengedSeq, pScavengedFrom, pLabel, rejected: lb.rejected };
  }

  annualInsolation() {
    const f = luminosityFactor(this.world.params, (this.t ?? this.world.simTime * YEAR) / YEAR);
    const base = this.annualBase();
    if (!this.annualScaled || this.annualFactor !== f) {
      this.annualScaled = this.annualScaled ?? new Float32Array(base.length);
      for (let c = 0; c < base.length; c++) this.annualScaled[c] = base[c] * f;
      this.annualFactor = f;
    }
    return this.annualScaled;
  }
  private annualScaled: Float32Array | null = null;
  private annualFactor = NaN;
  private annualBase() {
    if (this.annual) return this.annual;
    const w = this.world, n = w.grid.cellCount, acc = new Float64Array(n), tmp = new Float32Array(n), N = 36;
    for (let i = 0; i < N; i++) {
      dailyMeanInsolation(w.grid, celestialAt(w.params, w.derived, (i + 0.5) / N * w.derived.orbitalPeriod), tmp);
      for (let c = 0; c < n; c++) acc[c] += tmp[c] / N;
    }
    return this.annual = Float32Array.from(acc);
  }

  /** 地質の時間刻みで進める：プレート → 内部熱 → 気候（年平均・長期近似） */
  /** 直前の地質の刻みで気候を解き直した回数 */
  lastClimateIters = 1;
  stepGeo(dt: number) {
    const w = this.world;
    const b = this.plates.budget;
    const b0 = { created: b.created, subducted: b.subducted, cont: b.subductedContinental, arc: b.arc, hot: b.hotspot };
    const cl0 = { ...b.crust! };
    this.plates.step(dt / YEAR);
    const subductedArea = this.plates.last.subductedArea;
    const inner = interiorAt(w.params, w.derived, this.t / YEAR);
    this.thermal.geo = inner.heatFlow / (4 * Math.PI * w.params.planetRadius ** 2);
    this.thermal.refreshCaps();
    // 地質の速さでは年平均の釣り合いに近い状態を追うだけなので反復の許容誤差を緩める（全球のエネルギーは仕上げで厳密に保存）
    this.hydrology.rebuild();
    this.stepChemistry(dt, true);
    // 海氷・雪の広がりと反射率の釣り合い（アイス・アルベド・フィードバック）、水蒸気・雪・陸の水は、気候を1回解くごとに1歩しか進まない
    // （凍ったセルの反射率は次に解くときに効く）。刻みの数でなく時間で釣り合うよう、長い刻みでは「大気 → 陸の水 → 熱収支」を
    // 先に何回か解き直してから、いつもの順で解く（Phase 2-5）。釣り合いに近づいたら（全球平均気温の変化 0.05 K 未満）やめる
    const iters = Math.min(GEO_THERMAL_ITERS, Math.max(1, Math.round(dt / (GEO_CLIMATE_DT * 100))));
    this.lastClimateIters = 1;
    if (iters > 1) {
      const n0 = w.grid.cellCount, gl0 = w.geoLatent;
      const meanT = () => { let s = 0, a = 0; for (let c = 0; c < n0; c++) { s += w.surfaceTemperature[c] * w.area[c]; a += w.area[c]; } return s / a; };
      let tPrev = meanT();
      for (let k = 1; k < iters; k++) {
        this.atmosphere.step(GEO_CLIMATE_DT, this.thermal.cap, 0.2, 2 * 86400);
        this.updateLocalRadiation(true);
        this.hydrology.step(GEO_CLIMATE_DT, this.atmosphere);
        this.afterWater();
        this.thermal.step(GEO_CLIMATE_DT, this.annualInsolation(), 1e-5, gl0[n0] === 1 ? gl0.subarray(0, n0) : undefined);
        this.lastClimateIters = k + 1;
        const tNow = meanT(); if (Math.abs(tNow - tPrev) < 0.05) break; tPrev = tNow;
      }
    }
    // 地質の速さでは水蒸気を2日ぶん進め（3時間だと雨が一度に降ったり降らなかったりと揺れるため）、降水の平均も刻みをまたいで平滑化する
    this.atmosphere.step(Math.min(dt, GEO_CLIMATE_DT), this.thermal.cap, 0.2, 2 * 86400);
    this.updateLocalRadiation(true);
    // 陸の水も1ステップ100年ぶんだけ進める（長期近似）
    this.hydrology.step(Math.min(dt, GEO_CLIMATE_DT), this.atmosphere);
    // 残りの年数ぶん氷床を進める（Phase 1-10：刻みの長さで氷の量が変わらないように）
    this.hydrology.advanceIce(dt - Math.min(dt, GEO_CLIMATE_DT));
    this.afterWater();
    // 侵食・堆積：地殻の厚さを変えて作り直す（地形が変わるので流れの向き・海のセル・熱容量も更新）
    const eroded = this.erosion.step(dt, this.hydrology, this.plates, this.thermal.geo);
    if (eroded > 0) { this.hydrology.rebuild(); this.thermal.refreshCaps(); }
    this.chemistry.updateErodedFe2();
    // 元素・鉱物：プレート・侵食・炭素の出入りから元素を移し、鉱床をつくる・動かす
    const years = dt / YEAR, [exch, atm] = this.co2Pools();
    const nOcean0 = this.minerals.initialized ? this.minerals.mass(EL.N, RES.OCEAN) : 0;
    this.minerals.step(dt, {
      created: b.created - b0.created, subducted: b.subducted - b0.subducted, subductedCont: b.subductedContinental - b0.cont, arc: b.arc - b0.arc, hotspot: b.hotspot - b0.hot,
      eroded, subductedArea, outgassedCO2: this.chemistry.outgassing * years, weatheredCO2: this.chemistry.weathering * years,
      co2Exchangeable: exch, co2Atmosphere: atm, weatherFactor: this.chemistry.weathering / W0, deposit: this.erosion.lastDeposit,
      sed: { subducted: b.crust!.sedSubductedV - cl0.sedSubductedV, accreted: b.crust!.sedAccretedV - cl0.sedAccretedV, lithified: b.crust!.sedLithifiedV - cl0.sedLithifiedV, total: this.plates.sedimentVolume(), stacked: b.crust!.collisionStackV - cl0.collisionStackV, contVolume: this.plates.continentalVolume() },
      bioBurial: this.bioBurial
    });
    // Phase 2-11（S11.2）：風化・熱水で岩石から海に入った窒素（mol/年）。生命エンジンの NH₃ のたまりへ渡す（元素の台帳ではもう海にある）
    this.nGeoOcean = this.minerals.initialized && years > 0 ? Math.max(0, this.minerals.mass(EL.N, RES.OCEAN) - nOcean0) / 0.0140067 / years : 0;
    // Phase 2-11：沈み込み・変成・マントルから大気へ出た窒素と炭素を大気化学エンジンへ（元素の貯蔵領域ではもう大気へ移してある）
    // 宇宙への散逸（Phase 2-11：別に記録）：大気から逃げた水素を元素の貯蔵領域の「宇宙」へ（大気に水素が足りなければ、もとは水なので海から）
    if (this.minerals.initialized) { const kg = this.chemistry.photo.h2Escape * years * 2 * 0.001008; const got = this.minerals.moveElement(EL.H, RES.ATMOSPHERE, RES.SPACE, kg); if (got < kg) this.minerals.moveElement(EL.H, RES.OCEAN, RES.SPACE, kg - got); }
    { const r = this.minerals.released; if (r.n2Mol > 0) this.chemistry.addN2(r.n2Mol); if (r.co2Kg > 0) w.carbon[0] += r.co2Kg * this.chemistry.atmosphereShare(); }
    // 災害：プレートが動いたので境界の地震モーメント率を作り直し、天体の衝突だけを起こす
    this.disasters.refresh();
    this.stepDisasters(dt, true);
    // 海流：海岸線が動くので毎回解き直し、熱の輸送は加熱率として熱収支に渡す（塩分は最大30日ぶん進める）
    this.ocean.updateMask();
    this.ocean.solve(40);
    const oh = this.ocean.computeHeatTendency(this.thermal.cap), mh = this.moc();
    for (let c = 0; c < this.heat.length; c++) this.heat[c] += oh[c] + mh[c];
    this.ocean.step(Math.min(dt, GEO_CLIMATE_DT), this.atmosphere, this.thermal.cap, false);
    // 100年の刻みでは温度がほぼ釣り合いまで一度に動くため、蒸発の温度依存が刻みごとに振動しないよう
    // 潜熱の加熱を刻みをまたいでゆっくり追わせる（不足緩和 0.15。熱収支のエネルギーは厳密に保存される）
    const lat = this.heat, gl = w.geoLatent, n = lat.length;
    if (gl[n] !== 1) { gl.set(lat); gl[n] = 1; }
    else for (let c = 0; c < n; c++) gl[c] += 0.15 * (lat[c] - gl[c]);
    this.thermal.step(Math.min(dt, GEO_CLIMATE_DT), this.annualInsolation(), 1e-5, gl.subarray(0, n));
    // 残りの年数ぶん海氷を進める（Phase 2-5：以前は 100 年ぶんだけで、長い刻みほど海氷の広がりが遅れ、全球凍結の時期が刻みの数で決まっていた。
    // 熱収支を刻み全体で解くと、エネルギーの保存の補正が刻みの長さに比例して大きくなり気温が跳ねるため、氷床と同じく海氷だけを外挿する）
    this.thermal.advanceSeaIce(dt - Math.min(dt, GEO_CLIMATE_DT));
    this.watchClimate(dt, true);
    this.t += dt;
    w.simTime = this.t / YEAR;
    this.celestial = celestialAt(w.params, w.derived, this.t);
    this.insolation.set(this.annualInsolation());
    this.terrainChanged = true;
  }

  /** 指定した秒数を、刻み dt で進める（途中で maxMs を超えたら止める）。進めた秒数を返す */
  advance(seconds: number, dt: number, maxMs = Infinity, geo = false) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let done = 0;
    while (done + dt <= seconds + 1e-9) {
      if (geo) this.stepGeo(dt); else this.step(dt);
      done += dt;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - t0 > maxMs) break;
    }
    return done;
  }
}
