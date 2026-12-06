import { DAY, R_GAS } from './constants';
import type { Atmosphere } from './atmosphere';
import type { WorldState } from './world';

/**
 * 海洋・海流エンジン（Phase 1-6）。風が海面をこする力（風応力）で回る表層の大きな海流と、それが運ぶ熱・塩分を計算する。
 *
 * - 風応力：τ = ρ_a C_D (|U| + 5 m/s) U、C_D = 1.3×10⁻³（大気エンジンの地上風。+5 m/s は嵐などの短い変動の分）
 * - 海流：Stommel (1948) の風成循環の式を球面上で解く（流線関数 ψ [m³/s]、深さ方向に積分した輸送）
 *     r ∇²ψ + β ∂ψ/∂x = curl_z τ / ρ₀、海岸で ψ = 0
 *     β = 2Ω cos φ / a（緯度でコリオリ係数が変わる効果）。内部は Sverdrup のつり合い βV = curl τ/ρ₀、
 *     西の岸に沿って強い流れ（西岸境界流：メキシコ湾流・黒潮）が自然にできる。
 *     底の摩擦 r = 5×10⁻⁶ 1/s：境界流の幅 r/β ≈ 250 km（格子 約156 km で表せる幅にした値。実際は約100 km）
 * - 輸送：セルの辺を通る水の量を、辺の両端（セルの角）の ψ の差で決める → 各セルで出入りが厳密に打ち消し合う（非発散）。
 *     海岸に接する角は ψ = 0（陸へは流れない）。表層の流速 = 輸送 ÷ 風成循環の層の厚さ 500 m（表示用）
 * - 熱：海のセルの温度を、辺を通る輸送のうち混合層（50 m）を流れる分 × 上流の温度で運ぶ（流束形式なので全球の熱は保存）
 * - 塩分：深さ 100 m の層（混合層＋上部の水温躍層）を流れる輸送で運び、蒸発 − 降水 − 川の水 による濃縮・希釈（仮想塩分フラックス、全球の平均を引いて塩の総量を保存）と、
 *     中規模の渦による混合（水平拡散 K = 2000 m²/s）を加える。濃縮・希釈は S に比例（負にならない）、塩の総量は毎回厳密に戻す
 * - 密度：線形の状態方程式 ρ = ρ₀(1 − α(T − 283) + β_S(S − 35))、α = 2×10⁻⁴ /K、β_S = 7.6×10⁻⁴ /psu（表示用）
 *
 * 深層の循環（熱塩循環・湧昇）、海氷の下の応力の弱まり、海氷ができるときの塩の排出は未実装。
 */
export const C_DRAG = 1.3e-3;
/** 風応力の突風分：月平均の風には嵐など短い変動が含まれないため、τ = ρ C_D (|U| + 5 m/s) U とする（変動による応力の増分の近似） */
export const STRESS_GUST = 5;
/** 塩分が混ざる深さ [m]（混合層＋上部の水温躍層） */
export const H_SALT = 100;
export const RHO_SEA = 1025;
export const CP_SEA = 3990;
export const R_STOMMEL = 5e-6;     // 1/s
export const H_WIND = 500;         // m（風成循環の層の厚さ：流速の表示に使う）
export const K_SALT = 2000;        // m²/s
export const SOLVE_INTERVAL = 180 * DAY; // 風の回転はこの間の時間平均を使う（風成循環は時間平均の強制に応答する）
/** 海面水温・塩分を運ぶのは混合層を流れる分だけ：輸送 × h_mix / H（50 m / 500 m）。風成循環の残りは深く冷たい水で、海面の温度を運ばない */
export const MIXED_SHARE = 50 / H_WIND;
export const OCEAN_DT_MAX = 30 * DAY; // 塩分を進める時間の上限（地質の速さ）

