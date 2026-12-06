import { Rng, type RngState } from './rng';
import { OXIDES, CONTINENTAL_CRUST_OXIDES, OCEANIC_CRUST_OXIDES } from './planet';
import { interiorAt } from './interior';
import { applyIsostasy, type WorldState } from './world';
import type { HistoryEvent } from './history';

/**
 * 地殻・地質エンジン（Phase 1-3）：プレートテクトニクスの簡略モデル。
 *
 * ■ プレートの持ち方
 * 各プレートは「自分といっしょに動く座標系」の上に、全セルと同じ格子の地殻データ（あり／なし・厚さ・大陸らしさ・年齢・岩石の種類）を持つ。
 * プレートの位置は回転（四元数）だけで表し、地表のセル c にどのプレートの地殻があるかは、回転を逆にたどって
 * プレート座標系のセルを引いて決める。地殻を毎回動かして写し直さないので、移動を重ねても形がにじまない。
 *
 * ■ 1ステップで起きること（dt 年）
 * 1. プレートを回転（オイラー極のまわり、速さは内部熱で変わる）。極は少しずつゆらぐ（乱数、状態は保存）
 * 2. 各セルの持ち主を決める：
 *    - 持ち主なし（プレートが離れた）→ 海嶺：新しい海洋地殻（玄武岩、年齢0）をつくる
 *    - 持ち主が2つ以上（プレートがぶつかった）→ 一番浮きやすい地殻（大陸 > 若い海洋 > 古い海洋）が上に残る
 *      ・下の地殻が海洋地殻 → 沈み込み（地殻を消す）。上のプレートに火山弧の地殻を加える（大陸地殻が育つ）
 *      ・下の地殻が大陸地殻 → 大陸衝突（厚さを上のプレートへ移す＝山脈。75 km を超えた分は周りへ広げる）
 * 3. ホットスポット（マントルに固定）の上の地殻に玄武岩を加える（火山島の列ができる）
 * 4. 海洋地殻の年齢を進める。表面の高さ＝アイソスタシー − 海洋底の熱沈降（Parsons & Sclater 1977）
 * 5. 海面を水の体積から決め直す。地震（境界の相対速度から）と火山の活動度を記録する
 *
 * ■ 収支：プレート座標系での地殻の体積を、生成（海嶺・火山弧・ホットスポット）と消滅（沈み込み）とで厳密に記録する。
 */
export const ROCK = { BASALT: 0, CONTINENTAL: 1, ARC: 2, METAMORPHIC: 3, SEDIMENT: 4 } as const;
export const ROCK_NAMES = ['玄武岩（海洋地殻）', '花崗岩〜安山岩（大陸地殻）', '安山岩（火山弧）', '変成岩（大陸衝突帯）', '堆積岩（川が運んだ岩くず）'];

export const V_OCEANIC = 0.06;     // m/年（海洋プレート：沈み込むスラブに引かれて速い）
export const V_CONTINENTAL = 0.025; // m/年（大陸が大きいプレートは遅い）
/** 沈み込む大陸性の成分のうち付加体として残る割合 */
export const ACCRETION = 0.3;
export const ARC_RATE = 0.4e-3;     // m/年（火山弧で加わる地殻の厚さ。世界の火山弧の生産量 約2〜3 km³/年 から）
export const HOTSPOT_RATE = 0.5e-3; // m/年
export const MAX_CRUST = 75000;     // m
export const MU = 3e10;             // Pa（剛性率）
export const RECURRENCE = 200;      // 年（特徴的地震のくり返し間隔：仮定）

export interface TectonicBudget {
  created: number;      // m³（海嶺）
  subducted: number;    // m³（沈み込み）
  subductedContinental: number; // m³（沈み込んだ地殻に含まれていた大陸性の成分：厚さ×大陸らしさ×面積）
  arc: number;          // m³（火山弧）
  hotspot: number;      // m³
  continental0: number; // m³（開始時の大陸地殻の体積：厚さ×大陸らしさ×面積）
  steps: number;
  time: number;         // 年
}

