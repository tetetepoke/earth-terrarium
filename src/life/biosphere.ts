import { Rng } from '../sim/rng';
import { SPECIES, SP, S_COUNT, type Element } from './species';

/**
 * 生物圏（Phase 2-3）：自己複製系の個体群・代謝・遺伝・突然変異・自然選択・移動。
 *
 * 計算の単位は「セル × 系統」の個体群（バイオマスの炭素 mol C/m²）。1個体ずつは計算しない。
 * - 系統（lineage）：形質（12個）と代謝の型を持つ集団。同時に計算するのは最大 LMAX 系統（近い形質の系統はまとめる）
 * - 系統の記録（registry）：誕生・親・形質・存在量・絶滅を最大 RMAX 件。生きている系統の祖先は消さない（共通祖先までたどれる）
 * - 物質：バイオマス CH1.8O0.5N0.2P0.01S0.005（Heijnen の標準のバイオマスに P・S を足した近似）、溶けた有機物 DOC は CH2O、死骸（ネクロマス）はバイオマスと同じ
 *   元素 C・H・N・O・P・S の出入りを台帳で数える。水 H₂O と H₂ で H・O の残りを合わせる（どの変化も元素の数が正確に釣り合う）
 * - エネルギー：収率（バイオマス ÷ 使った基質）から、異化で得た化学エネルギーを数える（ΔG はすべて熱として散逸）
 *
 * 代謝の型（実在する経路と仮説の区別は METABOLISMS の status）：
 * - 0 従属栄養（発酵型）：前生物的な有機物と、死骸が分解した有機物（DOC）を使う。異化した炭素の 1/3 → CO₂、2/3 → 酢酸、H₂ を出す（グルコース → 2 酢酸 + 2 CO₂ + 4 H₂ の比）。
 *   酢酸を CO₂ と H₂ にするのは、酸化剤の無い世界では吸エルゴン（エネルギーが要る）なので、酢酸は発酵できない（ここでエネルギーが生まれ続ける循環をつくらない）
 * - 1 水素で生きる独立栄養（アセトゲン型、ウッド・リュングダール経路）：4 H₂ + 2 CO₂ → 酢酸 + 2 H₂O で得たエネルギーで CO₂ を取り込む
 *   メタンをつくる型は、大気の CH₄ を初期条件のまま保つというユーザーの決定（2026-12-07）のため、Phase 2-3 では入れない
 */
export const LMAX = 32, NT = 12, RMAX = 4096, RK = 24;
export const TRAITS = ['rate', 'fidelity', 'heat', 'cold', 'acid', 'alkali', 'salt', 'uv', 'efficiency', 'uptake', 'durability', 'membrane'] as const;
export const TRAIT_JA = ['複製速度', '複製精度', '耐熱性', '耐寒性', '耐酸性', '耐アルカリ性', '耐塩性', '紫外線耐性', 'エネルギー利用効率', '栄養物質の利用能力', '分解されにくさ', '細胞膜'];
export const T = { rate: 0, fid: 1, heat: 2, cold: 3, acid: 4, alk: 5, salt: 6, uv: 7, eff: 8, upt: 9, dur: 10, mem: 11 } as const;
export const METABOLISMS = [
  { key: 'ferment', ja: '発酵型の従属栄養（有機物を使う）', status: '近似モデル：発酵の経路は実在するが、前生物的な有機物で生きる原始的な形は仮説' },
  { key: 'acetogen', ja: '水素で生きる独立栄養（アセトゲン型）', status: '実在する経路（ウッド・リュングダール経路）を簡略化。最古の代謝とする説（Martin & Russell 2007）は仮説' }
];
export const CAUSES = ['', '環境が合わなくなった（温度・pH・塩分）', '資源（エネルギー・栄養）の不足', '少数で偶然消えた（遺伝的浮動）', '近い形質の系統にまとめた（計算の集約）', '生息地が無くなった（乾燥・マグマ）', '紫外線', '競争に負けた'];

/** バイオマス 1 mol C あたりの元素 */
export const BIO: Record<Element, number> = { C: 1, H: 1.8, O: 0.5, N: 0.2, P: 0.01, S: 0.005 };
const DOC: Partial<Record<Element, number>> = { C: 1, H: 2, O: 1 };
const NH3: Partial<Record<Element, number>> = { N: 1, H: 3 }, H2S: Partial<Record<Element, number>> = { H: 2, S: 1 };
const A_CO2: Partial<Record<Element, number>> = { C: 1, O: 2 }, A_H2: Partial<Record<Element, number>> = { H: 2 }, A_P: Partial<Record<Element, number>> = { H: 3, P: 1, O: 4 }, A_H2O: Partial<Record<Element, number>> = { H: 2, O: 1 };
const ELS: Element[] = ['C', 'H', 'N', 'O', 'P', 'S'];

/** 仮定の値（すべて文献の桁からの仮定。docs/LIFE_ENGINE.md §17） */
export const BIO_PARAMS = {
  R_MAX: 50,          // 1/年：最も速い複製（倍加 約5日。原始の系の速さは分からない）
  M0: 0.05,           // 1/年：維持のコスト（バイオマス換算）
  D0: 0.2,            // 1/年：基本の死亡（RNA のリン酸ジエステル結合の加水分解 25 ℃ で半減期 約4年：Li & Breaker 1999 → 0.17/年）
  KCAP: 1,            // mol C/m²：セルの収容力（密度効果）
  Y_HET: 0.3,         // 従属栄養の収率（C-mol/C-mol、効率の形質で 0.5〜1.5 倍）
  Y_AUTO: 0.03,       // 独立栄養の収率（C-mol/mol H₂、同上）
  K_ORG: 1e-6,        // mol C/L：有機物の半飽和（取り込みの能力で下がる）
  K_H2: 1e-6,         // mol/L
  NECRO_TAU: 30,      // 年：死骸が分解して DOC と栄養に戻る
  DOC_TAU_HYD: 1e7,   // 年：DOC が熱水の循環で壊れる（CO₂ と H₂ へ）
  UNIT: 1e-16,        // mol C：1個体（原始細胞 約1 µm）の炭素
  MUT_SUPPLY: 1e-22,  // 変異の供給（個体の複製 × 変異率）のうち、形質の違う新しい系統として数える割合
  MUT_MAX: 1e-3,      // 1/年：1系統から新しい系統ができる速さの上限
  MUT_SD: 0.07,       // 変異による形質の変化の大きさ（正規分布の標準偏差）
  TAU_DISP: 1,        // 年：隣のセルへの拡散の時定数（水平の渦拡散 10³ m²/s、セル 約156 km）
  KP_H2: 1000,        // m/年：大気と水の H₂ の交換の速さ（ピストン速度 約3 m/日）
  HENRY_H2: 0.78,     // mol/m³/atm（7.8×10⁻⁴ M/atm）
  VENT_H2_SHARE: 0.5, // 放出される H₂ のうち海底の熱水から出る割合
  SUB_TAU: 1000       // 年：競争・選択の小刻み（長い刻みはこれ以下の小刻みに分ける、最大8回）
};
const E_FERM = 35, E_ACETO = 20; // kJ：異化 1 mol C（発酵）・1 mol H₂（酢酸生成）で得るエネルギー（環境の濃さでの ΔG の目安）

