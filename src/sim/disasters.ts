import { impactFluxFactor } from './bombardment';
import { YEAR } from './constants';
import { Rng } from './rng';
import { interiorAt } from './interior';
import { MU, RECURRENCE, ROCK, type Plates } from './tectonics';
import type { HistoryEvent } from './history';
import type { WorldState } from './world';
import { L_V, SOIL_MAX, moistCycleActive, saturatedColumn } from './atmosphere';

/**
 * 災害エンジン（Phase 1-9）。地震・津波・火山の噴火・洪水・干ばつ・天体の衝突を、法則と統計から起こす。
 *
 * - 地震（1年/秒以下の速さ）：プレート境界の地震モーメント率 Ṁ₀ = μ·L·W·v_rel（§11 と同じ）の合計と釣り合う
 *     グーテンベルク・リヒター則（b = 1、β = 2/3、最大モーメントで打ち切り）で、M6.5 以上の地震の数を決める
 *     N(≥M₀) = Ṁ₀(1−β)/(β·M₀max^(1−β)·M₀^β)（Kagan 2002）。M₀max = 最大のセルの率 × 200 年 × 20（数セルにわたる破壊）
 *     場所はモーメント率に比例して選ぶ。乱数は惑星の種と刻みの番号から決まる（同じ世界線なら同じ地震）
 * - 津波：海の下（または海岸）の M7.5 以上の沈み込み帯の地震と、海への天体衝突で起こす
 *     到達時間：浅水波の速さ √(g·水深) で海のセルをたどる最短時間（ダイクストラ法）
 *     海岸の波の高さ：Abe (1981) の津波マグニチュード Mt = log₁₀H + log₁₀Δ + 5.80（H [m]、Δ [km]、Mt ≈ Mw）
 * - 火山の噴火：VEI 3 以上の噴火の頻度 N(≥VEI) = 10^(1.6 − 0.75·VEI) /年 × 地殻の動きやすさ（地球の記録の概数）
 *     場所は火山の活動度・火山弧の岩石・沈み込み帯の境界・ホットスポットに比例。成層圏のエアロゾルの光学的厚さ τ_a += 0.15·3^(VEI−6)（ピナツボ VEI 6 で約0.15）
 *     τ_a は時定数1年で減り、放射強制力 −25·τ_a W/m²（Hansen et al. 2005）で全体を冷やす
 * - 洪水：川の流量が平年（1年の移動平均）の5倍を超えたら（最大で60日に1回、平年 1000 m³/s 以上の川、1日以下の刻みのとき）
 * - 干ばつ（1日以下の刻みのとき）：ふだん雨の多い土地（年 300 mm 以上）で、90日の平均の降水が年平均の 25% を下回る地域が 100万 km² を超えたら
 * - 天体の衝突：直径 d 以上の天体が落ちる頻度 N(>d) = 10⁻⁶·(d/1 km)⁻² /年（地球の推定の概数）、速さ 20 km/s・45°
 *     クレーターの直径は Collins, Melosh & Marcus (2005) の式。陸では地殻を掘って周りに放出物を積む（体積を保存）
 *     海に落ちると津波（地震のエネルギー効率 10⁻⁴ で同じ規模の地震とみなす）。塵・硫酸のエアロゾル τ_a += 100·(d/10 km)³
 * - 熱帯低気圧（1年/秒以下）：最大の強さ（ポテンシャル強度）V² = (C_k/C_d)·(T_s − T_o)/T_o·(L_v·q*(T_s)·(1 − RH) + c_p·1 K)
 *     （Bister & Emanuel 1998 の簡略形。C_k/C_d = 0.9、上空の流出の温度 T_o = 200 K、海と空気の温度差 1 K：仮定）
 *     発生の起きやすさ GPI = |10⁵ f|^1.5·(RH/0.5)³·(V/70)³·(1 + 0.1·10)⁻²（Emanuel & Nolan 2004。上空の風のずれは計算しないので 10 m/s とした）
 *     海面水温 26℃ 以上・緯度 5° 以上の海で、1年の発生数 = K_TC·Σ GPI·面積。K_TC は現在の地球の設定で年 約85個になる値（GPI の式そのものが
 *     観測の発生数に合わせて作られた経験式のため。気温・湿度などの状態は補正しない）。一生で最も強いときの風速は V × (0〜1 の一様乱数)（Emanuel 2000）、17 m/s 未満は数えない
 *     進路は西へ進んでから極へ向きを変える（約12セル）。上陸した所では、気柱の水蒸気から最大 150 mm を雨として土に降らせ、潜熱を大気に加える
 * - 暴風雨（温帯低気圧、1年/秒以下）：南北の温度差から発達の速さ（イーディーの成長率）σ = 0.31·g·|∂T/∂y|/(N·T)、N = 0.012 /s
 *     中緯度（30〜70°）で、1年の数 = K_ET·Σ σ·面積（現在の地球で強いもの 年 約80個になる値：仮定）。上陸した所に最大 60 mm の雨
 * 地質の速さでは、天体の衝突だけを起こす（地震はプレートのエンジン、噴火・洪水・干ばつ・嵐は年より短い現象のため）。
 */