export interface PlateMeta {
  count: number;
  quat: number[];   // count×4（プレート座標系 → 地表）
  axis: number[];   // count×3（オイラー極、地表の座標系）
  speed: number[];  // count（極から90°の所の速さ m/年）
  hotspots: number[]; // h×3
  rng: RngState;
  budget: TectonicBudget;
  solidifiedCells: number;
}

export class Plates {
  readonly n: number;
  count: number;
  quat: Float64Array; axis: Float64Array; speed: Float64Array;
  owned: Uint8Array; thick: Float32Array; cont: Float32Array; age: Float32Array; rock: Uint8Array;
  hotspots: Float64Array;
  rng: Rng;
  budget: TectonicBudget;
  /** 直近ステップの統計 */
  last = { ridgeArea: 0, subductedArea: 0, collisions: 0, quakes: 0, maxMw: 0, magma: 0 };
  /** このステップで大陸衝突により上のプレートへ移った格子の組 [i, ti, …]（鉱床を一緒に動かすため） */
  merges: number[] = [];
  /** このステップで新しい海洋地殻ができたセル・火山弧の地殻が加わったセル */
  ridgeCells: number[] = [];
  arcCells: number[] = [];
  events: HistoryEvent[] = [];
  /** 各セルの持ち主（プレートと、そのプレート座標系のセル）。ちらつき防止に使うので保存する */
  claimP: Int32Array; claimL: Int32Array;

  constructor(readonly w: WorldState, meta?: PlateMeta, arrays?: { owned: Uint8Array; thick: Float32Array; cont: Float32Array; age: Float32Array; rock: Uint8Array; claimP?: Int32Array; claimL?: Int32Array }) {
    this.n = w.grid.cellCount;
    if (meta && arrays) {
      this.count = meta.count;
      this.quat = Float64Array.from(meta.quat); this.axis = Float64Array.from(meta.axis); this.speed = Float64Array.from(meta.speed);
      this.hotspots = Float64Array.from(meta.hotspots); this.rng = new Rng(meta.rng); this.budget = Object.assign({ subductedContinental: 0 }, meta.budget);
      this.owned = arrays.owned; this.thick = arrays.thick; this.cont = arrays.cont; this.age = arrays.age; this.rock = arrays.rock;
    } else {
      const init = initialPlates(w);
      this.count = init.count; this.quat = init.quat; this.axis = init.axis; this.speed = init.speed;
      this.owned = init.owned; this.thick = init.thick; this.cont = init.cont; this.age = init.age; this.rock = init.rock;
      this.hotspots = init.hotspots; this.rng = init.rng; this.budget = init.budget;
    }
    this.claimP = arrays?.claimP ?? new Int32Array(this.n).fill(-1);
    this.claimL = arrays?.claimL ?? new Int32Array(this.n).fill(-1);
  }

  meta(): PlateMeta {
    return { count: this.count, quat: [...this.quat], axis: [...this.axis], speed: [...this.speed], hotspots: [...this.hotspots], rng: this.rng.state(), budget: { ...this.budget }, solidifiedCells: 0 };
  }

  /** プレート p の、地表の方向 d での速度ベクトル [m/年] */
  velocity(p: number, d: ArrayLike<number>, factor: number): [number, number, number] {
    const R = this.w.params.planetRadius;
    const ax = this.axis[p * 3], ay = this.axis[p * 3 + 1], az = this.axis[p * 3 + 2];
    const om = this.speed[p] / R * factor;
    return [om * (ay * d[2] - az * d[1]) * R, om * (az * d[0] - ax * d[2]) * R, om * (ax * d[1] - ay * d[0]) * R];
  }

  /** 大陸地殻の体積（プレート座標系、厚さ×大陸らしさ×面積） */
  continentalVolume() {
    let v = 0;
    const a = this.w.area;
    for (let p = 0; p < this.count; p++) for (let c = 0; c < this.n; c++) { const i = p * this.n + c; if (this.owned[i]) v += this.thick[i] * this.cont[i] * a[c]; }
    return v;
  }
  totalVolume() {
    let v = 0;
    const a = this.w.area;
    for (let p = 0; p < this.count; p++) for (let c = 0; c < this.n; c++) { const i = p * this.n + c; if (this.owned[i]) v += this.thick[i] * a[c]; }
    return v;
  }

