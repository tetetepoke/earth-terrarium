import { YEAR } from './constants';
import type { Hydrology } from './hydrology';
import { LAPSE } from './atmosphere';
import type { Plates } from './tectonics';
import { ROCK, RHO_SED } from './tectonics';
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
/** 大陸縁の堆積（Phase 2-11）：埋める深さの上限（暴風時の波の届く深さの概数 約50 m：Allen & Allen 2013、仮定）と、
 *  海岸の格子のうち大陸縁（大陸棚＋斜面＋ライズの上部）として受ける帯の幅（大陸棚の平均幅 約80 km と斜面 数十 km の和の概数：Kennett 1982、仮定） */
export const D_FILL = 50;
export const W_MARGIN = 150e3;
export const FROZEN_FACTOR = 0.25;
/** 氷の熱伝導率 [W/m/K]（Cuffey & Paterson 2010）と、圧力による融点の下がり方 [K/m]（クラウジウス・クラペイロン、7.4×10⁻⁸ K/Pa × ρg） */
export const K_ICE = 2.1;
export const PMP_GRADIENT = 8.7e-4;
/**
 * 氷河の底が融点に届くか（Phase 2-9）：底が凍りついた氷河は滑らず、ほとんど削らない（Hallet et al. 1996、Cuffey & Paterson 2010 §7）。
 * 定常の熱伝導だけで見積もる：T_底 = T_表面 + G·H/k。融点は T_m = 273.15 − 8.7×10⁻⁴·H。氷の流れが運ぶ冷たさ（移流）は数えない（底を温かく見積もる側）。
 * 返り値は 0〜1：底が融点より 1 K 以上低いと 0、融点で 1（その間は線形）。
 */
export function warmBedFraction(tSurf: number, H: number, geoFlux: number) {
  const tBed = Math.min(tSurf, 273.15) + geoFlux * H / K_ICE, tm = 273.15 - PMP_GRADIENT * H;
  return Math.max(0, Math.min(1, 1 + (tBed - tm)));
}