export const BETA_GR = 2 / 3;
export const MW_MIN_EVENT = 6.5;
export const AOD_DECAY = YEAR;
export const AOD_FORCING = -25;    // W/m² per τ_a
export const G0 = 9.81;
/** 熱帯低気圧の発生数の係数 [1/年 per (GPI·m²)]・温帯の暴風雨の係数 [1/年 per (1/s·m²)]（説明は上） */
export const K_TC = 5.4e-10;
export const K_ET = 9.4e-8;

const m0OfMw = (mw: number) => Math.pow(10, 1.5 * mw + 9.1);
const mwOfM0 = (m0: number) => (2 / 3) * (Math.log10(m0) - 9.1);

export class Disasters {
  readonly n: number;
  /** プレート境界の地震モーメント率 [N·m/年]（セルごと）と、沈み込み帯かどうか */
  readonly momentRate: Float64Array;
  private subduction: Uint8Array;
  private cumRate = new Float64Array(0);
  private cumVolc = new Float64Array(0);
  private volcCells: number[] = [];
  events: HistoryEvent[] = [];
  /** 嵐の雨の潜熱 [W/m²]（セルごと、このステップ） */
  readonly extraHeat: Float64Array;
  stormStats = { tc: 0, tcMajor: 0, tcLandfall: 0, maxTC: 0, et: 0, rateTC: 0, rateET: 0, maxPI: 0 };
  /** 直近の統計（表示用） */
  last = { quakes: 0, maxMw: 0, eruptions: 0, maxVEI: 0, forcing: 0, momentRate: 0, rateM65: 0, impactFlux: 1 };

  constructor(readonly w: WorldState, private plates: Plates) {
    this.n = w.grid.cellCount;
    this.momentRate = new Float64Array(this.n);
    this.subduction = new Uint8Array(this.n);
    this.extraHeat = new Float64Array(this.n);
    this.refresh();
  }

  /** 地形・プレートが変わったら呼ぶ：境界の地震モーメント率と火山の候補を作り直す */
  refresh() {
    const w = this.w, g = w.grid, n = this.n, pl = this.plates;
    const factor = interiorAt(w.params, w.derived, w.simTime).tectonicSpeed;
    this.momentRate.fill(0); this.subduction.fill(0);
    if (!w.derived.molten) for (let c = 0; c < n; c++) {
      const p = w.plateId[c];
      if (p < 0) continue;
      const d = g.center.subarray(c * 3, c * 3 + 3);
      let best = 0, sub = 0;
      for (let q = 0; q < 4; q++) {
        const j = g.neighbors[c * 4 + q], pj = w.plateId[j];
        if (pj < 0 || pj === p) continue;
        const a = pl.velocity(p, d, factor), b = pl.velocity(pj, d, factor);
        const vx = a[0] - b[0], vy = a[1] - b[1], vz = a[2] - b[2];
        const vr = Math.hypot(vx, vy, vz);
        if (vr > best) {
          best = vr;
          const tx = g.center[j * 3] - d[0], ty = g.center[j * 3 + 1] - d[1], tz = g.center[j * 3 + 2] - d[2];
          const converging = vx * tx + vy * ty + vz * tz > 0;
          sub = converging && (w.continentality[c] < 0.5 || w.continentality[j] < 0.5) ? 1 : 0;
        }
      }
      if (best > 0) {
        this.momentRate[c] = MU * Math.sqrt(w.area[c]) * (sub ? 30000 : 15000) * best;
        this.subduction[c] = sub;
      }
    }
    this.cumRate = new Float64Array(n);
    let s = 0;
    for (let c = 0; c < n; c++) { s += this.momentRate[c]; this.cumRate[c] = s; }
    // 火山の候補：火山の活動度 + 火山弧の岩石 + 沈み込み帯の境界 + ホットスポット
    const hot = new Uint8Array(n);
    for (let h = 0; h < pl.hotspots.length / 3; h++) hot[g.cellAt(pl.hotspots[h * 3], pl.hotspots[h * 3 + 1], pl.hotspots[h * 3 + 2])] = 1;
    this.volcCells = []; const cv: number[] = []; let v = 0;
    for (let c = 0; c < n; c++) {
      const wgt = w.volcanism[c] + (w.rockType[c] === ROCK.ARC ? 0.2 : 0) + (this.subduction[c] ? 0.3 : 0) + (hot[c] ? 0.5 : 0);
      if (wgt > 0.05 && w.surfaceState[c] !== 1) { v += wgt; this.volcCells.push(c); cv.push(v); }
    }
    this.cumVolc = Float64Array.from(cv);
  }

  drainEvents() { return this.events.splice(0); }