  /** dt 年進める（地殻を動かし、地表の量を作り直す） */
  step(dt: number) {
    const w = this.w, n = this.n, g = w.grid, P = this.count;
    const interior = interiorAt(w.params, w.derived, w.simTime);
    const factor = interior.tectonicSpeed;
    const molten = w.surfaceState.reduce((s, v) => s + v, 0) > n / 2;
    this.last = { ridgeArea: 0, subductedArea: 0, collisions: 0, quakes: 0, maxMw: 0, magma: 0 };
    this.merges.length = 0; this.ridgeCells.length = 0; this.arcCells.length = 0;
    this.events = [];
    const solidify = this.solidify();
    if (molten) { this.budget.time += dt; if (solidify) this.rebuild(); return; }

    // 1. 回転
    for (let p = 0; p < P; p++) {
      // 極のゆらぎ（1ステップあたり最大 約0.3°×√(dt/1万年)、プレート運動の再編を表す仮定）
      const jitter = 0.005 * Math.sqrt(dt / 1e4);
      let ax = this.axis[p * 3] + (this.rng.next() - 0.5) * jitter, ay = this.axis[p * 3 + 1] + (this.rng.next() - 0.5) * jitter, az = this.axis[p * 3 + 2] + (this.rng.next() - 0.5) * jitter;
      const l = Math.hypot(ax, ay, az); ax /= l; ay /= l; az /= l;
      this.axis[p * 3] = ax; this.axis[p * 3 + 1] = ay; this.axis[p * 3 + 2] = az;
      const angle = this.speed[p] / w.params.planetRadius * factor * dt;
      const s = Math.sin(angle / 2), q = [Math.cos(angle / 2), ax * s, ay * s, az * s];
      const o = this.quat.subarray(p * 4, p * 4 + 4);
      const r = qmul(q, o);
      const rl = Math.hypot(r[0], r[1], r[2], r[3]);
      o[0] = r[0] / rl; o[1] = r[1] / rl; o[2] = r[2] / rl; o[3] = r[3] / rl;
    }

    // 2. 持ち主の判定（候補は自分と4近傍のプレート）
    const prev = w.plateId;
    const cands = new Int32Array(5);
    const area = w.area;
    let created = 0, subducted = 0, arc = 0;
    const subductCells: number[] = [];
    for (let c = 0; c < n; c++) {
      let nc = 0;
      const add = (p: number) => { if (p < 0) return; for (let k = 0; k < nc; k++) if (cands[k] === p) return; cands[nc++] = p; };
      add(prev[c]); for (let q = 0; q < 4; q++) add(prev[g.neighbors[c * 4 + q]]);
      let top = -1, topL = -1, topScore = -Infinity;
      const claims: [number, number][] = [];
      // 前のステップの持ち主は、自分の地殻がまだ 0.9 セル以内にあれば持ち主のまま（格子の離散化によるちらつきを防ぐ）
      const pp = this.claimP[c], pl = this.claimL[c];
      const sticky = pp >= 0 && pl >= 0 && this.owned[pp * n + pl] && this.near(pp, pl, c, 0.9);
      for (let k = 0; k < nc; k++) {
        const p = cands[k];
        const L = sticky && p === pp ? pl : this.local(p, g.center, c);
        if (this.owned[p * n + L]) {
          claims.push([p, L]);
          const i = p * n + L;
          const score = this.cont[i] * 1000 - this.age[i] / 1e6;
          if (score > topScore) { topScore = score; top = p; topL = L; }
        }
      }
      if (claims.length === 0) {
        // 海嶺：最初の候補のプレートに新しい海洋地殻
        const p = cands[0] >= 0 ? cands[0] : 0;
        const L = this.local(p, g.center, c);
        const i = p * n + L;
        this.owned[i] = 1; this.thick[i] = w.params.oceanicCrustThickness; this.cont[i] = 0; this.age[i] = 0; this.rock[i] = ROCK.BASALT;
        created += w.params.oceanicCrustThickness * area[L];
        this.last.ridgeArea += area[c];
        w.volcanism[c] = Math.max(w.volcanism[c], 0.4);
        this.ridgeCells.push(c);
        top = p; topL = L;
      } else if (claims.length > 1) {
        const ti = top * n + topL;
        for (const [p, L] of claims) {
          if (p === top) continue;
          const i = p * n + L;
          if (!this.owned[i]) continue;
          if (this.cont[i] < 0.5) {
            // 沈み込み。沈み込む地殻にのった大陸性の成分（堆積物など）の 30% は削り取られて上のプレートに付く（付加体：
            // Scholl & von Huene 2007・Clift & Vannucchi 2004 の、海溝に入る堆積物のうち付加される割合の世界平均の概数：Phase 1-10）
            const acc = ACCRETION * this.thick[i] * this.cont[i] * area[L];
            subducted += this.thick[i] * area[L] - acc;
            this.budget.subductedContinental += this.thick[i] * this.cont[i] * area[L] - acc;
            if (acc > 0) {
              const dha = acc / area[topL];
              this.cont[ti] = (this.cont[ti] * this.thick[ti] + 0.9 * dha) / (this.thick[ti] + dha);
              this.thick[ti] += dha;
            }
            this.owned[i] = 0;
            this.last.subductedArea += area[c];
            subductCells.push(c);
            // 火山弧：上のプレートに大陸性の地殻を加える
            const dh = ARC_RATE * dt;
            this.cont[ti] = (this.cont[ti] * this.thick[ti] + dh) / (this.thick[ti] + dh);
            this.thick[ti] += dh;
            if (this.rock[ti] === ROCK.BASALT) this.rock[ti] = ROCK.ARC;
            arc += dh * area[topL];
            w.volcanism[c] = 1;
            this.arcCells.push(c);
          } else {
            // 大陸衝突：厚さを上へ移す
            const vol = this.thick[i] * area[L];
            const hTop = this.thick[ti];
            const addH = vol / area[topL];
            this.cont[ti] = (this.cont[ti] * hTop + this.cont[i] * addH) / (hTop + addH);
            this.thick[ti] = hTop + addH;
            this.rock[ti] = ROCK.METAMORPHIC;
            this.owned[i] = 0;
            this.merges.push(i, ti);
            this.last.collisions++;
          }
        }
      }
      this.claimP[c] = top; this.claimL[c] = topL;
    }

    // 3. ホットスポット
    let hot = 0;
    for (let h = 0; h < this.hotspots.length / 3; h++) {
      const c = g.cellAt(this.hotspots[h * 3], this.hotspots[h * 3 + 1], this.hotspots[h * 3 + 2]);
      const p = this.claimP[c], L = this.claimL[c];
      if (p < 0) continue;
      const i = p * n + L, dh = HOTSPOT_RATE * dt;
      this.cont[i] = this.cont[i] * this.thick[i] / (this.thick[i] + dh);
      this.thick[i] += dh;
      hot += dh * area[L];
      w.volcanism[c] = 1;
    }

    // 4. 年齢、厚すぎる地殻の広がり
    for (let i = 0; i < P * n; i++) if (this.owned[i]) this.age[i] += dt;
    this.relaxThickness();

    const b = this.budget;
    b.created += created; b.subducted += subducted; b.arc += arc; b.hotspot += hot; b.steps++; b.time += dt;
    this.last.magma = (created + arc + hot) / dt;
    this.rebuild();
    this.earthquakes(factor, subductCells);
  }

