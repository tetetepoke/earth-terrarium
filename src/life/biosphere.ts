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
export const LMAX = 32, NT = 13, RMAX = 4096;
/** 系統の記録の列（版3は形質12・24列。読み込みで変換する） */
export const RC = { ID: 0, PARENT: 1, BORN: 2, CELL: 3, MODE: 4, TR: 5, PEAK: 5 + NT, AB: 6 + NT, CELLS: 7 + NT, EXT: 8 + NT, CAUSE: 9 + NT, HYP: 10 + NT, MERGED: 11 + NT } as const;
export const RK = 12 + NT;
export const TRAITS = ['rate', 'fidelity', 'heat', 'cold', 'acid', 'alkali', 'salt', 'uv', 'efficiency', 'uptake', 'durability', 'membrane', 'nfix'] as const;
export const TRAIT_JA = ['複製速度', '複製精度', '耐熱性', '耐寒性', '耐酸性', '耐アルカリ性', '耐塩性', '紫外線耐性', 'エネルギー利用効率', '栄養物質の利用能力', '分解されにくさ', '細胞膜', '窒素固定'];
export const T = { rate: 0, fid: 1, heat: 2, cold: 3, acid: 4, alk: 5, salt: 6, uv: 7, eff: 8, upt: 9, dur: 10, mem: 11, nfix: 12 } as const;
export const METABOLISMS = [
  { key: 'ferment', ja: '発酵型の従属栄養（有機物を使う）', short: '発酵', status: '近似モデル：発酵の経路は実在するが、前生物的な有機物で生きる原始的な形は仮説', eats: '有機物', makes: 'CO₂・酢酸・H₂' },
  { key: 'acetogen', ja: '水素で生きる独立栄養（アセトゲン型）', short: '酢酸生成', status: '実在する経路（ウッド・リュングダール経路）を簡略化。最古の代謝とする説（Martin & Russell 2007）は仮説', eats: 'H₂・CO₂', makes: '酢酸' },
  { key: 'methanogen', ja: 'メタン生成（水素・酢酸から）', short: 'メタン生成', status: '実在する経路（水素資化型・酢酸分解型のメタン生成）を簡略化。古い時代の代謝と考えられている（Ueno et al. 2006 の 35億年前の痕跡は議論あり）', eats: 'H₂・CO₂・酢酸', makes: 'CH₄（メタン）' },
  { key: 'phototroph', ja: '酸素を出さない光合成（硫化水素・水素を使う）', short: '光合成（酸素なし）', status: '実在する経路（緑色硫黄細菌・紅色細菌など）を簡略化。酸素を出す光合成より前に現れたと考えられている', eats: '光・CO₂・H₂S・H₂', makes: '硫酸' },
  { key: 'sulfate', ja: '硫酸還元（有機物・酢酸を硫酸で分解）', short: '硫酸還元', status: '実在する経路を簡略化。約35億年前の硫黄同位体の痕跡（Shen et al. 2001）は議論あり', eats: '酢酸・有機物・硫酸', makes: 'CO₂・H₂S' }
];
export const MODE_COUNT = 5;
/** 水素を使う代謝（アセトゲン・メタン生成・光合成の電子供与体）。大気の H₂ の配分に使う */
const USES_H2 = [false, true, true, true, false];
/** 基質のたまり（セルごと）：有機物（mol C）・H₂（mol）・酢酸（mol C）・H₂S（mol S） */
const PO = 0, PH = 1, PA = 2, PS = 3;
/** 代謝ごとに使うたまりと、その代謝の基質の単位への換算（1 mol あたり） */
const POOL_EQ: number[][] = [
  [1, 0, 0, 0],            // 発酵：有機物 mol C
  [0, 1, 0, 0],            // アセトゲン：H₂ mol
  [0, 1, 0.5, 0],          // メタン生成：H₂ 相当 mol（酢酸 1 mol C = ACE_EQ）
  [0, 1, 0, 4],            // 光合成：H₂ 相当 mol（H₂S 1 mol = 電子 8 = H₂ 4）
  [1, 0, 1, 0]             // 硫酸還元：mol C（有機物・酢酸）。硫酸で上限
];
/** 先に計算する代謝（ほかの代謝の基質を作る：発酵 → H₂・酢酸、光合成 → 硫酸）。残りはその後に計算する（同じ場所で H₂ や酢酸を受け渡す共生） */
const PHASE1 = [true, false, false, true, false];
export const CAUSES = ['', '環境が合わなくなった（温度・pH・塩分）', '資源（エネルギー・栄養）の不足', '少数で偶然消えた（遺伝的浮動）', '近い形質の系統にまとめた（計算の集約）', '生息地が無くなった（乾燥・マグマ）', '紫外線', '競争に負けた', '光が足りない'];

/** バイオマス 1 mol C あたりの元素 */
export const BIO: Record<Element, number> = { C: 1, H: 1.8, O: 0.5, N: 0.2, P: 0.01, S: 0.005 };
const DOC: Partial<Record<Element, number>> = { C: 1, H: 2, O: 1 };
const NH3: Partial<Record<Element, number>> = { N: 1, H: 3 }, H2S: Partial<Record<Element, number>> = { H: 2, S: 1 };
const A_CO2: Partial<Record<Element, number>> = { C: 1, O: 2 }, A_H2: Partial<Record<Element, number>> = { H: 2 }, A_P: Partial<Record<Element, number>> = { H: 3, P: 1, O: 4 }, A_H2O: Partial<Record<Element, number>> = { H: 2, O: 1 };
const A_CH4: Partial<Record<Element, number>> = { C: 1, H: 4 }, A_N2: Partial<Record<Element, number>> = { N: 2 }, A_SO4: Partial<Record<Element, number>> = { H: 2, S: 1, O: 4 };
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
  META_RATE: 1e-7,    // 1/年：1系統から別の代謝の型の系統ができる速さ（多くの遺伝子が要る大きな変化。速さは分かっていない：仮説のパラメータ。刻みの長さによらない）
  TAU_DISP: 1,        // 年：隣のセルへの拡散の時定数（水平の渦拡散 10³ m²/s、セル 約156 km）
  KP_H2: 1000,        // m/年：大気と水の H₂ の交換の速さ（ピストン速度 約3 m/日）
  HENRY_H2: 0.78,     // mol/m³/atm（7.8×10⁻⁴ M/atm）
  VENT_H2_SHARE: 0.5, // 放出される H₂ のうち海底の熱水から出る割合
  SUB_TAU: 1000,      // 年：競争・選択の小刻み（長い刻みはこれ以下の小刻みに分ける、最大8回）
  Y_METH: 0.02,       // メタン生成の収率（C-mol/mol H₂ 相当。酢酸 1 mol C = H₂ 0.5 mol 相当）
  Y_PHOTO: 0.35,      // 光合成の収率（C-mol/mol H₂ 相当の電子供与体。CO₂ → バイオマスに H₂ 約 2.4 mol 相当 → 上限約 0.4。エネルギーは光）
  ACE_EQ: 0.5,        // メタン生成で酢酸 1 mol C を H₂ 何 mol 分とみなすか（ΔG の比の目安：酢酸分解 −31 kJ/酢酸、水素資化 −34 kJ/CH₄ ÷ 4 H₂ を、低い H₂ の濃さで比べた値。仮定）
  Y_SRB: 0.15,        // 硫酸還元の収率（C-mol/C-mol）
  PAR_K: 30,          // W/m²：光合成の光の半飽和（光合成に使える光 = 日射の 45%）
  BURY: 3e-5,         // 1/年：海底の死骸が埋没する速さ（生産の約 0.1% が埋没する現在の海の割合に合う桁：Berner 1982）
  SO4_HYD: 1e7,       // 年：硫酸が熱水の循環で取り除かれる時定数（硬石膏の沈殿）
  NFIX_COST: 0.4      // 窒素固定の形質 1 のとき収率が 40% 下がる（ニトロゲナーゼ 16 ATP/N₂：Postgate 1982 の桁）
};
const E_FERM = 35, E_ACETO = 20, E_METH = 25, E_SRB = 40; // kJ：異化 1 mol C（発酵・硫酸還元）・1 mol H₂（酢酸生成・メタン生成）で得るエネルギー（環境の濃さでの ΔG の目安）。光合成は光のエネルギー（数えない）