  private pick(cum: Float64Array, u: number) {
    const total = cum[cum.length - 1];
    let lo = 0, hi = cum.length - 1; const x = u * total;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < x) lo = m + 1; else hi = m; }
    return lo;
  }

  private poisson(rng: Rng, lambda: number) {
    if (lambda <= 0) return 0;
    if (lambda > 30) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * gauss(rng)));
    const L = Math.exp(-lambda); let k = 0, p = 1;
    do { k++; p *= rng.next(); } while (p > L && k < 200);
    return k - 1;
  }

  private loc(c: number) {
    const d = this.w.grid.center;
    return { lat: Math.asin(d[c * 3 + 1]) * 180 / Math.PI, lon: Math.atan2(d[c * 3], d[c * 3 + 2]) * 180 / Math.PI };
  }

  /**
   * dt 秒進める（1年/秒以下の速さ）。返り値は全球一様の放射強制力 [W/m²]（エアロゾル）。
   */
  step(dt: number, geo: boolean) {
    const w = this.w, n = this.n, st = w.disasterState, field = w.disasterField;
    const years = dt / YEAR;
    st[1] += 1;
    const rng = Rng.fromSeed(w.seed, `disaster:${st[1]}`);
    // 表示の印は時間とともに薄く
    const fade = Math.exp(-dt / (geo ? 1e6 * YEAR : 30 * 86400));
    for (let c = 0; c < n; c++) field[c * 4 + 3] *= fade;
    if (!geo) {
      this.quakes(rng, years);
      this.eruptions(rng, years);
      // 洪水・干ばつ：1日より長い刻みでは、川の流量・降水が3時間の様子を引き伸ばしたもので揺れが大きいため判定しない
      if (dt <= 86400) this.floodsDroughts(dt); else { w.disasterField.forEach((_, i) => { if (i % 4 === 1 || i % 4 === 2) w.disasterField[i] = 0; }); }
      this.extraHeat.fill(0);
      if (moistCycleActive(w)) this.storms(rng, dt);
    } else this.extraHeat.fill(0);
    this.impacts(rng, years, geo);
    // エアロゾル：時定数1年で減る
    st[0] *= Math.exp(-dt / AOD_DECAY);
    const forcing = Math.max(AOD_FORCING * st[0], -200);
    this.last.forcing = forcing;
    return geo ? 0 : forcing;
  }

  private quakes(rng: Rng, years: number) {
    const total = this.cumRate.length ? this.cumRate[this.cumRate.length - 1] : 0;
    this.last.momentRate = total;
    if (total <= 0) { this.last.rateM65 = 0; return; }
    let maxRate = 0; for (let c = 0; c < this.n; c++) maxRate = Math.max(maxRate, this.momentRate[c]);
    const m0max = Math.min(m0OfMw(9.5), Math.max(m0OfMw(7), maxRate * RECURRENCE * 20));
    const m0min = m0OfMw(MW_MIN_EVENT);
    const b = BETA_GR;
    const rate = total * (1 - b) / (b * Math.pow(m0max, 1 - b) * Math.pow(m0min, b));
    this.last.rateM65 = rate;
    const k = Math.min(30, this.poisson(rng, rate * years));
    for (let i = 0; i < k; i++) {
      const u = rng.next();
      // 打ち切ったべき分布の逆関数
      const m0 = m0min * Math.pow(1 - u * (1 - Math.pow(m0min / m0max, b)), -1 / b);
      const mw = Math.round(mwOfM0(m0) * 10) / 10;
      const c = this.pick(this.cumRate, rng.next());
      this.last.quakes++; this.last.maxMw = Math.max(this.last.maxMw, mw);
      if (mw >= 7) this.events.push({ time: this.w.simTime, kind: 'earthquake', cause: this.subduction[c] ? 'プレートの沈み込み' : 'プレート境界のずれ', location: this.loc(c), magnitude: mw });
      if (mw >= 7.5 && this.subduction[c]) this.tsunami(c, mw, '地震');
    }
  }

  /** 津波：到達時間（浅水波）と海岸の高さ（Abe 1981）。返り値は最大の高さ [m] */
  tsunami(src: number, mw: number, cause: string) {
    const w = this.w, g = w.grid, n = this.n, field = w.disasterField;
    let s = src;
    if (w.waterDepth[s] <= 0) {
      s = -1;
      for (let q = 0; q < 4; q++) { const j = g.neighbors[src * 4 + q]; if (w.waterDepth[j] > 0) { s = j; break; } }
      if (s < 0) return 0;
    }
    const R = w.params.planetRadius, grav = w.derived.gravity;
    const time = new Float64Array(n).fill(Infinity);
    time[s] = 0;
    const heap = new TimeHeap(n); heap.push(s, 0);
    while (heap.size) {
      const [c, t] = heap.pop();
      if (t > time[c]) continue;
      for (let q = 0; q < 4; q++) {
        const j = g.neighbors[c * 4 + q];
        if (w.waterDepth[j] <= 0) continue;
        const cosA = g.center[c * 3] * g.center[j * 3] + g.center[c * 3 + 1] * g.center[j * 3 + 1] + g.center[c * 3 + 2] * g.center[j * 3 + 2];
        const dist = R * Math.acos(Math.max(-1, Math.min(1, cosA)));
        const v = Math.sqrt(grav * Math.max(10, 0.5 * (w.waterDepth[c] + w.waterDepth[j])));
        const nt = t + dist / v;
        if (nt < time[j]) { time[j] = nt; heap.push(j, nt); }
      }
    }
    let maxH = 0, coasts = 0, firstHours = Infinity, at = -1;
    const sx = g.center[s * 3], sy = g.center[s * 3 + 1], sz = g.center[s * 3 + 2];
    for (let c = 0; c < n; c++) {
      field[c * 4] = 0;
      if (!isFinite(time[c])) continue;
      let coastal = false;
      for (let q = 0; q < 4; q++) if (w.waterDepth[g.neighbors[c * 4 + q]] <= 0) coastal = true;
      if (!coastal) continue;
      const cosA = sx * g.center[c * 3] + sy * g.center[c * 3 + 1] + sz * g.center[c * 3 + 2];
      const dkm = Math.max(30, R * Math.acos(Math.max(-1, Math.min(1, cosA))) / 1000);
      const H = Math.pow(10, mw - 5.8) / dkm;
      field[c * 4] = H;
      if (H > 1) { coasts++; firstHours = Math.min(firstHours, time[c] / 3600); }
      if (H > maxH) { maxH = H; at = c; }
    }
    if (maxH > 0.5) this.events.push({ time: w.simTime, kind: 'tsunami', cause, location: this.loc(s), magnitude: mw, detail: { maxHeight: Math.round(maxH * 10) / 10, coastsOver1m: coasts, firstArrivalHours: isFinite(firstHours) ? Math.round(firstHours * 10) / 10 : null, maxAt: at >= 0 ? this.loc(at) : null } });
    return maxH;
  }

  private eruptions(rng: Rng, years: number) {
    if (this.volcCells.length === 0) return;
    const w = this.w;
    const factor = interiorAt(w.params, w.derived, w.simTime).tectonicSpeed;
    const rate3 = Math.pow(10, 1.6 - 0.75 * 3) * factor;
    const k = Math.min(20, this.poisson(rng, rate3 * years));
    for (let i = 0; i < k; i++) {
      // P(VEI ≥ v) = 10^(−0.75(v − 3))
      const vei = Math.min(8, 3 + Math.floor(-Math.log10(Math.max(1e-12, rng.next())) / 0.75));
      const c = this.volcCells[this.pick(this.cumVolc, rng.next())];
      w.disasterState[0] += 0.15 * Math.pow(3, vei - 6);
      w.disasterField[c * 4 + 3] = Math.max(w.disasterField[c * 4 + 3], Math.min(1, vei / 6));
      this.last.eruptions++; this.last.maxVEI = Math.max(this.last.maxVEI, vei);
      if (vei >= 4) this.events.push({ time: w.simTime, kind: 'eruption', cause: w.rockType[c] === ROCK.ARC ? '沈み込み帯の火山' : 'ホットスポット・海嶺の火山', location: this.loc(c), magnitude: vei, detail: { vei, aerosol: Math.round(w.disasterState[0] * 1000) / 1000 } });
    }
  }

  private floodsDroughts(dt: number) {
    const w = this.w, n = this.n, st = w.disasterState, field = w.disasterField;
    const a1 = 1 - Math.exp(-dt / YEAR), a90 = 1 - Math.exp(-dt / (90 * 86400));
    let bestR = 0, bestC = -1, dArea = 0, worst = -1, worstS = 0;
    for (let c = 0; c < n; c++) {
      field[c * 4 + 1] = 0; field[c * 4 + 2] = 0;
      if (w.waterDepth[c] > 0) continue;
      const Q = w.discharge[c], m = w.dischargeMean[c];
      if (m > 1e6 && w.simTime > 1 && Q / m > 2) { field[c * 4 + 2] = Q / m; if (Q / m > bestR) { bestR = Q / m; bestC = c; } }
      w.dischargeMean[c] += (Q - m) * a1;
      w.precip90[c] += (w.precipitation[c] - w.precip90[c]) * a90;
      const annual = w.precipMean[c] * YEAR;
      if (annual > 300 && w.simTime > 1) {
        const sev = Math.min(1, Math.max(0, 1 - w.precip90[c] / (0.5 * w.precipMean[c])));
        if (w.precip90[c] < 0.25 * w.precipMean[c]) { field[c * 4 + 1] = sev; dArea += w.area[c]; if (sev > worstS) { worstS = sev; worst = c; } }
      }
    }
    const now = w.simTime;
    if (bestC >= 0 && bestR > 5 && now - st[2] > 60 / 365.25) {
      st[2] = now;
      this.events.push({ time: now, kind: 'flood', cause: '大雨・雪どけで川の水が増えた', location: this.loc(bestC), magnitude: Math.round(bestR * 10) / 10, detail: { discharge: Math.round(w.discharge[bestC] / 1000), normal: Math.round(w.dischargeMean[bestC] / 1000) } });
    }
    if (worst >= 0 && dArea > 1e12 && now - st[3] > 0.5) {
      st[3] = now;
      this.events.push({ time: now, kind: 'drought', cause: '雨の少ない状態が続いた', location: this.loc(worst), magnitude: Math.round(dArea / 1e12 * 10) / 10, detail: { areaMillionKm2: Math.round(dArea / 1e12 * 10) / 10 } });
    }
  }

  /** 熱帯低気圧と温帯の暴風雨 */
  private storms(rng: Rng, dt: number) {
    const w = this.w, n = this.n, g = w.grid, years = dt / YEAR;
    const Om = 2 * Math.PI / Math.max(3600, Math.abs(w.params.rotationPeriod));
    const gpi = new Float64Array(n), pi = new Float32Array(n), eady = new Float64Array(n);
    let sumG = 0, sumE = 0, maxPI = 0;
    const ps = w.derived.surfacePressure, grav = w.derived.gravity, R = w.params.planetRadius;
    for (let c = 0; c < n; c++) {
      const y = g.center[c * 3 + 1], lat = Math.asin(y), alat = Math.abs(lat) * 180 / Math.PI;
      const T = w.surfaceTemperature[c];
      const f = 2 * Om * y;
      if (w.waterDepth[c] > 0 && w.seaIce[c] < 0.5 && T >= 299.15 && alat >= 5 && alat <= 40) {
        const rh = Math.min(1, w.vapor[c] / Math.max(1e-6, saturatedColumn(T)));
        const es = 611.2 * Math.exp(17.67 * (T - 273.15) / (T - 29.65));
        const qs = 0.622 * es / ps;
        const V2 = 0.9 * (T - 200) / 200 * (L_V * qs * (1 - rh) + 1004);
        const V = Math.sqrt(Math.max(0, V2));
        pi[c] = V; if (V > maxPI) maxPI = V;
        const G = Math.pow(Math.abs(1e5 * f), 1.5) * Math.pow(rh / 0.5, 3) * Math.pow(V / 70, 3) / 4;
        gpi[c] = G * w.area[c]; sumG += gpi[c];
      }
      if (alat >= 30 && alat <= 70) {
        // 南北の温度勾配（北と南の隣の差）
        let dTdy = 0, best = 0;
        for (let q = 0; q < 4; q++) {
          const j = g.neighbors[c * 4 + q], dy = (Math.asin(g.center[j * 3 + 1]) - lat) * R;
          if (Math.abs(dy) > best) { best = Math.abs(dy); dTdy = (w.surfaceTemperature[j] - T) / dy; }
        }
        const sigma = 0.31 * grav * Math.abs(dTdy) / (0.012 * T);
        eady[c] = sigma * w.area[c]; sumE += eady[c];
      }
    }
    this.stormStats.maxPI = maxPI;
    const rateTC = K_TC * sumG, rateET = K_ET * sumE;
    this.stormStats.rateTC = rateTC; this.stormStats.rateET = rateET;
    const cumG = new Float64Array(n), cumE = new Float64Array(n);
    let a = 0, b = 0; for (let c = 0; c < n; c++) { a += gpi[c]; cumG[c] = a; b += eady[c]; cumE[c] = b; }
    const nTC = Math.min(40, this.poisson(rng, rateTC * years));
    for (let i = 0; i < nTC && sumG > 0; i++) {
      const c = this.pick(cumG, rng.next());
      const V = pi[c] * rng.next();
      if (V < 17) continue;
      this.stormStats.tc++;
      const cat = V >= 70 ? 5 : V >= 58 ? 4 : V >= 50 ? 3 : V >= 43 ? 2 : V >= 33 ? 1 : 0;
      if (cat >= 3) this.stormStats.tcMajor++;
      this.stormStats.maxTC = Math.max(this.stormStats.maxTC, V);
      const land = this.track(c, 12, true, 150 * Math.min(1, V / 50), dt);
      if (land >= 0) {
        this.stormStats.tcLandfall++;
        if (cat >= 3) this.events.push({ time: w.simTime, kind: 'cyclone', cause: '暖かい海の水蒸気が渦を発達させた', location: this.loc(land), magnitude: cat, detail: { wind: Math.round(V), potential: Math.round(pi[c]), sst: Math.round((w.surfaceTemperature[c] - 273.15) * 10) / 10, origin: this.loc(c) } });
        w.disasterField[land * 4 + 3] = Math.max(w.disasterField[land * 4 + 3], 0.6);
      }
    }
    const nET = Math.min(60, this.poisson(rng, rateET * years));
    for (let i = 0; i < nET && sumE > 0; i++) {
      const c = this.pick(cumE, rng.next());
      this.stormStats.et++;
      const land = this.track(c, 10, false, 60, dt);
      const sigmaDay = eady[c] / w.area[c] * 86400;
      if (land >= 0 && sigmaDay > 1.2) {
        this.events.push({ time: w.simTime, kind: 'storm', cause: '南北の大きな温度差で低気圧が急に発達した', location: this.loc(land), magnitude: Math.round(sigmaDay * 10) / 10, detail: { growthPerDay: Math.round(sigmaDay * 100) / 100 } });
        w.disasterField[land * 4 + 3] = Math.max(w.disasterField[land * 4 + 3], 0.4);
      }
    }
  }

  /**
   * 嵐の進路をたどり、上陸した陸のセルに雨を降らせる（気柱の水蒸気 → 土。潜熱は大気へ）。
   * 熱帯低気圧は西へ6セル進んでから極と東へ、温帯低気圧は東へ進む。最初に上陸したセルを返す（なければ −1）
   */
  private track(c0: number, steps: number, tropical: boolean, rainMax: number, dt: number) {
    const w = this.w, g = w.grid;
    let c = c0, landfall = -1;
    for (let s = 0; s < steps; s++) {
      const x = g.center[c * 3], y = g.center[c * 3 + 1], z = g.center[c * 3 + 2];
      // 東 = (z, 0, −x)/r、北 = (−x·y, 1 − y², −z·y)/r
      const r = Math.max(1e-6, Math.hypot(x, z));
      const east = [z / r, 0, -x / r], north = [-x * y / r, r, -z * y / r];
      const pole = y >= 0 ? 1 : -1;
      const wE = tropical ? (s < steps / 2 ? -1 : 0.6) : 1, wN = tropical ? (s < steps / 2 ? 0.25 : 1) * pole : 0.2 * pole;
      let best = c, bestDot = -Infinity;
      for (let q = 0; q < 4; q++) {
        const j = g.neighbors[c * 4 + q];
        const dx = g.center[j * 3] - x, dy = g.center[j * 3 + 1] - y, dz = g.center[j * 3 + 2] - z;
        const dot = (dx * east[0] + dz * east[2]) * wE + (dx * north[0] + dy * north[1] + dz * north[2]) * wN;
        if (dot > bestDot) { bestDot = dot; best = j; }
      }
      c = best;
      if (w.waterDepth[c] <= 0 && w.surfaceState[c] !== 1) {
        if (landfall < 0) landfall = c;
        const rain = Math.min(rainMax, w.vapor[c] * 0.8, Math.max(0, SOIL_MAX - w.soilWater[c])); // 土にしみ込める分まで（残りは気柱に残る）
        if (rain > 0) {
          w.vapor[c] -= rain; w.soilWater[c] += rain;
          this.extraHeat[c] += L_V * rain / dt;
        }
        if (tropical && s > 0 && landfall >= 0 && rainMax > 0) rainMax *= 0.6; // 上陸すると弱まる
      }
    }
    return landfall;
  }

  /**
   * 気候の大きな変化を見張る（どの速さでも）：全球平均気温・陸の氷・海面を、ゆっくり動く基準と比べる。
   * 基準の時定数：地質の速さ 200万年、それ以外 30年（気温は1年の移動平均で比べる）。
   * - 大規模な寒冷化・温暖化：基準より 2 K 以上の変化（記録したら基準を今の値にする）
   * - 氷河期：陸の氷が 5×10¹⁸ kg（グリーンランドの約2倍）を超えたら始まり、2×10¹⁸ kg を下回ったら終わり（地質学では大陸の氷床がある時代を氷河時代と呼ぶ）
   * - 海面の上昇・低下：基準から 10 m 以上
   * 原因は、同じ時間の CO₂ の放射強制力の変化・エアロゾル・陸の氷のうち大きいもので書く
   */
  climate(dt: number, geo: boolean, co2Forcing: number, landIce: number, seaLevel: number) {
    const w = this.w, st = w.climateState, n = this.n;
    let s = 0, a = 0;
    for (let c = 0; c < n; c++) { s += w.surfaceTemperature[c] * w.area[c]; a += w.area[c]; }
    const T = s / a;
    if (st[7] !== 1) { st[0] = T; st[1] = T; st[2] = seaLevel; st[3] = landIce > 5e18 ? 1 : 0; st[4] = co2Forcing; st[7] = 1; return; }
    const kT = geo ? 1 : 1 - Math.exp(-dt / YEAR);
    st[0] += (T - st[0]) * kT;
    const tauRef = geo ? 2e6 * YEAR : 30 * YEAR;
    const kR = 1 - Math.exp(-dt / tauRef);
    const dT = st[0] - st[1];
    const cause = (warm: boolean) => {
      const dF = co2Forcing - st[4], aer = this.last.forcing;
      const parts: [number, string][] = [[warm ? dF : -dF, '二酸化炭素の増減（温室効果）'], [warm ? 0 : -aer, '火山の灰・天体の衝突のちり'], [warm ? (st[3] === 1 && landIce < 5e18 ? 1 : 0) : (landIce > 5e18 ? 1 : 0), '氷と雪が日ざしをはね返す変化']];
      parts.sort((x, y) => y[0] - x[0]);
      return parts[0][0] > 0 ? parts[0][1] : '大陸の移動・海と大気の流れの変化';
    };
    if (dT <= -2) { this.events.push({ time: w.simTime, kind: 'cooling', cause: cause(false), magnitude: Math.round(dT * 10) / 10, detail: { meanC: Math.round((st[0] - 273.15) * 10) / 10 } }); st[1] = st[0]; st[4] = co2Forcing; }
    else if (dT >= 2) { this.events.push({ time: w.simTime, kind: 'warming', cause: cause(true), magnitude: Math.round(dT * 10) / 10, detail: { meanC: Math.round((st[0] - 273.15) * 10) / 10 } }); st[1] = st[0]; st[4] = co2Forcing; }
    else { st[1] += (st[0] - st[1]) * kR; st[4] += (co2Forcing - st[4]) * kR; }
    if (st[3] === 0 && landIce > 5e18) { st[3] = 1; this.events.push({ time: w.simTime, kind: 'iceAgeStart', cause: cause(false), magnitude: Math.round(landIce / 1e18 * 10) / 10, detail: { iceTt: Math.round(landIce / 1e15) } }); }
    else if (st[3] === 1 && landIce < 2e18) { st[3] = 0; this.events.push({ time: w.simTime, kind: 'iceAgeEnd', cause: cause(true), magnitude: Math.round(landIce / 1e18 * 10) / 10, detail: { iceTt: Math.round(landIce / 1e15) } }); }
    const dS = seaLevel - st[2];
    if (Math.abs(dS) >= 10) { this.events.push({ time: w.simTime, kind: dS > 0 ? 'seaRise' : 'seaFall', cause: dS > 0 ? '陸の氷がとけた・海の水が増えた' : '陸に氷がたまった', magnitude: Math.round(dS * 10) / 10 }); st[2] = seaLevel; }
    else st[2] += (seaLevel - st[2]) * kR * 0; // 海面の基準は記録したときだけ動かす
    return T;
  }

  private impacts(rng: Rng, years: number, geo: boolean) {
    // 頻度は時代で変わる（初期の重爆撃：sim/bombardment.ts）。1刻みで多すぎるときは小さい天体を省き（格子より小さいクレーター）、
    // 大きい方から平均5個になる直径より上だけを数える（N(>d) ∝ d⁻² なので同じ分布のまま）
    const flux = impactFluxFactor(this.w.params, this.w.simTime);
    this.last.impactFlux = flux;
    let dmin = geo ? 1 : 0.1; // km
    let lambda = 1e-6 * flux * Math.pow(dmin, -2) * years;
    if (lambda > 5) { dmin *= Math.sqrt(lambda / 5); lambda = 5; }
    const k = Math.min(12, this.poisson(rng, lambda));
    for (let i = 0; i < k; i++) {
      // N(>d) ∝ d⁻² の逆関数
      const d = dmin / Math.sqrt(Math.max(1e-12, rng.next()));
      if (d > 50) continue; // 惑星の大きさに対して極端なものは扱わない
      const u = rng.next(), v = rng.next();
      const z = 2 * u - 1, phi = 2 * Math.PI * v, r = Math.sqrt(1 - z * z);
      const c = nearestCell(this.w, [r * Math.sin(phi), z, r * Math.cos(phi)]);
      this.impact(c, d, geo);
    }
  }

  /** 天体の衝突（直径 d km） */
  impact(c: number, dKm: number, geo: boolean) {
    const w = this.w;
    const L = dKm * 1000, v = 20000, rhoI = 3000, rhoT = 2700, g = w.derived.gravity, theta = Math.PI / 4;
    const Dtc = 1.161 * Math.cbrt(rhoI / rhoT) * Math.pow(L, 0.78) * Math.pow(v, 0.44) * Math.pow(g, -0.22) * Math.cbrt(Math.sin(theta));
    const Dfr = Dtc > 2560 ? 1.17 * Math.pow(Dtc, 1.13) / Math.pow(3200, 0.13) : 1.25 * Dtc; // m
    const E = 0.5 * rhoI * Math.PI / 6 * L ** 3 * v * v;
    const ocean = w.waterDepth[c] > 0;
    if (!geo) w.disasterState[0] += 100 * Math.pow(dKm / 10, 3);
    w.disasterField[c * 4 + 3] = 1;
    let craterKm = Dfr / 1000;
    if (!ocean || w.waterDepth[c] < 0.1 * Dfr) this.excavate(c, Dfr);
    else craterKm = 0;
    const mwEq = (2 / 3) * (Math.log10(1e-4 * E) - 4.8);
    let tsH = 0;
    if (ocean) tsH = this.tsunami(c, Math.min(9.8, mwEq), '天体の衝突');
    this.events.push({ time: w.simTime, kind: 'impact', cause: '小天体の衝突', location: this.loc(c), magnitude: Math.round(dKm * 100) / 100, detail: { diameterKm: Math.round(dKm * 100) / 100, craterKm: Math.round(craterKm * 10) / 10, energyMt: Math.round(E / 4.184e15), ocean, tsunamiMax: Math.round(tsH * 10) / 10, aerosol: geo ? null : Math.round(100 * Math.pow(dKm / 10, 3) * 1000) / 1000 } });
  }

  /** クレーター：深さ 0.4·D^0.3 km（Collins et al. 2005）のお椀の体積を掘り、外側（半径 R〜2R）に積む。体積は保存 */
  private excavate(c: number, Dfr: number) {
    const w = this.w, pl = this.plates, g = w.grid, R = w.params.planetRadius, n = this.n;
    const depth = 0.4 * Math.pow(Dfr / 1000, 0.3) * 1000; // m
    const V = Math.PI * (Dfr / 2) ** 2 * depth / 3;
    if (V <= 0) return;
    const inner: number[] = [], outer: number[] = [];
    const cx = g.center[c * 3], cy = g.center[c * 3 + 1], cz = g.center[c * 3 + 2];
    for (let j = 0; j < n; j++) {
      const dist = R * Math.acos(Math.max(-1, Math.min(1, cx * g.center[j * 3] + cy * g.center[j * 3 + 1] + cz * g.center[j * 3 + 2])));
      if (dist <= Dfr / 2) inner.push(j); else if (dist <= Dfr) outer.push(j);
    }
    if (inner.length === 0) inner.push(c);
    if (outer.length === 0) for (let q = 0; q < 4; q++) outer.push(g.neighbors[c * 4 + q]);
    const aIn = inner.reduce((s, j) => s + w.area[j], 0), aOut = outer.reduce((s, j) => s + w.area[j], 0);
    const apply = (j: number, dh: number) => {
      const p = pl.claimP[j], l = pl.claimL[j];
      if (p < 0) return 0;
      const i = p * pl.n + l;
      if (!pl.owned[i]) return 0;
      const before = pl.thick[i];
      pl.thick[i] = Math.max(0, before + dh);
      return (pl.thick[i] - before) * w.area[j];
    };
    for (let j = 0; j < n; j++) if (pl.claimP[j] < 0 && w.surfaceState[j] !== 1) { pl.rebuild(); break; }
    let removed = 0;
    for (const j of inner) removed -= apply(j, -V / aIn);
    for (const j of outer) apply(j, removed / aOut);
    pl.rebuild();
    this.cratered = true;
  }
  /** 衝突で地形が変わったら true（呼び出し側が流れの向き・熱容量を更新して false に戻す） */
  cratered = false;

  stats() {
    const w = this.w;
    let drought = 0;
    for (let c = 0; c < this.n; c++) if (w.disasterField[c * 4 + 1] > 0) drought += w.area[c];
    return { ...this.last, aerosol: w.disasterState[0], droughtArea: drought, storms: this.stormStats, glacial: w.climateState[3] === 1 };
  }
}