export class Ocean {
  readonly n: number;
  private tq: Float64Array; private dist: Float64Array; private edgeLen: Float64Array;
  private east: Float64Array; private beta: Float64Array; private wLap: Float64Array;
  /** 辺の両端の角の番号（セル×4×2、反時計回りの順） */
  private edgeCorner: Int32Array;
  private isOcean: Uint8Array;
  private oceanCells: Int32Array = new Int32Array(0);
  private cornerPsi: Float64Array;
  private coastalCorner: Uint8Array;
  /** 辺を外へ出る輸送 [m³/s]（セル×4） */
  readonly edgeFlux: Float64Array;
  readonly curl: Float64Array;
  /** 熱の移流による加熱率 [W/m²]（地質の速さで熱収支に渡す） */
  readonly heatTendency: Float64Array;
  lastIterations = 0;
  /** 安定のために輸送を縮めた割合（1 = 縮めていない） */
  transportLimit = 1;
  lastResidual = 0;
  active = false;
  private maskKey = -1;
  /** 行列の係数（隣 4 つと自分）。海岸の隣は 0 */
  private coef: Float64Array; private coefDiag: Float64Array;
  /** 風の回転の時間平均（解くまでの間に積算） */

  constructor(readonly w: WorldState) {
    const g = w.grid, n = g.cellCount, R = w.params.planetRadius, N = g.N, M = N + 1;
    this.n = n;
    this.tq = new Float64Array(n * 12); this.dist = new Float64Array(n * 4); this.edgeLen = new Float64Array(n * 4);
    this.east = new Float64Array(n * 3); this.beta = new Float64Array(n); this.wLap = new Float64Array(n * 4);
    this.edgeCorner = new Int32Array(n * 8);
    this.isOcean = new Uint8Array(n);
    this.cornerPsi = new Float64Array(g.cornerCount); this.coastalCorner = new Uint8Array(g.cornerCount);
    this.edgeFlux = new Float64Array(n * 4); this.curl = new Float64Array(n); this.heatTendency = new Float64Array(n);
    this.coef = new Float64Array(n * 4); this.coefDiag = new Float64Array(n); 
    const omega = 2 * Math.PI / w.params.rotationPeriod;
    for (let c = 0; c < n; c++) {
      const x = g.center[c * 3], y = g.center[c * 3 + 1], z = g.center[c * 3 + 2];
      const r = Math.hypot(x, z);
      if (r > 1e-9) this.east.set([z / r, 0, -x / r], c * 3);
      this.beta[c] = 2 * omega * r / R; // cos φ = √(x² + z²)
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
        this.wLap[c * 4 + q] = this.edgeLen[c * 4 + q] / (this.dist[c * 4 + q] * w.area[c]);
      }
      // 辺の両端の角：+i は (i+1,j)-(i+1,j+1)、−i は (i,j)-(i,j+1)、+j は (i,j+1)-(i+1,j+1)、−j は (i,j)-(i+1,j)
      const f = Math.floor(c / (N * N)), rem = c - f * N * N, j0 = Math.floor(rem / N), i0 = rem - j0 * N;
      const k = (i: number, jj: number) => g.cornerIndex[f * M * M + jj * M + i];
      const p00 = k(i0, j0), p10 = k(i0 + 1, j0), p11 = k(i0 + 1, j0 + 1), p01 = k(i0, j0 + 1);
      // 面の (i, j) が外から見て反時計回りかを調べ、各辺を反時計回りの向き（A → B）で持つ
      const ccw = faceIsCCW(g, f);
      const edges: [number, number][] = [[p10, p11], [p01, p00], [p11, p01], [p00, p10]]; // +i, −i, +j, −j（反時計回りのとき）
      for (let q = 0; q < 4; q++) {
        const [a, b] = ccw ? edges[q] : [edges[q][1], edges[q][0]];
        this.edgeCorner[(c * 4 + q) * 2] = a; this.edgeCorner[(c * 4 + q) * 2 + 1] = b;
      }
    }
    this.updateMask(true);
    this.updateFlux(); // 保存から復元した流線関数から輸送を作り直す
  }

  /** 海のセル（液体の海があり、融けていない）を数え直す。海岸線が変わったら呼ぶ */
  updateMask(initial = false) {
    const w = this.w, n = this.n, g = w.grid;
    let key = 0;
    const list: number[] = [];
    for (let c = 0; c < n; c++) {
      const o = w.waterDepth[c] > 0 && w.surfaceState[c] !== 1 ? 1 : 0;
      if (o && !this.isOcean[c] && !initial) w.streamfunction[c] = 0; // 新しく海になったセルは 0 から
      this.isOcean[c] = o;
      if (o) { list.push(c); key = (key * 31 + c) | 0; }
    }
    for (let c = 0; c < n; c++) if (!this.isOcean[c]) w.streamfunction[c] = 0;
    this.oceanCells = Int32Array.from(list);
    this.coastalCorner.fill(0);
    for (let v = 0; v < g.cornerCount; v++) for (let q = 0; q < 4; q++) {
      const c = g.cornerCells[v * 4 + q];
      if (c >= 0 && !this.isOcean[c]) { this.coastalCorner[v] = 1; break; }
    }
    // 液体の水があり、風（大気）がある海だけを動かす
    this.active = list.length > 0 && w.params.dryAtmosphereMass > 0 && !w.derived.molten;
    const changed = key !== this.maskKey;
    this.maskKey = key;
    // A ψ_c = Σ_q a_cq ψ_j + a_cc ψ_c（r∇²ψ + β ∂ψ/∂x の離散化）
    const nb = g.neighbors;
    for (const c of this.oceanCells) {
      let d = 0;
      for (let q = 0; q < 4; q++) {
        const e = c * 4 + q, o = e * 3;
        const et = this.tq[o] * this.east[c * 3] + this.tq[o + 1] * this.east[c * 3 + 1] + this.tq[o + 2] * this.east[c * 3 + 2];
        const a = R_STOMMEL * this.wLap[e] + this.beta[c] * et / (2 * this.dist[e]);
        this.coef[e] = this.isOcean[nb[e]] ? a : 0;
        d -= a;
      }
      this.coefDiag[c] = d;
    }
    return changed;
  }

  /** 風応力の回転 curl_z τ [N/m³] */
  private computeCurl() {
    const w = this.w, n = this.n, nb = w.grid.neighbors, ctr = w.grid.center;
    const T = this.meanAirTemperature();
    const rho = w.derived.surfacePressure * Math.max(1e-3, w.derived.meanMolarMass) / (R_GAS * T);
    const tau = new Float64Array(n * 3);
    for (let c = 0; c < n; c++) {
      const vx = w.wind[c * 3], vy = w.wind[c * 3 + 1], vz = w.wind[c * 3 + 2], s = Math.hypot(vx, vy, vz);
      const k = rho * C_DRAG * (s + STRESS_GUST);
      tau[c * 3] = k * vx; tau[c * 3 + 1] = k * vy; tau[c * 3 + 2] = k * vz;
    }
    for (let c = 0; c < n; c++) {
      if (!this.isOcean[c]) { this.curl[c] = 0; continue; }
      // ∮ τ·dl（反時計回り）÷ 面積。辺の向き = k × t（t は隣への方向 = 外向きの法線）
      const kx = ctr[c * 3], ky = ctr[c * 3 + 1], kz = ctr[c * 3 + 2];
      let s = 0;
      for (let q = 0; q < 4; q++) {
        const j = nb[c * 4 + q], o = (c * 4 + q) * 3;
        const tx = this.tq[o], ty = this.tq[o + 1], tz = this.tq[o + 2];
        const lx = ky * tz - kz * ty, ly = kz * tx - kx * tz, lz = kx * ty - ky * tx;
        const ex = 0.5 * (tau[c * 3] + tau[j * 3]), ey = 0.5 * (tau[c * 3 + 1] + tau[j * 3 + 1]), ez = 0.5 * (tau[c * 3 + 2] + tau[j * 3 + 2]);
        s += (ex * lx + ey * ly + ez * lz) * this.edgeLen[c * 4 + q];
      }
      this.curl[c] = s / w.area[c];
    }
  }

  private meanAirTemperature() {
    const w = this.w; let s = 0, a = 0;
    for (let c = 0; c < this.n; c++) { s += w.surfaceTemperature[c] * w.area[c]; a += w.area[c]; }
    return s / a;
  }

  /** A ψ（海のセルについて）。陸の ψ は 0 */
  private apply(psi: Float64Array, out: Float64Array) {
    const nb = this.w.grid.neighbors, k = this.coef, d = this.coefDiag;
    for (const c of this.oceanCells) {
      const e = c * 4;
      out[c] = d[c] * psi[c] + k[e] * psi[nb[e]] + k[e + 1] * psi[nb[e + 1]] + k[e + 2] * psi[nb[e + 2]] + k[e + 3] * psi[nb[e + 3]];
    }
  }

  /** 今の風の回転を時間平均に積算する */
  accumulateCurl(dt: number) {
    this.computeCurl();
    const sum = this.w.curlSum;
    for (const c of this.oceanCells) sum[c] += this.curl[c] * dt;
    this.w.oceanState[2] += dt;
  }

  /** Stommel の式を前処理付き BiCGSTAB で解く（前回の ψ から始める） */
  solve(maxIt = 150, tol = 3e-5) {
    const w = this.w, n = this.n, psi = w.streamfunction;
    if (!this.active) { psi.fill(0); this.edgeFlux.fill(0); return 0; }
    // 時間平均の風の回転（積算が無ければ今の風）
    const sum = w.curlSum, tc = w.oceanState[2];
    if (tc > 0) { for (const c of this.oceanCells) this.curl[c] = sum[c] / tc; sum.fill(0); w.oceanState[2] = 0; }
    else this.computeCurl();
    const b = new Float64Array(n), r = new Float64Array(n), r0 = new Float64Array(n), p = new Float64Array(n), v = new Float64Array(n);
    const s = new Float64Array(n), t = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n), Ax = new Float64Array(n);
    const diag = new Float64Array(n);
    for (const c of this.oceanCells) {
      b[c] = this.curl[c] / RHO_SEA;
      diag[c] = this.coefDiag[c] || -1e-30;
    }
    const dot = (a: Float64Array, bb: Float64Array) => { let x = 0; for (const c of this.oceanCells) x += a[c] * bb[c]; return x; };
    this.apply(psi, Ax);
    for (const c of this.oceanCells) { r[c] = b[c] - Ax[c]; r0[c] = r[c]; }
    const bn = Math.sqrt(dot(b, b)) || 1;
    let rho = 1, alpha = 1, om = 1, it = 0, res = Math.sqrt(dot(r, r)) / bn;
    for (; it < maxIt && res > tol; it++) {
      const rhoN = dot(r0, r);
      if (rhoN === 0) break;
      const beta = (rhoN / rho) * (alpha / om);
      for (const c of this.oceanCells) p[c] = r[c] + beta * (p[c] - om * v[c]);
      for (const c of this.oceanCells) y[c] = p[c] / diag[c];
      this.apply(y, v);
      alpha = rhoN / dot(r0, v);
      for (const c of this.oceanCells) s[c] = r[c] - alpha * v[c];
      for (const c of this.oceanCells) z[c] = s[c] / diag[c];
      this.apply(z, t);
      const tt = dot(t, t);
      om = tt > 0 ? dot(t, s) / tt : 0;
      for (const c of this.oceanCells) { psi[c] += alpha * y[c] + om * z[c]; r[c] = s[c] - om * t[c]; }
      rho = rhoN;
      res = Math.sqrt(dot(r, r)) / bn;
      if (om === 0) break;
    }
    this.lastIterations = it; this.lastResidual = res;
    this.updateFlux();
    return it;
  }

  /** 角の ψ（周りのセルの平均、海岸の角は 0）から辺の輸送を作り、表層の流速も更新する */
  updateFlux() {
    const w = this.w, g = w.grid, n = this.n, psi = w.streamfunction, nb = g.neighbors;
    for (let v = 0; v < g.cornerCount; v++) {
      if (this.coastalCorner[v]) { this.cornerPsi[v] = 0; continue; }
      let s = 0, k = 0;
      for (let q = 0; q < 4; q++) { const c = g.cornerCells[v * 4 + q]; if (c >= 0) { s += psi[c]; k++; } }
      this.cornerPsi[v] = k > 0 ? s / k : 0;
    }
    for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
      const e = c * 4 + q;
      // 反時計回り A → B の辺を外へ出る輸送 = ψ(A) − ψ(B)
      this.edgeFlux[e] = this.isOcean[c] && this.isOcean[nb[e]] ? this.cornerPsi[this.edgeCorner[e * 2]] - this.cornerPsi[this.edgeCorner[e * 2 + 1]] : 0;
    }
    // 表層の流速（セルの中心）：各辺の外向きの輸送を法線方向に足し合わせ、辺の長さと層の厚さで割る
    for (let c = 0; c < n; c++) {
      let ux = 0, uy = 0, uz = 0;
      if (this.isOcean[c]) for (let q = 0; q < 4; q++) {
        const e = c * 4 + q, o = e * 3, f = this.edgeFlux[e] / (this.edgeLen[e] * H_WIND) / 2;
        ux += f * this.tq[o]; uy += f * this.tq[o + 1]; uz += f * this.tq[o + 2];
      }
      w.current[c * 3] = ux; w.current[c * 3 + 1] = uy; w.current[c * 3 + 2] = uz;
    }
  }

  /** 安定条件（1回の移動 0.5 以下、小刻み最大50回）を tAdv の間で守るための輸送の縮小率 */
  advectionLimit(cap: Float64Array, tAdv: number) {
    const area = this.w.area;
    let cmax = 0;
    for (const c of this.oceanCells) {
      let out = 0;
      for (let q = 0; q < 4; q++) out += Math.max(0, this.edgeFlux[c * 4 + q] * MIXED_SHARE);
      cmax = Math.max(cmax, out / (cap[c] / (RHO_SEA * CP_SEA) * area[c]));
    }
    const need = Math.ceil(cmax * tAdv / 0.5);
    return need > 50 ? 50 / need : 1;
  }

  /** 熱の移流による加熱率 [W/m²]（今の温度から。地質の速さ用：30日の移流と同じ安定の縮小をかける） */
  computeHeatTendency(cap: Float64Array) {
    const w = this.w, nb = w.grid.neighbors, T = w.surfaceTemperature;
    this.heatTendency.fill(0);
    if (!this.active) return this.heatTendency;
    const limit = this.advectionLimit(cap, OCEAN_DT_MAX);
    this.transportLimit = limit;
    for (const c of this.oceanCells) for (let q = 0; q < 4; q++) {
      const e = c * 4 + q, j = nb[e];
      if (j < c) continue;
      const F = this.edgeFlux[e] * MIXED_SHARE * limit;
      if (F === 0) continue;
      const H = RHO_SEA * CP_SEA * F * (F > 0 ? T[c] : T[j]); // W（c → j）
      this.heatTendency[c] -= H / w.area[c]; this.heatTendency[j] += H / w.area[j];
    }
    return this.heatTendency;
  }

  /**
   * dt 秒ぶん、海水温と塩分を運ぶ（演算子分割、流束形式、上流差分。1回の移動を 0.5 以下に小刻み）。
   * advectHeat = false（地質の速さ）のときは熱は heatTendency として熱収支に渡し、ここでは塩分だけ進める。
   */
  step(dt: number, atm: Atmosphere, cap: Float64Array, advectHeat = true) {
    const w = this.w;
    w.oceanState[1] += dt;
    if (!this.active) return;
    this.accumulateCurl(dt);
    if (w.oceanState[1] - w.oceanState[0] >= SOLVE_INTERVAL || w.oceanState[0] === 0) {
      w.oceanState[0] = w.oceanState[1];
      this.solve();
    }
    const n = this.n, nb = w.grid.neighbors, area = w.area, T = w.surfaceTemperature, S = w.salinity;
    const tAdv = advectHeat ? dt : Math.min(dt, OCEAN_DT_MAX);
    // 小刻み：熱は混合層の熱容量、塩分は同じ厚さ（cap/ρc_p）で運ぶ
    let cmax = 0;
    for (const c of this.oceanCells) {
      let out = 0;
      for (let q = 0; q < 4; q++) out += Math.max(0, this.edgeFlux[c * 4 + q] * MIXED_SHARE);
      const h = cap[c] / (RHO_SEA * CP_SEA);
      cmax = Math.max(cmax, out / (h * area[c]));
      for (let q = 0; q < 4; q++) cmax = Math.max(cmax, 4 * K_SALT * this.wLap[c * 4 + q]);
    }
    // 小刻みは最大 50 回。それでも安定条件を超える（濃い大気で風応力がとても強い）ときは、輸送を縮めて安定を保つ（数値的な上限）
    const need = Math.ceil(cmax * tAdv / 0.5);
    const sub = Math.max(1, Math.min(50, need));
    const hstep = tAdv / sub;
    const limit = need > 50 ? 50 / need : 1;
    this.transportLimit = limit;
    // 塩分の淡水フラックス（蒸発 − 降水 − 川）[kg/m²/s]、全球の平均を引いて塩の総量を保存
    const fw = new Float64Array(n);
    let mean = 0, A = 0, Sm = 0;
    for (const c of this.oceanCells) {
      fw[c] = atm.evaporation[c] - w.precipitation[c] - w.riverMouth[c] / Math.max(1, dt) / area[c];
      mean += fw[c] * area[c]; A += area[c]; Sm += S[c] * area[c];
    }
    mean /= Math.max(1, A); Sm /= Math.max(1, A);
    let saltBefore = 0;
    for (const c of this.oceanCells) saltBefore += S[c] * area[c];
    // 小刻みごとに、刻みの始めの値から全部の辺の流束を計算してから一度に足す（ヤコビ型）。
    // 辺ごとにその場で足すと、流れ込みで膨らんだ値を次の辺の上流値に使ってしまい、単調性（新しい最大・最小を作らない）が壊れる
    const T0 = new Float64Array(n), S0 = new Float64Array(n), dT = new Float64Array(n), dS = new Float64Array(n);
    for (let s = 0; s < sub; s++) {
      for (const c of this.oceanCells) { T0[c] = T[c]; S0[c] = S[c]; dT[c] = 0; dS[c] = 0; }
      for (const c of this.oceanCells) for (let q = 0; q < 4; q++) {
        const e = c * 4 + q, j = nb[e];
        if (j < c || !this.isOcean[j]) continue;
        const F = this.edgeFlux[e] * MIXED_SHARE * limit;
        // 塩分：移流＋渦の混合（拡散）。熱：移流（advectHeat のとき）
        const hm = H_SALT;
        let salt = F * (H_SALT / (cap[c] / (RHO_SEA * CP_SEA))) * (F > 0 ? S0[c] : S0[j]) * hstep; // psu·m³（塩分の層 100 m を流れる分）
        salt -= limit * K_SALT * (S0[j] - S0[c]) * this.edgeLen[e] / this.dist[e] * hm * hstep;
        dS[c] -= salt; dS[j] += salt;
        if (advectHeat && F !== 0) {
          const H = RHO_SEA * CP_SEA * F * (F > 0 ? T0[c] : T0[j]) * hstep; // J
          dT[c] -= H; dT[j] += H;
        }
      }
      for (const c of this.oceanCells) {
        T[c] += dT[c] / (cap[c] * area[c]);
        // 濃縮・希釈：dS/dt = S·(E − P − R)/(ρH) を指数関数で解く（希釈しても負にならない）
        S[c] = (S[c] + dS[c] / (H_SALT * area[c])) * Math.exp(fw[c] / (RHO_SEA * H_SALT) * hstep);
      }
      // 塩の総量を厳密に保つ：増減した分を、塩分に比例して全体から戻す
      let after = 0;
      for (const c of this.oceanCells) after += S[c] * area[c];
      if (after > 0) { const k = saltBefore / after; for (const c of this.oceanCells) S[c] *= k; }
    }
    w.riverMouth.fill(0);
  }

  /** 南北の熱輸送 [W]（緯度 lat° を北向きに横切る海の輸送 × 上流の温度 × ρc_p） */
  heatTransport(latDeg: number) {
    const w = this.w, nb = w.grid.neighbors, T = w.surfaceTemperature, y0 = Math.sin(latDeg * Math.PI / 180);
    let s = 0;
    for (const c of this.oceanCells) for (let q = 0; q < 4; q++) {
      const e = c * 4 + q, j = nb[e];
      const F = this.edgeFlux[e] * MIXED_SHARE;
      if (F === 0) continue;
      const yc = w.grid.center[c * 3 + 1], yj = w.grid.center[j * 3 + 1];
      if (yc < y0 && yj >= y0) s += RHO_SEA * CP_SEA * F * (F > 0 ? T[c] : T[j]);
      else if (yc >= y0 && yj < y0) s -= RHO_SEA * CP_SEA * F * (F > 0 ? T[c] : T[j]);
    }
    return s;
  }

  stats() {
    const w = this.w;
    let maxPsi = 0, minPsi = 0, maxU = 0, sMin = Infinity, sMax = -Infinity, sMean = 0, A = 0;
    for (const c of this.oceanCells) {
      maxPsi = Math.max(maxPsi, w.streamfunction[c]); minPsi = Math.min(minPsi, w.streamfunction[c]);
      maxU = Math.max(maxU, Math.hypot(w.current[c * 3], w.current[c * 3 + 1], w.current[c * 3 + 2]));
      sMin = Math.min(sMin, w.salinity[c]); sMax = Math.max(sMax, w.salinity[c]); sMean += w.salinity[c] * w.area[c]; A += w.area[c];
    }
    return {
      active: this.active, gyreMax: maxPsi / 1e6, gyreMin: minPsi / 1e6, maxCurrent: maxU,
      heatNorth: this.active ? this.heatTransport(25) / 1e15 : 0, heatSouth: this.active ? -this.heatTransport(-25) / 1e15 : 0,
      salinityMin: A > 0 ? sMin : 0, salinityMax: A > 0 ? sMax : 0, salinityMean: A > 0 ? sMean / A : 0,
      iterations: this.lastIterations, residual: this.lastResidual, transportLimit: this.transportLimit
    };
  }

  /** 全球の塩の量 [psu·m³]（混合層の厚さ × 面積で重み付け） */
  saltContent(cap: Float64Array) {
    let s = 0;
    for (const c of this.oceanCells) s += this.w.salinity[c] * cap[c] / (RHO_SEA * CP_SEA) * this.w.area[c];
    return s;
  }
}

/** 海水の密度 [kg/m³]（線形の状態方程式） */
export function seawaterDensity(T: number, S: number) { return RHO_SEA * (1 - 2e-4 * (T - 283) + 7.6e-4 * (S - 35)); }

/** 面の局所座標 (i, j) が外から見て反時計回りか */
function faceIsCCW(g: WorldState['grid'], f: number) {
  const N = g.N, c = g.cell(f, Math.floor(N / 2), Math.floor(N / 2));
  const a = g.center.slice(c * 3, c * 3 + 3), b = g.center.slice(g.neighbors[c * 4] * 3, g.neighbors[c * 4] * 3 + 3), d = g.center.slice(g.neighbors[c * 4 + 2] * 3, g.neighbors[c * 4 + 2] * 3 + 3);
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
  const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return cr[0] * a[0] + cr[1] * a[1] + cr[2] * a[2] > 0;
}

