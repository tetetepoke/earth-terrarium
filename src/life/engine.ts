import { computeConditions, WATER, type Conditions, type LifeInputs } from './environment';
import { ELEMS, REACTIONS, SP, SPECIES, S_COUNT, arrhenius, decayRate, type Element, type Reaction } from './species';
import { DEFAULT_LAMBDA, HYPOTHESES, H_COUNT } from './hypotheses';
import { vesicleInfo, PROTO_PARAMS, type VesicleInfo } from './protocell';
import { Rng } from '../sim/rng';
import { Biosphere, BIO_PARAMS, BIO_DIAG, type BioEnv, type BioOptions } from './biosphere';

/**
 * 生命エンジン Phase 2-1：化学進化（無機物 → 有機物 → 生命の材料 → 短い重合体）。
 * - 環境エンジン（src/sim/）の状態は読むだけ。生命エンジンの状態は別の保存の領域（life）に持つ
 * - 乱数を使わない（同じ地球なら同じ結果、保存→復元しても同じ）。生命を決められた年代に出現させない（Phase 2-1 では生命は作らない）
 * - 物質の保存：元素（C・H・N・O・P・S）ごとに「生命エンジンの中の量 − 環境から取った量 + 環境に返した量 = 0」を毎回確かめる。
 *   環境の元素の量には（まだ）反映しない（有機物の炭素は環境の炭素に比べてとても少ない）
 *
 * 計算（どの刻みでも同じ式）：
 * 1. 供給（大気でできる HCN・HCHO は降水で、熱水の NH₃・脂肪酸、火山の H₂S、隕石の有機物）と一次の分解（加水分解・紫外線・熱水の循環・陸から海への流れ）を
 *    A(t+Δt) = A·e^(−kΔt) + (S/k)(1 − e^(−kΔt)) で解く（長い刻みでも定常へ近づく）
 * 2. 反応：反応の速さ r = k(T)·Π[反応物]^ν·（条件）から、反応の量 = 使える量 ×（1 − e^(−rΔt/使える量)）（反応物より多くは進まない）
 * 3. 海の中の混合（時定数 1000年で海全体の濃さへ）
 */
export const YEAR_S = 31557600;
export const HIST_MAX = 1000, HIST_K = 16;
/** 供給の仮定の値（感度分析のため変更できる） */
export const SRC = {
  HCN: 1e9,      // mol/年（中性の CO₂-N₂ 大気の雷：Chameides & Walker 1981 の桁。還元的な大気では最大 1000 倍＝10¹²：Zahnle 1986・Tian et al. 2011）
  HCHO: 1e10,    // mol/年（Pinto, Gladstone & Yung 1980 の光化学の桁。仮定）
  NH3: 1e9,      // mol/年 × 熱水の速さ（熱水での N₂ の還元：Brandes et al. 1998 の考え方。仮定）
  FA: 1e6,       // mol/年 × 熱水の速さ（フィッシャー・トロプシュ型の合成：McCollom, Ritter & Simoneit 1999。仮定）
  IMPACT_AA: 1e6,// mol/年 × 衝突の頻度の倍率（隕石・彗星で届くアミノ酸：Chyba & Sagan 1992 の範囲の下の方。現在の頻度のとき。仮定）
  IMPACT_BASE: 1e3, // mol/年 × 倍率（マーチソン隕石のアミノ酸と核酸塩基の比：Callahan et al. 2011 の桁。仮定）
  IMPACT_FA: 1e5,   // mol/年 × 倍率（マーチソン隕石の膜をつくる両親媒性の分子：Deamer 1985、Deamer & Pashley 1989。仮定）
  IMPACT_HCN: 1e8,  // mol/年 × 倍率（衝突の衝撃波で大気にできる HCN：Chyba & Sagan 1992、Parkos et al. 2018 の桁。仮定）
  H2S_FRACTION: 0.3, // 火山の硫黄のうち H₂S の割合（仮定）
  UV_REF: 15,    // W/m²（遮るもののない現在の太陽の紫外線 200〜300 nm の目安）
  HYDRO_CYCLE: 1e7, // 年（海の水が熱水の噴出孔を1回通る時間：Stribling & Miller 1987。そこで有機物は壊れる）
  MIX: 1000,     // 年（海の混合）
  RUNOFF: 10,    // 年（陸の水たまりから川で海へ）
  LAKE_OUT: 1000 // 年（湖から海へ）
};
/** 生命の保存領域の版：1 = Phase 2-1、2 = Phase 2-2（ledger 64・events・rep）、3 = Phase 2-3（生物圏：bio*・evFounder。版1・2も読める） */
export const LIFE_DOMAIN_VERSION = 7;
const L = { TAKEN: 0, RELEASED: 6, HAZARD: 12, LOGLAMBDA: 19, LAST: 26, HCOUNT: 27, INIT: 28, NEXT: 32, RNG: 40, RNG_INIT: 44, EVCOUNT: 45, LEN: 64 } as const;
/** 最初の自己複製系の記録（1行：時刻・セル・仮説・種類（0 代謝 1 RNA）・生きている(1)/途絶えた(0)・途絶えた時刻） */
export const EV_MAX = 64, EV_K = 6;
/** 表示の4番目の量を「原始細胞のできやすさ（自己複製系のいるセルは 1）」にする番号 */
export const PROTOCELL_CHANNEL = 100;
/** 表示の4番目の量を「生命の量（バイオマス）」にする番号 */
export const BIOMASS_CHANNEL = 101;
/** Phase 2-5 の表示：溶けた O₂・溶けた二価鉄・酸化鉄の堆積（累計）・地表の紫外線・好気性の生物の割合 */
export const O2_CHANNEL = 102, IRON_CHANNEL = 103, BIF_CHANNEL = 104, UV_CHANNEL = 105, AEROBE_CHANNEL = 106;
/** Phase 2-6：深層の O₂・海の硝酸 */
export const DEEP_O2_CHANNEL = 107, NO3_CHANNEL = 108, O2FLUX_CHANNEL = 109, PHOTO_CHANNEL = 110;
/** S12.21（表示だけ）：生息域（表層・深層・堆積物のどこに多いか）・系統の多様さ（実効の系統数） */
export const HABITAT_CHANNEL = 111, DIVERSITY_CHANNEL = 112;

/**
 * 生息域の表示の値（S12.21、表示だけ。計算の状態は読むだけ）。
 * 生命がいなければ 0。いれば、いちばん多い層 d（0 表層・1 深層・2 堆積物）とその層の割合 s（1/3〜1）を
 * v = (d + 0.05 + 0.9 × (s − 1/3)/(2/3)) / 3 にまとめる（シェーダーで d = floor(3v)、濃さ = fract(3v)）。
 * 同じ量の層は番号の小さい層を選ぶ（決定論的）。非有限・負の量は「無し」として数えない。
 */
export function habitatValue(b0: number, b1: number, b2: number) {
  const a = [b0, b1, b2].map(x => Number.isFinite(x) && x > 0 ? x : 0), t = a[0] + a[1] + a[2];
  if (!(t > 0)) return 0;
  let d = 0; for (let l = 1; l < 3; l++) if (a[l] > a[d]) d = l;
  const s = a[d] / t;
  return (d + 0.05 + 0.9 * Math.min(1, Math.max(0, (s - 1 / 3) / (2 / 3)))) / 3;
}

/**
 * 系統の多様さ（S12.21、表示だけ）：セルの系統ごとの生物量（3層の和）から実効の系統数 N₁ = exp(H)（H はシャノン指数、
 * Hill 1973 の次数1の多様度）。生命がいなければ 0、いれば 0.05 + 0.95 × min(1, log₂N₁ / 5)（N₁ = 1 → 0.05、32 以上 → 1）。
 */
export function effectiveLineages(bs: ArrayLike<number>) {
  let t = 0; for (let i = 0; i < bs.length; i++) { const x = bs[i]; if (Number.isFinite(x) && x > 0) t += x; }
  if (!(t > 0)) return 0;
  let h = 0; for (let i = 0; i < bs.length; i++) { const x = bs[i]; if (Number.isFinite(x) && x > 0) { const p = x / t; h -= p * Math.log(p); } }
  return Math.exp(h);
}
export function diversityValue(n1: number) { return n1 > 0 ? 0.05 + 0.95 * Math.min(1, Math.max(0, Math.log2(n1) / 5)) : 0; }
/**
 * 生命の表示の診断（S12.22、チャッピーの「S12.21 中間レビュー」項目1。読むだけ）：セルの各層 × 系統の生物量の値を調べ、
 * 非有限（NaN・±∞）や負の値を「生命なし」と区別して数える。表示（habitatValue・diversityValue）はそれらを 0 として塗るが、
 * ここでは件数を残す。n1 は表示の上限（32）で飽和させない生の実効の系統数（有効な値だけから）。
 */