  /** 地表の方向 → プレート p の座標系でのセル */
  private local(p: number, centers: Float64Array, c: number) {
    const q = this.quat, o = p * 4;
    // 逆回転（共役）で地表の点をプレート座標系へ
    const v = qrot(q[o], -q[o + 1], -q[o + 2], -q[o + 3], centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]);
    return this.w.grid.cellAt(v[0], v[1], v[2]);
  }

  /** プレート p の座標系のセル L が、今ある地表のセル */
  cellOf(p: number, L: number) {
    const q = this.quat, o = p * 4, g = this.w.grid.center;
    const v = qrot(q[o], q[o + 1], q[o + 2], q[o + 3], g[L * 3], g[L * 3 + 1], g[L * 3 + 2]);
    return this.w.grid.cellAt(v[0], v[1], v[2]);
  }

  /** プレート p の座標系のセル L が、今、地表のセル c から何セル以内にあるか */
  private near(p: number, L: number, c: number, cells: number) {
    const q = this.quat, o = p * 4, g = this.w.grid.center;
    const v = qrot(q[o], q[o + 1], q[o + 2], q[o + 3], g[L * 3], g[L * 3 + 1], g[L * 3 + 2]);
    const dot = v[0] * g[c * 3] + v[1] * g[c * 3 + 1] + v[2] * g[c * 3 + 2];
    const lim = Math.cos(cells * Math.PI / 2 / this.w.grid.N);
    return dot > lim;
  }

  /**
   * 75 km を超えた地殻を、同じプレートの隣のセルへ広げる（重力による広がり＝高原の拡大の近似）。
   * 体積と大陸性の成分は保存する。最大 20 回くり返し、余りが残れば次のステップへ持ち越す。
   */
  private relaxThickness() {
    const n = this.n, g = this.w.grid, a = this.w.area;
    for (let it = 0; it < 20; it++) {
      let moved = false;
      for (let i = 0; i < this.count * n; i++) {
        if (!this.owned[i] || this.thick[i] <= MAX_CRUST) continue;
        const p = Math.floor(i / n), L = i - p * n;
        let nb: number[] = [];
        for (let q = 0; q < 4; q++) { const j = g.neighbors[L * 4 + q]; if (this.owned[p * n + j] && this.thick[p * n + j] < this.thick[i]) nb.push(j); }
        if (!nb.length) {
          // 同じプレートに薄い隣が無ければ、プレートの外側へ広げる（プレートが少し広がる）
          for (let q = 0; q < 4; q++) { const j = g.neighbors[L * 4 + q], k = p * n + j; if (!this.owned[k]) { this.owned[k] = 1; this.thick[k] = 0; this.cont[k] = this.cont[i]; this.age[k] = 0; this.rock[k] = ROCK.METAMORPHIC; nb.push(j); } }
          if (!nb.length) nb = [0, 1, 2, 3].map(q => g.neighbors[L * 4 + q]);
        }
        const excess = (this.thick[i] - MAX_CRUST) * a[L];
        this.thick[i] = MAX_CRUST;
        for (const j of nb) {
          const k = p * n + j, addH = excess / nb.length / a[j];
          this.cont[k] = this.thick[k] + addH > 0 ? (this.cont[k] * this.thick[k] + this.cont[i] * addH) / (this.thick[k] + addH) : this.cont[i];
          this.thick[k] += addH;
          this.rock[k] = ROCK.METAMORPHIC;
        }
        moved = true;
      }
      if (!moved) break;
    }
  }

  /** マグマオーシャンの固化：放出した熱が固化潜熱（10 km ぶん）に達したセルに、最初の玄武岩地殻をつくる */
  private solidify() {
    const w = this.w, n = this.n;
    const need = 4e5 * 3000 * 10000; // J/m²（固化潜熱 4×10⁵ J/kg × 密度 × 10 km）
    let any = false;
    for (let c = 0; c < n; c++) {
      if (w.surfaceState[c] !== 1 || w.magmaLatent[c] < need) continue;
      w.surfaceState[c] = 0;
      w.magmaLatent[c] -= need;
      const p = Math.max(0, w.plateId[c]);
      const L = this.local(p, w.grid.center, c), i = p * n + L;
      this.owned[i] = 1; this.thick[i] = 10000; this.cont[i] = 0; this.age[i] = 0; this.rock[i] = ROCK.BASALT;
      any = true;
    }
    return any;
  }

  /** プレートの地殻から地表のセルの量を作り直し、高さと海面を更新する */
  rebuild() {
    const w = this.w, n = this.n, P = this.count;
    const ρo = w.params.oceanicCrustDensity, ρc = w.params.continentalCrustDensity, ρm = w.params.mantleDensity;
    for (let c = 0; c < n; c++) {
      let p = this.claimP[c], L = this.claimL[c];
      if (p < 0 || !this.owned[p * n + L]) {
        // 判定前（初期化直後や固化直後）：持ち主を探す
        p = -1;
        for (let k = 0; k < P; k++) { const l = this.local(k, w.grid.center, c); if (this.owned[k * n + l]) { p = k; L = l; break; } }
        this.claimP[c] = p; this.claimL[c] = L;
      }
      if (w.surfaceState[c] === 1 || p < 0) { w.plateId[c] = p; continue; }
      const i = p * n + L, k = this.cont[i];
      w.plateId[c] = p;
      w.crustThickness[c] = this.thick[i];
      w.continentality[c] = k;
      w.crustAge[c] = this.age[i];
      w.rockType[c] = this.rock[i];
      w.crustDensity[c] = ρo + (ρc - ρo) * k;
      OXIDES.forEach((ox, q) => { w.rockOxides[c * OXIDES.length + q] = OCEANIC_CRUST_OXIDES[ox] + (CONTINENTAL_CRUST_OXIDES[ox] - OCEANIC_CRUST_OXIDES[ox]) * k; });
    }
    applyIsostasy(w, ρm);
    for (let c = 0; c < n; c++) { w.volcanism[c] *= 0.85; if (w.waterDepth[c] <= 0) w.seaIce[c] = 0; }
  }

  /** 地震：境界のセルで、隣のプレートとの相対速度から地震モーメントの割合を求め、最大のものを代表の地震として記録 */
  private earthquakes(factor: number, subductCells: number[]) {
    const w = this.w, g = w.grid, n = this.n;
    const subd = new Set(subductCells);
    let best = -1, bestM0 = 0;
    for (let c = 0; c < n; c++) {
      const p = w.plateId[c];
      let vr = 0;
      if (p >= 0) for (let q = 0; q < 4; q++) {
        const pj = w.plateId[g.neighbors[c * 4 + q]];
        if (pj < 0 || pj === p) continue;
        const d = g.center.subarray(c * 3, c * 3 + 3);
        const a = this.velocity(p, d, factor), b = this.velocity(pj, d, factor);
        vr = Math.max(vr, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
      }
      // 地震モーメント率 = μ × 断層面積 × すべり速度（沈み込み帯は幅 30 km、その他 15 km）
      const L = Math.sqrt(w.area[c]);
      const rate = MU * L * (subd.has(c) ? 30000 : 15000) * vr;
      w.seismicity[c] = w.seismicity[c] * 0.8 + rate * 0.2;
      if (rate > bestM0) { bestM0 = rate; best = c; }
    }
    if (best >= 0 && bestM0 > 0) {
      const M0 = bestM0 * RECURRENCE;
      const Mw = 2 / 3 * Math.log10(M0) - 6.07;
      const d = g.center.subarray(best * 3, best * 3 + 3);
      this.last.maxMw = Mw;
      this.last.quakes++;
      this.events.push({ time: w.simTime, kind: 'earthquake', cause: subd.has(best) ? 'プレートの沈み込み' : 'プレート境界のずれ', location: { lat: Math.asin(d[1]) * 180 / Math.PI, lon: Math.atan2(d[0], d[2]) * 180 / Math.PI }, magnitude: Math.round(Mw * 10) / 10 });
    }
  }
}

