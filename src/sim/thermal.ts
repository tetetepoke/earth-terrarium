import { SIGMA, YEAR } from './constants';
import { angleBetween, type Vec3 } from './cubesphere';
import type { WorldState } from './world';

/**
 * 熱・エネルギーエンジン（地表の熱収支）。
 *
 * セルごとに  C dT/dt = (1−A)Q + F内部 − OLR(T) + 熱輸送  を解く。
 * - 吸収日射：(1−A)Q。A は惑星のボンドアルベド（雲を含む）、海氷・陸の雪と氷河の上では 0.6 まで上がる（アイス・アルベド・フィードバック）
 * - 外向き赤外放射：灰色大気（エディントン近似）OLR = σT⁴ / (1 + 3τ/4)
 * - 内部熱：内部熱流量 ÷ 表面積（一様）
 * - 熱容量 C：海の混合層 50 m／陸の岩 1 m／マグマ 100 m、いずれも大気の柱の熱容量 cₚ·P/g を加える
 * - 熱輸送：大気と海による南北の熱輸送を拡散で近似（North 1975 型）。D = 0.6 W/m²/K × 地表気圧の比（0.05〜20倍）
 * - 潜熱：海の凍結・融解（氷は最大 10 m、浅い海では水深まで）、マグマオーシャンの固化（固相線で温度を保ち、放出熱を記録）
 * - 潜熱の輸送：大気・気象エンジンから L(P − E) [W/m²] を外から加わる熱として受け取る（全球の和は −L·dW/dt）
 * 時間積分：放射を線形化した後退オイラー法（前処理付き共役勾配法で収束させ、残った全球のエネルギーのずれを熱容量に比例して一様に戻して厳密に保存）。長い時間刻みでも発散しない。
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
export const D_EARTH = 0.3;                 // W/m²/K（潜熱は大気エンジン、深層の循環（約1 PW）は熱塩循環の箱モデルが別に運ぶので、乾燥静的エネルギー（約2 PW）と残りの海の分（約1 PW）＝全体 5.5 PW・0.6 W/m²/K の約半分。Phase 1-10 で 0.4 から変更）

/** セルの反射率：惑星のボンドアルベドに、海氷による増加を加える（氷 0.5 m で 0.6 に達する） */
export function cellAlbedo(base: number, ice: number) {
  return ice > 0 ? base + (Math.max(base, ALBEDO_ICE) - base) * Math.min(1, ice / 0.5) : base;
}

/**
 * セルの反射率：海は海氷、陸は積雪・氷河で上がる。
 * 陸の雪は、雲と大気が地表の反射率の変化を半分ほど隠す（惑星の反射率の地表への感度 約0.5, Donohoe & Battisti 2011）として、
 * 水当量 50 kg/m² で base + 0.5·(0.6 − base) に達する（惑星の反射率 base には今の地球の雪氷の分も平均として含まれるため控えめにする）。
 */
