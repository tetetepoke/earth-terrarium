import { SIGMA, YEAR } from './constants';
import { angleBetween, type Vec3 } from './cubesphere';
import type { WorldState } from './world';

/**
 * 熱・エネルギーエンジン（地表の熱収支）。
 *
 * セルごとに  C dT/dt = (1−A)Q + F内部 − OLR(T) + 熱輸送  を解く。
 * - 吸収日射：(1−A)Q。A は惑星のボンドアルベド（雲を含む）、海氷の上では 0.6 まで上がる（アイス・アルベド・フィードバック）
 * - 外向き赤外放射：灰色大気（エディントン近似）OLR = σT⁴ / (1 + 3τ/4)
 * - 内部熱：内部熱流量 ÷ 表面積（一様）
 * - 熱容量 C：海の混合層 50 m／陸の岩 1 m／マグマ 100 m、いずれも大気の柱の熱容量 cₚ·P/g を加える
 * - 熱輸送：大気と海による南北の熱輸送を拡散で近似（North 1975 型）。D = 0.6 W/m²/K × 地表気圧の比（0.05〜20倍）
 * - 潜熱：海の凍結・融解（氷は最大 10 m、浅い海では水深まで）、マグマオーシャンの固化（固相線で温度を保ち、放出熱を記録）
 * 時間積分：放射を線形化した後退オイラー法（SOR 反復で収束させ、最後に対称な流束で熱輸送を足して全球の熱を厳密に保存）。長い時間刻みでも発散しない。
 * 保存則：毎ステップ、蓄熱の変化と正味の加熱の差（エネルギー収支誤差）を記録する。
 */
export const C_OCEAN = 1025 * 3990 * 50;   // J/m²/K
export const C_LAND = 2600 * 800 * 1.0;
export const C_MAGMA = 2800 * 1200 * 100;
export const CP_AIR = 1004;                 // J/kg/K（乾燥空気。CO₂・水蒸気が多い大気でも同じ値を使う＝近似）
export const T_FREEZE_SEA = 271.35;         // K（塩分35‰の海水の凝固点）
export const L_FUSION = 3.34e5;             // J/kg
export const RHO_ICE = 917;                 // kg/m³
export const ICE_MAX = 10;                  // m
export const ALBEDO_ICE = 0.6;
export const D_EARTH = 0.6;                 // W/m²/K

/** セルの反射率：惑星のボンドアルベドに、海氷による増加を加える（氷 0.5 m で 0.6 に達する） */
export function cellAlbedo(base: number, ice: number) {
  return ice > 0 ? base + (Math.max(base, ALBEDO_ICE) - base) * Math.min(1, ice / 0.5) : base;
}

export interface EnergyAudit {
  absorbed: number;    // W（全球の吸収日射、ステップ平均）
  emitted: number;     // W
  geothermal: number;  // W
  storageRate: number; // W（蓄熱の変化率）
  relativeError: number; // |ΔH − 正味加熱| / 流量
  steps: number;
}

export interface ThermalStats { mean: number; min: number; max: number; iceFraction: number; oceanIceArea: number }

export class ThermalModel {
  readonly n: number;
  readonly cap: Float64Array;
  readonly nbr: Int32Array;
  readonly g: Float64Array;       // セル i から隣 q への伝導（W/m²/K、i の面積あたり）
  readonly gsum: Float64Array;
  readonly geo: number;           // W/m²
  readonly k: number;             // 1/(1+3τ/4)
  audit: EnergyAudit = { absorbed: 0, emitted: 0, geothermal: 0, storageRate: 0, relativeError: 0, steps: 0 };
  /** 直前のステップの反復回数（性能の監視用） */
  lastSweeps = 0;
  private next: Float64Array;
  private rhs: Float64Array;
  private diag: Float64Array;