/** 初期のプレート配置（仮定）：シード付きの重み付きボロノイ分割、速さはプレートの大陸の割合で決める */
function initialPlates(w: WorldState) {
  const n = w.grid.cellCount, g = w.grid;
  const rng = Rng.fromSeed(w.seed, 'plates');
  const count = 9 + rng.int(5);
  const seeds: number[][] = [], weight: number[] = [];
  for (let p = 0; p < count; p++) {
    const z = rng.next() * 2 - 1, phi = rng.next() * 2 * Math.PI, r = Math.sqrt(1 - z * z);
    seeds.push([r * Math.cos(phi), z, r * Math.sin(phi)]);
    weight.push(0.6 + rng.next() * 0.9);
  }
  const pid = new Int16Array(n);
  for (let c = 0; c < n; c++) {
    let best = 0, bd = Infinity;
    for (let p = 0; p < count; p++) {
      const dot = g.center[c * 3] * seeds[p][0] + g.center[c * 3 + 1] * seeds[p][1] + g.center[c * 3 + 2] * seeds[p][2];
      const d = Math.acos(Math.max(-1, Math.min(1, dot))) / weight[p];
      if (d < bd) { bd = d; best = p; }
    }
    pid[c] = best;
  }
  const owned = new Uint8Array(count * n), thick = new Float32Array(count * n), cont = new Float32Array(count * n), age = new Float32Array(count * n), rock = new Uint8Array(count * n);
  const contArea = new Float64Array(count), plateArea = new Float64Array(count);
  for (let c = 0; c < n; c++) {
    const p = pid[c], i = p * n + c;
    owned[i] = 1; thick[i] = w.crustThickness[c]; cont[i] = w.continentality[c]; age[i] = w.crustAge[c];
    rock[i] = w.continentality[c] > 0.5 ? ROCK.CONTINENTAL : ROCK.BASALT;
    contArea[p] += w.continentality[c] * w.area[c]; plateArea[p] += w.area[c];
    w.plateId[c] = p;
    w.rockType[c] = rock[i];
  }
  const quat = new Float64Array(count * 4), axis = new Float64Array(count * 3), speed = new Float64Array(count);
  for (let p = 0; p < count; p++) {
    quat[p * 4] = 1;
    const z = rng.next() * 2 - 1, phi = rng.next() * 2 * Math.PI, r = Math.sqrt(1 - z * z);
    axis[p * 3] = r * Math.cos(phi); axis[p * 3 + 1] = z; axis[p * 3 + 2] = r * Math.sin(phi);
    const f = plateArea[p] > 0 ? contArea[p] / plateArea[p] : 0;
    speed[p] = V_OCEANIC + (V_CONTINENTAL - V_OCEANIC) * Math.min(1, f * 2);
  }
  const hn = 3 + rng.int(3), hotspots = new Float64Array(hn * 3);
  for (let h = 0; h < hn; h++) {
    const z = rng.next() * 2 - 1, phi = rng.next() * 2 * Math.PI, r = Math.sqrt(1 - z * z);
    hotspots[h * 3] = r * Math.cos(phi); hotspots[h * 3 + 1] = z; hotspots[h * 3 + 2] = r * Math.sin(phi);
  }
  let cv = 0;
  for (let c = 0; c < n; c++) cv += w.crustThickness[c] * w.continentality[c] * w.area[c];
  const budget: TectonicBudget = { created: 0, subducted: 0, subductedContinental: 0, arc: 0, hotspot: 0, continental0: cv, steps: 0, time: 0 };
  return { count, quat, axis, speed, owned, thick, cont, age, rock, hotspots, rng, budget };
}

