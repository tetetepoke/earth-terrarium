import { YEAR } from './constants';
import { SOIL_MAX, type Atmosphere } from './atmosphere';
import { fillOceans, type WorldState } from './world';

/**
 * 水循環エンジン（Phase 1-5）。陸に降った水の行き先を追い、すべての水の量を保存する。
 *
 * - 雪：地上気温が 0℃ 未満なら降水は雪として積もる。0℃ を超えると積算温度法（度日法）で融ける
 *     融雪 = 3 kg/m²/日/K × (T_a − 273.15)、氷河の融解 = 7 kg/m²/日/K（Hock 2003 の典型値）
 * - 氷河・氷床：積雪が 1000 kg/m²（水当量 1 m）を超えた分は氷になる。氷は表面（標高＋氷の厚さ）の勾配に沿って
 *     拡散で流れ（D = 2.4×10⁷ m²/年、セル1つぶんを約1000年で流れる大きさ＝仮定）、海に接すると分離して海へ（カービング）
 * - 土壌：雨と融け水を最大 150 mm まで蓄える。あふれた分の 30% は地下水へ、70% は地表を流れる（仮定）
 * - 地下水：線形の貯水池（時定数 2 年）で少しずつ川へ出る（基底流）
 * - 川：窪地を埋めた地形（Priority-Flood+ε, Barnes et al. 2014 の考え方を自作）の流れの向きに沿って、上流から集めて海へ運ぶ
 *     （その刻みのうちに河口まで届くとする）。流量 = その刻みに通った水 ÷ 刻み
 * - 湖：窪地（埋める前の地形が埋めた後より低い所）には、流れてきた水が窪地の容量までたまる。湖面からは蒸発する（大気エンジン）
 *     窪地があふれると下流へ流れ、乾いた地域では湖が干上がる（流出のない湖が自然にできる）
 * - 海面：陸に雪・氷・湖・地下水としてたまった水の分だけ海の水が減る（約0.3 m ぶん変わるごとに海面と海岸線を計算し直す）
 * - 潜熱：雪が降ると凝固熱 L_f を放し、融けると吸収する → 熱収支へ
 *
 * 長い時間刻み（大気の水蒸気を dtA だけ進めたとき）は、陸の降水・蒸発の量を dt/dtA 倍して使い、
 * 増えた分は海とやりとりしたものとして数える（大気の水蒸気はほぼ釣り合っているとする長期近似）。
 */
export const L_FUSION_W = 3.34e5;       // J/kg
export const DDF_SNOW = 3 / 86400;       // kg/m²/s/K
export const DDF_ICE = 7 / 86400;
export const SNOW_TO_ICE = 1000;         // kg/m²
/** 塑性体の氷床の降伏応力 [Pa]（Paterson 1994 の 50〜150 kPa の下の方） */
export const NYE_TAU = 5e4;
export const ICE_DIFFUSIVITY = 2.4e7 / YEAR; // m²/s
export const RHO_ICE_GLACIER = 917;
export const GW_FRACTION = 0.3;
export const GW_TIME = 2 * YEAR;
export const REFILL_MASS = 1e17;         // kg（海面 約0.3 m）

export interface HydroBudget { toOcean: number; calving: number; longStepExtra: number; refills: number }

export class Hydrology {
  readonly n: number;
  /** 窪地を埋めた後の表面の高さ [m]（海面基準）と流れの行き先（海のセルの番号＝河口、−2 = 出口のない窪地の底） */
  readonly filled: Float64Array;
  readonly receiver: Int32Array;
  /** 上流から下流の順の逆（処理順） */
  private order: Int32Array;
  private orderLen = 0;
  readonly latent: Float64Array;
  budget: HydroBudget = { toOcean: 0, calving: 0, longStepExtra: 0, refills: 0 };
  /** 海面と海岸線を計算し直したら true（描画と熱容量の更新の合図） */
  seaChanged = false;
  private dist: Float64Array;
  private edgeLen: Float64Array;

