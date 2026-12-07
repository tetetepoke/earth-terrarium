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
  // 海氷も陸の雪と同じく、雲と大気が地表の反射率の変化を半分ほど隠す（惑星の反射率の地表への感度 約0.5：Donohoe & Battisti 2011。
  // Phase 2-5 で修正：以前は海氷だけ地表の反射率をそのまま惑星の反射率にしており、アイス・アルベド・フィードバックが約2倍強かった）
  return ice > 0 ? base + SNOW_MASKING * (Math.max(base, ALBEDO_ICE) - base) * Math.min(1, ice / 0.5) : base;
}

/**
 * セルの反射率：海は海氷、陸は積雪・氷河で上がる。
 * 陸の雪は、雲と大気が地表の反射率の変化を半分ほど隠す（惑星の反射率の地表への感度 約0.5, Donohoe & Battisti 2011）として、
 * 水当量 50 kg/m² で base + 0.5·(0.6 − base) に達する（惑星の反射率 base には今の地球の雪氷の分も平均として含まれるため控えめにする）。
 */
export const SNOW_MASKING = 0.5;

/**
 * 太陽の高さによる反射率の違い（Phase 2-6）。雲・海面・空気（レイリー散乱）の反射率は太陽が低いほど大きい。
 * 以前は惑星の反射率を全球で一様（0.294）にしていたため、日射の多い熱帯が反射しすぎ、高緯度は反射が足りず、
 * 全球が冷え、赤道と極の差も小さかった（docs/SIMULATION_MODELS.md §29）。
 * セルの反射率（雪氷を除く）= A₀ + γ·(μ̄ − μ*)。μ* はそのセルの日射で重みをつけた太陽高度の余弦の年平均 ⟨μ²⟩/⟨μ⟩、
 * μ̄ は μ* の日射で重みをつけた全球平均。全球で日射に重みをつけた平均は A₀ のまま（エネルギーの総量は変えずに配り直す）。
 * γ = 0.26：雲（光学的厚さ約10、Lacis & Hansen 1974 の μ 依存 約 −0.28/μ × 雲量 0.67）＋晴れた空のレイリー散乱（0.219/(1+0.816μ)）
 * ＋海面（Briegleb et al. 1986）を、雲による遮蔽を考えて足した見積もり（仮定を含む）。季節による μ* の変化は無視（年平均）。
 */
