import { YEAR } from './constants';
import { ICE_DIFFUSIVITY } from './hydrology';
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
export const K_STREAM = 3e-4;       // m/年 / (m³/s)^0.5（Phase 1-10：水の重さで海が深く大陸が高くなったため、世界の川が海へ運ぶ土砂 約19 Gt/年＝約7 km³/年（Milliman & Syvitski 1992）に合う値に 2e-3 から変更）
export const KAPPA_HILL = 2000;     // m²/年
export const FROZEN_FACTOR = 0.25;

export class Erosion {
  readonly n: number;
  private dist: Float64Array; private edgeLen: Float64Array;
  /** 直前の刻みの侵食の速さ [m/年]（表示用） */
  readonly rate: Float32Array;
  budget = { eroded: 0, deposited: 0, lake: 0 };
  private cutBuf = new Float64Array(0);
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
    // 1b. 氷河の侵食（Phase 1-10）：E = K_G·u_b（Humphrey & Raymond 1994、K_G = 10⁻⁴）。底の滑り速さ u_b は氷の流れ
    //     （水循環エンジンと同じ拡散係数 D）から u = D·|∇(地表 + 氷)|/H。最大 5 mm/年
    for (let c = 0; c < n; c++) {
      if (!land(c) || w.glacier[c] < 100) continue;
      const H = w.glacier[c] / 917;
      const sc = h(c) + H;
      let slope = 0;
      for (let q = 0; q < 4; q++) {
        const j = nb[c * 4 + q];
        const sj = land(j) ? h(j) + w.glacier[j] / 917 : 0;
        slope = Math.max(slope, (sc - sj) / this.dist[c * 4 + q]);
      }
      const u = ICE_DIFFUSIVITY * YEAR * slope / Math.max(10, H); // m/年
      const E = Math.min(5e-3, 1e-4 * u);
      // 1刻みで周りより低い穴を掘らないよう、川と同じく地表の低下を「いちばん低い隣との岩の落差」の半分までに
      // （Phase 2-6 で修正：以前は地殻の厚さだけが上限で、氷河の多いセルを 1刻み（100万年）に 5 km 掘り、その穴に数十 km の堆積物がたまった）
      let low = h(c); for (let q = 0; q < 4; q++) { const j = nb[c * 4 + q]; low = Math.min(low, land(j) ? h(j) : 0); }
      const iso = 1 - w.crustDensity[c] / w.params.mantleDensity;
      const dz = Math.max(0, Math.min(E * years, 0.5 * Math.max(0, h(c) - low - river[c] * Math.max(0.05, iso)) / Math.max(0.05, iso), w.crustThickness[c] - river[c] - 1000));
      if (dz <= 0) continue;
      river[c] += dz; eroded += dz * area[c];
      this.rate[c] += dz / years;
      maxRate = Math.max(maxRate, this.rate[c]);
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
      else {
        // 出口のない窪地の底：窪地の深さの半分まではここにため、あふれた分は周りのセルへ広げる（1つのセルに積み上がり続けないように：Phase 1-10）
        const keep = Math.min(sed[c], Math.max(0, capM * 0.5 * area[c] - dep[c] * area[c]));
        dep[c] += keep / area[c];
        const rest = sed[c] - keep;
        if (rest > 0) { for (let q = 0; q < 4; q++) { const j = nb[c * 4 + q]; dep[j] += rest / 4 / area[j]; } }
        deposited += sed[c];
      }
      sed[c] = 0;
    }
    // 流れの向きを作り直す前に地形が変わり、処理順に入っていないセルに届いた岩くずは、その場にためる（体積を失わない）
    for (let c = 0; c < n; c++) if (sed[c] > 0) { dep[c] += sed[c] / area[c]; deposited += sed[c]; sed[c] = 0; }
    // 4. プレートの地殻に反映（まだプレートが一度も動いていない世界では、セルとプレートの対応を先に作る）
    const pn = plates.n;
    for (let c = 0; c < n; c++) if (plates.claimP[c] < 0 && w.surfaceState[c] !== 1) { plates.rebuild(); break; }
    // 体積を保存：削った量（実際に削れた分）と同じ体積だけをためる。セルの面積とプレートの格子の面積の違いも直す（Phase 1-10）
    const owner = (c: number) => { const p = plates.claimP[c], L = plates.claimL[c]; if (p < 0) return -1; const i = p * pn + L; return plates.owned[i] ? i : -1; };
    let removed = 0, wanted = 0;
    const cut = this.cutBuf.length === n ? this.cutBuf : (this.cutBuf = new Float64Array(n));
    cut.fill(0);
    for (let c = 0; c < n; c++) {
      const d = hill[c] + dep[c] - river[c];
      if (d >= 0) { if (d > 0 && owner(c) >= 0) wanted += d * w.area[c]; continue; }
      const i = owner(c);
      if (i < 0) continue;
      const L = plates.claimL[c];
      const dl = Math.max(-plates.thick[i], d * w.area[c] / w.area[L]);
      plates.thick[i] += dl; cut[c] = -dl;
      removed += -dl * w.area[L];
      plates.sed[i] = Math.max(0, plates.sed[i] + dl); // 削られた所は堆積物から先に減る（Phase 2-8：堆積物はプレートとともに動く）
    }
    // 削った量がためられる量（プレートに属するセルの堆積）より多いときは、多い分を削らなかったことにして戻す
    // （Phase 2-6 で修正：以前は倍率 removed/wanted が大きくなり、少数のセルに数十 km の堆積物が積もった。体積は保存）
    if (removed > wanted && removed > 0) {
      const back = (removed - wanted) / removed;
      for (let c = 0; c < n; c++) if (cut[c] > 0) { const i = owner(c); if (i >= 0) { plates.thick[i] += cut[c] * back; } }
      removed = wanted;
    }
    const scale = wanted > 0 ? removed / wanted : 0;
    for (let c = 0; c < n; c++) {
      const d = (hill[c] + dep[c] - river[c]) * scale;
      if (d <= 0) continue;
      const i = owner(c);
      if (i < 0) continue;
      const dl = d * w.area[c] / w.area[plates.claimL[c]];
      // 堆積：岩くずは陸（大陸）から来るので、大陸らしさを体積で混ぜ、岩石は堆積岩に
      const k0 = plates.cont[i], t0 = plates.thick[i];
      plates.cont[i] = (k0 * t0 + 0.9 * dl) / (t0 + dl);
      plates.thick[i] = t0 + dl;
      if (d > 50) { plates.rock[i] = ROCK.SEDIMENT; w.rockType[c] = ROCK.SEDIMENT; }
      plates.sed[i] += dl;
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
  /**
   * 河口の海に岩くずをためる。1つのセルにためられるのは、そのセルの水深（の 0.8 倍）までで（堆積する空間：Phase 1-10）、
   * あふれた分は沖の海のセルへ順に広げる（大陸棚・三角州が沖へ育つ）。それでも余れば河口のセルにためる（体積は失わない）
   */
  private depositOcean(c: number, vol: number, dep: Float64Array) {
    const w = this.w, nb = w.grid.neighbors, area = w.area;
    let left = vol;
    const seen = new Set<number>([c]);
    const queue = [c];
    for (let qi = 0; qi < queue.length && left > 0 && qi < 400; qi++) {
      const k = queue[qi];
      const room = Math.max(0, 0.8 * w.waterDepth[k] - dep[k]) * area[k];
      const put = Math.min(left, room);
      if (put > 0) { dep[k] += put / area[k]; left -= put; }
      for (let q = 0; q < 4; q++) { const j = nb[k * 4 + q]; if (!seen.has(j) && w.waterDepth[j] > 0) { seen.add(j); queue.push(j); } }
    }
    // 入りきらない分は、たどった海のセルとその周りの陸に同じ厚さで広げる（三角州・平野）。Phase 2-6 で修正：以前は河口の1セルに全部積み、
    // 閉じた小さな海で数十 km の堆積物の山ができた
    if (left > 0) {
      const spread = new Set<number>(seen);
      for (const k of seen) for (let q = 0; q < 4; q++) spread.add(nb[k * 4 + q]);
      let A = 0; for (const k of spread) A += area[k];
      for (const k of spread) dep[k] += left / A;
    }
    return vol;
  }

  stats() {
    let sed = 0;
    for (let c = 0; c < this.n; c++) sed += this.w.sediment[c] * this.w.area[c];
    return { ...this.last, budget: this.budget, sedimentVolume: sed };
  }
}