export interface BioEnv {
  n: number; area: Float64Array; neighbors: Int32Array; center: Float64Array;
  T: Float32Array; pH: Float32Array; salinity: Float32Array; kind: Uint8Array; depth: Float32Array; soil: Float32Array;
  uv: Float32Array; mineral: Float32Array; phosphate: Float32Array; current: Float32Array | null; riverEnd: Int32Array;
  /** 生命エンジンの化学の量（mol/m²、セル × 分子）と、その場でできる速さ（mol/m²/年） */
  amounts: Float64Array; prodOrgC: Float64Array; prodN: Float64Array; prodS: Float64Array;
  /** H₂ のその場の供給（mol/m²/年）・溶けた濃さ（mol/L）・全球で生物が使える H₂ の速さ（mol/年） */
  h2Supply: Float64Array; h2Conc: Float64Array; h2Cap: number; atmH2: number;
  /** 光合成に使える光（年平均の日射 × 0.45、W/m²）、火山の SO₂ からできる硫酸（mol S/m²/年） */
  par: Float32Array; so4Prod: Float64Array;
  /** 記録用の全球の値（大気の CH₄ ppm・H₂・CO₂・N₂、平均気温 ℃、海の pH、NH₃ の総量 mol） */
  globals?: { ch4: number; h2: number; co2: number; n2: number; T: number; pH: number; nh3: number };
  seed: string;
  /** 化学の量から取った・返した元素（生命エンジンの台帳へ） */
  chemTake(atoms: Partial<Record<Element, number>>, mol: number): void;
  chemGive(atoms: Partial<Record<Element, number>>, mol: number): void;
}

const LG = { ENV_TAKE: 0, ENV_GIVE: 6, CHEM_TAKE: 12, CHEM_GIVE: 18, E_IN: 24, RNG: 25, RNG_INIT: 29, REG_COUNT: 30, NEXT_ID: 31, CO2: 32, H2: 33, P: 34, H2O: 35, HCOUNT: 36,
  MERGES: 40, CAPDROPS: 41, CAPFULL: 50, SO4_IN: 51, DROP_AGE: 52, DROP_PEAK: 53, MERGE_PEAK: 54, CH4: 42, N2: 43, BURY_C: 44, SO4: 45, NFIX: 46, SOX: 47, SRED: 48, METH: 49, LEN: 64 } as const;
/** 生物圏の歴史の列：時刻・バイオマス・生きている系統・絶滅した系統・独立栄養の割合・代謝ごとのバイオマス（5）・CH₄・CO₂・窒素固定・埋没・硫黄の酸化・硫酸還元（mol/年） */
const BH_MAX = 400, BH_K = 24;
/** 16〜23：環境（大気の CH₄ ppm・H₂・CO₂・N₂ のモル分率、平均気温 ℃、海の pH、NH₃ の総量 mol、硫酸の総量 mol） */
export const BH_COLS = { T: 0, BIOMASS: 1, LINEAGES: 2, EXTINCT: 3, AUTO: 4, MODE0: 5, CH4: 10, CO2: 11, NFIX: 12, BURY: 13, SOX: 14, SRED: 15, ATM_CH4: 16, ATM_H2: 17, ATM_CO2: 18, ATM_N2: 19, TEMP: 20, PH: 21, NH3: 22, SO4: 23 } as const;
const WATER_DRY = 0, WATER_OCEAN = 1, WATER_ICE = 3;