export function lifeCellDiag(layerValues: ArrayLike<number>[], lineages: number, buf?: Float64Array) {
  const sums = buf && buf.length >= lineages ? buf : new Float64Array(lineages);
  let nonFinite = 0, negative = 0, total = 0;
  for (let j = 0; j < lineages; j++) {
    let b = 0;
    for (const L of layerValues) { const x = L[j]; if (!Number.isFinite(x)) nonFinite++; else if (x < 0) negative++; else b += x; }
    sums[j] = b; total += b;
  }
  // S12.23：一つ一つは有限でも、合計が overflow して非有限になれば不正（N₁ も計算できない）
  let overflow = 0; for (let j = 0; j < lineages; j++) if (!Number.isFinite(sums[j])) overflow++;
  if (!Number.isFinite(total)) overflow++;
  const state: 'none' | 'alive' | 'invalid' = nonFinite + negative + overflow > 0 ? 'invalid' : total > 0 ? 'alive' : 'none';
  return { state, nonFinite, negative, overflow, total, n1: overflow > 0 ? NaN : effectiveLineages(sums.subarray(0, lineages)) };
}
/** 熱水から出る二価鉄（mol/年、地殻の動きやすさ 1 のとき。現在の高温の熱水 約 10¹¹ mol/年の数倍：Elderfield & Schultz 1996・太古代の推定 Isley 1995 の桁。仮定） */
export const FE_HYD0 = 3e11;
/** 自己複製系が保てない温度（K）：知られている生物の上限 122 ℃（Takai et al. 2008）。原始の系の上限は分からない（仮定） */
export const REPLICATOR_TMAX = 395;

export interface PointChem {
  conditions: Record<string, number | string>;
  conc: { key: string; ja: string; molL: number }[];
  reactions: { key: string; ja: string; equation: string; ratePerYear: number; status: string; ref: string }[];
  hypotheses: { key: string; ja: string; score: number }[];
  stage: number;
  vesicle: VesicleInfo | null;
  replicator: { time: number; ja: string; kind: 'metabolism' | 'rna' } | null;
  life: ReturnType<Biosphere['cellInfo']>;
}

export class LifeEngine {
  readonly n: number;
  amounts: Float64Array;   // mol/m²（セル × 分子）
  ledger: Float64Array;    // 元素の出入り・仮説ごとの累積の起こりやすさ・Λ・時刻
  history: Float64Array;   // 化学進化の歴史（HIST_MAX × HIST_K）
  cond: Conditions | null = null;
  activity: Float32Array;  // 反応の量 mol/m²/年
  scores: Float32Array;    // セル × 仮説
  /** 最初の自己複製系の記録（EV_MAX × EV_K） */
  events: Float64Array;
  /** セルにいる自己複製系（events の行番号 + 1、いなければ 0） */
  rep: Float32Array;
  /** 原始細胞のできやすさ 0〜1（毎刻み計算） */
  protocell: Float32Array;
  /** 生物圏（Phase 2-3：個体群・代謝・遺伝・移動） */
  bio: Biosphere;
  /** 自己複製系の誕生ごとの、創始の系統 ID（0 = 個体群をつくれなかった） */
  founder: Float64Array;
  private area: Float64Array;
  private soil: Float32Array;
  last = { extent: {} as Record<string, number>, sources: {} as Record<string, number>, lambda: new Array(H_COUNT).fill(0) as number[] };

  constructor(n: number, area: ArrayLike<number>, fields?: Record<string, { type: string; data: Uint8Array }>, lineageCap?: number, bioOpts?: BioOptions) {
    this.n = n;
    this.area = Float64Array.from(area);
    this.amounts = new Float64Array(n * S_COUNT);
    this.ledger = new Float64Array(L.LEN);
    this.history = new Float64Array(HIST_MAX * HIST_K);
    this.activity = new Float32Array(n);
    this.soil = new Float32Array(n);
    this.scores = new Float32Array(n * H_COUNT);
    this.events = new Float64Array(EV_MAX * EV_K);
    this.rep = new Float32Array(n);
    this.protocell = new Float32Array(n);
    this.founder = new Float64Array(EV_MAX);
    this.bio = new Biosphere(n, this.area, fields, lineageCap, bioOpts);
    for (let h = 0; h < H_COUNT; h++) this.ledger[L.LOGLAMBDA + h] = Math.log10(DEFAULT_LAMBDA);
    if (fields) this.decode(fields);
    this.ledger[L.INIT] = 1;
  }

  get simTime() { return this.ledger[L.LAST]; }
  lambda(h: number) { return Math.pow(10, this.ledger[L.LOGLAMBDA + h]); }
  setLambda(h: number, v: number) { if (v > 0) { this.ledger[L.LOGLAMBDA + h] = Math.log10(v); this.cache = null; } }
  /** 仮説ごとの「仮定 Λ のもとで生命が生まれた確率」 */
  probability(h: number) { return 1 - Math.exp(-this.ledger[L.HAZARD + h]); }

  conc(c: number, s: number) {
    const k = this.cond; if (!k) return 0;
    return this.amounts[c * S_COUNT + s] / (k.depth[c] * 1000);
  }

  /** 元素ごとの保存の誤差（相対） */
  conservationError() {
    let worst = 0;
    for (let e = 0; e < 6; e++) {
      const el = ELEMS[e]; let inv = 0;
      for (let c = 0; c < this.n; c++) for (let s = 0; s < S_COUNT; s++) { const a = SPECIES[s].atoms[el]; if (a) inv += this.amounts[c * S_COUNT + s] * a * this.area[c]; }
      const taken = this.ledger[L.TAKEN + e], rel = this.ledger[L.RELEASED + e];
      const scale = Math.max(1e-30, taken);
      worst = Math.max(worst, Math.abs(inv - taken + rel) / scale);
    }
    return worst;
  }

  private take(atoms: Partial<Record<Element, number>>, mol: number) { for (let e = 0; e < 6; e++) { const a = atoms[ELEMS[e]]; if (a) this.ledger[L.TAKEN + e] += a * mol; } }
  private give(atoms: Partial<Record<Element, number>>, mol: number) { for (let e = 0; e < 6; e++) { const a = atoms[ELEMS[e]]; if (a) this.ledger[L.RELEASED + e] += a * mol; } }

  /**
   * 復元の直後に、表示と地点の情報に使う条件だけを計算する（状態は進めない。S12.17）。
   * 以前は Worker の復元のたびに step(1)（1 秒ぶん）を進めていたため、保存→復元を挟むと続きの計算が挟まない計算とずれた
   */
  prime(inp: LifeInputs) {
    const w = inp.world;
    for (let c = 0; c < this.n; c++) this.soil[c] = w.soilWater[c];
    if (!w.derived.molten) this.cond = computeConditions(inp, this.cond ?? undefined);
  }

