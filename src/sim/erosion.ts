import { YEAR } from './constants';
import type { Hydrology } from './hydrology';
import type { Plates } from './tectonics';
import { ROCK } from './tectonics';
import type { WorldState } from './world';

/**
 * 風化・侵食・堆積エンジン（Phase 1-8）。川と斜面が大地を削り、削られた岩くずを川が運んで湖や海の底にためる。
 *
 * - 川の侵食（河川の侵食則, stream power law）：E = K·Q^0.5·S [m/年]（Whipple & Tucker 1999 の形を、流域面積の代わりに流量で）
 *     Q = 川の流量 [m³/s]、S = 流れの行き先までの地表の勾配。K = 2×10⁻³（格子 約156 km の粗い勾配で、山地の侵食が
 *     約0.1〜1 mm/年になるよう合わせた値＝格子の大きさに依存する仮定）。凍った土地（0℃以下）は 1/4
 * - 斜面の拡散：隣との標高差に比例して岩くずが動く（κ = 2000 m²/年。格子のスケールでの有効な値＝仮定）
 * - 運搬と堆積：削った岩は川の流れの向きに沿って下流へ運ばれ、窪地（湖）があれば容量まで、残りは河口の海とその隣の海にたまる
 * - 地殻：侵食・堆積は地殻の厚さ（プレートの配列）を変える → アイソスタシーで、1 km 削ると地表は約 150 m だけ下がる（下から押し上げられる）
 * - 堆積物の厚さを記録し、堆積した所の岩石は「堆積岩」になる。大陸の岩くずは大陸の性質を運ぶ（三角州・大陸棚ができる）
 * - 保存則：削った体積 = たまった体積（テストで確認）
 *
 * 地質の速さ（1万年/秒・100万年/秒）でだけ計算する（1年/秒以下では 1 年に 1 mm 未満で、見えないため）。
 */
export const K_STREAM = 2e-3;       // m/年 / (m³/s)^0.5
export const KAPPA_HILL = 2000;     // m²/年
export const FROZEN_FACTOR = 0.25;

export class Erosion {
  readonly n: number;
  private dist: Float64Array; private edgeLen: Float64Array;
  /** 直前の刻みの侵食の速さ [m/年]（表示用） */
  readonly rate: Float32Array;
  budget = { eroded: 0, deposited: 0, lake: 0 };
  /** 直前のステップでセルにたまった厚さ [m]（鉱床が埋まる深さの計算に使う） */
  lastDeposit: Float32Array;
  last = { maxRate: 0, meanLandRate: 0 };