  constructor(readonly w: WorldState) {
    const grid = w.grid, n = grid.cellCount, p = w.params, d = w.derived;
    this.n = n;
    const area = 4 * Math.PI * p.planetRadius ** 2;
    const atmCol = CP_AIR * d.surfacePressure / d.gravity;
    this.cap = new Float64Array(n);
    for (let c = 0; c < n; c++) {
      const base = w.surfaceState[c] === 1 ? C_MAGMA : w.waterDepth[c] > 0 ? C_OCEAN : C_LAND;
      this.cap[c] = base + atmCol;
    }
    this.geo = p.internalHeatFlow / area;
    this.k = 1 / (1 + 0.75 * Math.max(0, p.greenhouseOpticalDepth));
    const D = D_EARTH * Math.min(20, Math.max(0.05, d.surfacePressure / 101325));
    this.nbr = grid.neighbors;
    this.g = new Float64Array(n * 4);
    this.gsum = new Float64Array(n);
    const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0];
    for (let c = 0; c < n; c++) {
      a[0] = grid.center[c * 3]; a[1] = grid.center[c * 3 + 1]; a[2] = grid.center[c * 3 + 2];
      for (let q = 0; q < 4; q++) {
        const j = this.nbr[c * 4 + q];
        b[0] = grid.center[j * 3]; b[1] = grid.center[j * 3 + 1]; b[2] = grid.center[j * 3 + 2];
        const th = angleBetween(a, b);
        // 対称な伝導 G_ij = D·(a_i + a_j)/2 / θ²（W/K）を i の面積で割る → 全球で熱は保存される
        this.g[c * 4 + q] = D * (w.area[c] + w.area[j]) / 2 / (th * th) / w.area[c];
        this.gsum[c] += this.g[c * 4 + q];
      }
    }
    this.next = new Float64Array(n);
    this.rhs = new Float64Array(n);
    this.diag = new Float64Array(n);
  }

  albedo(c: number) { return cellAlbedo(this.w.params.surfaceAlbedo, this.w.seaIce[c]); }

  /** 蓄えられた熱 H = Σ a (C·T − Lρ·氷 − マグマの放出熱) [J] */
  storedEnergy() {
    const w = this.w;
    let H = 0;
    for (let c = 0; c < this.n; c++) H += w.area[c] * (this.cap[c] * w.surfaceTemperature[c] - L_FUSION * RHO_ICE * w.seaIce[c] - w.magmaLatent[c]);
    return H;
  }

  /** dt 秒進める。Q は大気上端の日射量 [W/m²]（瞬間値または日平均） */
  step(dt: number, Q: Float32Array) {
    const w = this.w, n = this.n, T = w.surfaceTemperature, k = this.k;
    const H0 = this.storedEnergy();
    let absorbed = 0, emitted = 0, geothermal = 0;
    for (let c = 0; c < n; c++) {
      const t = T[c], t3 = t * t * t;
      const sabs = (1 - this.albedo(c)) * Q[c];
      this.diag[c] = this.cap[c] / dt + 4 * k * SIGMA * t3 + this.gsum[c];
      this.rhs[c] = this.cap[c] / dt * t + sabs + this.geo - k * SIGMA * t3 * t + 4 * k * SIGMA * t3 * t;
      this.next[c] = t;
      absorbed += sabs * w.area[c];
      geothermal += this.geo * w.area[c];
    }
    // SOR（過緩和ガウス・ザイデル）で収束するまで反復（最大 80 回、1回の更新が 2e-5 K 未満で終了）
    const omega = dt <= 3600 ? 1.15 : dt <= 6 * 3600 ? 1.5 : 1.7;
    let sweeps = 0;
    for (; sweeps < 80; sweeps++) {
      let maxd = 0;
      for (let c = 0; c < n; c++) {
        let s = this.rhs[c];
        for (let q = 0; q < 4; q++) s += this.g[c * 4 + q] * this.next[this.nbr[c * 4 + q]];
        const v = this.next[c] + omega * (s / this.diag[c] - this.next[c]);
        const dlt = Math.abs(v - this.next[c]);
        if (dlt > maxd) maxd = dlt;
        this.next[c] = v;
      }
      if (maxd < 2e-5) break;
    }
    this.lastSweeps = sweeps + 1;
    // 保存形式への仕上げ：反復解 T* を使い、熱輸送を対称な流束の形で1回だけ明示的に足す。
    // 輸送項は隣どうしで正負が打ち消し合うので、反復が完全に収束していなくても全球の熱は厳密に保存される。
    for (let c = 0; c < n; c++) {
      const t = T[c], t3 = t * t * t, ts = this.next[c];
      const olr = k * SIGMA * (t3 * t + 4 * t3 * (ts - t));
      let tr = 0;
      for (let q = 0; q < 4; q++) tr += this.g[c * 4 + q] * (this.next[this.nbr[c * 4 + q]] - ts);
      const sabs = (1 - this.albedo(c)) * Q[c];
      this.rhs[c] = t + dt / this.cap[c] * (sabs + this.geo - olr + tr);
      emitted += olr * w.area[c];
    }
    for (let c = 0; c < n; c++) this.next[c] = this.rhs[c];
    // 潜熱（海の凍結・融解、マグマの固化）
    const solidus = w.params.solidusTemperature;
    for (let c = 0; c < n; c++) {
      let t = this.next[c];
      const C = this.cap[c];
      if (w.surfaceState[c] === 1) {
        if (t < solidus) { w.magmaLatent[c] += C * (solidus - t); t = solidus; }
        else if (w.magmaLatent[c] > 0) { const back = Math.min(w.magmaLatent[c], C * (t - solidus)); w.magmaLatent[c] -= back; t -= back / C; }
      } else if (w.waterDepth[c] > 0) {
        const cap = Math.min(ICE_MAX, w.waterDepth[c]);
        if (t < T_FREEZE_SEA && w.seaIce[c] < cap) {
          const dh = Math.min(C * (T_FREEZE_SEA - t) / (L_FUSION * RHO_ICE), cap - w.seaIce[c]);
          w.seaIce[c] += dh; t += dh * L_FUSION * RHO_ICE / C;
        } else if (t > T_FREEZE_SEA && w.seaIce[c] > 0) {
          const dh = Math.min(w.seaIce[c], C * (t - T_FREEZE_SEA) / (L_FUSION * RHO_ICE));
          w.seaIce[c] -= dh; t -= dh * L_FUSION * RHO_ICE / C;
          if (w.seaIce[c] < 1e-9) w.seaIce[c] = 0;
        }
      }
      T[c] = t;
    }
    const H1 = this.storedEnergy();
    const net = (absorbed + geothermal - emitted) * dt;
    const scale = (absorbed + emitted + geothermal) * dt;
    const err = Math.abs((H1 - H0) - net) / Math.max(1e-30, scale);
    const a = this.audit;
    const m = a.steps < 50 ? 1 / (a.steps + 1) : 0.02; // 移動平均
    a.absorbed += (absorbed - a.absorbed) * m;
    a.emitted += (emitted - a.emitted) * m;
    a.geothermal += (geothermal - a.geothermal) * m;
    a.storageRate += ((H1 - H0) / dt - a.storageRate) * m;
    a.relativeError = Math.max(err, a.relativeError * 0.98);
    a.steps++;
    w.simTime += dt / YEAR;
    return err;
  }

  stats(): ThermalStats {
    const w = this.w;
    let s = 0, A = 0, mn = Infinity, mx = -Infinity, ice = 0, ocean = 0;
    for (let c = 0; c < this.n; c++) {
      const t = w.surfaceTemperature[c];
      s += t * w.area[c]; A += w.area[c];
      if (t < mn) mn = t; if (t > mx) mx = t;
      if (w.waterDepth[c] > 0) { ocean += w.area[c]; if (w.seaIce[c] > 0.01) ice += w.area[c]; }
    }
    return { mean: s / A, min: mn, max: mx, iceFraction: ocean > 0 ? ice / ocean : 0, oceanIceArea: ice };
  }
}