export class Biosphere {
  readonly n: number;
  slot: Int32Array;        // 計算中の系統 → 記録の行（−1 = 空き）
  traits: Float32Array;    // LMAX × NT
  mode: Uint8Array;        // 代謝の型
  bio: Float64Array;       // セル × LMAX（mol C/m²）
  doc: Float64Array;       // mol C/m²：分解しやすい溶けた有機物（死骸の分解から。発酵できる）
  ace: Float64Array;       // mol C/m²：酢酸（発酵・アセトゲンの産物。発酵はできないが、メタン生成・硫酸還元が使う）
  so4: Float64Array;       // mol S/m²：硫酸（光合成で H₂S から、火山の SO₂ から。硫酸還元が使う）
  h2loc: Float64Array;     // mol/m²：その場の溶けた H₂（発酵が出し、水素を使う生物がその場で使う。刻みの終わりに残りを大気へ）
  necro: Float64Array;     // mol C/m²
  reg: Float64Array;       // RMAX × RK
  ledger: Float64Array;
  /** 直前の刻みの値（表示用） */
  growth: Float32Array;    // セル × LMAX：正味の増える速さ 1/年
  fit: Float32Array;       // セル × LMAX：環境への適応 0〜1
  lastCause: Uint8Array;   // 系統ごとの直近のいちばん大きな死亡の原因
  pending = { co2: 0, h2: 0, p: 0, ch4: 0, n2: 0, bury: new Float64Array(6) }; // 環境へ返す（+）・取る（−）mol（埋没は元素 C,H,N,O,P,S の mol）
  rates = { growth: 0, death: 0, co2: 0, h2: 0, energy: 0, ch4: 0, nfix: 0, bury: 0, sox: 0, sred: 0 }; // 全球の直近の速さ（/年）
  modeBio = new Float64Array(MODE_COUNT);
  private capDrop = false;
  private curFix = 0;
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
    this.so4 = new Float64Array(n);
    this.h2loc = new Float64Array(n);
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
  /** 生物圏の中の元素の量（mol、C・H・N・O・P・S の順）：バイオマス・死骸・DOC・酢酸・硫酸・その場の H₂ */
  inventory() {
    const out = new Float64Array(6);
    for (let e = 0; e < 6; e++) {
      const el = ELS[e]; let inv = 0;
      for (let c = 0; c < this.n; c++) {
        let b = this.necro[c];
        for (let j = 0; j < LMAX; j++) b += this.bio[c * LMAX + j];
        inv += (b * BIO[el] + (this.doc[c] + this.ace[c]) * (DOC[el] ?? 0) + this.so4[c] * (A_SO4[el] ?? 0) + this.h2loc[c] * (A_H2[el] ?? 0)) * this.area[c];
      }
      out[e] = inv;
    }
    return out;
  }
  conservationError() {
    let worst = 0;
    const I = this.inventory();
    for (let e = 0; e < 6; e++) {
      const inv = I[e];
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
  private env(species: 'CO2' | 'H2' | 'P' | 'H2O' | 'CH4' | 'N2' | 'SO4', mol: number) {
    if (mol === 0) return;
    const atoms = species === 'CO2' ? A_CO2 : species === 'H2' ? A_H2 : species === 'P' ? A_P : species === 'CH4' ? A_CH4 : species === 'N2' ? A_N2 : species === 'SO4' ? A_SO4 : A_H2O;
    if (mol > 0) this.add(LG.ENV_GIVE, atoms, mol); else this.add(LG.ENV_TAKE, atoms, -mol);
    switch (species) {
      case 'CO2': this.pending.co2 += mol; this.ledger[LG.CO2] += mol; break;
      case 'H2': this.pending.h2 += mol; this.ledger[LG.H2] += mol; break;
      case 'P': this.pending.p += mol; this.ledger[LG.P] += mol; break;
      case 'CH4': this.pending.ch4 += mol; this.ledger[LG.CH4] += mol; break;
      case 'N2': this.pending.n2 += mol; this.ledger[LG.N2] += mol; break;
      case 'SO4': this.ledger[LG.SO4] += mol; if (mol < 0) this.ledger[LG.SO4_IN] -= mol; break; // 火山の硫黄・熱水（環境の硫黄の量へは反映しない）
      default: this.ledger[LG.H2O] += mol;
    }
  }
  /** 残った H と O を水と H₂ で合わせる（d = 入った − 出た、mol/m²）。H₂ はその場の溶けた H₂ と出し入れし、足りない分は大気から */
  private closeHO(dH: number, dO: number, c = -1) {
    const a = c >= 0 ? this.area[c] : 1;
    this.env('H2O', dO * a);
    let h2 = (dH - 2 * dO) / 2; // mol/m²（+ 出す、− 取る）
    if (c >= 0) {
      if (h2 > 0) { this.h2loc[c] += h2; h2 = 0; }
      else if (h2 < 0) { const take = Math.min(-h2, this.h2loc[c]); this.h2loc[c] -= take; h2 += take; }
      if (h2 < 0 && this.h2Left.length > c) this.h2Left[c] = Math.max(0, this.h2Left[c] + h2 / Math.max(1e-9, this.curH || 1));
    }
    this.env('H2', h2 * a);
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
    for (let i = 0; i < NT; i++) R[o + RC.TR + i] = tr[i] ?? 0;
    R[o + RC.EXT] = -1; R[o + RC.HYP] = hyp; R[o + RC.MERGED] = -1;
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
      if (keep.has(i) || R[i * RK + RC.EXT] < 0 || hasChild.has(R[i * RK])) continue;
      if (R[i * RK + RC.EXT] < bestT) { bestT = R[i * RK + RC.EXT]; best = i; }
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
      this.capDrop = true; this.extinguish(s, 3, -1); this.capDrop = false;
      return s;
    }
    this.ledger[LG.CAPFULL]++; // 上限で新しい系統を作れなかった回数
    return -1;
  }

  private extinguish(j: number, cause: number, mergedInto: number) {
    const row = this.slot[j]; if (row < 0) return;
    const o = row * RK;
    this.reg[o + RC.EXT] = this.reg[o + RC.EXT] >= 0 ? this.reg[o + RC.EXT] : this.lastT; this.reg[o + RC.CAUSE] = cause; this.reg[o + RC.MERGED] = mergedInto;
    this.reg[o + RC.AB] = 0;
    // 上限の影響の検証：上限で消した・まとめた系統の、年齢の合計と存在量の最大（大きな系統が消されていないかを見る）
    if (cause === 4) { this.ledger[LG.MERGES]++; this.ledger[LG.MERGE_PEAK] = Math.max(this.ledger[LG.MERGE_PEAK], this.reg[o + RC.PEAK]); }
    else if (cause === 3 && mergedInto === -1 && this.capDrop) { this.ledger[LG.CAPDROPS]++; this.ledger[LG.DROP_AGE] += this.lastT - this.reg[o + RC.BORN]; this.ledger[LG.DROP_PEAK] = Math.max(this.ledger[LG.DROP_PEAK], this.reg[o + RC.PEAK]); }
    this.slot[j] = -1;
  }
  private lastT = 0;
  private curJ = 0;
  private curH = 0;
  private h2Rate: Float64Array = new Float64Array(0);
  private h2Left: Float64Array = new Float64Array(0);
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
    const k = e.kind[c];
    // 海氷の下の海：水は凍る温度（約 −1.8 ℃）より冷えない（熱水の噴出孔の生物などは氷の下でも生きられる）
    const underIce = k === WATER_ICE && e.depth[c] > 10;
    const Tc = underIce ? Math.max(-1.8, e.T[c] - 273.15) : e.T[c] - 273.15;
    const Tup = 40 + 80 * tr[o + T.heat], Tlo = 10 - 40 * tr[o + T.cold];
    const fT = Tc > Tup ? Math.exp(-(((Tc - Tup) / 6) ** 2)) : Tc < Tlo ? Math.exp(-(((Tlo - Tc) / 6) ** 2)) : 1;
    const pHlo = 6 - 4 * tr[o + T.acid], pHhi = 8 + 3 * tr[o + T.alk], p = e.pH[c];
    const fP = p > pHhi ? Math.exp(-(((p - pHhi) / 0.7) ** 2)) : p < pHlo ? Math.exp(-(((pHlo - p) / 0.7) ** 2)) : 1;
    const Smax = 5 + 60 * tr[o + T.salt], S = e.salinity[c];
    const fS = S > Smax ? Math.exp(-(((S - Smax) / 10) ** 2)) : 1;
    const dry = k === WATER_DRY && e.soil[c] < 1;
    const fW = dry ? 0 : k === WATER_DRY ? Math.min(1, e.soil[c] / 50) * 0.5 : underIce ? 0.5 : k === WATER_ICE ? 0.02 : 1; // 氷の下の海は、大気との交換・混合が弱い分を半分とする（仮定）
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
    const md = this.mode[j], nfix = tr[o + T.nfix];
    const Y0 = md === 0 ? P.Y_HET : md === 1 ? P.Y_AUTO : md === 2 ? P.Y_METH : md === 3 ? P.Y_PHOTO : P.Y_SRB;
    const Y = Y0 * yieldF * (1 - P.NFIX_COST * nfix);      // 窒素固定の酵素（ニトロゲナーゼ）を持つコスト
    const maint = P.M0 * (1 + 2 * invest);
    const death = P.D0 * (1 - 0.8 * tr[o + T.dur]) * (1 - 0.5 * tr[o + T.mem]);
    const K = (md === 0 || md === 4 ? P.K_ORG : P.K_H2) * (1 - 0.9 * tr[o + T.upt]);
    return { rmax, Y, maint, death, K, mut, invest, nfix };
  }