  constructor(readonly w: WorldState) {
    const g = w.grid, n = g.cellCount, R = w.params.planetRadius;
    this.n = n;
    this.dist = new Float64Array(n * 4); this.edgeLen = new Float64Array(n * 4);
    for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
      const j = g.neighbors[c * 4 + q];
      const cosA = Math.max(-1, Math.min(1, g.center[c * 3] * g.center[j * 3] + g.center[c * 3 + 1] * g.center[j * 3 + 1] + g.center[c * 3 + 2] * g.center[j * 3 + 2]));
      this.dist[c * 4 + q] = R * Math.acos(cosA);
      this.edgeLen[c * 4 + q] = 0.5 * (Math.sqrt(w.area[c]) + Math.sqrt(w.area[j]));
    }
    this.rate = w.erosionRate;
    this.lastDeposit = new Float32Array(this.n);
  }

  /**
   * dt 秒進める。hyd の流れの向きと流量（直前に計算したもの）を使い、plates の地殻の厚さを変えてから作り直す。
   * 返り値は動かした体積 [m³]。
   */
  step(dt: number, hyd: Hydrology, plates: Plates) {
    const w = this.w, n = this.n, area = w.area, nb = w.grid.neighbors, sea = w.seaLevel ?? 0;
    const years = dt / YEAR;
    this.lastDeposit.fill(0);
    if (years <= 0 || w.derived.molten) return 0;
    const land = (c: number) => w.waterDepth[c] <= 0 && w.surfaceState[c] !== 1;
    const h = (c: number) => w.surfaceHeight[c] - sea;
    const river = new Float64Array(n); // 川の侵食で削った厚さ [m]
    const hill = new Float64Array(n);  // 斜面の拡散による厚さの変化 [m]（全体の体積の和は 0）
    const dep = new Float64Array(n);   // 堆積した厚さ [m]
    let eroded = 0, maxRate = 0, sumRate = 0, landA = 0;
    this.rate.fill(0);
    // 1. 川の侵食
    for (let c = 0; c < n; c++) {
      if (!land(c)) continue;
      const r = hyd.receiver[c];
      if (r < 0) continue;
      const dist = this.distTo(c, r);
      const drop = h(c) - (land(r) ? h(r) : 0);
      if (drop <= 0 || dist <= 0) continue;
      const Q = w.discharge[c] / 1000; // m³/s
      let E = K_STREAM * Math.sqrt(Math.max(0, Q)) * drop / dist; // m/年（岩の厚さ）
      if (w.surfaceTemperature[c] < 273.15) E *= FROZEN_FACTOR;
      // 1刻みで行き先より低くならないよう、地表の低下（厚さ × (1 − ρc/ρm)）を落差の半分までに
      const iso = 1 - w.crustDensity[c] / w.params.mantleDensity;
      const dz = Math.max(0, Math.min(E * years, 0.5 * drop / Math.max(0.05, iso), w.crustThickness[c] - 1000));
      river[c] = dz;
      eroded += dz * area[c];
      this.rate[c] = dz / years;
      maxRate = Math.max(maxRate, this.rate[c]); sumRate += this.rate[c] * area[c]; landA += area[c];
    }
    // 2. 斜面の拡散（陸どうし。高い方から低い方へ）
    for (let c = 0; c < n; c++) {
      if (!land(c)) continue;
      for (let q = 0; q < 4; q++) {
        const j = nb[c * 4 + q];
        if (j < c || !land(j)) continue;
        const dh = h(c) - h(j);
        if (dh === 0) continue;
        const hi = dh > 0 ? c : j, lo = dh > 0 ? j : c;
        let V = KAPPA_HILL * Math.abs(dh) / this.dist[c * 4 + q] * this.edgeLen[c * 4 + q] * years; // m³
        V = Math.min(V, 0.125 * Math.abs(dh) * Math.min(area[hi], area[lo]), Math.max(0, w.crustThickness[hi] - river[hi] - 1000) * area[hi] * 0.25);
        hill[hi] -= V / area[hi]; hill[lo] += V / area[lo];
      }
    }
    // 3. 運搬：川の侵食で出た岩くずを上流から下流へ集め、湖（窪地）か海にためる
    const sed = new Float64Array(n); // m³
    for (let c = 0; c < n; c++) sed[c] = river[c] * area[c];
    let deposited = 0, toLake = 0;
    const order = hyd.drainageOrder();
    for (let i = order.length - 1; i >= 0; i--) {
      const c = order[i];
      if (sed[c] <= 0) continue;
      const capM = hyd.lakeCapacity(c) / 1000; // 窪地の深さ [m]
      if (capM > 0) {
        const take = Math.min(sed[c], capM * 0.5 * area[c]);
        dep[c] += take / area[c]; sed[c] -= take; deposited += take; toLake += take;
      }
      const r = hyd.receiver[c];
      if (r >= 0 && land(r)) sed[r] += sed[c];
      else if (r >= 0) deposited += this.depositOcean(r, sed[c], dep);
      else { dep[c] += sed[c] / area[c]; deposited += sed[c]; } // 出口のない窪地の底
      sed[c] = 0;
    }
    // 流れの向きを作り直す前に地形が変わり、処理順に入っていないセルに届いた岩くずは、その場にためる（体積を失わない）
    for (let c = 0; c < n; c++) if (sed[c] > 0) { dep[c] += sed[c] / area[c]; deposited += sed[c]; sed[c] = 0; }
    // 4. プレートの地殻に反映（まだプレートが一度も動いていない世界では、セルとプレートの対応を先に作る）
    const pn = plates.n;
    for (let c = 0; c < n; c++) if (plates.claimP[c] < 0 && w.surfaceState[c] !== 1) { plates.rebuild(); break; }
    for (let c = 0; c < n; c++) {
      const d = hill[c] + dep[c] - river[c];
      if (d === 0) continue;
      const p = plates.claimP[c], L = plates.claimL[c];
      if (p < 0) continue;
      const i = p * pn + L;
      if (!plates.owned[i]) continue;
      if (d > 0) {
        // 堆積：岩くずは陸（大陸）から来るので、大陸らしさを体積で混ぜ、岩石は堆積岩に
        const k0 = plates.cont[i], t0 = plates.thick[i];
        plates.cont[i] = (k0 * t0 + 0.9 * d) / (t0 + d);
        plates.thick[i] = t0 + d;
        if (d > 50) { plates.rock[i] = ROCK.SEDIMENT; w.rockType[c] = ROCK.SEDIMENT; }
        w.sediment[c] += d;
      } else {
        plates.thick[i] = Math.max(0, plates.thick[i] + d);
        w.sediment[c] = Math.max(0, w.sediment[c] + d);
      }
    }
    for (let c = 0; c < n; c++) this.lastDeposit[c] = Math.max(0, dep[c] + hill[c]);
    plates.rebuild();
    this.budget.eroded += eroded; this.budget.deposited += deposited; this.budget.lake += toLake;
    this.last = { maxRate, meanLandRate: landA > 0 ? sumRate / landA : 0 };
    return eroded;
  }

  private distTo(c: number, r: number) {
    const nb = this.w.grid.neighbors;
    for (let q = 0; q < 4; q++) if (nb[c * 4 + q] === r) return this.dist[c * 4 + q];
    return 0;
  }

  /** 河口の海のセルと、その隣の海のセルに岩くずを配る（半分を河口、残りを隣に等分） */
  private depositOcean(c: number, vol: number, dep: Float64Array) {
    const w = this.w, nb = w.grid.neighbors, area = w.area;
    const sea: number[] = [];
    for (let q = 0; q < 4; q++) { const j = nb[c * 4 + q]; if (w.waterDepth[j] > 0) sea.push(j); }
    const mine = sea.length > 0 ? 0.5 * vol : vol;
    dep[c] += mine / area[c];
    for (const j of sea) dep[j] += (vol - mine) / sea.length / area[j];
    return vol;
  }

  stats() {
    let sed = 0;
    for (let c = 0; c < this.n; c++) sed += this.w.sediment[c] * this.w.area[c];
    return { ...this.last, budget: this.budget, sedimentVolume: sed };
  }
}