  /**
   * 保存された生命のデータが、この格子の生命の状態として読めるか（S12.17）。読めなければ理由を返す。
   * decode は長さの合わない量を黙って読み飛ばす（版の違いの補い）ため、在庫（amounts）と台帳（ledger）が無い・長さが違うデータを
   * 「生命が最初から」として始めると、次の保存で保存済みの生命を消してしまう。復元ではこれで先に確かめる
   */
  static checkFields(n: number, fields: Record<string, { type: string; data: Uint8Array }>, version?: number): string | null {
    // S12.18（S12.17 レビュー）：バイト長だけでなく、型・数値の値域・版ごとの必須の項目を確かめる。
    // 版（保存領域 domains.life.version）が分からない保存（ファイルの書き出しの古いもの）は、データにある項目から版の下限を推定する
    // （ある項目の版より前の版の補いをしない＝現行の版の欠落を旧版の補いと混同しない）
    if (version !== undefined && !(Number.isInteger(version) && version >= 1 && version <= LIFE_DOMAIN_VERSION)) return `生命の保存領域の版 ${version} が 1〜${LIFE_DOMAIN_VERSION} でない`;
    const has = (k: string) => !!fields[k];
    let lv = version ?? 1;
    if (has('events') || has('rep')) lv = Math.max(lv, 2);
    if (has('evFounder') || has('bioSlot')) lv = Math.max(lv, 3);
    if (has('bioNT')) lv = Math.max(lv, 4);
    if (has('bioLayers')) lv = Math.max(lv, 6);
    const KIND: Record<string, 'Float64Array' | 'Float32Array'> = { amounts: 'Float64Array', ledger: 'Float64Array', history: 'Float64Array', events: 'Float64Array', evFounder: 'Float64Array', rep: 'Float32Array' };
    const read = (k: string): Float64Array | Float32Array | string | null => {
      const x = fields[k]; if (!x) return null;
      if (!(x.data instanceof Uint8Array)) return `${k} のデータがバイト列でない`;
      if (x.type !== KIND[k]) return `${k} の型 ${x.type} が ${KIND[k]} でない`;
      const w = KIND[k] === 'Float64Array' ? 8 : 4;
      if (x.data.byteLength % w !== 0) return `${k} の大きさ ${x.data.byteLength} バイトが ${w} の倍数でない`;
      const bytes = x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength);
      return w === 8 ? new Float64Array(bytes) : new Float32Array(bytes);
    };
    const finite = (k: string, a: ArrayLike<number>) => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return `${k} の ${i} 番目が数値でない（${a[i]}）`; return null; };
    // 在庫（amounts）：版1から必須。セル × 分子の長さ・有限・負でない
    const a = read('amounts');
    if (a === null) return '生命の在庫（amounts）がありません';
    if (typeof a === 'string') return a;
    if (a.length !== n * S_COUNT) return `生命の在庫の大きさが格子と合いません（${a.length * 8} バイト、期待 ${n * S_COUNT * 8}）`;
    { const e = finite('生命の在庫（amounts）', a); if (e) return e; }
    for (let i = 0; i < a.length; i++) if (a[i] < 0) return `生命の在庫（amounts）の ${i} 番目（セル ${Math.floor(i / S_COUNT)}・分子 ${i % S_COUNT}）が負（${a[i]}）`;
    // 台帳（ledger）：版1は 32、版2以降は 64（L.LEN）
    const l = read('ledger');
    if (l === null) return '生命の台帳（ledger）がありません';
    if (typeof l === 'string') return l;
    if (l.length === 0 || l.length > L.LEN) return `生命の台帳の大きさが不正です（${l.length * 8} バイト）`;
    if (lv >= 2 && l.length !== L.LEN) return `生命の台帳の長さ ${l.length} が版 ${lv} の ${L.LEN} と違う`;
    { const e = finite('生命の台帳（ledger）', l); if (e) return e; }
    // 化学進化の歴史（history）：版1から。版3以降は必須で長さも一致（それより前は長さの違いを補いとして読み飛ばす従来の扱い）
    const h = read('history');
    if (typeof h === 'string') return h;
    if (h === null && lv >= 3) return `版 ${lv} の必須の項目 history（化学進化の歴史）がありません`;
    if (h) { if (lv >= 3 && h.length !== HIST_MAX * HIST_K) return `history の長さ ${h.length} が ${HIST_MAX * HIST_K} と違う`; const e = finite('history', h); if (e) return e; }
    // 最初の自己複製系の記録（events）とセルの自己複製系（rep）：版2から必須
    const ev = read('events'), rp = read('rep');
    if (typeof ev === 'string') return ev;
    if (typeof rp === 'string') return rp;
    if (lv >= 2 && !ev) return `版 ${lv} の必須の項目 events（自己複製系の記録）がありません`;
    if (lv >= 2 && !rp) return `版 ${lv} の必須の項目 rep（セルの自己複製系）がありません`;
    if (ev) { if (ev.length !== EV_MAX * EV_K) return `events の長さ ${ev.length} が ${EV_MAX * EV_K} と違う`; const e = finite('events', ev); if (e) return e; }
    if (rp) {
      if (rp.length !== n) return `rep の長さ ${rp.length} がセルの数 ${n} と違う`;
      for (let c = 0; c < n; c++) if (!(Number.isInteger(rp[c]) && rp[c] >= 0 && rp[c] <= EV_MAX)) return `rep のセル ${c} の値 ${rp[c]} が 0〜${EV_MAX} の整数でない`;
    }
    // 創始の系統（evFounder）・生物圏：版3から必須
    const fd = read('evFounder');
    if (typeof fd === 'string') return fd;
    if (lv >= 3 && !fd) return `版 ${lv} の必須の項目 evFounder（創始の系統）がありません`;
    if (fd) {
      if (fd.length !== EV_MAX) return `evFounder の長さ ${fd.length} が ${EV_MAX} と違う`;
      for (let i = 0; i < fd.length; i++) if (!(Number.isSafeInteger(fd[i]) && fd[i] >= 0)) return `evFounder の ${i} 番目 ${fd[i]} が 0 以上の整数でない`;
    }
    const need: [number, string][] = [[3, 'bioSlot'], [3, 'bioLedger'], [4, 'bioNT'], [6, 'bioLayers'], [7, 'buriedCIdx'], [7, 'buriedCVal']];
    const miss = need.filter(([v, k]) => lv >= v && !has(k)).map(([, k]) => k);
    if (miss.length) return `版 ${lv} の生物圏の必須の項目がありません：${miss.join('、')}`;
    // 生物圏の中身（系統・遺伝の部品・在庫の値域・整合）は Biosphere の読み込みが検証する（壊れていれば例外）
    return null;
  }

  step(dtSeconds: number, inp: LifeInputs) {
    const w = inp.world, n = this.n, years = dtSeconds / YEAR_S;
    for (let c = 0; c < n; c++) this.soil[c] = w.soilWater[c];
    if (years <= 0) return;
    this.ledger[L.LAST] = w.simTime;
    if (w.derived.molten) return;
    const k = this.cond = computeConditions(inp, this.cond ?? undefined);
    const A = this.amounts, area = this.area;
    let totalArea = 0, rainSum = 0, hydroSum = 0, volcSum = 0;
    for (let c = 0; c < n; c++) {
      totalArea += area[c];
      rainSum += w.precipMean[c] * area[c];
      hydroSum += k.hydro[c] * area[c];
      volcSum += k.volcanic[c] * area[c];
    }
    // 供給（全球の量 mol/年 → セルへ）
    const fN2 = Math.min(1, (inp.composition.N2 ?? 0) / 0.78);
    const hasCO2 = (inp.composition.CO2 ?? 0) > 0 || inp.pCO2 > 0 ? 1 : 0;
    const ox = k.o2 < 1e-3 ? 1 : 0.01; // 酸素のある大気では HCN・HCHO はほとんどできない（すぐ酸化される。仮定）
    const P = {
      hcn: SRC.HCN * Math.pow(10, 3 * k.reducing) * fN2 * ox + SRC.IMPACT_HCN * inp.impactFlux * fN2 * ox,
      hcho: SRC.HCHO * (1 + 10 * k.reducing) * hasCO2 * ox,
      nh3: SRC.NH3 * inp.hydrothermalRate,
      h2s: inp.sulfurOutgas * SRC.H2S_FRACTION * (k.o2 < 1e-3 ? 1 : 0.01),
      fa: SRC.FA * inp.hydrothermalRate,
      aa: SRC.IMPACT_AA * inp.impactFlux, base: SRC.IMPACT_BASE * inp.impactFlux, faImpact: SRC.IMPACT_FA * inp.impactFlux
    };
    this.last.sources = { ...P };
    const src = new Float64Array(S_COUNT);
    const ocean: number[] = [];
    const prodOrgC = new Float64Array(n), prodN = new Float64Array(n), prodS = new Float64Array(n);
    // 川の行き着く先（海か、出口のない窪地）。陸の流出はそこへ運ぶ
    const end = this.riverEnds(inp.receiver, w.waterDepth);
    for (let c = 0; c < n; c++) {
      if (k.kind[c] === WATER.OCEAN || k.kind[c] === WATER.ICE) if (w.waterDepth[c] > 0) ocean.push(c);
      const rain = rainSum > 0 ? w.precipMean[c] * area[c] / rainSum : area[c] / totalArea;
      src.fill(0);
      src[SP.hcn] = P.hcn * rain; src[SP.hcho] = P.hcho * rain;
      if (hydroSum > 0) { src[SP.nh3] = P.nh3 * k.hydro[c] * area[c] / hydroSum; src[SP.fa] = P.fa * k.hydro[c] * area[c] / hydroSum; }
      if (volcSum > 0) src[SP.h2s] = P.h2s * k.volcanic[c] * area[c] / volcSum;
      src[SP.aa] = P.aa * area[c] / totalArea; src[SP.base] = P.base * area[c] / totalArea; src[SP.fa] += P.faImpact * area[c] / totalArea;
      prodOrgC[c] = (src[SP.hcho] + 2 * src[SP.aa] + 5 * src[SP.base] + 10 * src[SP.fa]) / area[c];
      prodN[c] = src[SP.nh3] / area[c]; prodS[c] = src[SP.h2s] / area[c];
      const T = k.T[c], isOcean = w.waterDepth[c] > 0;
      const mouth = end[c];
      const tOut = isOcean ? 0 : k.kind[c] === WATER.LAKE ? 1 / SRC.LAKE_OUT : 1 / SRC.RUNOFF;
      const canMove = !isOcean && mouth >= 0 && mouth !== c;
      for (let s = 0; s < S_COUNT; s++) {
        const sp = SPECIES[s], i = c * S_COUNT + s;
        const S = src[s] / area[c]; // mol/m²/年
        const kDec = decayRate(sp, Math.max(240, T));
        const kUV = sp.uvRate * k.uv[c] / SRC.UV_REF;
        const kHyd = isOcean ? inp.hydrothermalRate / SRC.HYDRO_CYCLE : 0;
        const kMove = canMove ? tOut : 0;
        const kt = kDec + kUV + kHyd + kMove;
        const a0 = A[i];
        let a1: number;
        if (kt * years > 1e-12) { const e = Math.exp(-kt * years); a1 = a0 * e + (S / kt) * (1 - e); }
        else a1 = a0 + S * years;
        if (S > 0) this.take(sp.atoms, S * years * area[c]);
        const nAt = sp.atoms.N ?? 0;
        if (nAt && S > 0) this.nChem[0] += nAt * S * years * area[c];
        const lost = Math.max(0, a0 + S * years - a1) * area[c]; // mol
        A[i] = a1;
        if (lost <= 0 || kt <= 0) continue;
        const moved = lost * kMove / kt, gone = lost - moved;
        if (moved > 0) A[mouth * S_COUNT + s] += moved / area[mouth];
        if (sp.category === 'polymer') {
          // 重合体は単量体に戻る（ペプチド → アミノ酸、RNA → ヌクレオチド。水を取る）
          const mono = s === SP.pep ? SP.aa : SP.nt;
          A[c * S_COUNT + mono] += gone / area[c];
          this.take({ H: 2, O: 1 }, gone);
        } else {
          this.give(sp.atoms, gone);
          // Phase 2-11（S11.2）：なくなった窒素の行き先を環境の元素の台帳にも伝える（以前は生命エンジンの中だけで消え、台帳の海に残り続けた）
          // 分解（水中のアンモニウムの粘土への吸着などの仮定）→ 堆積物、紫外線（NH₃ → N₂）→ 大気、熱水の循環 → 海洋地殻（変質した海洋地殻のアンモニウム：Busigny et al. 2005）
          if (nAt) { const kk = kDec + kUV + kHyd; if (kk > 0) { const g = nAt * gone; this.nChem[1] += g * kDec / kk; this.nChem[2] += g * kUV / kk; this.nChem[3] += g * kHyd / kk; } }
        }
      }
    }
    // S11.2：岩石から海に入った窒素（風化・熱水）を、海のセルの表層の NH₃ へ面積に応じて配る（元素の台帳ではもう海にあるので nChem には数えない）
    const nGeo = inp.nGeo ?? 0;
    if (nGeo > 0) {
      let oA = 0; for (let c = 0; c < n; c++) if (w.waterDepth[c] > 0) oA += area[c];
      if (oA > 0) { const per = nGeo * years / oA; for (let c = 0; c < n; c++) if (w.waterDepth[c] > 0) A[c * S_COUNT + SP.nh3] += per; this.take(SPECIES[SP.nh3].atoms, nGeo * years); }
    }
    // 反応
    this.activity.fill(0);
    const ext: Record<string, number> = {};
    for (const r of REACTIONS) ext[r.key] = 0;
    for (let c = 0; c < n; c++) {
      const depthL = k.depth[c] * 1000;
      if (k.kind[c] === WATER.DRY && w.soilWater[c] < 1) continue;
      for (const r of REACTIONS) {
        const rate = this.reactionRate(c, r);
        let limit = Infinity;
        for (const [key, nu] of r.reactants) if (key !== 'H2O') limit = Math.min(limit, A[c * S_COUNT + SP[key]] / nu);
        if (!(rate > 0) || !(limit > 0)) continue;
        const rm2 = rate * depthL; // mol/m²/年
        const x = limit * (1 - Math.exp(-rm2 * years / limit));
        if (!(x > 0)) continue;
        for (const [key, nu] of r.reactants) {
          if (key === 'H2O') { this.take({ H: 2, O: 1 }, nu * x * area[c]); continue; }
          A[c * S_COUNT + SP[key]] = Math.max(0, A[c * S_COUNT + SP[key]] - nu * x);
        }
        if (r.needs.includes('phosphate')) this.take({ H: 3, P: 1, O: 4 }, x * area[c]);
        for (const [key, nu] of r.products) {
          if (key === 'H2O') { this.give({ H: 2, O: 1 }, nu * x * area[c]); continue; }
          A[c * S_COUNT + SP[key]] += nu * x;
        }
        ext[r.key] += x * area[c] / years;
        this.activity[c] += x / years;
      }
    }
    this.last.extent = ext;
    // 海の混合
    if (ocean.length > 1) {
      const fm = 1 - Math.exp(-years / SRC.MIX);
      let vol = 0; for (const c of ocean) vol += k.depth[c] * area[c];
      for (let s = 0; s < S_COUNT; s++) {
        let tot = 0; for (const c of ocean) tot += A[c * S_COUNT + s] * area[c];
        const mean = tot / vol;
        for (const c of ocean) { const i = c * S_COUNT + s; A[i] += (mean * k.depth[c] - A[i]) * fm; }
      }
    }
    // 原始細胞（脂肪酸の小胞）のできやすさ
    for (let c = 0; c < n; c++) this.protocell[c] = vesicleInfo(c, k, this.conc(c, SP.fa), this.conc(c, SP.rna)).score;
    // 仮説ごとのそろい具合（区画の係数つき）と、仮定 Λ のもとでの起こりやすさ
    const q = (c: number, s: number) => this.conc(c, s);
    for (let h = 0; h < H_COUNT; h++) {
      let sum = 0;
      const hy = HYPOTHESES[h];
      for (let c = 0; c < n; c++) {
        let v = hy.score(c, k, q);
        if (hy.compartment === 'vesicle') v *= 0.01 + 0.99 * this.protocell[c];
        this.scores[c * H_COUNT + h] = v; sum += v * area[c] / 1e6;
      }
      const lam = this.lambda(h) * sum;
      this.last.lambda[h] = lam;
      this.ledger[L.HAZARD + h] += lam * years;
    }
    // Phase 2-3：生物圏（個体群・代謝・遺伝・移動）
    const env = this.bioEnv(inp, end, prodOrgC, prodN, prodS, years);
    // S12.38（チャッピー S12.37 項目1）：1 刻みの順序。
    //  1. 発生の起こりやすさ λ_h を刻みの始めの環境で求め、区間の積分 H_h += λ_h·dt に足す（上）
    //  2. 生物圏が区間 [t − dt, t] を積分する（bio.step。資源の消費・増殖・絶滅）
    //  3. H_h がしきい値を超えた発生を、刻みの終わりの時刻 t に、bio.step の後の環境（化学の量）で創始する（資源の消費は創始の B0 だけ）
    //     固定の発生列の再生（BIO_DIAG.origin = 'replay'）も同じ位置。創始された系統は次の刻みから積分される（誕生前の増殖・消費・絶滅は 0）
    //  4. 系統の生死の記録を更新する
    // BIO_DIAG.originOrder = 'before' は S12.37 までの順序（旧結果との比較専用）
    const before = BIO_DIAG.originOrder === 'before';
    if (before) this.replicators(w.seed, w.simTime, env);
    this.bio.step(years, w.simTime, env);
    if (!before) this.replicators(w.seed, w.simTime, env);
    this.updateClades(w.simTime);
    this.cache = null;
    this.record(w.simTime);
  }

  // ───────── 最初の自己複製系（Phase 2-2）─────────
  private rng: Rng | null = null;
  private loadRng(seed: string) {
    if (this.rng) return this.rng;
    const L0 = this.ledger;
    this.rng = L0[L.RNG_INIT] === 1 ? new Rng([L0[L.RNG], L0[L.RNG + 1], L0[L.RNG + 2], L0[L.RNG + 3]]) : Rng.fromSeed(seed, 'life-replicator');
    L0[L.RNG_INIT] = 1;
    return this.rng;
  }
  private saveRng() { if (this.rng) { const st = this.rng.state(); for (let i = 0; i < 4; i++) this.ledger[L.RNG + i] = st[i]; } }
  /** 指数分布のしきい値（平均 1）。∫λdt がこれを超えたら1回起こる（刻みの長さによらない） */
  private drawThreshold(r: Rng) { return -Math.log(1 - r.next()); }

  /**
   * 自己複製系が生まれる・途絶える。
   * - 仮説 h ごとに、累積の起こりやすさ H_h = ∫λ_h dt が しきい値 E_h（指数分布の乱数の和）を超えるたびに1つ生まれる
   *   （ポアソン過程。年齢は決めていない。乱数は地球のシードから決まり、保存→復元しても同じ）
   * - 生まれる場所は、その仮説のそろい具合 × 面積に比例して選ぶ
   * - 生まれたセルが住めなくなったら（水が無い・395 K を超える・マグマ）途絶える。増える・広がる・進化するのは Phase 2-3 以降
   */
  private replicators(seed: string, t: number, env: BioEnv) {
    // S12.36 診断（BIO_DIAG.origin。既定 'normal' は現行と同じ）：'off' 発生を止める／'replay' 記録した発生の列を同じ物理時刻に適用する
    if (BIO_DIAG.origin === 'off') return;
    if (BIO_DIAG.origin === 'replay') { this.replayOrigins(t, env); return; }
    const Lg = this.ledger, r = this.loadRng(seed);
    for (let h = 0; h < H_COUNT; h++) {
      if (Lg[L.NEXT + h] <= 0) Lg[L.NEXT + h] = this.drawThreshold(r);
      let guard = 0;
      while (Lg[L.HAZARD + h] >= Lg[L.NEXT + h] && guard++ < 8) {
        Lg[L.NEXT + h] += this.drawThreshold(r);
        const cnt = Lg[L.EVCOUNT];
        if (cnt >= EV_MAX) continue;
        // 場所：そろい具合 × 面積に比例
        let tot = 0; for (let c = 0; c < this.n; c++) tot += this.scores[c * H_COUNT + h] * this.area[c];
        if (!(tot > 0)) continue;
        let u = r.next() * tot, cell = -1;
        for (let c = 0; c < this.n; c++) { u -= this.scores[c * H_COUNT + h] * this.area[c]; if (u <= 0) { cell = c; break; } }
        if (cell < 0) cell = this.n - 1;
        const hy = HYPOTHESES[h];
        this.events.set([t, cell, h, hy.replicator === 'rna' ? 1 : 0, 1, 0], cnt * EV_K);
        Lg[L.EVCOUNT] = cnt + 1;
        if (this.rep[cell] === 0) this.rep[cell] = cnt + 1;
        // Phase 2-3：その場所に個体群をつくる（創始の炭素はセルの有機物から）。有機物が無ければ個体群はできない
        const j = this.bio.found(cell, t, h, hy.replicator === 'rna' ? 0 : 1, hy.compartment === 'vesicle', env);
        this.founder[cnt] = j >= 0 ? this.bio.idOf(j) : 0;
        BIO_DIAG.originLog?.push({ t, cell, hyp: h, metabolism: hy.replicator === 'rna' ? 0 : 1, vesicle: hy.compartment === 'vesicle', b0: this.bio.lastFoundB0, id: this.founder[cnt] }); // S12.36 診断の記録
        if (j < 0) { this.events[cnt * EV_K + 4] = 0; this.events[cnt * EV_K + 5] = t; this.rep[cell] = 0; }
      }
    }
    this.saveRng();
  }

  /**
   * S12.36 診断 'replay'：BIO_DIAG.originLog の発生のうち、予定時刻がこの刻みの時刻 t のもの（発生は刻みの境で起こるので一致で判定。
   * 浮動小数点の誤差に dt の 1e-9 を許す）を、同じセル・仮説で創始する。乱数は使わない。誕生の記録（events・founder）も現行と同じ形で残す
   */
  private replayOrigins(t: number, env: BioEnv) {
    const Lg = this.ledger, list = BIO_DIAG.originLog ?? [];
    for (const ev of list) {
      if (Math.abs(ev.t - t) > 1e-9 * Math.max(1, Math.abs(t))) continue;
      const cnt = Lg[L.EVCOUNT]; if (cnt >= EV_MAX) continue;
      this.events.set([t, ev.cell, ev.hyp, ev.metabolism === 0 ? 1 : 0, 1, 0], cnt * EV_K);
      Lg[L.EVCOUNT] = cnt + 1;
      if (this.rep[ev.cell] === 0) this.rep[ev.cell] = cnt + 1;
      const j = this.bio.found(ev.cell, t, ev.hyp, ev.metabolism, ev.vesicle, env);
      this.founder[cnt] = j >= 0 ? this.bio.idOf(j) : 0;
      if (j < 0) { this.events[cnt * EV_K + 4] = 0; this.events[cnt * EV_K + 5] = t; this.rep[ev.cell] = 0; }
      BIO_DIAG.originApplied.push({ t: ev.t, applied: t, cell: ev.cell, hyp: ev.hyp, metabolism: ev.metabolism, vesicle: ev.vesicle, b0: this.bio.lastFoundB0, id: this.founder[cnt] });
    }
  }

  /** 自己複製系の誕生の記録の「生きている／途絶えた」を、その子孫の系統が生きているかで更新する */
  private updateClades(t: number) {
    const tree = this.bio.tree(), byId = new Map(tree.map(x => [x.id, x]));
    const aliveRoots = new Set<number>();
    for (const x of tree) if (x.alive) { let y: typeof x | undefined = x; let guard = 0; while (y && y.parent > 0 && guard++ < 10000) y = byId.get(y.parent); if (y) aliveRoots.add(y.id); }
    for (let i = 0; i < this.ledger[L.EVCOUNT]; i++) {
      const o = i * EV_K, f = this.founder[i];
      if (this.events[o + 4] === 1 && f > 0 && !aliveRoots.has(f)) {
        this.events[o + 4] = 0; this.events[o + 5] = t;
        const cell = this.events[o + 1]; if (this.rep[cell] === i + 1) this.rep[cell] = 0;
      }
    }
  }

  /** 生まれた自己複製系の一覧 */
  replicatorList() {
    const out: { time: number; cell: number; hypothesis: string; ja: string; kind: 'metabolism' | 'rna'; alive: boolean; extinctAt: number | null }[] = [];
    for (let i = 0; i < this.ledger[L.EVCOUNT]; i++) {
      const e = this.events.subarray(i * EV_K, i * EV_K + EV_K), h = HYPOTHESES[e[2]];
      out.push({ time: e[0], cell: e[1], hypothesis: h.key, ja: h.ja, kind: e[3] === 1 ? 'rna' : 'metabolism', alive: e[4] === 1, extinctAt: e[4] === 1 ? null : e[5] });
    }
    return out;
  }

  /**
   * 化学進化の段階（目安。仮定のしきい値）：0 なし、1 簡単な有機物、2 生命の材料、3 短い重合体、
   * 4 脂肪酸の膜の小胞ができる（原始細胞のできやすさ > 0.01）、5 小胞に RNA が入る（小胞1つに平均 1 残基以上）、6 自己複製系がいる
   */
  stage(c: number) {
    const q = (s: number) => this.conc(c, s);
    if (this.rep[c] > 0 || this.bio.cellTotal(c) > 0) return 6;
    if (this.cond && this.protocell[c] > 0.01) {
      const v = vesicleInfo(c, this.cond, q(SP.fa), q(SP.rna));
      return v.rnaPerVesicle >= 1 ? 5 : 4;
    }
    if (q(SP.rna) > 1e-12 || q(SP.pep) > 1e-9) return 3;
    if (q(SP.aa) > 1e-9 && (q(SP.base) > 1e-12 || q(SP.sugar) > 1e-12)) return 2;
    if (q(SP.hcn) > 1e-9 || q(SP.hcho) > 1e-9) return 1;
    return 0;
  }

  totals() {
    const t = new Float64Array(S_COUNT);
    for (let c = 0; c < this.n; c++) for (let s = 0; s < S_COUNT; s++) t[s] += this.amounts[c * S_COUNT + s] * this.area[c];
    return t;
  }

  private record(t: number) {
    const cnt = this.ledger[L.HCOUNT], H = this.history;
    const last = cnt > 0 ? H[((cnt - 1) % HIST_MAX) * HIST_K] : -Infinity;
    const span = Math.max(1, t / 500);
    if (cnt > 0 && t - last < span && t >= last) return;
    const tot = this.totals();
    let orgC = 0; for (let s = 0; s < S_COUNT; s++) orgC += tot[s] * (SPECIES[s].atoms.C ?? 0);
    let best = 0, bestH = -1, pAny = 0, maxStage = 0;
    for (let h = 0; h < H_COUNT; h++) { pAny += this.ledger[L.HAZARD + h]; for (let c = 0; c < this.n; c++) { const v = this.scores[c * H_COUNT + h]; if (v > best) { best = v; bestH = h; } } }
    for (let c = 0; c < this.n; c++) maxStage = Math.max(maxStage, this.stage(c));
    const row = [t, orgC, tot[SP.aa], tot[SP.sugar], tot[SP.base], tot[SP.fa], tot[SP.nt], tot[SP.pep], tot[SP.rna], tot[SP.hcn], tot[SP.hcho], best, bestH, 1 - Math.exp(-pAny), maxStage, Object.values(this.last.extent).reduce((a, b) => a + b, 0)];
    H.set(row, (cnt % HIST_MAX) * HIST_K);
    this.ledger[L.HCOUNT] = cnt + 1;
  }

  /** 歴史を時刻の順に */
  historyRows() {
    const cnt = this.ledger[L.HCOUNT], out: number[][] = [];
    const start = Math.max(0, cnt - HIST_MAX);
    for (let i = start; i < cnt; i++) out.push(Array.from(this.history.subarray((i % HIST_MAX) * HIST_K, (i % HIST_MAX + 1) * HIST_K)));
    return out;
  }

  /** 表示用（セル × 4）：有機物の濃さ・反応の活発さ・生命誕生の候補（最大のそろい具合）・選んだ分子の濃さ（すべて 0〜1） */
  displayField(selected: number, out?: Float32Array) {
    const n = this.n, f = out && out.length === n * 4 ? out : new Float32Array(n * 4);
    const map = (v: number, lo: number, hi: number) => v <= 0 ? 0 : Math.min(1, Math.max(0, (Math.log10(v) - lo) / (hi - lo)));
    for (let c = 0; c < n; c++) {
      let orgC = 0; for (let s = 0; s < S_COUNT; s++) orgC += this.conc(c, s) * (SPECIES[s].atoms.C ?? 0);
      let best = 0; for (let h = 0; h < H_COUNT; h++) best = Math.max(best, this.scores[c * H_COUNT + h]);
      f[c * 4] = map(orgC, -12, -2);
      f[c * 4 + 1] = map(this.activity[c], -12, -2);
      f[c * 4 + 2] = best;
      const dep = this.cond?.depth[c] ?? 1, sea = this.cond ? this.cond.kind[c] === WATER.OCEAN || (this.cond.kind[c] === WATER.ICE && dep > 10) : false;
      const dL = Math.max(1e-3, sea ? Math.min(dep, BIO_PARAMS.H_SURF) : dep) * 1000; // 表層の水（Phase 2-6）
      const dD = Math.max(1e-3, dep - BIO_PARAMS.H_SURF) * 1000;
      f[c * 4 + 3] = selected === BIOMASS_CHANNEL ? map(this.bio.cellTotal(c), -14, 0) : selected === PROTOCELL_CHANNEL ? (this.rep[c] > 0 ? 1 : 0.95 * map(this.protocell[c], -12, 0))
        : selected === O2_CHANNEL ? map(this.bio.o2[c] / dL, -9, -3) : selected === IRON_CHANNEL ? map(this.bio.fe2[c] / dL, -9, -3) : selected === BIF_CHANNEL ? map(this.bio.layers[0].bif[c] + this.bio.layers[2].bif[c], -2, 5)
        : selected === DEEP_O2_CHANNEL ? (sea && dep > BIO_PARAMS.H_SURF ? 0.03 + 0.97 * map(this.bio.layers[1].o2[c] / dD, -9, -3) : 0)
        : selected === NO3_CHANNEL ? map((this.bio.layers[0].no3[c] + this.bio.layers[1].no3[c]) / (Math.max(1e-3, dep) * 1000), -10, -4)
        : selected === O2FLUX_CHANNEL ? this.o2FluxValue(c) : selected === PHOTO_CHANNEL ? this.photoValue(c)
        : selected === UV_CHANNEL ? Math.min(1, (this.cond?.uv[c] ?? 0) / 15) : selected === AEROBE_CHANNEL ? this.aerobeShare(c)
        : selected === HABITAT_CHANNEL ? this.habitatOf(c) : selected === DIVERSITY_CHANNEL ? this.diversityOf(c)
        : map(this.conc(c, selected), -14, -2);
    }
    return f;
  }

  /** 酸素の生成と消費の表示の値（Phase 2-10）：活動が無ければ 0、0.5 で釣り合い、生成が多いほど 1 へ（|生成 − 消費| の対数で） */
  private o2FluxValue(c: number) {
    const P = this.bio.o2Prod, C = this.bio.o2Cons;
    if (P.length !== this.n) return 0;
    const d = P[c] - C[c], m = Math.abs(d);
    if (!(P[c] + C[c] > 1e-9)) return 0;
    const k = m <= 1e-6 ? 0 : Math.min(1, (Math.log10(m) + 6) / 6);
    return 0.5 + 0.495 * Math.sign(d) * k + (d === 0 ? 0.001 : 0);
  }
  /** 光合成の生物の表示の値（Phase 2-10）：量（16段）＋酸素発生型の割合（小数部） */
  private photoValue(c: number) {
    let an = 0, ox = 0;
    for (let j = 0; j < this.bio.slot.length; j++) { if (this.bio.slot[j] < 0) continue; const md = this.bio.mode[j]; if (md !== 3 && md !== 5) continue; const b = this.bio.bioAt(0, c, j); if (md === 5) ox += b; else an += b; }
    const t = an + ox;
    if (!(t > 1e-6)) return 0;
    const amt = Math.min(15, Math.max(0, Math.round((Math.log10(t) + 6) / 6 * 15)));
    return (amt + Math.min(0.999, ox / t)) / 16;
  }
  /** 生息域の表示の値（S12.21）：層ごとの生物量の和から */
  private habitatOf(c: number) {
    let b0 = 0, b1 = 0, b2 = 0;
    for (let j = 0; j < this.bio.slot.length; j++) { if (this.bio.slot[j] < 0) continue; b0 += this.bio.bioAt(0, c, j); b1 += this.bio.bioAt(1, c, j); b2 += this.bio.bioAt(2, c, j); }
    return habitatValue(b0, b1, b2);
  }
  private divBuf = new Float64Array(0);
  /**
   * 生命の表示の診断（S12.22、読むだけ。状態は変えない）：セルごとの生の実効の系統数 N₁（飽和させない）と、
   * 生命なし・生命あり・不正（非有限・負の値を含む）のセルの数、不正な値の件数
   */
  lifeDisplayDiagnostics() {
    const m = this.bio.slot.length, n1 = new Float64Array(this.n), tmp = new Float64Array(m), lv = [new Float64Array(m), new Float64Array(m), new Float64Array(m)];
    let none = 0, alive = 0, invalid = 0, nonFinite = 0, negative = 0, overflow = 0;
    for (let c = 0; c < this.n; c++) {
      for (let j = 0; j < m; j++) for (let l = 0; l < 3; l++) lv[l][j] = this.bio.slot[j] < 0 ? 0 : this.bio.bioAt(l, c, j);
      const d = lifeCellDiag(lv, m, tmp);
      n1[c] = d.n1; nonFinite += d.nonFinite; negative += d.negative; overflow += d.overflow;
      if (d.state === 'invalid') invalid++; else if (d.state === 'alive') alive++; else none++;
    }
    return { cells: this.n, none, alive, invalid, nonFinite, negative, overflow, n1 };
  }
  /** 系統の多様さの表示の値（S12.21）：系統ごとの3層の生物量の和の実効の系統数 */
  private diversityOf(c: number) {
    const m = this.bio.slot.length;
    if (this.divBuf.length !== m) this.divBuf = new Float64Array(m);
    for (let j = 0; j < m; j++) this.divBuf[j] = this.bio.slot[j] < 0 ? 0 : this.bio.bioAt(0, c, j) + this.bio.bioAt(1, c, j) + this.bio.bioAt(2, c, j);
    return diversityValue(effectiveLineages(this.divBuf));
  }
  /** 好気性の生物の割合（生命がいなければ 0、いれば 0.05 + 0.95 × 割合） */
  private aerobeShare(c: number) {
    let tot = 0, aer = 0;
    for (let j = 0; j < this.bio.slot.length; j++) { if (this.bio.slot[j] < 0) continue; const b = this.bio.bioAt(0, c, j) + this.bio.bioAt(1, c, j) + this.bio.bioAt(2, c, j); tot += b; if (this.bio.isAerobic(j)) aer += b; }
    return tot > 0 ? 0.05 + 0.95 * aer / tot : 0;
  }
  private ends: Int32Array | null = null;
  /** 各セルの川の終点：下流をたどって最初の海のセル、または出口のない窪地（receiver = −2）のセル。たどれなければ −1 */
  riverEnds(receiver: Int32Array, waterDepth: ArrayLike<number>) {
    const n = this.n, out = this.ends && this.ends.length === n ? this.ends : (this.ends = new Int32Array(n));
    out.fill(-3); // −3 = まだ
    const path: number[] = [];
    for (let c0 = 0; c0 < n; c0++) {
      if (out[c0] !== -3) continue;
      let c = c0, res = -1;
      path.length = 0;
      for (let guard = 0; guard <= n; guard++) {
        if (out[c] !== -3) { res = out[c]; break; }
        path.push(c);
        if (waterDepth[c] > 0) { res = c; break; }
        const r = receiver[c];
        if (r === -2) { res = c; break; }
        if (r < 0 || r >= n) { res = -1; break; }
        c = r;
      }
      for (const p of path) out[p] = res;
    }
    return out;
  }

  /** 記録用の全球の値 */
  private globals(inp: LifeInputs) {
    const k = this.cond!, w = inp.world, comp = inp.composition;
    let T = 0, a = 0, ph = 0, ao = 0, nh3 = 0;
    for (let c = 0; c < this.n; c++) {
      T += w.surfaceTemperature[c] * this.area[c]; a += this.area[c];
      if (w.waterDepth[c] > 0) { ph += k.pH[c] * this.area[c]; ao += this.area[c]; }
      nh3 += this.amounts[c * S_COUNT + SP.nh3] * this.area[c];
    }
    let uv = 0; for (let c = 0; c < this.n; c++) uv += k.uv[c] * this.area[c];
    const o2 = comp.O2 ?? 0;
    // オゾンの量の目安（ドブソン単位）：300 DU × √(f_O₂/0.21)（紫外線の透過率 exp(−4.6√(f_O₂/0.21)) と同じ近似。光化学は解かない）
    return { ch4: (comp.CH4 ?? 0) * 1e6, h2: comp.H2 ?? 0, co2: comp.CO2 ?? 0, n2: comp.N2 ?? 0, T: a > 0 ? T / a - 273.15 : 0, pH: ao > 0 ? ph / ao : 0, nh3,
      o2, o3: 300 * Math.sqrt(Math.max(0, o2) / 0.21), uv: a > 0 ? uv / a : 0 };
  }

  /** 生物圏に渡す環境（読むだけ。化学の量は生物圏が直接使い、台帳で数える） */
  private bioEnv(inp: LifeInputs, end: Int32Array, prodOrgC: Float64Array, prodN: Float64Array, prodS: Float64Array, years: number): BioEnv {
    const k = this.cond!, w = inp.world, n = this.n;
    const h2 = new Float64Array(n), h2c = new Float64Array(n), h2v = new Float64Array(n);
    // H₂ の供給：熱水（噴出孔の強さに比例して配る）＋ 大気から水へ溶ける速さ（ピストン速度 × ヘンリー則の濃さ）
    let ventW = 0; for (let c = 0; c < n; c++) ventW += (k.hydro[c] + k.alkVent[c]) * this.area[c];
    const ceq = BIO_PARAMS.HENRY_H2 * (inp.composition.H2 ?? 0) * inp.surfacePressureAtm; // mol/m³
    let pot = 0;
    for (let c = 0; c < n; c++) {
      const vent = ventW > 0 ? inp.h2Outgas * BIO_PARAMS.VENT_H2_SHARE * (k.hydro[c] + k.alkVent[c]) / ventW : 0;
      const air = k.kind[c] === WATER.OCEAN || k.kind[c] === WATER.LAKE ? BIO_PARAMS.KP_H2 * ceq : 0;
      h2[c] = vent + air; h2v[c] = vent; pot += h2[c] * this.area[c];
      // 溶けた濃さ：大気と釣り合う濃さ ＋ 噴出孔の水（供給 ÷ 交換の速さの濃さ）
      h2c[c] = (ceq + (this.area[c] > 0 ? vent / BIO_PARAMS.KP_H2 : 0)) / 1000;
    }
    // 生物が使える H₂ の合計は、H₂ の供給（放出）の速さ ＋ 大気にたまっている量を約3万年で使う分まで
    //（水素を食べる生物圏は放出された H₂ を宇宙へ逃げる前に使い、大気の H₂ を下げる：Kharecha et al. 2005）
    const cap = Math.min(pot, inp.h2Outgas + inp.atmH2Mol / Math.max(years, 3e4));
    // 光合成に使える光（日射の 45%）と、火山の硫黄（SO₂）が海で硫酸になる速さ（半分が硫酸になり、残りは単体の硫黄などとして落ちる：仮定。海の面積で割る）
    const par = new Float32Array(n), so4 = new Float64Array(n);
    let oceanA = 0; for (let c = 0; c < n; c++) { par[c] = 0.45 * (inp.insolation[c] ?? 0); if (w.waterDepth[c] > 0) oceanA += this.area[c]; }
    // 酸素の無い大気では火山の硫黄の 2 割が硫酸、残りは単体の硫黄（S₈）として落ちる（Pavlov & Kasting 2002 の幅の中の仮定。Phase 2-4 は 5 割）。
    // 酸素があれば SO₂ は硫酸に酸化される（O₂ のモル分率 10⁻⁵ で 1 に近づく）
    const o2f = inp.composition.O2 ?? 0, fSO4 = 0.2 + 0.8 * Math.min(1, o2f / 1e-5);
    const sTot = fSO4 * (inp.sulfurOutgas ?? 0) + (inp.so4Weather ?? 0); // 黄鉄鉱の風化の硫酸も海へ（Phase 2-7）
    if (oceanA > 0) for (let c = 0; c < n; c++) if (w.waterDepth[c] > 0) so4[c] = sTot / oceanA;
    // 熱水の二価鉄：噴出孔の強さに比例して配る
    const fe = new Float64Array(n);
    if (ventW > 0) for (let c = 0; c < n; c++) fe[c] = FE_HYD0 * inp.hydrothermalRate * (k.hydro[c] + k.alkVent[c]) / ventW;
    const ps = inp.surfacePressureAtm, comp = inp.composition;
    const nAtm = inp.atmH2Mol / Math.max(1e-30, comp.H2 ?? 0);
    return {
      n, area: this.area, neighbors: w.grid.neighbors, center: w.grid.center,
      T: k.T, pH: k.pH, salinity: k.salinity, kind: k.kind, depth: k.depth, soil: this.soil, uv: k.uv, mineral: k.mineral, phosphate: k.phosphate,
      current: w.current, riverEnd: end, amounts: this.amounts, prodOrgC, prodN, prodS, h2Supply: h2, h2Vent: h2v, h2Conc: h2c, h2Cap: cap, atmH2: inp.atmH2Mol, par, so4Prod: so4, globals: this.globals(inp), feProd: fe,
      gas: { o2: (comp.O2 ?? 0) * ps, co2: (comp.CO2 ?? 0) * ps, ch4: (comp.CH4 ?? 0) * ps }, pMol: inp.oceanPmol, co2Mol: inp.co2Exchangeable ?? Math.max(0, (w.carbon[0] ?? 0) / 0.0440095), atmO2: inp.atmMol !== undefined ? inp.atmMol * (comp.O2 ?? 0) : (Number.isFinite(nAtm) ? nAtm * (comp.O2 ?? 0) : 0), seed: w.seed,
      chemTake: (a, m) => this.take(a, m), chemGive: (a, m) => this.give(a, m)
    };
  }

  /** 生物圏が環境と交換した物質（CO₂・H₂・リン酸、mol。+ は環境へ）。環境エンジンの共通API（Simulation.applyLifeExchange）で反映する */
  /** 生きている系統があるか（Phase 2-11：環境エンジンのリンの埋没の二重計上を避けるため） */
  get alive() { return this.bio.alive > 0; }
  /** 化学進化のたまりの窒素の出入り（mol N）：0 取った（N₂ の還元・HCN）、1 堆積物へ、2 大気へ（N₂）、3 海洋地殻へ。drainExchange で渡して 0 に戻す（保存しない：同じ刻みの中で使う） */
  private nChem = new Float64Array(4);
  drainExchange() { const ex = this.bio.drainExchange(), nchem = Array.from(this.nChem); nchem[0] += ex.nsrc + ex.nfb; this.nChem.fill(0); return { ...ex, nchem }; }

  /**
   * 生命誕生を妨げている条件（Phase 2-3 の検証）：原始細胞のできやすさがいちばん高いセルで、どの係数がいちばん小さいか、
   * 膜の小胞ができるには脂肪酸があと何倍要るか。仮説ごとに、そろい具合がいちばん高いセルとその値
   */
  sensitivity() {
    const k = this.cond; if (!k) return null;
    let best = -1, bv = -1;
    for (let c = 0; c < this.n; c++) if (this.protocell[c] > bv) { bv = this.protocell[c]; best = c; }
    const v = best >= 0 ? vesicleInfo(best, k, this.conc(best, SP.fa), this.conc(best, SP.rna)) : null;
    const factors = v ? { 脂肪酸の濃さ: v.assembly, pH: v.ph, 塩分: v.salt, 温度: v.temp } : {};
    const limiting = Object.entries(factors).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
    const hyp = HYPOTHESES.map((h, i) => {
      let bc = -1, s = 0; for (let c = 0; c < this.n; c++) { const x = this.scores[c * H_COUNT + i]; if (x > s) { s = x; bc = c; } }
      return { key: h.key, ja: h.ja, best: s, cell: bc, kind: bc >= 0 ? ['陸', '海', '湖', '氷'][k.kind[bc]] : '—', factors: h.factors, compartment: h.compartment };
    });
    return { protocellCell: best, protocell: bv, vesicle: v, factors, limiting, faNeeded: v && v.local > 0 ? PROTO_PARAMS.CVC / v.local : Infinity, hypotheses: hyp };
  }

  /** 反応の速さ mol/L/年（質量作用 × アレニウス × 条件の項）。step と地点の説明で同じ式を使う */
  reactionRate(c: number, r: Reaction) {
    const k = this.cond!, A = this.amounts, depthL = k.depth[c] * 1000, f = k.freeze[c];
    let rate = arrhenius(r.k25, r.Ea, Math.max(240, k.T[c]));
    for (const [key, nu] of r.reactants) if (key !== 'H2O') rate *= Math.pow(f * A[c * S_COUNT + SP[key]] / depthL, nu);
    for (const need of r.needs) {
      if (need === 'nh3') { const x = A[c * S_COUNT + SP.nh3] / depthL * f; rate *= x / (x + 1e-4); }
      else if (need === 'alkaline') rate *= 1 / (1 + Math.pow(10, 9 - k.pH[c]));
      else if (need === 'mineral') rate *= 0.1 + 0.9 * k.mineral[c];
      else if (need === 'drywet') rate *= 1e-3 + k.dryWet[c] + 0.3 * k.hydro[c];
      else if (need === 'phosphate') rate *= k.phosphate[c] / (k.phosphate[c] + 1e-3);
    }
    return rate;
  }

  /** 地点の化学 */
  pointInfo(c: number): PointChem | null {
    const k = this.cond; if (!k) return null;
    const kindJa = ['陸（雨水のたまり）', '海', '湖', '凍った水'][k.kind[c]];
    const T = k.T[c], dry = k.kind[c] === WATER.DRY && this.soil[c] < 1;
    const reactions = REACTIONS.map(r => {
      const rate = dry ? 0 : this.reactionRate(c, r) * k.depth[c] * 1000; // mol/m²/年
      return { key: r.key, ja: r.ja, equation: r.equation, ratePerYear: rate, status: r.status === 'lab' ? '実験室で確認された反応' : '仮説の経路', ref: r.ref };
    }).sort((a, b) => b.ratePerYear - a.ratePerYear);
    return {
      conditions: { 水: kindJa, 温度: Math.round((T - 273.15) * 10) / 10, pH: Math.round(k.pH[c] * 10) / 10, 紫外線: Math.round(k.uvSurface[c] * 100) / 100, 熱水: Math.round(Math.max(k.hydro[c], k.alkVent[c]) * 100) / 100, 乾湿: Math.round(k.dryWet[c] * 100) / 100, リン酸: k.phosphate[c], 還元的: Math.round(k.reducing * 100) / 100 },
      conc: SPECIES.map((s, i) => ({ key: s.key, ja: s.ja, molL: this.conc(c, i) })),
      reactions,
      hypotheses: HYPOTHESES.map((h, i) => ({ key: h.key, ja: h.ja, score: this.scores[c * H_COUNT + i] })),
      stage: this.stage(c),
      vesicle: vesicleInfo(c, k, this.conc(c, SP.fa), this.conc(c, SP.rna)),
      life: this.bio.cellInfo(c),
      replicator: this.rep[c] > 0 ? (() => { const e = this.events.subarray((this.rep[c] - 1) * EV_K); return { time: e[0], ja: HYPOTHESES[e[2]].ja, kind: e[3] === 1 ? 'rna' as const : 'metabolism' as const }; })() : null
    };
  }

  private cache: ReturnType<LifeEngine['computeStats']> | null = null;
  /** 全体の統計（同じ状態なら前の結果を使う：セルの数が多いと重いため） */
  stats() { return this.cache ?? (this.cache = this.computeStats()); }
  private computeStats() {
    const tot = this.totals();
    const stages = [0, 0, 0, 0, 0, 0, 0];
    let protoArea = 0, protoBest = 0;
    if (this.cond) for (let c = 0; c < this.n; c++) {
      stages[this.stage(c)] += this.area[c];
      if (this.protocell[c] > 0.01) protoArea += this.area[c];
      protoBest = Math.max(protoBest, this.protocell[c]);
    }
    return {
      totals: Object.fromEntries(SPECIES.map((s, i) => [s.key, tot[i]])),
      extent: this.last.extent, sources: this.last.sources,
      hypotheses: HYPOTHESES.map((h, i) => ({ key: h.key, ja: h.ja, lambda: this.lambda(i), rate: this.last.lambda[i], probability: this.probability(i), hazard: this.ledger[L.HAZARD + i], next: this.ledger[L.NEXT + i] })),
      protocellArea: protoArea, protocellBest: protoBest, replicators: this.replicatorList(), bio: this.bio.summary(), bioEvents: this.bio.eventRows(), sensitivity: this.sensitivity(),
      stageArea: stages, error: this.conservationError(), reducing: this.cond?.reducing ?? 0, o2: this.cond?.o2 ?? 0
    };
  }

  encode(): Record<string, { type: string; data: Uint8Array }> {
    const f = (a: Float64Array) => ({ type: 'Float64Array', data: new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)) });
    const f32 = (a: Float32Array) => ({ type: 'Float32Array', data: new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)) });
    return { amounts: f(this.amounts), ledger: f(this.ledger), history: f(this.history), events: f(this.events), rep: f32(this.rep), evFounder: f(this.founder), ...this.bio.encode() };
  }
  /** 読み込み。版1（ledger 32）は前の部分だけ読み、Phase 2-2 の値（しきい値・乱数）は最初の刻みで決める */
  private decode(fields: Record<string, { type: string; data: Uint8Array }>) {
    const g = (k: string, target: Float64Array | Float32Array, partial = false) => {
      const x = fields[k]; if (!x) return;
      const bytes = x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength);
      const src = target instanceof Float64Array ? new Float64Array(bytes) : new Float32Array(bytes);
      if (src.length === target.length) target.set(src);
      else if (partial && src.length < target.length) target.set(src);
    };
    g('amounts', this.amounts); g('ledger', this.ledger, true); g('history', this.history); g('events', this.events); g('rep', this.rep); g('evFounder', this.founder);
  }
}