  constructor(readonly w: WorldState) {
    const n = w.grid.cellCount, g = w.grid, R = w.params.planetRadius;
    this.n = n;
    this.iceAccum = new Float64Array(n); this.iceMelt = new Float64Array(n);
    this.filled = new Float64Array(n); this.receiver = new Int32Array(n); this.order = new Int32Array(n);
    this.latent = new Float64Array(n);
    this.dist = new Float64Array(n * 4); this.edgeLen = new Float64Array(n * 4);
    for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
      const j = g.neighbors[c * 4 + q];
      const cosA = Math.max(-1, Math.min(1, g.center[c * 3] * g.center[j * 3] + g.center[c * 3 + 1] * g.center[j * 3 + 1] + g.center[c * 3 + 2] * g.center[j * 3 + 2]));
      this.dist[c * 4 + q] = R * Math.acos(cosA);
      this.edgeLen[c * 4 + q] = 0.5 * (Math.sqrt(w.area[c]) + Math.sqrt(w.area[j]));
    }
    this.rebuild();
  }

  private isLand(c: number) { return this.w.waterDepth[c] <= 0 && this.w.surfaceState[c] !== 1; }

  /**
   * 地形が変わったら流れの向きを作り直す（Priority-Flood+ε）。
   * 海のセルを出発点に、低い順に陸へ広げる。広げた先は「広げてきたセル」へ流れ、埋めた高さは max(自分, 来た所 + ε)。
   * 取り出した順は上流が後になるので、その逆順に処理すれば上流から下流へ水を集められる。
   * 海になったセルにあった陸の水は海へ移す。
   */
  rebuild() {
    const w = this.w, n = this.n, nb = w.grid.neighbors, sea = w.seaLevel ?? 0;
    // 海になったセルの陸の水を海へ
    let moved = 0;
    for (let c = 0; c < n; c++) {
      if (this.isLand(c)) continue;
      const m = (w.snow[c] + w.glacier[c] + w.groundwater[c] + w.lake[c] + w.soilWater[c]) * w.area[c];
      if (m > 0) { moved += m; w.snow[c] = 0; w.glacier[c] = 0; w.groundwater[c] = 0; w.lake[c] = 0; w.soilWater[c] = 0; }
    }
    w.waterOffset[0] += moved; this.budget.toOcean += moved;
    const h = (c: number) => w.surfaceHeight[c] - sea;
    const heap = new MinHeap(n);
    const done = new Uint8Array(n);
    this.receiver.fill(-1);
    let anyOcean = false;
    for (let c = 0; c < n; c++) if (!this.isLand(c)) { done[c] = 1; this.filled[c] = Math.min(0, h(c)); anyOcean = true; for (let q = 0; q < 4; q++) { const j = nb[c * 4 + q]; if (this.isLand(j) && !done[j]) { done[j] = 1; this.filled[j] = Math.max(h(j), 0); this.receiver[j] = c; heap.push(j, this.filled[j]); } } }
    if (!anyOcean) {
      // 海がない惑星：いちばん低いセルを出口のない窪地の底にする
      let lo = 0; for (let c = 1; c < n; c++) if (h(c) < h(lo)) lo = c;
      done[lo] = 1; this.filled[lo] = h(lo); this.receiver[lo] = -2; heap.push(lo, this.filled[lo]);
    }
    let k = 0;
    while (heap.size > 0) {
      const c = heap.pop();
      this.order[k++] = c;
      for (let q = 0; q < 4; q++) {
        const j = nb[c * 4 + q];
        if (done[j]) continue;
        done[j] = 1;
        this.filled[j] = Math.max(h(j), this.filled[c] + 1e-3);
        this.receiver[j] = c;
        heap.push(j, this.filled[j]);
      }
    }
    this.orderLen = k;
    // 湖が窪地の容量を超えていたら（地形の変化で窪地が浅くなった）あふれた分は次の刻みで流す
  }

  /** 上流が後ろになる処理順（逆順にたどると上流から下流へ） */
  drainageOrder() { return this.order.subarray(0, this.orderLen); }

  /** 湖の容量 [kg/m²]（窪地の深さ × 水の密度 1000） */
  lakeCapacity(c: number) { return Math.max(0, this.filled[c] - (this.w.surfaceHeight[c] - (this.w.seaLevel ?? 0))) * 1000; }

  /** 陸の水の総量 [kg] */
  landWater() {
    const w = this.w;
    let s = 0;
    for (let c = 0; c < this.n; c++) s += (w.snow[c] + w.glacier[c] + w.groundwater[c] + w.lake[c] + w.soilWater[c]) * w.area[c];
    return s;
  }

  /**
   * dt 秒進める。atm は直前に dtA だけ進めた大気（陸の降水・蒸発の量を受け取る）。
   */
  step(dt: number, atm: Atmosphere) {
    const w = this.w, n = this.n, area = w.area;
    const dtA = atm.lastDtA > 0 ? atm.lastDtA : dt;
    const k = Math.max(1, dt / dtA);
    const runoff = new Float64Array(n);
    let extra = 0;
    this.latent.fill(0);
    for (let c = 0; c < n; c++) {
      if (!this.isLand(c)) continue;
      const ta = atm.airTemperature[c];
      let P = atm.landP[c] * k;
      // 長い刻み：残りの時間の蒸発（湖・土壌から、あるだけ）
      if (k > 1 && atm.landE[c] > 0) {
        const eX = Math.min((k - 1) * atm.landE[c], w.lake[c] + w.soilWater[c]);
        const fromLake = Math.min(eX, w.lake[c]); w.lake[c] -= fromLake; w.soilWater[c] = Math.max(0, w.soilWater[c] - (eX - fromLake)); // 丸めで負にしない（Phase 2-11）
        extra += eX * area[c];
      }
      extra -= (k - 1) * atm.landP[c] * area[c];
      let rain = 0, snowfall = 0, melt = 0;
      if (dt >= YEAR) {
        // 1年以上の刻み（地質の速さ）：年平均の気温だけでは夏の融解が無くなり雪がたまりすぎるので、季節の気温の変化
        // T(t) = T_年 + A·cos(2πt) を仮定して、正の積算温度（PDD）と、雪になる割合を解析的に求める（Phase 1-10）。
        // 季節の振幅（半分）A = 3 + 12·|sin φ|（陸）、3 + 4·|sin φ|（海に近い所を想定した値：陸の 0.3 倍の振れ）K
        // （観測：赤道 約1 K、グリーンランド・シベリア 約25〜40 K の年較差の概数）
        const sl = Math.abs(w.grid.center[c * 3 + 1]);
        const A = 3 + 12 * sl;
        const tm = ta - 273.15;
        let pddFrac: number, coldFrac: number; // PDD = pddFrac·A·年、雪の割合
        if (tm >= A) { pddFrac = tm / A; coldFrac = 0; }
        else if (tm <= -A) { pddFrac = 0; coldFrac = 1; }
        else { const ac = Math.acos(-tm / A); pddFrac = (tm * ac + Math.sqrt(A * A - tm * tm)) / (Math.PI * A); coldFrac = 1 - ac / Math.PI; }
        const pddKs = pddFrac * A * dt; // K·s
        snowfall = P * coldFrac; rain = P - snowfall;
        w.snow[c] += snowfall;
        const potS = DDF_SNOW * pddKs;
        const m = Math.min(w.snow[c], potS);
        w.snow[c] -= m; melt += m;
        const potIce = DDF_ICE * pddKs * (1 - m / Math.max(1e-30, potS));
        this.iceMelt[c] = DDF_ICE * pddKs / dt;
        if (w.glacier[c] > 0) { const mi = Math.min(w.glacier[c], potIce); w.glacier[c] -= mi; melt += mi; }
      } else {
      if (ta < 273.15) { w.snow[c] += P; snowfall = P; } else rain = P;
      if (ta > 273.15) {
        const pot = DDF_SNOW * (ta - 273.15) * dt;
        const m = Math.min(w.snow[c], pot);
        w.snow[c] -= m; melt += m;
        if (w.snow[c] <= 0) {
          // 氷が無くても「融かせる量」は記録する（長い刻みで氷が広がった所の融解に使う）
          const potIce = DDF_ICE * (ta - 273.15) * dt * (1 - m / Math.max(1e-30, pot));
          this.iceMelt[c] = potIce / dt;
          if (w.glacier[c] > 0) { const mi = Math.min(w.glacier[c], potIce); w.glacier[c] -= mi; melt += mi; }
        } else this.iceMelt[c] = 0;
      } else this.iceMelt[c] = 0;
      }
      P = 0;
      this.iceAccum[c] = 0;
      if (w.snow[c] > SNOW_TO_ICE) { this.iceAccum[c] = (w.snow[c] - SNOW_TO_ICE) / dt; w.glacier[c] += w.snow[c] - SNOW_TO_ICE; w.snow[c] = SNOW_TO_ICE; }
      w.soilWater[c] += rain + melt;
      let over = 0;
      if (w.soilWater[c] > SOIL_MAX) { over = w.soilWater[c] - SOIL_MAX; w.soilWater[c] = SOIL_MAX; }
      w.groundwater[c] += GW_FRACTION * over;
      const base = w.groundwater[c] * (1 - Math.exp(-dt / GW_TIME));
      w.groundwater[c] -= base;
      runoff[c] = (1 - GW_FRACTION) * over + base;
      this.latent[c] = L_FUSION_W * (snowfall - melt) / dt;
    }
    this.budget.longStepExtra += extra;
    // 氷河の流れ（表面の勾配の拡散）と、海へのカービング
    const calved = this.flowIce(dt);
    // 川：上流（取り出し順の後ろ）から下流へ集める
    const water = new Float64Array(n); // kg
    let toOcean = 0;
    for (let c = 0; c < n; c++) water[c] = runoff[c] * area[c];
    w.discharge.fill(0);
    for (let i = this.orderLen - 1; i >= 0; i--) {
      const c = this.order[i];
      let q = water[c];
      // 窪地なら湖にためる
      const cap = this.lakeCapacity(c);
      if (cap > 0 || this.receiver[c] === -2) {
        const room = this.receiver[c] === -2 ? Infinity : Math.max(0, cap - w.lake[c]) * area[c];
        const take = Math.min(room, q);
        w.lake[c] += take / area[c]; q -= take;
      }
      // 地形の変化で容量を超えた湖の水は流す
      if (cap >= 0 && this.receiver[c] !== -2 && w.lake[c] > cap) { q += (w.lake[c] - cap) * area[c]; w.lake[c] = cap; }
      w.discharge[c] = q / dt;
      const r = this.receiver[c];
      if (r >= 0 && this.isLand(r)) water[r] += q;
      else if (r !== -2) { toOcean += q; if (r >= 0) w.riverMouth[r] += q; }
    }
    const flux = atm.lastOceanExchange + toOcean + calved + extra;
    w.waterOffset[0] += flux;
    this.budget.toOcean += toOcean; this.budget.calving += calved;
    this.seaChanged = false;
    this.refillIfNeeded();
  }

  /** 海面：一定量以上変わったら計算し直す */
  private refillIfNeeded() {
    const w = this.w;
    if (Math.abs(w.waterOffset[0] - w.waterOffset[1]) > REFILL_MASS) {
      w.waterOffset[1] = w.waterOffset[0];
      const gen = w.stats.generationMs;
      fillOceans(w); w.stats.generationMs = gen;
      this.budget.refills++;
      this.rebuild();
      this.seaChanged = true;
    }
  }

  /** 直前の刻みでの、氷になった雪の量と、融かせる氷の量 [kg/m²/s]（長い刻みの氷床の計算に使う） */
  readonly iceAccum: Float64Array = new Float64Array(0);
  readonly iceMelt: Float64Array = new Float64Array(0);

  /**
   * 地質の速さの長い刻み（Phase 1-10）：気候は直前の100年の計算のまま、残りの年数ぶん氷床だけを進める。
   * dH/dt = 涵養（氷になる雪）− 融解。ただし氷の厚さは、氷床の縁からの距離 x で決まる「塑性体の氷床」の厚さ
   *   H_max = √(2·τ₀·x / (ρ_氷·g))、τ₀ = 5×10⁴ Pa（Nye 1951；Paterson の氷河の物理。南極なら x ≈ 2000 km で約4.7 km）
   * を超えない（超えた分は流れて縁で融けるか海に分離したとして海へ戻す）。縁 = 涵養より融解が多いセル・海に接するセル。
   * 増えた氷の水は海から取り、戻した分は海へ（水の総量は保存）。
   * これまでは1刻みあたり100年分しか氷床を進めなかったため、刻みの長さで氷の量が大きく変わっていた
   */
  advanceIce(seconds: number) {
    const w = this.w, n = this.n, area = w.area, nb = w.grid.neighbors;
    if (seconds <= 0) return 0;
    let any = false;
    for (let c = 0; c < n; c++) if (this.iceAccum[c] > 0 || w.glacier[c] > 0) { any = true; break; }
    if (!any) return 0;
    // 縁からの距離（m）
    const dist = new Float64Array(n).fill(Infinity), queue: number[] = [];
    for (let c = 0; c < n; c++) {
      const accum = this.isLand(c) && this.iceAccum[c] - this.iceMelt[c] > 0;
      if (!accum) { dist[c] = 0; queue.push(c); }
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const c = queue[qi];
      for (let q = 0; q < 4; q++) { const j = nb[c * 4 + q], d = dist[c] + this.dist[c * 4 + q]; if (d < dist[j]) { dist[j] = d; queue.push(j); } }
    }
    const g = w.derived.gravity;
    let gained = 0, returned = 0;
    for (let c = 0; c < n; c++) {
      if (!this.isLand(c)) continue;
      const b = this.iceAccum[c] - (w.glacier[c] > 0 || this.iceAccum[c] > 0 ? this.iceMelt[c] : 0);
      const cap = Math.sqrt(2 * NYE_TAU * Math.max(0, dist[c]) / (RHO_ICE_GLACIER * g)) * RHO_ICE_GLACIER; // kg/m²
      let nh = Math.max(0, w.glacier[c] + b * seconds);
      if (nh > cap && b > 0) { returned += (nh - Math.max(cap, w.glacier[c])) * area[c]; nh = Math.max(cap, w.glacier[c]); }
      gained += (nh - w.glacier[c]) * area[c];
      w.glacier[c] = nh;
    }
    w.waterOffset[0] -= gained;
    this.budget.calving += returned;
    this.refillIfNeeded();
    return gained;
  }

  /** 氷河の流れ。返り値は海へ流れ出た氷 [kg] */
  private flowIce(dt: number) {
    const w = this.w, n = this.n, nb = w.grid.neighbors, area = w.area, sea = w.seaLevel ?? 0;
    let any = false;
    for (let c = 0; c < n; c++) if (w.glacier[c] > 0) { any = true; break; }
    if (!any) return 0;
    const dmin = 1e5;
    const maxStable = 0.2 * dmin * dmin / ICE_DIFFUSIVITY;
    const sub = Math.min(20, Math.max(1, Math.ceil(dt / maxStable)));
    const h = dt / sub;
    // 小刻みの数を 20 に抑えるため、長い刻みでは拡散係数を下げる（安定条件を守る）
    const D = Math.min(ICE_DIFFUSIVITY, 0.2 * dmin * dmin / h);
    let calved = 0;
    const H = w.glacier; // kg/m²
    for (let s = 0; s < sub; s++) {
      for (let c = 0; c < n; c++) {
        if (H[c] <= 0 || !this.isLand(c)) continue;
        const sc = (w.surfaceHeight[c] - sea) + H[c] / RHO_ICE_GLACIER;
        for (let q = 0; q < 4; q++) {
          const j = nb[c * 4 + q];
          const land = this.isLand(j);
          const sj = land ? (w.surfaceHeight[j] - sea) + H[j] / RHO_ICE_GLACIER : 0;
          if (sc <= sj) continue;
          // 下り勾配の向きにだけ流す（上流のセルの氷を使う上流差分）。量は氷の厚さの 1/4 まで
          let F = D * h * (sc - sj) / this.dist[c * 4 + q] * this.edgeLen[c * 4 + q] * RHO_ICE_GLACIER; // kg
          F = Math.min(F, 0.25 * H[c] * area[c]);
          H[c] -= F / area[c];
          if (land) H[j] += F / area[j]; else calved += F;
        }
      }
    }
    return calved;
  }

  stats() {
    const w = this.w;
    let snow = 0, ice = 0, lake = 0, gw = 0, soil = 0, maxQ = 0, lakeArea = 0, snowArea = 0;
    for (let c = 0; c < this.n; c++) {
      const a = w.area[c];
      snow += w.snow[c] * a; ice += w.glacier[c] * a; lake += w.lake[c] * a; gw += w.groundwater[c] * a; soil += w.soilWater[c] * a;
      if (w.discharge[c] > maxQ) maxQ = w.discharge[c];
      if (w.lake[c] > 100) lakeArea += a;
      if (w.snow[c] + w.glacier[c] > 10) snowArea += a;
    }
    const oceanArea = Math.max(1, w.stats.oceanArea);
    return { snow, ice, lake, groundwater: gw, soil, maxDischarge: maxQ / 1000, lakeArea, snowArea, seaLevelChange: w.waterOffset[0] / 1025 / oceanArea, budget: this.budget };
  }
}