function qmul(a: number[] | Float64Array, b: number[] | Float64Array) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]
  ];
}
/** 四元数 (w,x,y,z) でベクトルを回す */
function qrot(qw: number, qx: number, qy: number, qz: number, vx: number, vy: number, vz: number): [number, number, number] {
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}

/** 地表のセルが、プレートの境界のどの種類か（表示・API用）：0 内部, 1 離れる, 2 近づく, 3 すれちがう */
export function boundaryType(pl: Plates, c: number) {
  const w = pl.w, g = w.grid, p = w.plateId[c];
  if (p < 0) return 0;
  const d = g.center.subarray(c * 3, c * 3 + 3);
  for (let q = 0; q < 4; q++) {
    const j = g.neighbors[c * 4 + q], pj = w.plateId[j];
    if (pj < 0 || pj === p) continue;
    const a = pl.velocity(p, d, 1), b = pl.velocity(pj, d, 1);
    const dj = g.center.subarray(j * 3, j * 3 + 3);
    const nx = dj[0] - d[0], ny = dj[1] - d[1], nz = dj[2] - d[2], nl = Math.hypot(nx, ny, nz);
    const closing = ((a[0] - b[0]) * nx + (a[1] - b[1]) * ny + (a[2] - b[2]) * nz) / nl;
    const rel = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    if (Math.abs(closing) < rel * 0.4) return 3;
    return closing > 0 ? 2 : 1;
  }
  return 0;
}