  // ───────── 1刻み ─────────
  step(years: number, t: number, e: BioEnv) {
    this.lastT = t;
    if (years <= 0) return;
    const n = this.n, P = BIO_PARAMS;
    const live: number[] = []; for (let j = 0; j < LMAX; j++) if (this.slot[j] >= 0) live.push(j);
    // 死骸と DOC の分解（生き物がいなくても進む）
    if (live.length === 0 && !this.anyMatter()) { this.record(t, e); return; }
    const nsub = Math.max(1, Math.min(8, Math.ceil(years / P.SUB_TAU)));
    const h = years / nsub;
    const kin = live.map(j => this.kinetics(j));
    this.rates = { growth: 0, death: 0, co2: 0, h2: 0, energy: 0, ch4: 0, nfix: 0, bury: 0, sox: 0, sred: 0 };
    const births = new Float64Array(LMAX);
    const h2Rate = new Float64Array(n);
    if (this.h2Left.length !== n) this.h2Left = new Float64Array(n);
    for (let s = 0; s < nsub; s++) {
      // H₂ の全球の上限を、水素を食べる系統のいる場所に、その量に比例して配る（その場の供給を超えない）
      let autoSum = 0;
      for (let c = 0; c < n; c++) { let b = 0; for (const j of live) if (USES_H2[this.mode[j]]) b += this.bio[c * LMAX + j]; h2Rate[c] = b; autoSum += b * e.area[c]; }
      for (let c = 0; c < n; c++) h2Rate[c] = autoSum > 0 ? Math.min(e.h2Supply[c], e.h2Cap * h2Rate[c] / autoSum) : 0;
      this.h2Rate = h2Rate;
      this.h2Left.set(h2Rate);
      let t0 = performance.now();
      for (let c = 0; c < n; c++) this.cellStep(c, h, live, kin, e, births);
      Biosphere.prof.cell += performance.now() - t0; t0 = performance.now();
      this.decompose(h, e);
      this.mixOcean(e);
      Biosphere.prof.dec += performance.now() - t0; t0 = performance.now();
      this.disperse(h, live, e);
      Biosphere.prof.disp += performance.now() - t0;
    }
    let t1 = performance.now();
    this.drift(live, e.seed);
    this.mutate(years, t, live, kin, births, e);
    this.bookkeep(live);
    for (const k of Object.keys(this.rates) as (keyof Biosphere['rates'])[]) this.rates[k] /= years;
    this.record(t, e); // 速さ（/年）にしてから記録する
    Biosphere.prof.rest += performance.now() - t1;
    this.saveRng();
  }

  /** 硫酸は海の中でよく混ざっている（滞留時間が混合の時間 約千年より長い）とし、海のセルで面積の重みで平らにする */
  private mixOcean(e: BioEnv) {
    let tot = 0, ar = 0;
    for (let c = 0; c < this.n; c++) if (isSea(e, c)) { tot += this.so4[c] * e.area[c]; ar += e.area[c]; }
    if (!(ar > 0)) return;
    const m = tot / ar;
    for (let c = 0; c < this.n; c++) if (isSea(e, c)) this.so4[c] = m;
  }