/** 二分ヒープ（高さの小さい順。同じ高さはセル番号の小さい順にして結果を決定的にする） */
class MinHeap {
  private idx: Int32Array; private key: Float64Array; size = 0;
  constructor(cap: number) { this.idx = new Int32Array(cap); this.key = new Float64Array(cap); }
  private less(a: number, b: number) { return this.key[a] < this.key[b] || (this.key[a] === this.key[b] && this.idx[a] < this.idx[b]); }
  private swap(a: number, b: number) { const i = this.idx[a]; this.idx[a] = this.idx[b]; this.idx[b] = i; const k = this.key[a]; this.key[a] = this.key[b]; this.key[b] = k; }
  push(c: number, k: number) {
    let i = this.size++; this.idx[i] = c; this.key[i] = k;
    while (i > 0) { const p = (i - 1) >> 1; if (!this.less(i, p)) break; this.swap(i, p); i = p; }
  }
  pop() {
    const top = this.idx[0];
    this.size--;
    if (this.size > 0) {
      this.idx[0] = this.idx[this.size]; this.key[0] = this.key[this.size];
      let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < this.size && this.less(l, m)) m = l; if (r < this.size && this.less(r, m)) m = r; if (m === i) break; this.swap(i, m); i = m; }
    }
    return top;
  }
}