export class Erosion {
  readonly n: number;
  private dist: Float64Array; private edgeLen: Float64Array;
  /** 直前の刻みの侵食の速さ [m/年]（表示用） */
  readonly rate: Float32Array;
  budget = { eroded: 0, deposited: 0, lake: 0, glacier: 0 };
  private cutBuf = new Float64Array(0);
  /** 直前のステップでセルにたまった厚さ [m]（鉱床が埋まる深さの計算に使う） */
  lastDeposit: Float32Array;
  last = { maxRate: 0, meanLandRate: 0, riverVolumeRate: 0, glacierVolumeRate: 0 };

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
    this.iceSpeed = new Float32Array(this.n);
  }

  /**
   * dt 秒進める。hyd の流れの向きと流量（直前に計算したもの）を使い、plates の地殻の厚さを変えてから作り直す。
   * 返り値は動かした体積 [m³]。
   */
  step(dt: number, hyd: Hydrology, plates: Plates, geoFlux = 0.087) {
    const w = this.w, n = this.n, area = w.area, nb = w.grid.neighbors, sea = w.seaLevel ?? 0;
    const years = dt / YEAR;
    this.lastDeposit.fill(0);
    if (years <= 0 || w.derived.molten) return 0;
    const land = (c: number) => w.waterDepth[c] <= 0 && w.surfaceState[c] !== 1;
    const h = (c: number) => w.surfaceHeight[c] - sea;
    const river = new Float64Array(n); // 川の侵食で削った厚さ [m]
    const hill = new Float64Array(n);  // 斜面の拡散による厚さの変化 [m]（全体の体積の和は 0）
    const dep = new Float64Array(n);   // 堆積した厚さ [m]
    let eroded = 0, maxRate = 0, sumRate = 0, landA = 0, glacierV = 0;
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
    // 1b. 氷河の侵食（Phase 1-10、Phase 2-9 で見直し）：E = K_G·u_b^0.65（Cook et al. 2020）。底の滑りの速さ u_b は、氷の釣り合いの流量から（下）
    const qIce = this.balanceFlux(hyd, land, h);
    for (let c = 0; c < n; c++) {
      if (!land(c) || w.glacier[c] < 100) continue;
      const H = w.glacier[c] / 917;
      // 氷の速さは釣り合いの速さ（Phase 2-9）：上流の涵養をすべて下流へ運ぶのに要る速さ u = q/(ρ·H·幅)（Budd & Warner 1996）。
      // 以前は氷の流れの拡散係数（2.4×10⁷ m²/年）×勾配/厚さで、物理的な速さ（グレンの流動則 約1〜100 m/年）の数十倍になり、
      // 氷河のあるセルのほとんどが上限 5 mm/年で削っていた。底が融点に届かない（凍りついた）氷河は滑らない
      const u = qIce[c] / (917 * H * Math.sqrt(area[c])) * YEAR * warmBedFraction(w.surfaceTemperature[c] - LAPSE * Math.max(0, h(c) + H), H, geoFlux); // m/年（表面の温度は氷の表面の高さの気温）
      this.iceSpeed[c] = u;
      // 侵食の速さ E = K_G·u^0.65（m/年、u は m/年。世界の 38 の氷河の観測からの当てはめ：Cook et al. 2020、R² = 0.54）。
      // Phase 2-9 で、以前の線形の E = 10⁻⁴·u（Humphrey & Raymond 1994、1つの氷河）から変えた。上限 5 mm/年はそのまま
      const E = Math.min(5e-3, 1e-4 * Math.pow(u, 0.65));
      // 1刻みで周りより低い穴を掘らないよう、川と同じく地表の低下を「いちばん低い隣との岩の落差」の半分までに
      // （Phase 2-6 で修正：以前は地殻の厚さだけが上限で、氷河の多いセルを 1刻み（100万年）に 5 km 掘り、その穴に数十 km の堆積物がたまった）
      let low = h(c); for (let q = 0; q < 4; q++) { const j = nb[c * 4 + q]; low = Math.min(low, land(j) ? h(j) : 0); }
      const iso = 1 - w.crustDensity[c] / w.params.mantleDensity;
      const dz = Math.max(0, Math.min(E * years, 0.5 * Math.max(0, h(c) - low - river[c] * Math.max(0.05, iso)) / Math.max(0.05, iso), w.crustThickness[c] - river[c] - 1000));
      if (dz <= 0) continue;
      river[c] += dz; eroded += dz * area[c]; glacierV += dz * area[c]; this.budget.glacier += dz * area[c];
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
    // Phase 2-11：質量を保存する。削った地殻の質量（堆積物は RHO_SED、結晶質の地殻はその密度）を、堆積物の密度 RHO_SED の体積としてためる
    // （以前は体積を保存したため、密度 2800 の岩が 2500 の堆積物になるたびに質量が約 1 割減った）。大陸性の成分も、削った物質の平均の割合でためる
    // （以前は大陸らしさ 0.9 で一律にためたため、大陸から削るたびに大陸性の成分が 1 割減り、海洋地殻から削ると増えた）
    let removed = 0, wanted = 0, removedM = 0, removedK = 0;
    const cut = this.cutBuf.length === n ? this.cutBuf : (this.cutBuf = new Float64Array(n));
    cut.fill(0);
    for (let c = 0; c < n; c++) {
      const d = hill[c] + dep[c] - river[c];
      if (d >= 0) { if (d > 0 && owner(c) >= 0) wanted += d * w.area[c]; continue; }
      const i = owner(c);
      if (i < 0) continue;
      cut[c] = Math.min(plates.thick[i], -d * w.area[c] / w.area[plates.claimL[c]]);
      removed += cut[c] * w.area[plates.claimL[c]];
    }
    // 削る量がためられる量（プレートに属するセルの堆積）より多いときは、その割合だけ削る（Phase 2-6 の考え方。Phase 2-11 で、削る前に割合を決めるように）
    const keepF = removed > wanted && removed > 0 ? wanted / removed : 1;
    removed = 0;
    const ρo = w.params.oceanicCrustDensity, ρc = w.params.continentalCrustDensity;
    for (let c = 0; c < n; c++) {
      if (cut[c] <= 0) continue;
      const i = owner(c), L = plates.claimL[c], A = w.area[L];
      const dl = cut[c] * keepF;
      const th = plates.thick[i], sd = Math.min(plates.sed[i], th), k = plates.cont[i];
      const kc = th - sd > 1e-9 ? Math.min(1, Math.max(0, (k * th - 0.9 * sd) / (th - sd))) : 0.9;
      const sPart = Math.min(sd, dl), xPart = dl - sPart; // 堆積物から先に削れる
      removedM += (sPart * RHO_SED + xPart * (ρo + (ρc - ρo) * kc)) * A;
      const dk = 0.9 * sPart + kc * xPart;
      removedK += dk * A;
      plates.cont[i] = th - dl > 1e-9 ? Math.min(1, Math.max(0, (k * th - dk) / (th - dl))) : 0;
      plates.thick[i] = th - dl;
      plates.sed[i] = Math.max(0, plates.sed[i] - sPart);
      removed += dl * A;
    }
    const depV = removedM / RHO_SED, depK = removed > 0 ? removedK / removed : 0.9;
    const scale = wanted > 0 ? depV / wanted : 0;
    let depositedV = 0;
    for (let c = 0; c < n; c++) {
      const d = (hill[c] + dep[c] - river[c]) * scale;
      if (d <= 0) continue;
      const i = owner(c);
      if (i < 0) continue;
      const dl = d * w.area[c] / w.area[plates.claimL[c]];
      const k0 = plates.cont[i], t0 = plates.thick[i];
      plates.cont[i] = (k0 * t0 + depK * dl) / (t0 + dl);
      plates.thick[i] = t0 + dl;
      if (d > 50) { plates.rock[i] = ROCK.SEDIMENT; w.rockType[c] = ROCK.SEDIMENT; }
      plates.sed[i] += dl;
      depositedV += dl * w.area[plates.claimL[c]];
    }
    { const L0 = plates.budget.crust; if (L0) { L0.erodedM += removedM; L0.depositedM += depositedV * RHO_SED; } }
    for (let c = 0; c < n; c++) this.lastDeposit[c] = Math.max(0, dep[c] + hill[c]);
    plates.rebuild();
    this.budget.eroded += eroded; this.budget.deposited += deposited; this.budget.lake += toLake;
    this.last = { maxRate, meanLandRate: landA > 0 ? sumRate / landA : 0, riverVolumeRate: (eroded - glacierV) / years, glacierVolumeRate: glacierV / years };
    return eroded;
  }

  /**
   * 氷の釣り合いの流量 [kg/s]（Phase 2-9）：正味の涵養（積雪から氷へ − 融解）を、氷の表面のいちばん低い隣へ上流から順に集める。
   * 融解の多い所では流量が減り、0 未満にはならない。海へ出た分は氷山（ここでは数えない）
   */
  private balanceFlux(hyd: Hydrology, land: (c: number) => boolean, h: (c: number) => number) {
    const w = this.w, n = this.n, nb = w.grid.neighbors;
    const q = this.qBuf.length === n ? this.qBuf : (this.qBuf = new Float64Array(n));
    q.fill(0); this.iceSpeed.fill(0);
    const ids: number[] = [];
    const sc = (c: number) => land(c) ? h(c) + w.glacier[c] / 917 : 0;
    for (let c = 0; c < n; c++) if (land(c) && w.glacier[c] > 0) ids.push(c);
    ids.sort((a, b) => sc(b) - sc(a) || a - b);
    for (const c of ids) {
      const b = (hyd.iceAccum[c] ?? 0) - (hyd.iceMelt[c] ?? 0);
      q[c] = Math.max(0, q[c] + b * w.area[c]);
      let lo = -1, sLo = sc(c);
      for (let k = 0; k < 4; k++) { const j = nb[c * 4 + k], s2 = sc(j); if (s2 < sLo) { sLo = s2; lo = j; } }
      if (lo >= 0 && land(lo) && w.glacier[lo] > 0) q[lo] += q[c];
    }
    return q;
  }
  private qBuf = new Float64Array(0);
  /** 直前の刻みの氷の底の滑りの速さ [m/年]（診断・表示用。Phase 2-9） */
  iceSpeed: Float32Array;

  private distTo(c: number, r: number) {
    const nb = this.w.grid.neighbors;
    for (let q = 0; q < 4; q++) if (nb[c * 4 + q] === r) return this.dist[c * 4 + q];
    return 0;
  }

  /**
   * 河口から海へ出た岩くずをためる（Phase 2-11 で作り直し）。
   *
   * 1. 大陸縁（三角州・大陸棚・大陸斜面・コンチネンタルライズ）：河口から、海岸のセル（陸と接する海）と大陸地殻の上の海（大陸らしさ 0.5 以上）を
   *    たどる（沿岸流で海岸に沿って広がる）。ためられる量は、波の届く深さ D_FILL まで埋めるのに要る体積に、堆積物の重さでの沈降を加えたもの
   *    （エアリーのアイソスタシー：水を堆積物に置き換えると (ρm − ρw)/(ρm − ρs) ≈ 2.8 倍の厚さが入る。Allen & Allen 2013 §9）。
   *    海岸のセルは格子（数百 km）より狭い大陸縁だけが受けるので、陸と接する辺ごとに幅 W_MARGIN の帯の面積の割合だけを使う（大陸地殻の上の海は全体）。
   * 2. 深海：入りきらない分は、たどった大陸縁から沖の海のセルへ広げ、水深の 0.8 倍まで（海底扇状地・遠洋の堆積物。以前の扱い）。
   * 3. それでも余れば、たどったセルとその周りに同じ厚さで広げる（体積は失わない）。
   * 以前（Phase 1-10〜2-10）は水深の 0.8 倍までを河口から順に埋めるだけで、沈降を数えず、浅い大陸棚はすぐ満ちて、岩くずの 98〜99% が海洋地殻の上
   * （＝いずれ沈み込む場所）にたまり、大陸の物質が深海へ流れ続けていた（docs/DEVELOPMENT_STATUS.md の既知の問題）。
   */
  private depositOcean(c: number, vol: number, dep: Float64Array) {
    const w = this.w, nb = w.grid.neighbors, area = w.area;
    const airy = (w.params.mantleDensity - 1025) / (w.params.mantleDensity - RHO_SED);
    let left = vol;
    const margin = (k: number) => {
      if (w.continentality[k] >= 0.5) return 1;
      let nl = 0; for (let q = 0; q < 4; q++) if (w.waterDepth[nb[k * 4 + q]] <= 0) nl++;
      return Math.min(1, nl * W_MARGIN / Math.sqrt(area[k]));
    };
    // 1. 大陸縁
    const seen = new Set<number>([c]);
    const queue = [c];
    for (let qi = 0; qi < queue.length && left > 0 && qi < 400; qi++) {
      const k = queue[qi];
      const room = Math.max(0, (w.waterDepth[k] - D_FILL) * airy * margin(k) - dep[k]) * area[k];
      const put = Math.min(left, room);
      if (put > 0) { dep[k] += put / area[k]; left -= put; }
      for (let q = 0; q < 4; q++) { const j = nb[k * 4 + q]; if (!seen.has(j) && w.waterDepth[j] > 0 && margin(j) > 0) { seen.add(j); queue.push(j); } }
    }
    this.toMargin += vol - left;
    if (left <= 0) return vol;
    // 2. 深海（大陸縁の沖）
    const deep: number[] = [];
    const seenD = new Set<number>(seen);
    for (const k of queue) for (let q = 0; q < 4; q++) { const j = nb[k * 4 + q]; if (!seenD.has(j) && w.waterDepth[j] > 0) { seenD.add(j); deep.push(j); } }
    for (let qi = 0; qi < deep.length && left > 0 && qi < 400; qi++) {
      const k = deep[qi];
      const room = Math.max(0, 0.8 * w.waterDepth[k] - dep[k]) * area[k];
      const put = Math.min(left, room);
      if (put > 0) { dep[k] += put / area[k]; left -= put; this.toDeep += put; }
      for (let q = 0; q < 4; q++) { const j = nb[k * 4 + q]; if (!seenD.has(j) && w.waterDepth[j] > 0) { seenD.add(j); deep.push(j); } }
    }
    // 3. 余り
    if (left > 0) {
      const spread = new Set<number>([...queue, ...deep]);
      for (const k of [...spread]) for (let q = 0; q < 4; q++) spread.add(nb[k * 4 + q]);
      let A = 0; for (const k of spread) A += area[k];
      for (const k of spread) dep[k] += left / A;
      this.toDeep += left;
    }
    return vol;
  }
  /** 累計：大陸縁にたまった体積・深海にたまった体積 [m³]（診断用。保存しない） */
  toMargin = 0; toDeep = 0;

  stats() {
    let sed = 0;
    for (let c = 0; c < this.n; c++) sed += this.w.sediment[c] * this.w.area[c];
    return { ...this.last, budget: this.budget, sedimentVolume: sed };
  }
}