export interface BioEnv {
  n: number; area: Float64Array; neighbors: Int32Array; center: Float64Array;
  T: Float32Array; pH: Float32Array; salinity: Float32Array; kind: Uint8Array; depth: Float32Array; soil: Float32Array;
  uv: Float32Array; mineral: Float32Array; phosphate: Float32Array; current: Float32Array | null; riverEnd: Int32Array;
  /** 生命エンジンの化学の量（mol/m²、セル × 分子）と、その場でできる速さ（mol/m²/年） */
  amounts: Float64Array; prodOrgC: Float64Array; prodN: Float64Array; prodS: Float64Array;
  /** H₂ のその場の供給（mol/m²/年）・溶けた濃さ（mol/L）・全球で生物が使える H₂ の速さ（mol/年） */
  h2Supply: Float64Array; h2Conc: Float64Array; h2Cap: number; atmH2: number;
  seed: string;
  /** 化学の量から取った・返した元素（生命エンジンの台帳へ） */
  chemTake(atoms: Partial<Record<Element, number>>, mol: number): void;
  chemGive(atoms: Partial<Record<Element, number>>, mol: number): void;
}

const LG = { ENV_TAKE: 0, ENV_GIVE: 6, CHEM_TAKE: 12, CHEM_GIVE: 18, E_IN: 24, RNG: 25, RNG_INIT: 29, REG_COUNT: 30, NEXT_ID: 31, CO2: 32, H2: 33, P: 34, H2O: 35, HCOUNT: 36, LEN: 40 } as const;
const BH_MAX = 400, BH_K = 5;
const WATER_DRY = 0, WATER_OCEAN = 1, WATER_ICE = 3;

export class Biosphere {
  readonly n: number;
  slot: Int32Array;        // 計算中の系統 → 記録の行（−1 = 空き）
  traits: Float32Array;    // LMAX × NT
  mode: Uint8Array;        // 代謝の型
  bio: Float64Array;       // セル × LMAX（mol C/m²）
  doc: Float64Array;       // mol C/m²：分解しやすい溶けた有機物（死骸の分解から。発酵できる）
  ace: Float64Array;       // mol C/m²：酢酸（発酵・アセトゲンの産物。酸化剤の無い世界では発酵できない）
  necro: Float64Array;     // mol C/m²
  reg: Float64Array;       // RMAX × RK
  ledger: Float64Array;
  /** 直前の刻みの値（表示用） */
  growth: Float32Array;    // セル × LMAX：正味の増える速さ 1/年
  fit: Float32Array;       // セル × LMAX：環境への適応 0〜1
  lastCause: Uint8Array;   // 系統ごとの直近のいちばん大きな死亡の原因
  pending = { co2: 0, h2: 0, p: 0 }; // 環境へ返す（+）・取る（−）mol
  rates = { growth: 0, death: 0, co2: 0, h2: 0, energy: 0 }; // 全球の直近の速さ
  private rng: Rng | null = null;
  static debug = false;
  static prof = { cell: 0, dec: 0, disp: 0, rest: 0 };

  constructor(n: number, readonly area: Float64Array, fields?: Record<string, { type: string; data: Uint8Array }>) {
    this.n = n;
    this.slot = new Int32Array(LMAX).fill(-1);
    this.traits = new Float32Array(LMAX * NT);
    this.mode = new Uint8Array(LMAX);
    this.bio = new Float64Array(n * LMAX);
    this.doc = new Float64Array(n);
    this.ace = new Float64Array(n);
    this.necro = new Float64Array(n);
    this.reg = new Float64Array(RMAX * RK);
    this.ledger = new Float64Array(LG.LEN);
    this.growth = new Float32Array(n * LMAX);
    this.fit = new Float32Array(n * LMAX);
    this.lastCause = new Uint8Array(LMAX);
    if (fields) this.decode(fields);
  }

  get regCount() { return this.ledger[LG.REG_COUNT]; }
  get alive() { let k = 0; for (let j = 0; j < LMAX; j++) if (this.slot[j] >= 0) k++; return k; }

  // ───────── 台帳 ─────────
  private add(base: number, atoms: Partial<Record<Element, number>>, mol: number) {
    const L = this.ledger;
    if (atoms.C) L[base] += atoms.C * mol; if (atoms.H) L[base + 1] += atoms.H * mol; if (atoms.N) L[base + 2] += atoms.N * mol;
    if (atoms.O) L[base + 3] += atoms.O * mol; if (atoms.P) L[base + 4] += atoms.P * mol; if (atoms.S) L[base + 5] += atoms.S * mol;
  }
  /** 元素の保存の誤差（相対）：生物圏の中の量 = 環境から − 環境へ + 化学から − 化学へ */
  conservationError() {
    let worst = 0;
    for (let e = 0; e < 6; e++) {
      const el = ELS[e]; let inv = 0;
      for (let c = 0; c < this.n; c++) {
        let b = this.necro[c];
        for (let j = 0; j < LMAX; j++) b += this.bio[c * LMAX + j];
        inv += (b * BIO[el] + (this.doc[c] + this.ace[c]) * (DOC[el] ?? 0)) * this.area[c];
      }
      const L = this.ledger, flow = L[LG.ENV_TAKE + e] - L[LG.ENV_GIVE + e] + L[LG.CHEM_TAKE + e] - L[LG.CHEM_GIVE + e];
      const scale = Math.max(1e-30, L[LG.ENV_TAKE + e] + L[LG.CHEM_TAKE + e]);
      worst = Math.max(worst, Math.abs(inv - flow) / scale);
    }
    return worst;
  }
  /** 化学の量 → 生物圏（生命エンジンの台帳では「化学から出た」、生物圏の台帳では「化学から入った」） */
  private fromChem(e: BioEnv, atoms: Partial<Record<Element, number>>, mol: number) { e.chemGive(atoms, mol); this.add(LG.CHEM_TAKE, atoms, mol); }
  /** 生物圏 → 化学の量 */
  private toChem(e: BioEnv, atoms: Partial<Record<Element, number>>, mol: number) { e.chemTake(atoms, mol); this.add(LG.CHEM_GIVE, atoms, mol); }
  /** 環境との交換を記録（CO₂・H₂・リン酸・水。+ は環境へ） */
  private env(species: 'CO2' | 'H2' | 'P' | 'H2O', mol: number) {
    if (mol === 0) return;
    const atoms = species === 'CO2' ? A_CO2 : species === 'H2' ? A_H2 : species === 'P' ? A_P : A_H2O;
    if (mol > 0) this.add(LG.ENV_GIVE, atoms, mol); else this.add(LG.ENV_TAKE, atoms, -mol);
    if (species === 'CO2') this.pending.co2 += mol; else if (species === 'H2') this.pending.h2 += mol; else if (species === 'P') this.pending.p += mol;
    if (species === 'CO2') this.ledger[LG.CO2] += mol; else if (species === 'H2') this.ledger[LG.H2] += mol; else if (species === 'P') this.ledger[LG.P] += mol; else this.ledger[LG.H2O] += mol;
  }
  /** 残った H と O を水と H₂ で合わせる（d = 入った − 出た、mol） */
  private closeHO(dH: number, dO: number) {
    // 余った O は水として出す（足りなければ水を取る）。残りの H は H₂ として出す（足りなければ H₂ を取る）
    this.env('H2O', dO);
    this.env('H2', (dH - 2 * dO) / 2);
  }