function gauss(rng: Rng) { const u = Math.max(1e-12, rng.next()), v = rng.next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

function nearestCell(w: WorldState, d: [number, number, number]) {
  let best = 0, bd = -2;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const x = w.grid.center[c * 3] * d[0] + w.grid.center[c * 3 + 1] * d[1] + w.grid.center[c * 3 + 2] * d[2];
    if (x > bd) { bd = x; best = c; }
  }
  return best;
}

/** 到達時間の二分ヒープ */
class TimeHeap {
  private idx: Int32Array; private key: Float64Array; size = 0;
  constructor(cap: number) { this.idx = new Int32Array(cap * 4); this.key = new Float64Array(cap * 4); }
  push(c: number, k: number) {
    if (this.size >= this.idx.length) return;
    let i = this.size++; this.idx[i] = c; this.key[i] = k;
    while (i > 0) { const p = (i - 1) >> 1; if (this.key[p] <= this.key[i]) break; [this.idx[p], this.idx[i]] = [this.idx[i], this.idx[p]]; [this.key[p], this.key[i]] = [this.key[i], this.key[p]]; i = p; }
  }
  pop(): [number, number] {
    const r: [number, number] = [this.idx[0], this.key[0]];
    this.size--;
    if (this.size > 0) {
      this.idx[0] = this.idx[this.size]; this.key[0] = this.key[this.size];
      let i = 0;
      for (;;) { const l = 2 * i + 1, rr = l + 1; let m = i; if (l < this.size && this.key[l] < this.key[m]) m = l; if (rr < this.size && this.key[rr] < this.key[m]) m = rr; if (m === i) break; [this.idx[m], this.idx[i]] = [this.idx[i], this.idx[m]]; [this.key[m], this.key[i]] = [this.key[i], this.key[m]]; i = m; }
    }
    return r;
  }
}