export const SNOW_MASKING = 0.5;
export function surfaceAlbedo(w: WorldState, c: number) {
  const base = w.params.surfaceAlbedo;
  if (w.waterDepth[c] > 0) return cellAlbedo(base, w.seaIce[c]);
  const swe = (w.snow?.[c] ?? 0) + (w.glacier?.[c] ?? 0);
  return swe > 0 ? base + SNOW_MASKING * (Math.max(base, ALBEDO_ICE) - base) * Math.min(1, swe / 50) : base;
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
  private atmCol = 0;
  readonly nbr: Int32Array;
  readonly g: Float64Array;       // セル i から隣 q への伝導（W/m²/K、i の面積あたり）
  readonly gsum: Float64Array;
  /** 内部からの熱流束 W/m²（地殻・地質エンジンが時間とともに更新する） */
  geo: number;
  k: number;                      // 1/(1+3τ/4)（大気化学エンジンが CO₂ に応じて更新）
  audit: EnergyAudit = { absorbed: 0, emitted: 0, geothermal: 0, storageRate: 0, relativeError: 0, steps: 0 };
  /** 直前のステップの反復回数（共役勾配法、性能の監視用） */
  lastSweeps = 0;
  private next: Float64Array;
  private rhs: Float64Array;
  private diag: Float64Array;

  constructor(readonly w: WorldState) {
    const grid = w.grid, n = grid.cellCount, p = w.params, d = w.derived;
    this.n = n;
    const area = 4 * Math.PI * p.planetRadius ** 2;
    this.atmCol = CP_AIR * d.surfacePressure / d.gravity;
    this.cap = new Float64Array(n);
    this.refreshCaps();
    this.geo = p.internalHeatFlow / area;
    this.k = 1 / (1 + 0.75 * Math.max(0, p.greenhouseOpticalDepth));
    this.tauBase = Math.max(0, p.greenhouseOpticalDepth);
    this.kc = new Float64Array(n).fill(this.k);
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

  /** 温室効果の光学的厚さを変える */
  setOpticalDepth(tau: number) { this.tauBase = Math.max(0, tau); this.k = 1 / (1 + 0.75 * this.tauBase); this.updateLocal(); }
  private tauBase = 0;
  /** セルごとの光学的厚さの増減（水蒸気・雲）と反射率の増減（雲）。setLocalRadiation で設定 */
  private dTau: Float64Array | null = null;
  private dAlb: Float64Array | null = null;
  /** セルごとの k = 1/(1 + 0.75τ) */
  private kc: Float64Array;
  /**
   * 水蒸気と雲の放射（Phase 1-10）：dTau はセルごとの光学的厚さの増減、dAlb は反射率の増減。
   * 全球の τ（CO₂ と大気組成から）に加える。null なら一様
   */
  setLocalRadiation(dTau: Float64Array | null, dAlb: Float64Array | null) { this.dTau = dTau; this.dAlb = dAlb; this.updateLocal(); }
  private updateLocal() {
    if (!this.kc) return;
    for (let c = 0; c < this.n; c++) this.kc[c] = 1 / (1 + 0.75 * Math.max(0, this.tauBase + (this.dTau ? this.dTau[c] : 0)));
  }

  /** 地表気圧が変わったら、大気の柱の熱容量と熱輸送の係数を計算し直す */
  setPressure() {
    const w = this.w, d = w.derived, grid = w.grid;
    this.atmCol = CP_AIR * d.surfacePressure / d.gravity;
    const D = D_EARTH * Math.min(20, Math.max(0.05, d.surfacePressure / 101325));
    const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0];
    this.gsum.fill(0);
    for (let c = 0; c < this.n; c++) {
      a[0] = grid.center[c * 3]; a[1] = grid.center[c * 3 + 1]; a[2] = grid.center[c * 3 + 2];
      for (let q = 0; q < 4; q++) {
        const j = this.nbr[c * 4 + q];
        b[0] = grid.center[j * 3]; b[1] = grid.center[j * 3 + 1]; b[2] = grid.center[j * 3 + 2];
        const th = angleBetween(a, b);
        this.g[c * 4 + q] = D * (w.area[c] + w.area[j]) / 2 / (th * th) / w.area[c];
        this.gsum[c] += this.g[c * 4 + q];
      }
    }
    this.refreshCaps();
  }

  /** 海と陸の分布が変わったら熱容量を更新する（地形の変化のあと） */
  refreshCaps() {
    const w = this.w;
    for (let c = 0; c < this.n; c++) {
      const base = w.surfaceState[c] === 1 ? C_MAGMA : w.waterDepth[c] > 0 ? C_OCEAN : C_LAND;
      this.cap[c] = base + this.atmCol;
    }
  }

  albedo(c: number) { const a = surfaceAlbedo(this.w, c) + (this.dAlb ? this.dAlb[c] : 0); return a < 0.03 ? 0.03 : a > 0.9 ? 0.9 : a; }

  /** 蓄えられた熱 H = Σ a (C·T − Lρ·氷 − マグマの放出熱) [J] */
  storedEnergy() {
    const w = this.w;
    let H = 0;
    for (let c = 0; c < this.n; c++) H += w.area[c] * (this.cap[c] * w.surfaceTemperature[c] - L_FUSION * RHO_ICE * w.seaIce[c] - w.magmaLatent[c]);
    return H;
  }

  /** dt 秒進める。Q は大気上端の日射量 [W/m²]（瞬間値または日平均） */
  step(dt: number, Q: Float32Array, tol = 1e-8, extra?: Float64Array) {
    const w = this.w, n = this.n, T = w.surfaceTemperature, kc = this.kc;
    const H0 = this.storedEnergy();
    let absorbed = 0, emitted = 0, geothermal = 0, latentIn = 0;
    for (let c = 0; c < n; c++) {
      const t = T[c], t3 = t * t * t, k = kc[c];
      const sabs = (1 - this.albedo(c)) * Q[c];
      this.diag[c] = this.cap[c] / dt + 4 * k * SIGMA * t3 + this.gsum[c];
      this.rhs[c] = this.cap[c] / dt * t + sabs + this.geo + (extra ? extra[c] : 0) - k * SIGMA * t3 * t + 4 * k * SIGMA * t3 * t;
      if (extra) latentIn += extra[c] * w.area[c];
      this.next[c] = t;
      absorbed += sabs * w.area[c];
      geothermal += this.geo * w.area[c];
    }
    // 前処理付き共役勾配法（面積をかけると係数行列は対称正定値：a_i g_ij = D(a_i+a_j)/2/θ² が対称）。
    // 相対残差 1e-8 まで（最大 400 回）。長い時間刻みで熱輸送が支配的になっても収束する。
    this.lastSweeps = this.solveCG(tol, 400);
    // 保存のための仕上げ：反復が完全に収束していない分の全球のエネルギーのずれを、熱容量に比例して一様に戻す。
    // （セルごとに戻すと長い時間刻みで不安定になるため。熱輸送の項は隣どうしで打ち消し合うので全球の和には現れない）
    let dH = 0, expected = 0, capSum = 0;
    for (let c = 0; c < n; c++) {
      const t = T[c], t3 = t * t * t, ts = this.next[c], k = kc[c];
      const olr = k * SIGMA * (t3 * t + 4 * t3 * (ts - t));
      const sabs = (1 - this.albedo(c)) * Q[c];
      emitted += olr * w.area[c];
      expected += (sabs + this.geo + (extra ? extra[c] : 0) - olr) * dt * w.area[c];
      dH += this.cap[c] * (ts - t) * w.area[c];
      capSum += this.cap[c] * w.area[c];
    }
    const delta = (expected - dH) / capSum;
    for (let c = 0; c < n; c++) this.next[c] += delta;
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
    const net = (absorbed + geothermal + latentIn - emitted) * dt;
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

  private cgR = new Float64Array(0); private cgZ = new Float64Array(0); private cgP = new Float64Array(0); private cgAp = new Float64Array(0);
  /** A x = b（A_ii = a_i·diag_i, A_ij = −a_i·g_ij, b_i = a_i·rhs_i）を next を初期値として解く。反復回数を返す */
  private solveCG(tol: number, maxIt: number) {
    const n = this.n, a = this.w.area, x = this.next, nbr = this.nbr, g = this.g, diag = this.diag;
    if (this.cgR.length !== n) { this.cgR = new Float64Array(n); this.cgZ = new Float64Array(n); this.cgP = new Float64Array(n); this.cgAp = new Float64Array(n); }
    const r = this.cgR, z = this.cgZ, p = this.cgP, Ap = this.cgAp;
    const mul = (v: Float64Array, out: Float64Array) => {
      for (let c = 0; c < n; c++) {
        let s = diag[c] * v[c];
        for (let q = 0; q < 4; q++) s -= g[c * 4 + q] * v[nbr[c * 4 + q]];
        out[c] = a[c] * s;
      }
    };
    mul(x, Ap);
    let bnorm = 0, rz = 0;
    for (let c = 0; c < n; c++) {
      const b = a[c] * this.rhs[c];
      bnorm += b * b;
      r[c] = b - Ap[c];
      z[c] = r[c] / (a[c] * diag[c]);
      p[c] = z[c];
      rz += r[c] * z[c];
    }
    bnorm = Math.sqrt(bnorm);
    let it = 0;
    for (; it < maxIt; it++) {
      let rn = 0;
      for (let c = 0; c < n; c++) rn += r[c] * r[c];
      if (Math.sqrt(rn) <= tol * bnorm) break;
      mul(p, Ap);
      let pAp = 0;
      for (let c = 0; c < n; c++) pAp += p[c] * Ap[c];
      const alpha = rz / pAp;
      let rzNew = 0;
      for (let c = 0; c < n; c++) { x[c] += alpha * p[c]; r[c] -= alpha * Ap[c]; z[c] = r[c] / (a[c] * diag[c]); rzNew += r[c] * z[c]; }
      const beta = rzNew / rz;
      rz = rzNew;
      for (let c = 0; c < n; c++) p[c] = z[c] + beta * p[c];
    }
    return it;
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