export const ZENITH_GAMMA = 0.26;
const zenithCache = new WeakMap<WorldState, Float64Array>();
/** 緯度 φ・地軸の傾き ε のときの、日射で重みをつけた cos(天頂角) の年平均 ⟨μ²⟩/⟨μ⟩ と、年平均の ⟨μ⟩（日射の重み） */
export function zenithMoments(phi: number, eps: number) {
  let m1 = 0, m2 = 0;
  const NL = 72, NH = 96;
  for (let i = 0; i < NL; i++) {
    const dec = Math.asin(Math.sin(eps) * Math.sin((i + 0.5) / NL * 2 * Math.PI));
    for (let j = 0; j < NH; j++) {
      const h = (j + 0.5) / NH * 2 * Math.PI - Math.PI;
      const mu = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h);
      if (mu > 0) { m1 += mu; m2 += mu * mu; }
    }
  }
  return { muStar: m1 > 0 ? m2 / m1 : 0, meanMu: m1 / (NL * NH) };
}
/** セルごとの雪氷を除く反射率 A₀ + γ(μ̄ − μ*)（世界ごとに一度だけ計算） */
export function baseAlbedoField(w: WorldState) {
  let f = zenithCache.get(w);
  if (f && f.length === w.grid.cellCount) return f;
  const n = w.grid.cellCount, eps = (w.params.axialTilt ?? 23.44) * Math.PI / 180;
  const mus = new Float64Array(n), wts = new Float64Array(n);
  const memo = new Map<number, { muStar: number; meanMu: number }>();
  let num = 0, den = 0;
  for (let c = 0; c < n; c++) {
    const sphi = Math.max(-1, Math.min(1, w.grid.center[c * 3 + 1]));
    const key = Math.round(sphi * 2000);
    let z = memo.get(key);
    if (!z) { z = zenithMoments(Math.asin(key / 2000), eps); memo.set(key, z); }
    mus[c] = z.muStar; wts[c] = z.meanMu * w.area[c];
    num += z.muStar * wts[c]; den += wts[c];
  }
  const mbar = den > 0 ? num / den : 0.6, A0 = w.params.surfaceAlbedo;
  f = new Float64Array(n);
  for (let c = 0; c < n; c++) f[c] = Math.min(0.9, Math.max(0.03, A0 + ZENITH_GAMMA * (mbar - mus[c])));
  zenithCache.set(w, f);
  return f;
}
export function surfaceAlbedo(w: WorldState, c: number) {
  const base = baseAlbedoField(w)[c];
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

  iceRate = new Float64Array(0);
  /**
   * 地質の速さ：直前の熱収支の刻みで凍る温度に留まった海のセルは、その時の熱の出入り（氷の増減の速さ）が続くとして、残りの seconds ぶん海氷を増減する
   * （上限は ICE_MAX と水深、下限 0。全球のエネルギーの監査には入れない：氷床の外挿と同じ長期近似）
   */
  advanceSeaIce(seconds: number) {
    const w = this.w;
    if (!(seconds > 0) || this.iceRate.length !== this.n) return;
    for (let c = 0; c < this.n; c++) {
      const r = this.iceRate[c]; if (!r || !(w.waterDepth[c] > 0)) continue;
      const cap = Math.min(ICE_MAX, w.waterDepth[c]);
      w.seaIce[c] = Math.min(cap, Math.max(0, w.seaIce[c] + r * seconds));
    }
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
    // 海氷：凍る温度に留まるあいだも、そのときの放射・熱輸送で熱は出入りし続ける。陰解法の解 Tn からの線形化で、
    // 凍る温度に固定したときの刻み全体のエネルギーの過不足は (C + D'·dt)(T_f − Tn)（D' = 4kσT³ + 隣への熱輸送の係数 = diag − C/dt）。
    // 以前は C(T_f − Tn) だけを氷に変えていたため、長い刻みでは氷のでき方・とけ方が刻みの数で決まった（Phase 2-5 で修正：docs/LIFE_ENGINE.md §32）
    const solidus = w.params.solidusTemperature;
    let latentExtra = 0;
    if (this.iceRate.length !== n) this.iceRate = new Float64Array(n);
    for (let c = 0; c < n; c++) {
      let t = this.next[c];
      const C = this.cap[c];
      const Ce = this.diag[c] * dt; // C + D'·dt
      if (w.surfaceState[c] === 1) {
        if (t < solidus) { w.magmaLatent[c] += C * (solidus - t); t = solidus; }
        else if (w.magmaLatent[c] > 0) { const back = Math.min(w.magmaLatent[c], C * (t - solidus)); w.magmaLatent[c] -= back; t -= back / C; }
      } else if (w.waterDepth[c] > 0) {
        const cap = Math.min(ICE_MAX, w.waterDepth[c]);
        const e0 = C * t - L_FUSION * RHO_ICE * w.seaIce[c], ice0 = w.seaIce[c];
        if (t < T_FREEZE_SEA && w.seaIce[c] < cap) {
          const E = Ce * (T_FREEZE_SEA - t);
          const dh = Math.min(E / (L_FUSION * RHO_ICE), cap - w.seaIce[c]);
          w.seaIce[c] += dh; t = T_FREEZE_SEA - (E - dh * L_FUSION * RHO_ICE) / Ce;
        } else if (t > T_FREEZE_SEA && w.seaIce[c] > 0) {
          const E = Ce * (t - T_FREEZE_SEA);
          const dh = Math.min(w.seaIce[c], E / (L_FUSION * RHO_ICE));
          w.seaIce[c] -= dh; t = T_FREEZE_SEA + (E - dh * L_FUSION * RHO_ICE) / Ce;
          if (w.seaIce[c] < 1e-9) w.seaIce[c] = 0;
        }
        latentExtra += (C * t - L_FUSION * RHO_ICE * w.seaIce[c] - e0) * w.area[c]; // 凍る温度に留まるあいだの放射・輸送の分
        // 凍る温度に留まった海氷の増減の速さ（m/s。地質の速さで残りの年数ぶん外挿する）
        this.iceRate[c] = Math.abs(t - T_FREEZE_SEA) < 1e-6 ? (w.seaIce[c] - ice0) / dt : 0;
      }
      T[c] = t;
    }
    emitted -= latentExtra / dt; // 凍る温度に留まるあいだに出入りした熱は、放射・輸送で出入りしたものとして数える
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