  private anyMatter() { for (let c = 0; c < this.n; c++) if (this.doc[c] > 0 || this.ace[c] > 0 || this.necro[c] > 0 || this.so4[c] > 0 || this.h2loc[c] > 0) return true; return false; }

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
    // 濃さ：たまっている量 ＋ この小刻みにできて分解される前の量（できる速さだけで、たまりが無い場所でも 0 にしない）
    const orgConc = orgRate * h / depthL, h2Conc = e.h2Conc[c] + this.h2loc[c] / depthL;
    const aceConc = this.ace[c] / depthL, h2sConc = A[base + SP.h2s] / depthL, so4Conc = this.so4[c] / depthL;
    // 光：年平均の日射のうち光合成に使える分（光合成をする生物は水の表層の光の届く層に住むとする）。氷の下は 5%（仮定）
    const kd = e.kind[c];
    const light = (e.par[c] / (e.par[c] + P.PAR_K)) * (kd === WATER_ICE ? 0.05 : 1);
    const L = live.length;
    const mu = this.sMu.length >= L ? this.sMu : (this.sMu = new Float64Array(LMAX));
    const wt = this.sWt, fitv = this.sFit, dth = this.sDth, cause = this.sCause;
    const W = this.sW; W.fill(0); // 0〜3：1回目の代謝の重み、4〜7：2回目の代謝の重み（たまりごと）
    let wAll = 0;
    for (let i = 0; i < L; i++) {
      mu[i] = 0; wt[i] = 0;
      const j = live[i], B = this.bio[o + j]; if (!(B > 0)) continue;
      // 局所でごくわずか（セルの 10⁻⁹ 未満）になった系統は、その場の競争で消えたとする（計算の集約。死骸へ）
      if (B < 1e-9 * Btot) { this.necro[c] += B; this.bio[o + j] = 0; continue; }
      const kx = kin[i], f = this.envFit(j, c, e), md = this.mode[j];
      const conc = md === 0 ? orgConc : md === 1 ? h2Conc : md === 2 ? Math.max(h2Conc, P.ACE_EQ * aceConc)
        : md === 3 ? Math.max(h2Conc, 4 * h2sConc) : Math.min(orgConc + aceConc, 2 * so4Conc);
      const fL = md === 3 ? light : 1;
      mu[i] = kx.rmax * f.fit * fL * conc / (kx.K + conc);
      wt[i] = (mu[i] + kx.maint) * B / kx.Y * (1 + 3 * this.traits[j * NT + T.upt]);
      const eq = POOL_EQ[md], off = PHASE1[md] ? 0 : 4; for (let p = 0; p < 4; p++) if (eq[p] > 0) W[off + p] += wt[i];
      wAll += wt[i];
      fitv[i] = f.fit; dth[i] = kx.death + f.stress + f.uv;
      cause[i] = f.dry ? 5 : md === 3 && light < 0.05 ? 8 : f.stress > Math.max(kx.death, f.uv) ? 1 : f.uv > kx.death ? 6 : 7;
    }
    const nutCap = Math.min(nCap, pCap, sCap);
    const rate = this.sRate;
    let newB = 0, deadB = 0;
    for (let phase = 1; phase <= 2; phase++) {
      // たまりの供給の速さ（mol/m²/年）。2回目は、1回目の代謝が作った H₂・酢酸・硫酸を含めて計算し直す（その場の受け渡し）
      if (phase === 1) { rate[PO] = orgRate; rate[PH] = h2Rate + this.h2loc[c] / h; rate[PA] = this.ace[c] / h; rate[PS] = A[base + SP.h2s] / h; }
      else {
        let st = this.doc[c]; for (const s2 of ORG) st += A[base + s2] * (SPECIES[s2].atoms.C ?? 0);
        rate[PO] = Math.min(orgRate, st / h + e.prodOrgC[c] * decayShare(st, e.prodOrgC[c], h));
        rate[PH] = this.h2Left[c] + this.h2loc[c] / h; rate[PA] = this.ace[c] / h; rate[PS] = A[base + SP.h2s] / h;
      }
      for (let i = 0; i < L; i++) {
        const j = live[i], B0 = this.bio[o + j]; if (!(B0 > 0) || !(wt[i] > 0)) continue;
        const md = this.mode[j]; if (PHASE1[md] !== (phase === 1)) continue;
        const kx = kin[i], eq = POOL_EQ[md], sh = this.sSh, off = phase === 1 ? 0 : 4;
        let sRate = 0;
        // 1回目の代謝は、たまりを1回目と2回目の代謝の重みの比で分けた分だけ使い、2回目の代謝は残りを2回目どうしで分ける（どちらも先に取る有利は無い）
        for (let p = 0; p < 4; p++) { sh[p] = eq[p] > 0 ? rate[p] * wt[i] / Math.max(1e-300, phase === 1 ? W[p] + W[4 + p] : W[off + p]) * eq[p] : 0; sRate += sh[p]; }
        if (md === 4) sRate = Math.min(sRate, 2 * (this.so4[c] / h) * wt[i] / Math.max(1e-300, W[4 + PO])); // 硫酸 1 mol で有機物 2 mol C
        // 栄養（N・P・S）は死骸の分解（約30年）でくり返し使われるので、上限は「その場にいられる量」にかける
        const capShare = B0 + nutCap * (wt[i] / Math.max(1e-300, wAll));
        const r = solvePop(B0, mu[i], kx.maint, dth[i], kx.Y * sRate, h, Math.min(P.KCAP * B0 / Btot + Math.max(0, P.KCAP - Btot) * wt[i] / Math.max(1e-300, wAll), capShare));
        let B1 = r.B1, intB = r.intB;
        const undec = h > 0 ? Math.min(1, P.NECRO_TAU / h * (1 - Math.exp(-h / P.NECRO_TAU))) : 1;
        // N・S の正確な確認：このセルの NH₃・H₂S で足りる分しか作れない（窒素固定の形質の割合は大気の N₂ から取れる）
        for (const [idx, f] of [[SP.nh3, BIO.N * (1 - kx.nfix)], [SP.h2s, BIO.S]] as const) {
          const need = (Math.max(0, B1 - B0) + dth[i] * intB * undec) * f, avail = A[base + idx];
          if (need > avail && need > 0) {
            const phi = Math.max(0, avail / need);
            if (B1 > B0) B1 = B0 + phi * (B1 - B0);
            intB *= phi;
            cause[i] = 2;
          }
        }
        const Pg = Math.max(0, B1 - B0 + dth[i] * intB);
        const used = (Pg + kx.maint * intB) / kx.Y;
        if (r.limited && B1 < B0) cause[i] = B1 < capShare - B0 * 1e-9 ? 2 : cause[i];
        const dead = Math.max(0, B0 + Pg - B1);
        const necroPart = dead * undec, recycled = dead - necroPart;
        this.curJ = j; this.curH = h; this.curFix = 0;
        if (recycled > 0) this.remineralize(c, recycled, e);
        const before = this.bio[o + j];
        this.curFix = kx.nfix;
        let tot = 0; for (let p = 0; p < 4; p++) tot += sh[p];
        for (let p = 0; p < 4; p++) sh[p] = tot > 0 ? sh[p] / tot : 0; // 使った基質の、たまりごとの割合
        this.metabolize(md, c, used, Pg, sh, e);
        this.curFix = 0;
        const grown = this.bio[o + j] - before;
        let keep = B0 + grown - dead;
        if (keep < 0) { this.necro[c] += keep; keep = 0; }
        this.bio[o + j] = keep;
        this.necro[c] += necroPart;
        births[j] += grown * a;
        this.growth[o + j] = keep > 0 ? Math.log(keep / B0) / h : -dth[i];
        this.fit[o + j] = fitv[i];
        if (dead > grown) this.lastCause[j] = cause[i];
        newB += grown; deadB += dead;
      }
    }
    this.rates.growth += newB * a; this.rates.death += deadB * a;
  }
  private sMu = new Float64Array(LMAX); private sWt = new Float64Array(LMAX); private sFit = new Float64Array(LMAX); private sDth = new Float64Array(LMAX);
  private sCause = new Uint8Array(LMAX); private sW = new Float64Array(8); private sRate = new Float64Array(4); private sSh = new Float64Array(4);

  /** 代謝ごとの物質の出入り（used：使った基質（代謝の単位）、g：作ったバイオマス mol C/m²、fr：基質のたまりごとの割合） */
  private metabolize(md: number, c: number, used: number, g: number, fr: Float64Array, e: BioEnv) {
    if (!(used > 0)) return;
    if (md === 0) this.heterotroph(c, used, g, e);
    else if (md === 1) this.autotroph(c, used, g, e);
    else if (md === 2) this.methanogen(c, used, g, fr, e);
    else if (md === 3) this.phototroph(c, g, fr, e);
    else this.sulfateReducer(c, used, g, fr, e);
  }

  /** CO₂ からバイオマス g を作る同化（N・P・S を栄養で合わせる）。H・O の差を返す（H₂ は呼ぶ側が closeHO で合わせる） */
  private assimilateCO2(c: number, g: number, e: BioEnv) {
    let dH = -g * BIO.H, dO = 2 * g - g * BIO.O;
    this.env('CO2', -g * e.area[c]);
    ({ dH, dO } = this.nutrients(c, -g * BIO.N, -g * BIO.P, -g * BIO.S, dH, dO, e));
    return { dH, dO, h2Ana: Math.max(0, -(dH - 2 * dO) / 2) };
  }

  /**
   * メタン生成：水素資化 4 H₂ + CO₂ → CH₄ + 2 H₂O、酢酸分解 CH₃COOH → CH₄ + CO₂（酢酸 = CH2O ×2）。
   * 同化は CO₂ + H₂ から。異化の量は「使った量 − 同化の H₂」を、H₂ と酢酸の供給の割合で分ける
   */
  private methanogen(c: number, used: number, g: number, fr: Float64Array, e: BioEnv) {
    const a = e.area[c], P = BIO_PARAMS;
    let { dH, dO, h2Ana } = this.assimilateCO2(c, g, e);
    const cat = Math.max(0, used - h2Ana);
    const fH = fr[PH] + fr[PA] > 0 ? fr[PH] / (fr[PH] + fr[PA]) : 1;
    const catH = cat * fH;
    const x = Math.min(this.ace[c], cat * (1 - fH) / P.ACE_EQ); // 酢酸 mol C
    // 水素資化：CO₂ catH/4 を取り、CH₄ catH/4 を出す（H₂ と水は closeHO で）
    this.env('CO2', -catH / 4 * a); this.env('CH4', catH / 4 * a);
    dO += catH / 2; dH -= catH;
    // 酢酸分解：酢酸 x mol C → CH₄ x/2 + CO₂ x/2（元素はそのまま釣り合う）
    if (x > 0) { this.ace[c] -= x; this.env('CH4', x / 2 * a); this.env('CO2', x / 2 * a); }
    this.closeHO(dH, dO, c);
    this.bio[c * LMAX + this.curJ] += g;
    const eIn = (catH + x * P.ACE_EQ) * E_METH * a;
    this.ledger[LG.E_IN] += eIn; this.rates.energy += eIn;
    const ch4 = (catH / 4 + x / 2) * a;
    this.rates.ch4 += ch4; this.ledger[LG.METH] += ch4;
    this.rates.co2 += (x / 2 - g - catH / 4) * a;
  }

  /**
   * 酸素を出さない光合成：光のエネルギーで CO₂ を固定する。電子は H₂S（→ 硫酸：H₂S + 4 H₂O → H₂SO₄ + 4 H₂ 相当）か H₂ から。
   * 電子供与体は同化に要る分だけ使う（エネルギーは光なので、維持のための基質は使わない）
   */
  private phototroph(c: number, g: number, fr: Float64Array, e: BioEnv) {
    const a = e.area[c], A = e.amounts, i = c * S_COUNT + SP.h2s;
    const { dH, dO, h2Ana } = this.assimilateCO2(c, g, e);
    const fS = fr[PS] + fr[PH] > 0 ? fr[PS] / (fr[PS] + fr[PH]) : 0;
    const s = Math.min(A[i], h2Ana * fS / 4); // 酸化する H₂S（mol S/m²）
    if (s > 0) {
      A[i] -= s; this.fromChem(e, H2S, s * a);
      this.env('H2O', -4 * s * a);
      this.so4[c] += s; this.h2loc[c] += 4 * s;
      this.rates.sox += s * a; this.ledger[LG.SOX] += s * a;
    }
    this.closeHO(dH, dO, c);
    this.bio[c * LMAX + this.curJ] += g;
    this.rates.co2 -= g * a;
  }

  /** 硫酸還元：2 CH2O + H₂SO₄ → H₂S + 2 CO₂ + 2 H₂O（酢酸・有機物を使う）。同化は基質の有機物から */
  private sulfateReducer(c: number, used: number, g: number, fr: Float64Array, e: BioEnv) {
    const a = e.area[c], A = e.amounts;
    const fA = fr[PA] + fr[PO] > 0 ? fr[PA] / (fr[PA] + fr[PO]) : 0;
    const xa = Math.min(this.ace[c], used * fA);
    this.ace[c] -= xa;
    const el = this.consumeOrganics(c, used - xa, e, 0);
    el.C += xa; el.H += 2 * xa; el.O += xa;
    g = Math.min(g, el.C);
    let cat = el.C - g;
    // 硫酸が足りなければ、酸化できなかった炭素は DOC へ戻す
    const ox = Math.min(cat, 2 * this.so4[c]);
    const back = cat - ox; cat = ox;
    if (back > 0) this.doc[c] += back;
    const sRed = cat / 2;
    this.so4[c] -= sRed;
    A[c * S_COUNT + SP.h2s] += sRed; this.toChem(e, H2S, sRed * a);
    this.env('CO2', cat * a);
    // H：基質 − バイオマス − DOC へ戻した分 + 硫酸の H − H₂S の H（同じ量なので打ち消す）。O：基質 − バイオマス − DOC − CO₂ + 硫酸の O
    let dH = el.H - g * BIO.H - 2 * back, dO = el.O - g * BIO.O - back - 2 * cat + 4 * sRed;
    ({ dH, dO } = this.nutrients(c, el.N - g * BIO.N, el.P - g * BIO.P, el.S - g * BIO.S, dH, dO, e));
    this.closeHO(dH, dO, c);
    this.bio[c * LMAX + this.curJ] += g;
    const eIn = cat * E_SRB * a;
    this.ledger[LG.E_IN] += eIn; this.rates.energy += eIn;
    this.rates.sred += sRed * a; this.ledger[LG.SRED] += sRed * a; this.rates.co2 += cat * a;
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
    this.closeHO(dH, dO, c);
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
    this.closeHO(dH, dO, c);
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
    const want = -dX;
    // 窒素固定：形質の割合だけ大気の N₂ から取る（N₂ + 3 H₂ → 2 NH₃。H は呼ぶ側が H₂ で合わせる）
    const fixed = idx === SP.nh3 && this.curFix > 0 ? want * this.curFix : 0;
    if (fixed > 0) { this.env('N2', -fixed / 2 * a); this.rates.nfix += fixed * a; this.ledger[LG.NFIX] += fixed * a; }
    const rest = want - fixed, fromStock = Math.min(rest, A[i]);
    A[i] -= fromStock; this.fromChem(e, atoms, fromStock * a);
    if (rest > fromStock) { this.add(LG.ENV_TAKE, atoms, (rest - fromStock) * a); }
    return -hPer * rest;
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
      this.closeHO(r.dH, r.dO, c);
    }
    return out;
  }

  /** バイオマス m mol C/m²（CH1.8O0.5N0.2P0.01S0.005）→ DOC（CH2O）+ 0.2 NH₃ + 0.01 リン酸 + 0.005 H₂S、H・O は水・H₂ で（呼ぶ側がバイオマスや死骸から m を引く） */
  private remineralize(c: number, m: number, e: BioEnv) {
    this.doc[c] += m;
    const r = this.nutrients(c, m * BIO.N, m * BIO.P, m * BIO.S, m * (BIO.H - 2), m * (BIO.O - 1), e);
    this.closeHO(r.dH, r.dO, c);
  }

  /** 死骸 → DOC + NH₃ + リン酸 + H₂S（時定数 30 年）、DOC → 熱水の循環で CO₂ + H₂（10⁷ 年） */
  private decompose(h: number, e: BioEnv) {
    const P = BIO_PARAMS, fD = 1 - Math.exp(-h / P.DOC_TAU_HYD);
    for (let c = 0; c < this.n; c++) {
      const a = e.area[c];
      if (this.necro[c] > 0) {
        // 海の底では、死骸のごく一部が分解される前に堆積物に埋もれる（有機炭素の埋没）
        const ocean = isSea(e, c);
        const kb = ocean ? P.BURY : 0, kd = 1 / P.NECRO_TAU, f = 1 - Math.exp(-h * (kb + kd));
        const m = this.necro[c] * f, mb = m * kb / (kb + kd);
        this.necro[c] -= m;
        this.remineralize(c, m - mb, e);
        if (mb > 0) {
          const B = this.pending.bury, x = mb * a;
          B[0] += x; B[1] += x * BIO.H; B[2] += x * BIO.N; B[3] += x * BIO.O; B[4] += x * BIO.P; B[5] += x * BIO.S;
          this.add(LG.ENV_GIVE, BIO, x);
          this.rates.bury += x; this.ledger[LG.BURY_C] += x;
        }
      }
      // 硫酸：火山の SO₂ からできる分（海）、熱水の循環で取り除かれる分
      if (isSea(e, c)) {
        const add = e.so4Prod[c] * h;
        if (add > 0) { this.so4[c] += add; this.env('SO4', -add * a); }
        if (this.so4[c] > 0) { const rm = this.so4[c] * (1 - Math.exp(-h / P.SO4_HYD)); this.so4[c] -= rm; this.env('SO4', rm * a); }
      }
      // その場の溶けた H₂ の残りは大気へ（ガスの交換は数年〜数十年で、小刻み（約千年）より十分速い）
      if (this.h2loc[c] > 0) { this.env('H2', this.h2loc[c] * a); this.h2loc[c] = 0; }
      if ((this.doc[c] > 0 || this.ace[c] > 0) && isSea(e, c)) {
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
  /** 代謝の型の違う系統を親 j から作る（親がいちばん多いセルで、親の 0.1%） */
  private spawn(j: number, t: number, r: Rng, e: BioEnv, mode: number) {
    // 場所：親のいるセルから、親の量に比例した確率で選ぶ（新しい代謝に合う場所を選ぶことはしない）
    let tot = 0; for (let c = 0; c < this.n; c++) tot += this.bio[c * LMAX + j] * this.area[c];
    if (!(tot > 0)) return;
    let x = r.next() * tot, cell = -1;
    for (let c = 0; c < this.n; c++) { const v = this.bio[c * LMAX + j] * this.area[c]; if (v > 0) { cell = c; x -= v; if (x <= 0) break; } }
    if (cell < 0) return;
    const k = this.freeSlot(e.seed);
    if (k < 0 || this.slot[j] < 0) return;
    const tr = this.traits.slice(j * NT, j * NT + NT);
    const row = this.newRecord(this.idOf(j), t, cell, mode, tr, this.reg[this.slot[j] * RK + RC.HYP]);
    if (row < 0) return;
    this.reg[row * RK + RC.MERGED] = -3;
    this.slot[k] = row; this.traits.set(tr, k * NT); this.mode[k] = mode; this.lastCause[k] = 0;
    const m = this.bio[cell * LMAX + j] * 1e-3;
    this.bio[cell * LMAX + j] -= m; this.bio[cell * LMAX + k] += m;
  }

  private mutate(years: number, t: number, live: number[], kin: ReturnType<Biosphere['kinetics']>[], births: Float64Array, e: BioEnv) {
    const r = this.r(e.seed), P = BIO_PARAMS;
    live.forEach((j, i) => {
      if (this.slot[j] < 0) return;
      // 代謝の型の変化：形質の小さな変異とは別の、まれな出来事として数える（刻みの長さによらない速さ）
      if (births[j] > 0 && r.next() < 1 - Math.exp(-P.META_RATE * years)) this.spawn(j, t, r, e, (this.mode[j] + 1 + Math.floor(r.next() * (MODE_COUNT - 1))) % MODE_COUNT);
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
      const mode = this.mode[j];
      const row = this.newRecord(this.idOf(j), t, cell, mode, tr, this.reg[this.slot[j] * RK + RC.HYP]);
      if (row < 0) return;
      this.reg[row * RK + RC.MERGED] = kind === 'deletion' ? -2 : kind === 'metabolism' ? -3 : -1;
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
      this.reg[o + RC.AB] = tot[j]; this.reg[o + RC.CELLS] = cells;
      if (tot[j] > this.reg[o + RC.PEAK]) this.reg[o + RC.PEAK] = tot[j];
      if (!(tot[j] > 0)) this.extinguish(j, this.lastCause[j] || 7, -1);
    }
  }

  /** 生物圏の歴史（時刻・バイオマス・生きている系統・絶滅した系統・独立栄養の割合）を間引いて記録（最大 BH_MAX 行） */
  hist = new Float64Array(BH_MAX * BH_K);
  private record(t: number, e?: BioEnv) {
    const L = this.ledger, cnt = L[LG.HCOUNT];
    const last = cnt > 0 ? this.hist[((cnt - 1) % BH_MAX) * BH_K] : -Infinity;
    if (cnt > 0 && t - last < Math.max(1, t / 400) && t >= last) return;
    const s = this.summary();
    const r = s.rates;
    this.hist.set([t, s.biomass, s.lineages, s.extinct, s.lineages ? s.autotrophs / s.lineages : 0, ...s.byMode, r.ch4, r.co2, r.nfix, r.bury, r.sox, r.sred,
      ...(e?.globals ? [e.globals.ch4, e.globals.h2, e.globals.co2, e.globals.n2, e.globals.T, e.globals.pH, e.globals.nh3, s.pools.so4] : [0, 0, 0, 0, 0, 0, 0, s.pools.so4])], (cnt % BH_MAX) * BH_K);
    L[LG.HCOUNT] = cnt + 1;
  }
  historyRows() {
    const cnt = this.ledger[LG.HCOUNT], out: number[][] = [];
    for (let i = Math.max(0, cnt - BH_MAX); i < cnt; i++) out.push(Array.from(this.hist.subarray((i % BH_MAX) * BH_K, (i % BH_MAX + 1) * BH_K)));
    return out;
  }

  /** 環境へ渡す物質（取ったら −、出したら +）を取り出す */
  drainExchange() { const p = { ...this.pending }; this.pending = { co2: 0, h2: 0, p: 0, ch4: 0, n2: 0, bury: new Float64Array(6) }; return p; }

  // ───────── 表示・保存 ─────────
  cellTotal(c: number) { let s = 0; for (let j = 0; j < LMAX; j++) s += this.bio[c * LMAX + j]; return s; }
  /** 系統の記録の一覧（系統樹用） */
  tree() {
    const out: LineageRecord[] = [], R = this.reg;
    const aliveRow = new Map<number, number>(); for (let j = 0; j < LMAX; j++) if (this.slot[j] >= 0) aliveRow.set(this.slot[j], j);
    for (let i = 0; i < this.regCount; i++) {
      const o = i * RK;
      out.push({ id: R[o], parent: R[o + 1], born: R[o + 2], cell: R[o + 3], mode: R[o + 4], traits: Array.from(R.subarray(o + RC.TR, o + RC.TR + NT)), peak: R[o + RC.PEAK], abundance: R[o + RC.AB], cells: R[o + RC.CELLS], extinct: R[o + RC.EXT] >= 0 ? R[o + RC.EXT] : null, cause: R[o + RC.CAUSE], hypothesis: R[o + RC.HYP], mergedInto: R[o + RC.MERGED], alive: aliveRow.has(i) });
    }
    return out;
  }
  summary() {
    const tot = this.totals();
    const byMode = [0, 0, 0, 0, 0], linMode = [0, 0, 0, 0, 0];
    let biomass = 0, aliveN = 0, auto = 0, membrane = 0, fixers = 0;
    for (let j = 0; j < LMAX; j++) if (this.slot[j] >= 0) {
      aliveN++; biomass += tot[j]; byMode[this.mode[j]] += tot[j]; linMode[this.mode[j]]++;
      if (this.mode[j] >= 1 && this.mode[j] <= 3) auto++;
      if (this.traits[j * NT + T.mem] >= 0.5) membrane++;
      if (this.traits[j * NT + T.nfix] >= 0.5) fixers++;
    }
    let extinct = 0; for (let i = 0; i < this.regCount; i++) if (this.reg[i * RK + RC.EXT] >= 0) extinct++;
    let cells = 0; for (let c = 0; c < this.n; c++) if (this.cellTotal(c) > 0) cells++;
    const L = this.ledger;
    let so4 = 0, ace = 0; for (let c = 0; c < this.n; c++) { so4 += this.so4[c] * this.area[c]; ace += this.ace[c] * this.area[c]; }
    return {
      biomass, lineages: aliveN, autotrophs: auto, protocells: membrane, fixers, byMode, linMode, recorded: this.regCount, extinct, cells, rates: { ...this.rates },
      exchange: { co2: L[LG.CO2], h2: L[LG.H2], p: L[LG.P], water: L[LG.H2O], ch4: L[LG.CH4], n2: L[LG.N2], buriedC: L[LG.BURY_C], fallbackN: L[LG.ENV_TAKE + 2] - L[LG.NFIX], fallbackS: L[LG.ENV_TAKE + 5] - L[LG.SO4_IN] },
      totals: { methane: L[LG.METH], nfix: L[LG.NFIX], sox: L[LG.SOX], sred: L[LG.SRED] },
      pools: { so4, ace },
      cap: { merges: L[LG.MERGES], drops: L[LG.CAPDROPS], full: L[LG.CAPFULL], dropMeanAge: L[LG.CAPDROPS] > 0 ? L[LG.DROP_AGE] / L[LG.CAPDROPS] : 0, dropMaxPeak: L[LG.DROP_PEAK], mergeMaxPeak: L[LG.MERGE_PEAK] },
      energy: L[LG.E_IN], error: this.conservationError()
    };
  }
  /** 地点の生命 */
  cellInfo(c: number) {
    const out: CellLineage[] = [];
    for (let j = 0; j < LMAX; j++) {
      const B = this.bio[c * LMAX + j]; if (this.slot[j] < 0 || !(B > 0)) continue;
      out.push({ id: this.idOf(j), mode: this.mode[j], biomass: B, individuals: B * this.area[c] / BIO_PARAMS.UNIT, growth: this.growth[c * LMAX + j], fit: this.fit[c * LMAX + j], traits: Array.from(this.traits.subarray(j * NT, j * NT + NT)) });
    }
    return { lineages: out.sort((a, b) => b.biomass - a.biomass), doc: this.doc[c], ace: this.ace[c], necro: this.necro[c], so4: this.so4[c] };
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
    const b = sparse(this.bio, LMAX), dc = sparse(this.doc, 1), ne = sparse(this.necro, 1), ac = sparse(this.ace, 1), so = sparse(this.so4, 1);
    return {
      bioSlot: f64(Float64Array.from(this.slot)), bioTraits: f32(this.traits), bioMode: f64(Float64Array.from(this.mode)), bioCause: f64(Float64Array.from(this.lastCause)),
      bioIdx: f64(b.idx), bioVal: f64(b.val), docIdx: f64(dc.idx), docVal: f64(dc.val), necroIdx: f64(ne.idx), necroVal: f64(ne.val), aceIdx: f64(ac.idx), aceVal: f64(ac.val), so4Idx: f64(so.idx), so4Val: f64(so.val), bioNT: f64(Float64Array.of(NT, BH_K)),
      bioReg: f64(this.reg.slice(0, this.regCount * RK)), bioLedger: f64(this.ledger), bioHist: f64(this.hist)
    };
  }
  private decode(fields: Record<string, { type: string; data: Uint8Array }>) {
    const f64 = (k: string) => { const x = fields[k]; return x ? new Float64Array(x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength)) : null; };
    const f32 = (k: string) => { const x = fields[k]; return x ? new Float32Array(x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength)) : null; };
    const slot = f64('bioSlot'); if (!slot) return;
    for (let j = 0; j < LMAX; j++) this.slot[j] = slot[j] ?? -1;
    // 版3（形質12・記録24列・歴史5列）からの変換：窒素固定の形質は 0、新しい列は 0
    const dims = f64('bioNT'), nt0 = dims ? dims[0] : 12, bk0 = dims ? dims[1] : 5, rk0 = nt0 + 12;
    const tr = f32('bioTraits');
    if (tr && tr.length === LMAX * nt0) for (let j = 0; j < LMAX; j++) for (let x = 0; x < Math.min(nt0, NT); x++) this.traits[j * NT + x] = tr[j * nt0 + x];
    const md = f64('bioMode'); if (md) for (let j = 0; j < LMAX; j++) this.mode[j] = md[j] ?? 0;
    const cs = f64('bioCause'); if (cs) for (let j = 0; j < LMAX; j++) this.lastCause[j] = cs[j] ?? 0;
    const fill = (arr: Float64Array, ik: string, vk: string) => { const i = f64(ik), v = f64(vk); if (i && v) for (let q = 0; q < i.length; q++) if (i[q] < arr.length) arr[i[q]] = v[q]; };
    fill(this.bio, 'bioIdx', 'bioVal'); fill(this.doc, 'docIdx', 'docVal'); fill(this.necro, 'necroIdx', 'necroVal'); fill(this.ace, 'aceIdx', 'aceVal'); fill(this.so4, 'so4Idx', 'so4Val');
    const rg = f64('bioReg');
    if (rg) {
      const rows = Math.min(RMAX, Math.floor(rg.length / rk0));
      for (let i = 0; i < rows; i++) {
        const a = i * rk0, o = i * RK;
        for (let k = 0; k < 5; k++) this.reg[o + k] = rg[a + k];
        for (let x = 0; x < NT; x++) this.reg[o + RC.TR + x] = x < nt0 ? rg[a + 5 + x] : 0;
        for (let k = 0; k < 7; k++) this.reg[o + RC.PEAK + k] = rg[a + 5 + nt0 + k];
      }
    }
    const lg = f64('bioLedger'); if (lg) this.ledger.set(lg.subarray(0, Math.min(lg.length, this.ledger.length)));
    const bh = f64('bioHist');
    if (bh && bh.length === BH_MAX * bk0) for (let i = 0; i < BH_MAX; i++) for (let k = 0; k < Math.min(bk0, BH_K); k++) this.hist[i * BH_K + k] = bh[i * bk0 + k];
  }
}

export interface LineageRecord { id: number; parent: number; born: number; cell: number; mode: number; traits: number[]; peak: number; abundance: number; cells: number; extinct: number | null; cause: number; hypothesis: number; mergedInto: number; alive: boolean }
export interface CellLineage { id: number; mode: number; biomass: number; individuals: number; growth: number; fit: number; traits: number[] }

/** 従属栄養が使える有機物（生命エンジンの分子） */
export const ORG = [SP.hcho, SP.aa, SP.sugar, SP.base, SP.fa, SP.nt, SP.pep, SP.rna];
/** 海（海氷の下の海も含む） */
function isSea(e: BioEnv, c: number) { return e.kind[c] === WATER_OCEAN || (e.kind[c] === WATER_ICE && e.depth[c] > 10); }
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
  // 資源が十分な範囲では、増える速さは μ を超えない（μ = 0：光が無い・環境が合わない → 減るだけ。Phase 2-4 で修正：以前は資源の上限 F/(m+δ) まで増えられた）
  if (B < Bsw) {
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