  // ───────── 乱数 ─────────
  private r(seed: string) {
    if (this.rng) return this.rng;
    const L = this.ledger;
    this.rng = L[LG.RNG_INIT] === 1 ? new Rng([L[LG.RNG], L[LG.RNG + 1], L[LG.RNG + 2], L[LG.RNG + 3]]) : Rng.fromSeed(seed, 'life-biosphere');
    L[LG.RNG_INIT] = 1;
    return this.rng;
  }
  private saveRng() { if (this.rng) { const s = this.rng.state(); for (let i = 0; i < 4; i++) this.ledger[LG.RNG + i] = s[i]; } }
  private gauss(r: Rng) { const u = Math.max(1e-12, r.next()), v = r.next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

  // ───────── 系統の記録 ─────────
  private newRecord(parent: number, t: number, cell: number, mode: number, tr: ArrayLike<number>, hyp: number): number {
    let row = this.regCount;
    if (row >= RMAX) { row = this.prune(); if (row < 0) return -1; } else this.ledger[LG.REG_COUNT] = row + 1;
    const id = ++this.ledger[LG.NEXT_ID];
    const R = this.reg, o = row * RK;
    R.fill(0, o, o + RK);
    R[o] = id; R[o + 1] = parent; R[o + 2] = t; R[o + 3] = cell; R[o + 4] = mode;
    for (let i = 0; i < NT; i++) R[o + 5 + i] = tr[i];
    R[o + 20] = -1; R[o + 22] = hyp; R[o + 23] = -1;
    return row;
  }
  /** 記録がいっぱいのとき：生きている系統の祖先でない、絶滅した古い記録を1つ消す。消した行を返す */
  private prune(): number {
    const R = this.reg, cnt = this.regCount, keep = new Set<number>();
    const byId = new Map<number, number>();
    for (let i = 0; i < cnt; i++) byId.set(R[i * RK], i);
    for (let j = 0; j < LMAX; j++) {
      let row = this.slot[j];
      while (row >= 0 && !keep.has(row)) { keep.add(row); const p = R[row * RK + 1]; row = p > 0 ? (byId.get(p) ?? -1) : -1; }
    }
    // 子のいる記録は残す（系統樹がつながるように）
    const hasChild = new Set<number>();
    for (let i = 0; i < cnt; i++) { const p = R[i * RK + 1]; if (p > 0) hasChild.add(p); }
    let best = -1, bestT = Infinity;
    for (let i = 0; i < cnt; i++) {
      if (keep.has(i) || R[i * RK + 20] < 0 || hasChild.has(R[i * RK])) continue;
      if (R[i * RK + 20] < bestT) { bestT = R[i * RK + 20]; best = i; }
    }
    return best;
  }
  rowOf(j: number) { return this.slot[j]; }
  idOf(j: number) { return this.slot[j] >= 0 ? this.reg[this.slot[j] * RK] : 0; }

  /** 最初の自己複製系をつくる（生命エンジンの誕生のしきい値を超えたとき）。創始の炭素はセルの有機物から取る */
  found(cell: number, t: number, hyp: number, metabolism: number, compartmentVesicle: boolean, env: BioEnv) {
    const j = this.freeSlot(env.seed);
    if (j < 0) return -1;
    const A = env.amounts, base = cell * S_COUNT;
    // 生まれた場所の環境にちょうど合う形質（ここで生まれたこと自体が選択の結果）。ほかは低い初期値
    const tr = new Float32Array(NT);
    tr[T.rate] = 0.5; tr[T.fid] = 0.6; // 精度 0.6：誤りのしきい値を越えて保たれる最小に近い値（仮定。これより低いと子の大半が働かない）
    tr[T.eff] = 0.3; tr[T.upt] = 0.3; tr[T.dur] = 0.2; tr[T.mem] = compartmentVesicle ? 1 : 0;
    const Tc = env.T[cell] - 273.15;
    tr[T.heat] = clamp01((Tc - 40) / 80 + 0.05); tr[T.cold] = clamp01((10 - Tc) / 40 + 0.05);
    tr[T.acid] = clamp01((6 - env.pH[cell]) / 4 + 0.05); tr[T.alk] = clamp01((env.pH[cell] - 8) / 3 + 0.05);
    tr[T.salt] = clamp01((env.salinity[cell] - 5) / 60 + 0.05); tr[T.uv] = 0.05;
    // 創始の炭素（1e-12 mol C/m²、有機物の半分まで）
    let orgC = 0; for (const s of ORG) orgC += A[base + s] * (SPECIES[s].atoms.C ?? 0);
    const B0 = Math.min(1e-12, 0.5 * orgC);
    if (!(B0 > 0)) return -1;
    const row = this.newRecord(0, t, cell, metabolism, tr, hyp);
    if (row < 0) return -1;
    this.slot[j] = row; this.traits.set(tr, j * NT); this.mode[j] = metabolism;
    this.curJ = j; this.curH = 0;
    this.consumeOrganics(cell, B0, env, B0); // 有機物 B0 mol C をそのままバイオマスへ（余りは水・H₂ で合わせる）
    return j;
  }

  private freeSlot(seed: string) {
    for (let j = 0; j < LMAX; j++) if (this.slot[j] < 0) return j;
    // 空きが無い：近い形質の2系統をまとめる、それでも無ければ最も少ない希少な系統を消す（遺伝的浮動として）
    // まとめてよいのは、同じ場所に住んでいる（少ない方の生息セルがすべて多い方と重なる）近い系統だけ。隔離された集団はまとめない
    const tot = this.totals();
    let a = -1, b = -1, dmin = Infinity;
    for (let i = 0; i < LMAX; i++) for (let k = i + 1; k < LMAX; k++) {
      if (this.mode[i] !== this.mode[k]) continue;
      let d = 0; for (let x = 0; x < NT; x++) d += Math.abs(this.traits[i * NT + x] - this.traits[k * NT + x]);
      if (d >= dmin || d >= 0.25) continue;
      const [bg, sm] = tot[i] >= tot[k] ? [i, k] : [k, i];
      let overlap = true;
      for (let c = 0; c < this.n && overlap; c++) if (this.bio[c * LMAX + sm] > 0 && !(this.bio[c * LMAX + bg] > 0)) overlap = false;
      if (!overlap) continue;
      dmin = d; a = i; b = k;
    }
    if (a >= 0) {
      const [big, small] = tot[a] >= tot[b] ? [a, b] : [b, a];
      for (let c = 0; c < this.n; c++) { this.bio[c * LMAX + big] += this.bio[c * LMAX + small]; this.bio[c * LMAX + small] = 0; }
      this.extinguish(small, 4, this.idOf(big));
      return small;
    }
    let s = -1, sm = Infinity;
    for (let j = 0; j < LMAX; j++) if (tot[j] < sm) { sm = tot[j]; s = j; }
    const individuals = sm / BIO_PARAMS.UNIT;
    if (s >= 0 && individuals < 1e6 && this.r(seed).next() < Math.exp(-individuals / 1e5)) {
      for (let c = 0; c < this.n; c++) { this.necro[c] += this.bio[c * LMAX + s]; this.bio[c * LMAX + s] = 0; }
      this.extinguish(s, 3, -1);
      return s;
    }
    return -1;
  }

  private extinguish(j: number, cause: number, mergedInto: number) {
    const row = this.slot[j]; if (row < 0) return;
    const o = row * RK;
    this.reg[o + 20] = this.reg[o + 20] >= 0 ? this.reg[o + 20] : this.lastT; this.reg[o + 21] = cause; this.reg[o + 23] = mergedInto;
    this.reg[o + 18] = 0;
    this.slot[j] = -1;
  }
  private lastT = 0;
  private curJ = 0;
  private curH = 0;
  private h2Rate: Float64Array = new Float64Array(0);
  private delta: Float64Array = new Float64Array(0);

  /** 系統ごとの全球の量（mol C） */
  totals() {
    const t = new Float64Array(LMAX);
    for (let c = 0; c < this.n; c++) { const a = this.area[c], o = c * LMAX; for (let j = 0; j < LMAX; j++) if (this.bio[o + j] > 0) t[j] += this.bio[o + j] * a; }
    return t;
  }

  // ───────── 環境への応答 ─────────
  /** 環境への適応（0〜1）と、合わないことによる死亡の速さ（1/年） */
  envFit(j: number, c: number, e: BioEnv) {
    const tr = this.traits, o = j * NT;
    const Tc = e.T[c] - 273.15;
    const Tup = 40 + 80 * tr[o + T.heat], Tlo = 10 - 40 * tr[o + T.cold];
    const fT = Tc > Tup ? Math.exp(-(((Tc - Tup) / 6) ** 2)) : Tc < Tlo ? Math.exp(-(((Tlo - Tc) / 6) ** 2)) : 1;
    const pHlo = 6 - 4 * tr[o + T.acid], pHhi = 8 + 3 * tr[o + T.alk], p = e.pH[c];
    const fP = p > pHhi ? Math.exp(-(((p - pHhi) / 0.7) ** 2)) : p < pHlo ? Math.exp(-(((pHlo - p) / 0.7) ** 2)) : 1;
    const Smax = 5 + 60 * tr[o + T.salt], S = e.salinity[c];
    const fS = S > Smax ? Math.exp(-(((S - Smax) / 10) ** 2)) : 1;
    const k = e.kind[c];
    const dry = k === WATER_DRY && e.soil[c] < 1;
    const fW = dry ? 0 : k === WATER_DRY ? Math.min(1, e.soil[c] / 50) * 0.5 : k === WATER_ICE ? 0.02 : 1;
    // 膜の無い自己複製系は鉱物の表面にくっついて保たれる（Ferris 1996 などの考え方。仮定）
    const fM = tr[o + T.mem] >= 0.5 ? 1 : 0.3 + 0.7 * e.mineral[c];
    const fit = fT * fP * fS * fW * fM;
    const stress = 2 * (1 - fT * fP * fS) + (dry ? 5 : 0);
    const uvD = 5 * (e.uv[c] / 15) * (1 - 0.9 * tr[o + T.uv]);
    return { fit, stress, uv: uvD, dry };
  }

  /** 形質から決まる速さ（トレードオフ：どの形質にもコストがある） */
  kinetics(j: number) {
    const tr = this.traits, o = j * NT, P = BIO_PARAMS;
    const invest = 0.25 * (tr[o + T.heat] + tr[o + T.cold] + tr[o + T.acid] + tr[o + T.alk] + tr[o + T.salt] + tr[o + T.uv])
      + 0.3 * (tr[o + T.upt] + tr[o + T.dur] + tr[o + T.mem]) + 0.2 * tr[o + T.rate];
    const eff = tr[o + T.eff], fid = tr[o + T.fid];
    const mut = 0.02 + 0.3 * (1 - fid);                    // 複製1回あたりの有害な変異の割合（Eigen の誤りのしきい値の考え方の簡略化）
    const viable = Math.pow(1 - mut, 10);                 // 子のうち生きられる割合
    const rmax = P.R_MAX * (0.2 + 0.8 * tr[o + T.rate]) * (1 - 0.5 * eff) * (1 - 0.5 * fid) * viable / (1 + invest);
    const yieldF = 0.5 + eff;                             // 速さと収率のトレードオフ（Pfeiffer, Schuster & Bonhoeffer 2001）
    const Y = this.mode[j] === 1 ? P.Y_AUTO * yieldF : P.Y_HET * yieldF;
    const maint = P.M0 * (1 + 2 * invest);
    const death = P.D0 * (1 - 0.8 * tr[o + T.dur]) * (1 - 0.5 * tr[o + T.mem]);
    const K = (this.mode[j] === 1 ? P.K_H2 : P.K_ORG) * (1 - 0.9 * tr[o + T.upt]);
    return { rmax, Y, maint, death, K, mut, invest };
  }

  // ───────── 1刻み ─────────
  step(years: number, t: number, e: BioEnv) {
    this.lastT = t;
    if (years <= 0) return;
    const n = this.n, P = BIO_PARAMS;
    const live: number[] = []; for (let j = 0; j < LMAX; j++) if (this.slot[j] >= 0) live.push(j);
    // 死骸と DOC の分解（生き物がいなくても進む）
    if (live.length === 0 && !this.anyMatter()) return;
    const nsub = Math.max(1, Math.min(8, Math.ceil(years / P.SUB_TAU)));
    const h = years / nsub;
    const kin = live.map(j => this.kinetics(j));
    this.rates = { growth: 0, death: 0, co2: 0, h2: 0, energy: 0 };
    const births = new Float64Array(LMAX);
    const h2Rate = new Float64Array(n);
    for (let s = 0; s < nsub; s++) {
      // H₂ の全球の上限を、水素を食べる系統のいる場所に、その量に比例して配る（その場の供給を超えない）
      let autoSum = 0;
      for (let c = 0; c < n; c++) { let b = 0; for (const j of live) if (this.mode[j] === 1) b += this.bio[c * LMAX + j]; h2Rate[c] = b; autoSum += b * e.area[c]; }
      for (let c = 0; c < n; c++) h2Rate[c] = autoSum > 0 ? Math.min(e.h2Supply[c], e.h2Cap * h2Rate[c] / autoSum) : 0;
      this.h2Rate = h2Rate;
      let t0 = performance.now();
      for (let c = 0; c < n; c++) this.cellStep(c, h, live, kin, e, births);
      Biosphere.prof.cell += performance.now() - t0; t0 = performance.now();
      this.decompose(h, e);
      Biosphere.prof.dec += performance.now() - t0; t0 = performance.now();
      this.disperse(h, live, e);
      Biosphere.prof.disp += performance.now() - t0;
    }
    let t1 = performance.now();
    this.drift(live, e.seed);
    this.mutate(years, t, live, kin, births, e);
    this.bookkeep(live);
    this.record(t);
    Biosphere.prof.rest += performance.now() - t1;
    for (const k of Object.keys(this.rates) as (keyof Biosphere['rates'])[]) this.rates[k] /= years;
    this.saveRng();
  }

  private anyMatter() { for (let c = 0; c < this.n; c++) if (this.doc[c] > 0 || this.ace[c] > 0 || this.necro[c] > 0) return true; return false; }

  /**
   * 1つのセルの個体群（小刻み h 年）。系統 j のバイオマス B について
   *   dB/dt = min(μ·B, Y·s − m·B) − δ·B
   * （μ：資源が十分なときの増える速さ、s：配分された基質の供給 mol/m²/年、Y：収率、m：維持、δ：死亡）を厳密に解く：
   * 資源が十分なあいだは指数的に増え、B が Y·s/(μ+m) に達すると資源で制限され、B∞ = Y·s/(m+δ) へ近づく（どの刻みの長さでも安定）。
   * 供給は「取り込みの能力（μ·B/Y × 取り込みの形質）」に比例して分ける（小刻みごとに配分し直すので、効率のよい系統が増える＝選択）
   */
  private cellStep(c: number, h: number, live: number[], kin: ReturnType<Biosphere['kinetics']>[], e: BioEnv, births: Float64Array) {
    const o = c * LMAX;
    let Btot = 0; for (const j of live) Btot += this.bio[o + j];
    if (!(Btot > 0)) { for (const j of live) { this.growth[o + j] = 0; this.fit[o + j] = 0; } return; }
    const P = BIO_PARAMS, a = e.area[c], depthL = Math.max(1e-3, e.depth[c]) * 1000, A = e.amounts, base = c * S_COUNT;
    // 供給の速さ（mol/m²/年）：たまっている量をこの小刻みで使える分 + その場でできる速さ
    let orgStock = this.doc[c]; for (const s of ORG) orgStock += A[base + s] * (SPECIES[s].atoms.C ?? 0);
    // その場でできる量のうち、この小刻みのあいだに分解されてしまう分だけを「先に取れる」とする（長く残る分は、すでにたまっている量に入っている）
    const orgRate = orgStock / h + e.prodOrgC[c] * decayShare(orgStock, e.prodOrgC[c], h);
    const h2Rate = this.h2Rate[c];
    const nCap = A[base + SP.nh3] / BIO.N, pCap = e.phosphate[c] * depthL / BIO.P, sCap = A[base + SP.h2s] / BIO.S; // 栄養で作れるバイオマス（mol C/m²）
    const orgConc = orgStock / depthL, h2Conc = e.h2Conc[c];
    const L = live.length;
    const mu = new Float64Array(L), wt = new Float64Array(L), fitv = new Float64Array(L), dth = new Float64Array(L), cause = new Uint8Array(L);
    let wOrg = 0, wH2 = 0;
    for (let i = 0; i < L; i++) {
      const j = live[i], B = this.bio[o + j]; if (!(B > 0)) continue;
      // 局所でごくわずか（セルの 10⁻⁹ 未満）になった系統は、その場の競争で消えたとする（計算の集約。死骸へ）
      if (B < 1e-9 * Btot) { this.necro[c] += B; this.bio[o + j] = 0; continue; }
      const kx = kin[i], f = this.envFit(j, c, e), auto = this.mode[j] === 1, conc = auto ? h2Conc : orgConc;
      mu[i] = kx.rmax * f.fit * conc / (kx.K + conc);
      wt[i] = (mu[i] + kx.maint) * B / kx.Y * (1 + 3 * this.traits[j * NT + T.upt]);
      if (auto) wH2 += wt[i]; else wOrg += wt[i];
      fitv[i] = f.fit; dth[i] = kx.death + f.stress + f.uv;
      cause[i] = f.dry ? 5 : f.stress > Math.max(kx.death, f.uv) ? 1 : f.uv > kx.death ? 6 : 7;
    }
    // 栄養（N・P・S）で作れる量の上限を、成長の多い系統から比例で分ける
    const nutCap = Math.min(nCap, pCap, sCap);
    let newB = 0, deadB = 0;
    for (let i = 0; i < L; i++) {
      const j = live[i], B0 = this.bio[o + j]; if (!(B0 > 0)) continue;
      const kx = kin[i], auto = this.mode[j] === 1;
      const sRate = auto ? h2Rate * wt[i] / Math.max(1e-300, wH2) : orgRate * wt[i] / Math.max(1e-300, wOrg);
      // 栄養（N・P・S）は死骸の分解（約30年）でくり返し使われるので、上限は「その場にいられる量」にかける
      const capShare = B0 + nutCap * (wt[i] / Math.max(1e-300, wOrg + wH2));
      const r = solvePop(B0, mu[i], kx.maint, dth[i], kx.Y * sRate, h, Math.min(P.KCAP * B0 / Btot + Math.max(0, P.KCAP - Btot) * wt[i] / Math.max(1e-300, wOrg + wH2), capShare));
      let B1 = r.B1, intB = r.intB;
      if (Biosphere.debug) console.log('dbg', { c, j, B0, mu: mu[i], maint: kx.maint, d: dth[i], Y: kx.Y, sRate, h, B1, intB, nutCap, capShare });
      const undec = h > 0 ? Math.min(1, P.NECRO_TAU / h * (1 - Math.exp(-h / P.NECRO_TAU))) : 1;
      // N・S の正確な確認：このセルの NH₃・H₂S（＋この小刻みに分解して戻る分）で足りる分しか作れない（足りない分は作らない。環境から借りない）
      // 足りないときは、増えた量と入れかわりの量（∫B dt）を同じ割合で小さくする（分解しきれない死骸にも N・S が入っているため）
      for (const [idx, f] of [[SP.nh3, BIO.N], [SP.h2s, BIO.S]] as const) {
        const need = (Math.max(0, B1 - B0) + dth[i] * intB * undec) * f, avail = A[base + idx]; // 正味に要る量（くり返し使われる分を差し引いた量）とたまっている量
        if (need > avail && need > 0) {
          const phi = Math.max(0, avail / need);
          // 正味に要る量は (B1 − B0)⁺ と ∫B に比例するので、両方に同じ割合をかけると正確に足りる量になる
          if (B1 > B0) B1 = B0 + phi * (B1 - B0);
          intB *= phi;
          cause[i] = 2;
        }
      }
      const Pg = Math.max(0, B1 - B0 + dth[i] * intB); // 総生産（この小刻みに作られたバイオマス）
      const used = (Pg + kx.maint * intB) / kx.Y;     // 使った基質（mol C または mol H₂）
      if (r.limited && B1 < B0) cause[i] = B1 < capShare - B0 * 1e-9 ? 2 : cause[i];
      // この小刻みに死んだ量のうち、終わりまでに分解された分は、すぐに DOC と栄養に戻す（栄養のくり返し）。残りは死骸へ
      const dead = Math.max(0, B0 + Pg - B1);
      const necroPart = dead * undec, recycled = dead - necroPart;
      this.curJ = j; this.curH = h;
      if (recycled > 0) this.remineralize(c, recycled, e);
      const before = this.bio[o + j];
      if (auto) this.autotroph(c, used, Pg, e);
      else this.heterotroph(c, used, Pg, e);
      const grown = this.bio[o + j] - before; // 実際に作れた量（基質が足りなければ少ない）
      let keep = B0 + grown - dead;
      if (keep < 0) { this.necro[c] += keep; keep = 0; } // 作れた量が足りないとき（まれ）は死骸から差し引く
      this.bio[o + j] = keep;
      this.necro[c] += necroPart;
      births[j] += grown * a;
      this.growth[o + j] = keep > 0 ? Math.log(keep / B0) / h : -dth[i];
      this.fit[o + j] = fitv[i];
      if (dead > grown) this.lastCause[j] = cause[i];
      newB += grown; deadB += dead;
    }
    this.rates.growth += newB * a; this.rates.death += deadB * a;
  }

  /**
   * 発酵型：基質 used mol C を使い、g mol C をバイオマスに。異化した炭素の 1/3 → CO₂、2/3 → DOC（酢酸）。
   * N・P・S は基質に含まれる分を使い、足りなければ NH₃・リン酸・H₂S を取り、余れば返す。残りの H・O は水と H₂ で合わせる
   */
  private heterotroph(c: number, used: number, g: number, e: BioEnv) {
    if (!(used > 0)) return;
    const a = e.area[c];
    const el = this.consumeOrganics(c, used, e, 0); // 実際に取れた基質の元素（mol/m²）
    g = Math.min(g, el.C);
    const cat = el.C - g;
    // 異化：1/3 → CO₂、2/3 → DOC（酢酸 = CH2O ×2）
    const co2 = cat / 3, docC = cat - co2;
    let dH = el.H - g * BIO.H - 2 * docC, dO = el.O - g * BIO.O - 2 * co2 - docC;
    this.env('CO2', co2 * a);
    this.ace[c] += docC; // 発酵の最後の産物（酢酸）：酸化剤の無い世界ではこれ以上発酵できない
    ({ dH, dO } = this.nutrients(c, el.N - g * BIO.N, el.P - g * BIO.P, el.S - g * BIO.S, dH, dO, e));
    this.closeHO(dH * a, dO * a);
    this.bio[c * LMAX + this.curJ] += g;
    this.ledger[LG.E_IN] += cat * E_FERM * a;
    this.rates.energy += cat * E_FERM * a; this.rates.co2 += co2 * a;
  }

  /**
   * アセトゲン型：H₂ used mol を使い、g mol C をバイオマスに（CO₂ から）。
   * 同化：CO₂ + H₂ + NH₃ + H₂S + リン酸 → バイオマス + 水（H₂ の量は元素の釣り合いで決まる）。
   * 異化：4 H₂ + 2 CO₂ → 酢酸（DOC 2 mol C）+ 2 H₂O。異化の量は「使った H₂ − 同化の H₂」
   */
  private autotroph(c: number, used: number, g: number, e: BioEnv) {
    if (!(used > 0)) return;
    const a = e.area[c];
    let dH = -g * BIO.H, dO = 2 * g - g * BIO.O;
    this.env('CO2', -g * a);
    ({ dH, dO } = this.nutrients(c, -g * BIO.N, -g * BIO.P, -g * BIO.S, dH, dO, e));
    const h2Ana = Math.max(0, -(dH - 2 * dO) / 2);
    const ace = Math.max(0, (used - h2Ana) / 4);
    // 酢酸 ace mol：CO₂ 2·ace を取り、DOC 2·ace（H 4·ace・O 2·ace）を出す → O +2·ace、H −4·ace
    this.env('CO2', -2 * ace * a);
    this.ace[c] += 2 * ace;
    dO += 4 * ace - 2 * ace; dH -= 4 * ace;
    this.closeHO(dH * a, dO * a);
    this.bio[c * LMAX + this.curJ] += g;
    const h2Cat = 4 * ace;
    this.ledger[LG.E_IN] += h2Cat * E_ACETO * a;
    this.rates.energy += h2Cat * E_ACETO * a; this.rates.h2 -= (h2Ana + h2Cat) * a; this.rates.co2 -= (g + 2 * ace) * a;
  }

  /** N・P・S の過不足を NH₃・リン酸（環境）・H₂S で合わせ、それに伴う H・O の変化を返す（d は mol/m²、正 = 余り） */
  private nutrients(c: number, dN: number, dP: number, dS: number, dH: number, dO: number, e: BioEnv) {
    // 余れば化学の量へ返す。足りなければたまっている量から取る（それでも足りない分は環境から：丸めの誤差程度）
    dH -= this.nut(c, dN, SP.nh3, NH3, 3, e);
    dH -= this.nut(c, dS, SP.h2s, H2S, 2, e);
    // P：リン酸（環境の海のリン）
    if (dP !== 0) { this.env('P', dP * e.area[c]); dH -= 3 * dP; dO -= 4 * dP; }
    return { dH, dO };
  }
  /** 1つの栄養の過不足（mol/m²、+ = 余り）。H の変化（返した分の H）を返す */
  private nut(c: number, dX: number, idx: number, atoms: Partial<Record<Element, number>>, hPer: number, e: BioEnv) {
    if (dX === 0) return 0;
    const A = e.amounts, i = c * S_COUNT + idx, a = e.area[c];
    if (dX > 0) { A[i] += dX; this.toChem(e, atoms, dX * a); return hPer * dX; }
    const want = -dX, fromStock = Math.min(want, A[i]);
    A[i] -= fromStock; this.fromChem(e, atoms, fromStock * a);
    if (want > fromStock) { this.add(LG.ENV_TAKE, atoms, (want - fromStock) * a); }
    return -hPer * want;
  }

  /** 有機物を取る（mol C）。DOC から先に、次に化学の有機物を炭素の割合で。取った元素（mol/m²）を返す。toBio > 0 なら創始（バイオマスへそのまま） */
  private consumeOrganics(c: number, molC: number, e: BioEnv, toBio: number) {
    const A = e.amounts, i = c * S_COUNT, a = e.area[c];
    const out = { C: 0, H: 0, N: 0, O: 0, P: 0, S: 0 };
    let need = molC;
    const fromDoc = Math.min(this.doc[c], need);
    if (fromDoc > 0) { this.doc[c] -= fromDoc; need -= fromDoc; out.C += fromDoc; out.H += 2 * fromDoc; out.O += fromDoc; }
    if (need > 0) {
      let stock = 0; for (const s of ORG) stock += A[i + s] * (SPECIES[s].atoms.C ?? 0);
      const fromStock = Math.min(stock, need);
      if (fromStock > 0) {
        const f = fromStock / stock;
        for (const s of ORG) {
          const m = A[i + s] * f; if (!(m > 0)) continue;
          A[i + s] -= m;
          const at = SPECIES[s].atoms;
          out.C += m * (at.C ?? 0); out.H += m * (at.H ?? 0); out.N += m * (at.N ?? 0); out.O += m * (at.O ?? 0); out.P += m * (at.P ?? 0); out.S += m * (at.S ?? 0);
          this.fromChem(e, at, m * a);
        }
        need -= fromStock;
      }
      // 残りは、この小刻みにその場でできた有機物（化学の量に入る前に取ったもの：CH2O 相当として環境から数える）
      if (need > 0) {
        let st = this.doc[c]; for (const s of ORG) st += A[i + s] * (SPECIES[s].atoms.C ?? 0);
        const fromProd = Math.min(need, e.prodOrgC[c] * this.curH * decayShare(st + need, e.prodOrgC[c], this.curH));
        this.add(LG.ENV_TAKE, { C: 1, H: 2, O: 1 }, fromProd * a);
        out.C += fromProd; out.H += 2 * fromProd; out.O += fromProd;
        need -= fromProd;
      }
    }
    if (toBio > 0) {
      // 創始：取った有機物をそのままバイオマスへ。N・P・S と H・O の差を合わせる
      const g = out.C;
      this.bio[c * LMAX + this.curJ] += g;
      const r = this.nutrients(c, out.N - g * BIO.N, out.P - g * BIO.P, out.S - g * BIO.S, out.H - g * BIO.H, out.O - g * BIO.O, e);
      this.closeHO(r.dH * a, r.dO * a);
    }
    return out;
  }

  /** バイオマス m mol C/m²（CH1.8O0.5N0.2P0.01S0.005）→ DOC（CH2O）+ 0.2 NH₃ + 0.01 リン酸 + 0.005 H₂S、H・O は水・H₂ で（呼ぶ側がバイオマスや死骸から m を引く） */
  private remineralize(c: number, m: number, e: BioEnv) {
    const a = e.area[c];
    this.doc[c] += m;
    const r = this.nutrients(c, m * BIO.N, m * BIO.P, m * BIO.S, m * (BIO.H - 2), m * (BIO.O - 1), e);
    this.closeHO(r.dH * a, r.dO * a);
  }

  /** 死骸 → DOC + NH₃ + リン酸 + H₂S（時定数 30 年）、DOC → 熱水の循環で CO₂ + H₂（10⁷ 年） */
  private decompose(h: number, e: BioEnv) {
    const P = BIO_PARAMS, fN = 1 - Math.exp(-h / P.NECRO_TAU), fD = 1 - Math.exp(-h / P.DOC_TAU_HYD);
    for (let c = 0; c < this.n; c++) {
      const a = e.area[c];
      if (this.necro[c] > 0) {
        const m = this.necro[c] * fN;
        this.necro[c] -= m;
        this.remineralize(c, m, e);
      }
      if ((this.doc[c] > 0 || this.ace[c] > 0) && e.kind[c] === WATER_OCEAN) {
        const md = this.doc[c] * fD, ma = this.ace[c] * fD, m = md + ma;
        this.doc[c] -= md; this.ace[c] -= ma;
        // CH2O + H₂O → CO₂ + 2 H₂
        this.env('CO2', m * a); this.env('H2O', -m * a); this.env('H2', 2 * m * a);
      }
    }
  }

  /** 移動：水のつながったセルどうしの拡散 + 海流（風上の流れ）、陸の水は川の終点へ */
  private disperse(h: number, live: number[], e: BioEnv) {
    const n = this.n, nb = e.neighbors, P = BIO_PARAMS, R = 6.371e6;
    const wet = (c: number) => e.kind[c] !== WATER_DRY;
    const out = new Float32Array(n * 4);
    let any = false;
    for (let c = 0; c < n; c++) {
      if (!wet(c)) continue;
      for (let q = 0; q < 4; q++) {
        const d = nb[c * 4 + q]; if (d < 0 || !wet(d)) continue;
        let rate = 1 / P.TAU_DISP;
        if (e.current) {
          const dx = e.center[d * 3] - e.center[c * 3], dy = e.center[d * 3 + 1] - e.center[c * 3 + 1], dz = e.center[d * 3 + 2] - e.center[c * 3 + 2];
          const len = Math.hypot(dx, dy, dz) || 1;
          const u = (e.current[c * 3] * dx + e.current[c * 3 + 1] * dy + e.current[c * 3 + 2] * dz) / len; // m/s
          rate += Math.max(0, u) * 3.15576e7 / (len * R);
        }
        out[c * 4 + q] = Math.min(0.2, rate * h);
        any = true;
      }
    }
    const fields: Float32Array[] = [];
    if (this.delta.length !== n) this.delta = new Float64Array(n);
    const delta = this.delta;
    const move = (get: (c: number) => number, set: (c: number, v: number) => void) => {
      delta.fill(0);
      for (let c = 0; c < n; c++) {
        const v = get(c); if (!(v > 0)) continue;
        if (wet(c)) {
          for (let q = 0; q < 4; q++) {
            const f = out[c * 4 + q]; if (!f) continue;
            const d = nb[c * 4 + q], mol = v * f * e.area[c] / 4;
            delta[c] -= mol; delta[d] += mol;
          }
        } else {
          const end = e.riverEnd[c];
          if (end >= 0 && end !== c) { const f = 1 - Math.exp(-h / 10), mol = v * f * e.area[c]; delta[c] -= mol; delta[end] += mol; }
        }
      }
      for (let c = 0; c < n; c++) if (delta[c] !== 0) set(c, Math.max(0, get(c) + delta[c] / e.area[c]));
    };
    void fields;
    if (!any && live.length === 0) return;
    for (const j of live) move(c => this.bio[c * LMAX + j], (c, v) => { this.bio[c * LMAX + j] = v; });
    move(c => this.doc[c], (c, v) => { this.doc[c] = v; });
    move(c => this.ace[c], (c, v) => { this.ace[c] = v; });
  }

  /** 遺伝的浮動：とても少ない局所の集団は偶然に消える（個体数 N のとき確率 e^(−N/5)） */
  private drift(live: number[], seed: string) {
    const r = this.r(seed), U = BIO_PARAMS.UNIT;
    for (let c = 0; c < this.n; c++) for (const j of live) {
      const B = this.bio[c * LMAX + j]; if (!(B > 0)) continue;
      const N = B * this.area[c] / U;
      if (N < 1 || (N < 50 && r.next() < Math.exp(-N / 5))) { this.necro[c] += B; this.bio[c * LMAX + j] = 0; }
    }
  }

  /** 突然変異：複製の数 × 変異率に比例して、形質の違う新しい系統ができる（向きはランダムで、環境に合わせない） */
  private mutate(years: number, t: number, live: number[], kin: ReturnType<Biosphere['kinetics']>[], births: Float64Array, e: BioEnv) {
    const r = this.r(e.seed), P = BIO_PARAMS;
    live.forEach((j, i) => {
      if (this.slot[j] < 0) return;
      const theta = births[j] / P.UNIT / Math.max(1e-30, years) * kin[i].mut; // 変異の供給 /年
      const lam = Math.min(P.MUT_MAX, theta * P.MUT_SUPPLY);
      if (!(r.next() < 1 - Math.exp(-lam * years))) return;
      // 親がいちばん多いセル
      let cell = -1, best = 0;
      for (let c = 0; c < this.n; c++) { const v = this.bio[c * LMAX + j] * this.area[c]; if (v > best) { best = v; cell = c; } }
      if (cell < 0) return;
      const k = this.freeSlot(e.seed);
      if (k < 0 || this.slot[j] < 0) return;
      const tr = new Float32Array(NT);
      for (let x = 0; x < NT; x++) tr[x] = clamp01(this.traits[j * NT + x] + P.MUT_SD * this.gauss(r));
      let kind = 'point';
      if (r.next() < 0.1) { tr[Math.floor(r.next() * NT)] = 0; kind = 'deletion'; } // 遺伝情報の欠失：1つの形質を失う
      let mode = this.mode[j];
      if (r.next() < 0.005) { mode = 1 - mode; kind = 'metabolism'; }     // まれに代謝の型が変わる
      const row = this.newRecord(this.idOf(j), t, cell, mode, tr, this.reg[this.slot[j] * RK + 22]);
      if (row < 0) return;
      this.reg[row * RK + 23] = kind === 'deletion' ? -2 : kind === 'metabolism' ? -3 : -1;
      this.slot[k] = row; this.traits.set(tr, k * NT); this.mode[k] = mode; this.lastCause[k] = 0;
      // 親の集団の 0.1% を変異体として分ける（質量は保存）
      const m = this.bio[cell * LMAX + j] * 1e-3;
      this.bio[cell * LMAX + j] -= m; this.bio[cell * LMAX + k] += m;
    });
  }

  /** 存在量・生息セル数を記録し、全球で 0 になった系統を絶滅とする */
  private bookkeep(live: number[]) {
    const tot = this.totals();
    for (const j of live) {
      const row = this.slot[j]; if (row < 0) continue;
      const o = row * RK;
      let cells = 0; for (let c = 0; c < this.n; c++) if (this.bio[c * LMAX + j] > 0) cells++;
      this.reg[o + 18] = tot[j]; this.reg[o + 19] = cells;
      if (tot[j] > this.reg[o + 17]) this.reg[o + 17] = tot[j];
      if (!(tot[j] > 0)) this.extinguish(j, this.lastCause[j] || 7, -1);
    }
  }

  /** 生物圏の歴史（時刻・バイオマス・生きている系統・絶滅した系統・独立栄養の割合）を間引いて記録（最大 BH_MAX 行） */
  hist = new Float64Array(BH_MAX * BH_K);
  private record(t: number) {
    const L = this.ledger, cnt = L[LG.HCOUNT];
    const last = cnt > 0 ? this.hist[((cnt - 1) % BH_MAX) * BH_K] : -Infinity;
    if (cnt > 0 && t - last < Math.max(1, t / 400) && t >= last) return;
    const s = this.summary();
    this.hist.set([t, s.biomass, s.lineages, s.extinct, s.lineages ? s.autotrophs / s.lineages : 0], (cnt % BH_MAX) * BH_K);
    L[LG.HCOUNT] = cnt + 1;
  }
  historyRows() {
    const cnt = this.ledger[LG.HCOUNT], out: number[][] = [];
    for (let i = Math.max(0, cnt - BH_MAX); i < cnt; i++) out.push(Array.from(this.hist.subarray((i % BH_MAX) * BH_K, (i % BH_MAX + 1) * BH_K)));
    return out;
  }

  /** 環境へ渡す物質（取ったら −、出したら +）を取り出す */
  drainExchange() { const p = { ...this.pending }; this.pending = { co2: 0, h2: 0, p: 0 }; return p; }

  // ───────── 表示・保存 ─────────
  cellTotal(c: number) { let s = 0; for (let j = 0; j < LMAX; j++) s += this.bio[c * LMAX + j]; return s; }
  /** 系統の記録の一覧（系統樹用） */
  tree() {
    const out: LineageRecord[] = [], R = this.reg;
    const aliveRow = new Map<number, number>(); for (let j = 0; j < LMAX; j++) if (this.slot[j] >= 0) aliveRow.set(this.slot[j], j);
    for (let i = 0; i < this.regCount; i++) {
      const o = i * RK;
      out.push({ id: R[o], parent: R[o + 1], born: R[o + 2], cell: R[o + 3], mode: R[o + 4], traits: Array.from(R.subarray(o + 5, o + 5 + NT)), peak: R[o + 17], abundance: R[o + 18], cells: R[o + 19], extinct: R[o + 20] >= 0 ? R[o + 20] : null, cause: R[o + 21], hypothesis: R[o + 22], mergedInto: R[o + 23], alive: aliveRow.has(i) });
    }
    return out;
  }
  summary() {
    const tot = this.totals();
    let biomass = 0, aliveN = 0, auto = 0, membrane = 0; for (let j = 0; j < LMAX; j++) if (this.slot[j] >= 0) { aliveN++; biomass += tot[j]; if (this.mode[j] === 1) auto++; if (this.traits[j * NT + T.mem] >= 0.5) membrane++; }
    let extinct = 0; for (let i = 0; i < this.regCount; i++) if (this.reg[i * RK + 20] >= 0) extinct++;
    let cells = 0; for (let c = 0; c < this.n; c++) if (this.cellTotal(c) > 0) cells++;
    return { biomass, lineages: aliveN, autotrophs: auto, protocells: membrane, recorded: this.regCount, extinct, cells, rates: { ...this.rates }, exchange: { co2: this.ledger[LG.CO2], h2: this.ledger[LG.H2], p: this.ledger[LG.P], water: this.ledger[LG.H2O], fallbackN: this.ledger[LG.ENV_TAKE + 2], fallbackS: this.ledger[LG.ENV_TAKE + 5] }, energy: this.ledger[LG.E_IN], error: this.conservationError() };
  }
  /** 地点の生命 */
  cellInfo(c: number) {
    const out: CellLineage[] = [];
    for (let j = 0; j < LMAX; j++) {
      const B = this.bio[c * LMAX + j]; if (this.slot[j] < 0 || !(B > 0)) continue;
      out.push({ id: this.idOf(j), mode: this.mode[j], biomass: B, individuals: B * this.area[c] / BIO_PARAMS.UNIT, growth: this.growth[c * LMAX + j], fit: this.fit[c * LMAX + j], traits: Array.from(this.traits.subarray(j * NT, j * NT + NT)) });
    }
    return { lineages: out.sort((a, b) => b.biomass - a.biomass), doc: this.doc[c], ace: this.ace[c], necro: this.necro[c] };
  }

  encode(): Record<string, { type: string; data: Uint8Array }> {
    const f64 = (a: Float64Array) => ({ type: 'Float64Array', data: new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)) });
    const f32 = (a: Float32Array) => ({ type: 'Float32Array', data: new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)) });
    // セル × 系統のバイオマスは、0 でないものだけ（セル番号・系統・量）で保存する
    const sparse = (arr: Float64Array, stride: number) => {
      const idx: number[] = [], val: number[] = [];
      for (let i = 0; i < arr.length; i++) if (arr[i] !== 0) { idx.push(i); val.push(arr[i]); }
      return { idx: Float64Array.from(idx), val: Float64Array.from(val), stride };
    };
    const b = sparse(this.bio, LMAX), dc = sparse(this.doc, 1), ne = sparse(this.necro, 1), ac = sparse(this.ace, 1);
    return {
      bioSlot: f64(Float64Array.from(this.slot)), bioTraits: f32(this.traits), bioMode: f64(Float64Array.from(this.mode)), bioCause: f64(Float64Array.from(this.lastCause)),
      bioIdx: f64(b.idx), bioVal: f64(b.val), docIdx: f64(dc.idx), docVal: f64(dc.val), necroIdx: f64(ne.idx), necroVal: f64(ne.val), aceIdx: f64(ac.idx), aceVal: f64(ac.val),
      bioReg: f64(this.reg.slice(0, this.regCount * RK)), bioLedger: f64(this.ledger), bioHist: f64(this.hist)
    };
  }
  private decode(fields: Record<string, { type: string; data: Uint8Array }>) {
    const f64 = (k: string) => { const x = fields[k]; return x ? new Float64Array(x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength)) : null; };
    const f32 = (k: string) => { const x = fields[k]; return x ? new Float32Array(x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength)) : null; };
    const slot = f64('bioSlot'); if (!slot) return;
    for (let j = 0; j < LMAX; j++) this.slot[j] = slot[j] ?? -1;
    const tr = f32('bioTraits'); if (tr && tr.length === this.traits.length) this.traits.set(tr);
    const md = f64('bioMode'); if (md) for (let j = 0; j < LMAX; j++) this.mode[j] = md[j] ?? 0;
    const cs = f64('bioCause'); if (cs) for (let j = 0; j < LMAX; j++) this.lastCause[j] = cs[j] ?? 0;
    const fill = (arr: Float64Array, ik: string, vk: string) => { const i = f64(ik), v = f64(vk); if (i && v) for (let q = 0; q < i.length; q++) if (i[q] < arr.length) arr[i[q]] = v[q]; };
    fill(this.bio, 'bioIdx', 'bioVal'); fill(this.doc, 'docIdx', 'docVal'); fill(this.necro, 'necroIdx', 'necroVal'); fill(this.ace, 'aceIdx', 'aceVal');
    const rg = f64('bioReg'); if (rg) this.reg.set(rg.subarray(0, Math.min(rg.length, this.reg.length)));
    const lg = f64('bioLedger'); if (lg) this.ledger.set(lg.subarray(0, Math.min(lg.length, this.ledger.length)));
    const bh = f64('bioHist'); if (bh && bh.length === this.hist.length) this.hist.set(bh);
  }
}

