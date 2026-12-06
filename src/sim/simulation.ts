import { YEAR } from './constants';
import { celestialAt, type CelestialState } from './celestial';
import { dailyMeanInsolation, instantInsolation } from './insolation';
import { interiorAt } from './interior';
import { Atmosphere } from './atmosphere';
import { Hydrology } from './hydrology';
import { Ocean } from './ocean';
import { Chemistry, W0 } from './chemistry';
import { Minerals } from './minerals';
import { Erosion } from './erosion';
import { Disasters } from './disasters';
import { Plates } from './tectonics';
import { ThermalModel } from './thermal';
import type { WorldState } from './world';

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
    this.atmosphere.setRadiativeEquilibrium(this.annualInsolation(), this.thermal.k);
    this.atmosphere.diagnose();
    this.hydrology = new Hydrology(world);
    this.ocean = new Ocean(world);
    this.chemistry = new Chemistry(world);
    this.erosion = new Erosion(world);
    this.disasters = new Disasters(world, this.plates);
    this.minerals = new Minerals(world, this.plates);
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
    const w = this.world;
    const mid = celestialAt(w.params, w.derived, this.t + dt / 2);
    const solarDay = Math.abs(w.derived.solarDay);
    const daily = !(dt < solarDay / 4);
    if (daily) dailyMeanInsolation(w.grid, mid, this.insolation);
    else instantInsolation(w.grid, mid, this.insolation);
    this.updateInteriorHeat();
    this.stepChemistry(dt);
    this.atmosphere.step(dt, this.thermal.cap);
    this.hydrology.step(dt, this.atmosphere);
    this.afterWater();
    this.stepDisasters(dt, false);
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

  /** 気候の大きな変化（寒冷化・温暖化・氷河期・海面）を見張る */
  private watchClimate(dt: number, geo: boolean) {
    const w = this.world;
    let ice = 0;
    for (let c = 0; c < w.grid.cellCount; c++) ice += w.glacier[c] * w.area[c];
    const f = w.carbon[1] > 1 ? 5.35 * Math.log(Math.max(1e-3, w.carbon[0]) / w.carbon[1]) : 0;
    this.disasters.climate(dt, geo, f, ice, w.waterOffset[0] / 1025 / Math.max(1, w.stats.oceanArea));
  }

  /** 潜熱（大気の蒸発・凝結＋雪の凝固・融解）を合わせる。海面が変わったら熱容量を更新する */
  private afterWater() {
    const a = this.atmosphere.latent, h = this.hydrology.latent;
    for (let c = 0; c < this.heat.length; c++) this.heat[c] = a[c] + h[c];
    if (this.hydrology.seaChanged) { this.thermal.refreshCaps(); this.ocean.updateMask(); this.ocean.solve(); this.terrainChanged = true; }
  }

  /** 年平均の日射量（軌道上の36点の日平均を平均。初期条件が変わらない限り一度だけ計算） */
  annualInsolation() {
    if (this.annual) return this.annual;
    const w = this.world, n = w.grid.cellCount, acc = new Float64Array(n), tmp = new Float32Array(n), N = 36;
    for (let i = 0; i < N; i++) {
      dailyMeanInsolation(w.grid, celestialAt(w.params, w.derived, (i + 0.5) / N * w.derived.orbitalPeriod), tmp);
      for (let c = 0; c < n; c++) acc[c] += tmp[c] / N;
    }
    return this.annual = Float32Array.from(acc);
  }

  /** 地質の時間刻みで進める：プレート → 内部熱 → 気候（年平均・長期近似） */
  stepGeo(dt: number) {
    const w = this.world;
    const b = this.plates.budget;
    const b0 = { created: b.created, subducted: b.subducted, cont: b.subductedContinental, arc: b.arc, hot: b.hotspot };
    this.plates.step(dt / YEAR);
    const subductedArea = this.plates.last.subductedArea;
    const inner = interiorAt(w.params, w.derived, this.t / YEAR);
    this.thermal.geo = inner.heatFlow / (4 * Math.PI * w.params.planetRadius ** 2);
    this.thermal.refreshCaps();
    // 地質の速さでは年平均の釣り合いに近い状態を追うだけなので反復の許容誤差を緩める（全球のエネルギーは仕上げで厳密に保存）
    this.hydrology.rebuild();
    this.stepChemistry(dt, true);
    // 地質の速さでは水蒸気を2日ぶん進め（3時間だと雨が一度に降ったり降らなかったりと揺れるため）、降水の平均も刻みをまたいで平滑化する
    this.atmosphere.step(Math.min(dt, GEO_CLIMATE_DT), this.thermal.cap, 0.2, 2 * 86400);
    // 陸の水も1ステップ100年ぶんだけ進める（長期近似）
    this.hydrology.step(Math.min(dt, GEO_CLIMATE_DT), this.atmosphere);
    this.afterWater();
    // 侵食・堆積：地殻の厚さを変えて作り直す（地形が変わるので流れの向き・海のセル・熱容量も更新）
    const eroded = this.erosion.step(dt, this.hydrology, this.plates);
    if (eroded > 0) { this.hydrology.rebuild(); this.thermal.refreshCaps(); }
    // 元素・鉱物：プレート・侵食・炭素の出入りから元素を移し、鉱床をつくる・動かす
    const years = dt / YEAR, [exch, atm] = this.co2Pools();
    this.minerals.step(dt, {
      created: b.created - b0.created, subducted: b.subducted - b0.subducted, subductedCont: b.subductedContinental - b0.cont, arc: b.arc - b0.arc, hotspot: b.hotspot - b0.hot,
      eroded, subductedArea, outgassedCO2: this.chemistry.outgassing * years, weatheredCO2: this.chemistry.weathering * years,
      co2Exchangeable: exch, co2Atmosphere: atm, weatherFactor: this.chemistry.weathering / W0, deposit: this.erosion.lastDeposit
    });
    // 災害：プレートが動いたので境界の地震モーメント率を作り直し、天体の衝突だけを起こす
    this.disasters.refresh();
    this.stepDisasters(dt, true);
    // 海流：海岸線が動くので毎回解き直し、熱の輸送は加熱率として熱収支に渡す（塩分は最大30日ぶん進める）
    this.ocean.updateMask();
    this.ocean.solve(40);
    const oh = this.ocean.computeHeatTendency(this.thermal.cap);
    for (let c = 0; c < this.heat.length; c++) this.heat[c] += oh[c];
    this.ocean.step(Math.min(dt, GEO_CLIMATE_DT), this.atmosphere, this.thermal.cap, false);
    // 100年の刻みでは温度がほぼ釣り合いまで一度に動くため、蒸発の温度依存が刻みごとに振動しないよう
    // 潜熱の加熱を刻みをまたいでゆっくり追わせる（不足緩和 0.15。熱収支のエネルギーは厳密に保存される）
    const lat = this.heat, gl = w.geoLatent, n = lat.length;
    if (gl[n] !== 1) { gl.set(lat); gl[n] = 1; }
    else for (let c = 0; c < n; c++) gl[c] += 0.15 * (lat[c] - gl[c]);
    this.thermal.step(Math.min(dt, GEO_CLIMATE_DT), this.annualInsolation(), 1e-5, gl.subarray(0, n));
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