export interface LineageRecord { id: number; parent: number; born: number; cell: number; mode: number; traits: number[]; peak: number; abundance: number; cells: number; extinct: number | null; cause: number; hypothesis: number; mergedInto: number; alive: boolean }
export interface CellLineage { id: number; mode: number; biomass: number; individuals: number; growth: number; fit: number; traits: number[] }

/** 従属栄養が使える有機物（生命エンジンの分子） */
export const ORG = [SP.hcho, SP.aa, SP.sugar, SP.base, SP.fa, SP.nt, SP.pep, SP.rna];
function clamp01(x: number) { return Math.min(1, Math.max(0, x)); }
/** 定常のたまり stock とできる速さ prod（寿命 τ = stock/prod）のとき、h 年にできる量のうち、その間に分解される割合 */
function decayShare(stock: number, prod: number, h: number) {
  if (!(prod > 0) || !(h > 0)) return 0;
  const tau = stock / prod;
  if (!(tau > 0)) return 1;
  const x = h / tau;
  return x < 1e-6 ? x / 2 : 1 - (1 - Math.exp(-x)) / x;
}

/**
 * dB/dt = min(μB, F − mB) − δB を h 年ぶん解く（F = Y·s：供給で作れる速さ mol C/m²/年、Kc：収容力の上限）。
 * B1（終わりの量）と ∫B dt（死亡・維持の量の計算用）を返す
 */
export function solvePop(B0: number, mu: number, m: number, d: number, F: number, h: number, Kc: number) {
  let B = B0, t = 0, intB = 0, limited = false;
  const Bsw = F / (mu + m); // これより多いと資源で制限される
  if (B < Bsw && mu > 0) {
    const r = mu - d;
    const t1 = r > 0 ? Math.log(Math.min(Bsw, Kc) / B) / r : Infinity;
    const tt = Math.min(h, Math.max(0, t1));
    const B1 = Math.abs(r) < 1e-12 ? B : B * Math.exp(r * tt);
    intB += Math.abs(r) < 1e-12 ? B * tt : (B1 - B) / r;
    B = B1; t = tt;
  }
  if (t < h) {
    // 資源で制限：B → B∞ = F/(m+δ)
    limited = true;
    const k = m + d, Binf = k > 0 ? Math.min(F / k, Math.max(Kc, B)) : B, rem = h - t;
    const e = Math.exp(-k * rem);
    const B1 = Binf + (B - Binf) * e;
    intB += k > 0 ? Binf * rem + (B - Binf) * (1 - e) / k : B * rem;
    B = B1;
  }
  return { B1: Math.max(0, B), intB: Math.max(0, intB), limited };
}
