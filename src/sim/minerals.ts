import { YEAR } from './constants';
import { interiorAt } from './interior';
import { ELEMENTS, ELEMENT_COUNT, EL, RES, RES_COUNT } from './elements';
import { resourceIndex } from './resources';
import type { Plates } from './tectonics';
import type { WorldState } from './world';

/**
 * 元素・鉱物エンジン（Phase 1-8 後半）。118元素の量を、地球の置き場所（マントル・海洋地殻・大陸地殻・堆積物・海水・大気・鉱床）ごとに数え、
 * 地質の働きで移す。移すときは必ず元の置き場所から減らすので、元素の総量は変わらない（保存則。毎ステップ確かめる）。
 *
 * 量の決め方（すべて他のエンジンが計算した量から）
 * - 海嶺（プレートのエンジンが作った海洋地殻の体積）：マントルが 10% 溶けたマグマの組成で、マントル → 海洋地殻
 *     C_マグマ = C_マントル / (D + F(1−D))、F = 0.1（バッチ溶融）。酸素は岩の質量の残り（酸化物の酸素）
 *   熱水：新しい海洋地殻から銅・亜鉛・鉄・マンガン・金・銀・硫黄の一部が海水にしみ出し（λ）、その 0.001% が海底熱水鉱床になる（Hannington et al. 2011 の海底の熱水鉱床の総量の推定と同じ桁になる値：仮定）
 * - ホットスポット：海嶺と同じ組成でマントル → 海洋地殻
 * - 沈み込み：沈み込んだ海洋地殻・大陸性の地殻・堆積物（沈み込んだ海の面積の割合）→ マントル
 * - 火山弧：大陸地殻をつくるマグマ（組成 = マントル × 大陸地殻/マントル の平均の比）でマントル → 大陸地殻
 *   その銅・モリブデン・金・銀の 0.1% が、火山弧の地下 2 km で斑岩銅鉱床になる（仮定）
 * - 火山のガス：窒素・硫黄・塩素をマントル → 大気（硫黄と塩素はすぐ雨で海へ）。炭素は大気化学エンジンの放出と風化の量をそのまま使う
 * - 侵食（侵食エンジンが削った体積）：大陸地殻 → 溶ける分（mob × 風化の強さ）は海水、残りは堆積物。金・すずの 0.01% は漂砂鉱床へ
 * - 海水からの析出：海水の量 ÷ 滞留時間 で堆積物へ（ナトリウム・塩素・カリウムの全部、カルシウム・硫黄の 30% は塩の有望な所で蒸発岩）。
 *   マグネシウムは海底の熱水で海洋地殻へ
 * - 堆積物は 1億年の時定数で大陸地殻に加わる（陸に付け加わる・固まる。仮定）
 * - ボーキサイト：暑く雨の多い低地で、大陸地殻のアルミが毎年 10 µm の厚さの割合で残る（鉱石になる面積 2%、厚さ 5 m で頭打ち。仮定）
 * - 鉱床はプレートに乗って動き、上に堆積物がたまると深くなり、侵食で地表に出ると削られ（金・すずの 30% は漂砂鉱床へ）、
 *   沈み込むとマントルへ戻る。種類・金属の量・深さ・できた時期を持つ
 *
 * 数えないもの：水（H₂O）は水循環エンジンが数える。核は変わらないとする。放射性元素の壊変による元素の変化（K→Ar・Ca、U・Th→Pb・He）、
 * 水素の宇宙への散逸（「宇宙へ」の置き場所は将来のため）は未実装。生命が必要な石炭・石油・縞状鉄鉱層は作らない。
 */
export const MELT_FRACTION = 0.1;
export const PORPHYRY_EFF = 0.001;
export const SMS_EFF = 1e-5;
export const PLACER_EFF = 1e-4;
export const SED_ACCRETION_TIME = 1e8; // 年
export const LATERITE_RATE = 1e-5;    // m/年
export const BAUXITE_MAX = 5 * 2000 * 0.25 * 0.02; // kg/m²（ボーキサイトの層の最大のアルミの量：厚さ 5 m・アルミ 25%・鉱石になる面積 2% の仮定）
export const DEGAS = { N: 3.6e7, S: 1e10, Cl: 2e9 }; // kg/年（現在の地球の火山のガス：Fischer 2008、Halmer et al. 2002 の概数）
/**
 * 窒素・炭素の深い循環（Phase 2-11、docs/SIMULATION_MODELS.md §36.4）。
 * - マントルから直接出る分：窒素は DEGAS.N のうち中央海嶺・ホットスポットの分（火山弧の窒素の大半は沈み込んだ堆積物から：Fischer 2008、
 *   Halama & Bebout 2021）。炭素は大気化学エンジンの F_VOLC0 のうちマントル由来の分（F_VOLC_MANTLE_SHARE、chemistry.ts）
 * - 沈み込んだ堆積物の窒素・炭素は、沈み込む板の温度で決まる割合 f が火山弧から大気へ戻り、残りはマントルへ。
 *   f = 1 − (1 − f0)^tect（tect：地殻の動きやすさ＝マントルの熱さの目安。熱い板ほど脱ガス：NH₄⁺ 鉱物は冷たい板で保たれ暖かい板で分解：
 *   Busigny et al. 2003・Halama & Bebout 2021。炭素は現在の沈み込み帯で大半が板から出る：Kelemen & Manning 2015）。f0 は現在の地球の概数（仮定）
 * - 付加した・岩石になった堆積物は大陸地殻へ。衝突で積み重なって変成した大陸地殻からは、その窒素・炭素の F_META が大気へ
 *   （変成で窒素の大半が抜ける：Bebout & Fogel 1992、炭酸塩の脱炭酸：Kerrick & Caldeira 1998。割合は仮定）
 */
export const NC_RELEASE0 = { N: 0.3, C: 0.5 };
export const F_META = { N: 0.5, C: 0.3 };
export const DEGAS_N_MANTLE_SHARE = 0.5;
/** 現在の地球の対流するマントルの窒素 [kg]（Zhang et al. 2024, nwae201） */
export const N_MANTLE_REF = 2.52e18;
/** 生物圏があるとき、リンの埋没のうち生命エンジンが数えない分（自生リン灰石など）の割合（Ruttenberg 1993） */
export const P_ABIOTIC_SHARE = 0.5;
const LEACH: Record<string, number> = { Cu: 0.005, Zn: 0.005, Fe: 0.002, Mn: 0.01, Au: 0.005, Ag: 0.005, S: 0.02 }; // 高温の熱水の金属の流量（Elderfield & Schultz 1996 の概数）÷ 海嶺でできる地殻の量
const EVAPORITE_SHARE: Record<string, number> = { Na: 1, Cl: 1, K: 1, Ca: 0.3, S: 0.3 };
const CORE_DENSITY = 11000; // kg/m³（核の密度の仮定。地球なら核の質量 1.9×10²⁴ kg）

export interface DepositType { key: string; name: string; els: string[]; depth: number; thick: number }
export const DEPOSIT_TYPES: DepositType[] = [
  { key: 'porphyry', name: '斑岩銅鉱床', els: ['Cu', 'Mo', 'Au', 'Ag'], depth: 2000, thick: 1000 },
  { key: 'sms', name: '海底熱水鉱床', els: ['Cu', 'Zn', 'Fe', 'Au', 'Ag', 'S'], depth: 0, thick: 50 },
  { key: 'placer', name: '漂砂鉱床（砂金・砂スズ）', els: ['Au', 'Sn'], depth: 0, thick: 20 },
  { key: 'evaporite', name: '蒸発岩（岩塩・石こう）', els: ['Na', 'Cl', 'K', 'Ca', 'S'], depth: 0, thick: 200 },
  { key: 'bauxite', name: 'ボーキサイト', els: ['Al'], depth: 0, thick: 10 }
];
export const DEP = { PORPHYRY: 0, SMS: 1, PLACER: 2, EVAPORITE: 3, BAUXITE: 4 } as const;
/** 鉱床の記録の並び：[プレート, 格子, 種類, できた時刻, 最後に加わった時刻, 深さ m, 厚さ m, 金属の量 kg × 6] */
export const DEPOSIT_STRIDE = 13;
const MAX_DEPOSITS = 20000;
const COLS = RES_COUNT + 1; // 最後の列は開始時の総量

const E_MORB = ELEMENTS.map(e => 1 / (e.D + MELT_FRACTION * (1 - e.D)));
const E_ARC = ELEMENTS.map(e => (e.bse && e.cc ? e.cc / e.bse : 1));
const O = EL.O, C = EL.C;

export interface MineralInputs {
  created: number; subducted: number; subductedCont: number; arc: number; hotspot: number; // m³（このステップ）
  eroded: number;          // m³
  subductedArea: number;   // m²
  outgassedCO2: number;    // kg（このステップ）
  weatheredCO2: number;    // kg（このステップ）
  co2Exchangeable: number; // kg（大気＋海の CO₂、このステップの後）
  co2Atmosphere: number;   // kg（大気の CO₂）
  weatherFactor: number;   // 風化の強さ（現在の地球 = 1）
  deposit: Float32Array | null; // m（このステップでたまった厚さ）
  /** Phase 2-11：堆積物の層の体積の動き [m³]（無ければ以前の扱い：沈み込んだ面積の割合・時間 SED_ACCRETION_TIME）と、衝突で積み重なった大陸性の成分・大陸性の成分の体積 */
  sed?: { subducted: number; accreted: number; lithified: number; total: number; stacked: number; contVolume: number };
  /** Phase 2-11（S11.2）：生物圏が生きている（有機物の埋没を生命エンジンが数える） */
  bioBurial?: boolean;
}

export class Minerals {
  readonly n: number;
  private scratch = new Float64Array(ELEMENT_COUNT);
  last = { ridge: 0, arc: 0, erosion: 0, porphyry: 0, sms: 0, evaporite: 0, placer: 0, bauxite: 0, subductedOre: 0 };
  /** Phase 2-11：このステップで大気へ出た窒素 [mol N₂]・二酸化炭素 [kg]（大気化学エンジンへ渡す）と、原因別の窒素・炭素の流れ [kg/年] */
  released = { n2Mol: 0, co2Kg: 0 };
  ncFlux = { nMantle: 0, nArc: 0, nMeta: 0, nSubducted: 0, nToMantle: 0, nAccreted: 0, cArc: 0, cMeta: 0, cSubducted: 0, cToMantle: 0, cAccreted: 0 };

  constructor(readonly w: WorldState, readonly plates: Plates) { this.n = w.grid.cellCount; }

  get M() { return this.w.elements; }
  mass(e: number, r: number) { return this.w.elements[e * COLS + r]; }
  /** 海の溶けた元素を kg だけ増減する（生命エンジンとの交換。負にはしない）。実際に変えた kg を返す */
  addOcean(e: number, kg: number) {
    const i = e * COLS + RES.OCEAN, next = Math.max(0, this.w.elements[i] + kg), d = next - this.w.elements[i];
    this.w.elements[i] = next;
    this.w.elements[e * COLS + RES_COUNT] += d; // 生命エンジンへ移った分は総量の基準からも動かす（移った量は生命エンジンの台帳が数える）
    return d;
  }
  /** ある貯蔵庫の元素を kg だけ増減する（負にはしない）。総量の基準も動かす。実際に変えた kg を返す */
  addReservoir(e: number, r: number, kg: number) {
    const i = e * COLS + r, next = Math.max(0, this.w.elements[i] + kg), d = next - this.w.elements[i];
    this.w.elements[i] = next; this.w.elements[e * COLS + RES_COUNT] += d;
    return d;
  }
  /** 堆積物の元素を kg だけ増やす（生命エンジンの有機炭素などの埋没）。総量の基準も動かす */
  addSediment(e: number, kg: number) {
    if (!(kg > 0)) return 0;
    this.w.elements[e * COLS + RES.SEDIMENT] += kg;
    this.w.elements[e * COLS + RES_COUNT] += kg;
    return kg;
  }
  get initialized() { return this.w.elements[O * COLS + RES_COUNT] > 0; }

  /** 開始時の量を文献の組成から決める（保存データに元素の量が無いとき） */
  init(exchangeableCO2: number, atmosphereCO2: number) {
    const w = this.w, p = w.params, M = w.elements, R = p.planetRadius;
    M.fill(0);
    const planetMass = w.derived.density * 4 / 3 * Math.PI * R ** 3;
    const coreMass = CORE_DENSITY * 4 / 3 * Math.PI * w.derived.coreRadiusEstimate ** 3;
    let oc = 0, cc = 0;
    for (let c = 0; c < this.n; c++) {
      if (w.surfaceState[c] === 1) continue;
      const v = w.crustThickness[c] * w.area[c];
      oc += v * (1 - w.continentality[c]) * p.oceanicCrustDensity;
      cc += v * w.continentality[c] * p.continentalCrustDensity;
    }
    const bseMass = Math.max(0, planetMass - coreMass);
    const set = (r: number, e: number, kg: number) => { M[e * COLS + r] = Math.max(0, kg); };
    for (let e = 0; e < ELEMENT_COUNT; e++) {
      const el = ELEMENTS[e];
      if (e === O || el.bse === null) continue;
      const cOc = el.bse * 1e-6 * E_MORB[e], cCc = (el.cc ?? el.bse * E_ARC[e]) * 1e-6;
      set(RES.OCEANIC, e, oc * cOc);
      set(RES.CONTINENTAL, e, cc * cCc);
      // マントルは「ケイ酸塩の地球全体 − 地殻」（地殻をつくって元素が抜けたマントル）
      set(RES.MANTLE, e, bseMass * el.bse * 1e-6 - M[e * COLS + RES.OCEANIC] - M[e * COLS + RES.CONTINENTAL]);
    }
    for (const [r, total] of [[RES.MANTLE, bseMass - oc - cc], [RES.OCEANIC, oc], [RES.CONTINENTAL, cc]] as const) {
      let others = 0;
      for (let e = 0; e < ELEMENT_COUNT; e++) if (e !== O) others += M[e * COLS + r];
      set(r, O, total - others);
    }
    // 海水の溶けている元素（塩分に比例）
    const oceanMass = w.derived.molten ? 0 : w.stats.oceanVolume * 1025;
    let sal = 0, sa = 0;
    for (let c = 0; c < this.n; c++) if (w.waterDepth[c] > 0) { sal += w.salinity[c] * w.area[c]; sa += w.area[c]; }
    const salFactor = sa > 0 ? sal / sa / 35 : 0;
    for (let e = 0; e < ELEMENT_COUNT; e++) { const s = ELEMENTS[e].sw; if (s) set(RES.OCEAN, e, oceanMass * s * 1e-6 * salFactor); }
    // 大気（乾燥大気の組成から。CO₂ は大気化学エンジンの量）
    const comp = p.atmosphereComposition;
    let molTotal = 0;
    const molar: Record<string, number> = {};
    for (const gas of Object.keys(comp)) { molar[gas] = formulaMass(gas); molTotal += comp[gas] * molar[gas]; }
    for (const [gas, x] of Object.entries(comp)) {
      if (gas === 'CO2' || molTotal <= 0) continue;
      const gm = p.dryAtmosphereMass * x * molar[gas] / molTotal;
      for (const [sym, k] of Object.entries(parseFormula(gas))) {
        const e = EL[sym]; if (e === undefined) continue;
        M[e * COLS + RES.ATMOSPHERE] += gm * k * ELEMENTS[e].mass / molar[gas];
      }
    }
    this.setCarbon(exchangeableCO2, atmosphereCO2, true);
    for (let e = 0; e < ELEMENT_COUNT; e++) M[e * COLS + RES_COUNT] = this.total(e);
    if (M[O * COLS + RES_COUNT] <= 0) M[O * COLS + RES_COUNT] = 1e-30;
  }

  /** CO₂ の炭素と酸素のうち、大気と海にある量（大気化学エンジンの値） */
  /** 大気化学エンジンの CO₂ の大気・海の量の基準（Phase 2-11：保存→復元で同じ結果になるよう世界の状態 chemState[5]・[6] に置く） */
  private get carbonCO2() { return { atm: this.w.chemState[5] ?? 0, ocean: this.w.chemState[6] ?? 0 }; }
  private set carbonCO2(v: { atm: number; ocean: number }) { this.w.chemState[5] = v.atm; this.w.chemState[6] = v.ocean; }
  private static readonly FC = ELEMENTS[C].mass / 44.009;
  private static readonly FO = 2 * ELEMENTS[O].mass / 44.009;
  setCarbon(exchangeable: number, atmosphere: number, initial = false) {
    const M = this.w.elements, fc = Minerals.FC, fo = Minerals.FO;
    const atm = Math.max(0, atmosphere), ocean = Math.max(0, exchangeable - atmosphere);
    if (initial) {
      M[C * COLS + RES.ATMOSPHERE] += atm * fc; M[O * COLS + RES.ATMOSPHERE] += atm * fo;
      M[C * COLS + RES.OCEAN] += ocean * fc; M[O * COLS + RES.OCEAN] += ocean * fo;
    }
    this.carbonCO2 = { atm, ocean };
  }

  /** 復元後：CO₂ の量の基準を合わせる（量そのものは保存されている） */
  syncCarbon(exchangeable: number, atmosphere: number) { if (!(this.w.chemState[5] > 0) && !(this.w.chemState[6] > 0)) this.setCarbon(exchangeable, atmosphere, false); } // 古い保存だけ（基準が保存されていない）

  /**
   * 炭素：放出（マントル → 大気）、風化（大気＋海 → 炭酸塩の堆積物）。そのあと大気と海の分け方を大気化学エンジンの値に合わせる。
   * 大気＋海の CO₂ の増減は、大気化学エンジンでも 放出 − 風化 なので、総量は変わらない
   */
  private stepCarbon(inp: MineralInputs) {
    const fc = Minerals.FC, fo = Minerals.FO, prev = this.carbonCO2;
    const out = Math.max(0, inp.outgassedCO2);
    const outC = this.move(C, RES.MANTLE, RES.ATMOSPHERE, out * fc);
    this.move(O, RES.MANTLE, RES.ATMOSPHERE, outC / fc * fo);
    let atm = prev.atm + outC / fc, ocean = prev.ocean;
    let wea = Math.max(0, inp.weatheredCO2);
    const fromAtm = Math.min(wea, atm), fromOcean = Math.min(wea - fromAtm, ocean);
    for (const [r, kg] of [[RES.ATMOSPHERE, fromAtm], [RES.OCEAN, fromOcean]] as const) {
      this.move(C, r, RES.SEDIMENT, kg * fc); this.move(O, r, RES.SEDIMENT, kg * fo);
    }
    atm -= fromAtm; ocean -= fromOcean; wea = 0;
    // 大気と海の分け方
    const atmT = Math.max(0, inp.co2Atmosphere);
    const d = atm - atmT; // 正なら大気 → 海
    if (d > 0) { this.move(C, RES.ATMOSPHERE, RES.OCEAN, d * fc); this.move(O, RES.ATMOSPHERE, RES.OCEAN, d * fo); }
    else if (d < 0) { this.move(C, RES.OCEAN, RES.ATMOSPHERE, -d * fc); this.move(O, RES.OCEAN, RES.ATMOSPHERE, -d * fo); }
    // 基準は大気化学エンジンの値そのもの（保存→復元しても同じになるように）
    this.setCarbon(inp.co2Exchangeable, inp.co2Atmosphere);
  }

  /** 地質の速さ以外の刻み：炭素の放出・風化だけを数える */
  carbonOnly(outgassedCO2: number, weatheredCO2: number, co2Exchangeable: number, co2Atmosphere: number) {
    if (!this.initialized) return;
    this.stepCarbon({ created: 0, subducted: 0, subductedCont: 0, arc: 0, hotspot: 0, eroded: 0, subductedArea: 0, outgassedCO2, weatheredCO2, co2Exchangeable, co2Atmosphere, weatherFactor: 1, deposit: null });
  }

  total(e: number) { let s = 0; for (let r = 0; r < RES_COUNT; r++) s += this.w.elements[e * COLS + r]; return s; }
  initialTotal(e: number) { return this.w.elements[e * COLS + RES_COUNT]; }

  /** 元素の総量の最大の相対誤差 */
  conservationError() {
    let worst = 0;
    for (let e = 0; e < ELEMENT_COUNT; e++) {
      const t0 = this.initialTotal(e);
      if (t0 <= 0) continue;
      worst = Math.max(worst, Math.abs(this.total(e) - t0) / t0);
    }
    return worst;
  }

  /** ほかのエンジンから元素を置き場所のあいだで動かす（量は動かせる分まで。実際に動かした kg を返す） */
  moveElement(e: number, from: number, to: number, kg: number) { return this.move(e, from, to, kg); }
  private move(e: number, from: number, to: number, kg: number) {
    const M = this.w.elements, a = e * COLS + from;
    const m = Math.min(Math.max(0, kg), M[a]);
    M[a] -= m; M[e * COLS + to] += m;
    return m;
  }

  /** 岩の質量 kg を、組成の倍率 E で from → to へ移す。酸素は質量の残り */
  private moveRock(from: number, to: number, kg: number, E: number[] | null) {
    if (kg <= 0) return;
    const M = this.w.elements;
    let srcMass = 0;
    for (let e = 0; e < ELEMENT_COUNT; e++) srcMass += M[e * COLS + from];
    if (srcMass <= 0) return;
    kg = Math.min(kg, srcMass);
    let moved = 0;
    for (let e = 0; e < ELEMENT_COUNT; e++) {
      if (e === O) continue;
      const m = M[e * COLS + from];
      if (m <= 0) continue;
      moved += this.move(e, from, to, kg * m / srcMass * (E ? E[e] : 1));
    }
    this.move(O, from, to, kg - moved);
  }

  private oceanStart = new Float64Array(0);
  step(dt: number, inp: MineralInputs) {
    const w = this.w, years = dt / YEAR, p = w.params;
    if (years <= 0 || !this.initialized) return;
    if (w.derived.molten) { this.stepCarbon(inp); return; }
    const ρo = p.oceanicCrustDensity, ρc = p.continentalCrustDensity;
    const L = this.last = { ridge: 0, arc: 0, erosion: 0, porphyry: 0, sms: 0, evaporite: 0, placer: 0, bauxite: 0, subductedOre: 0 };
    // 海水の元素の、この刻みのはじめの量（析出を「刻みのあいだ続く供給」として解くため。Phase 2-7）
    if (this.oceanStart.length !== ELEMENT_COUNT) this.oceanStart = new Float64Array(ELEMENT_COUNT);
    for (let e = 0; e < ELEMENT_COUNT; e++) this.oceanStart[e] = this.mass(e, RES.OCEAN);

    // 鉱床の場所（今のセル）と、プレートとともに起きた変化
    this.updateDeposits(years, inp.deposit);

    // 1. 海嶺とホットスポット：マントル → 海洋地殻
    const ridgeMass = Math.max(0, inp.created) * ρo, hotMass = Math.max(0, inp.hotspot) * ρo;
    const before = this.scratch;
    for (let e = 0; e < ELEMENT_COUNT; e++) before[e] = this.mass(e, RES.OCEANIC);
    this.moveRock(RES.MANTLE, RES.OCEANIC, ridgeMass + hotMass, E_MORB);
    L.ridge = ridgeMass;
    // 熱水：新しい地殻（ホットスポットを除く分）から海水へ、一部が海底熱水鉱床に
    const share = ridgeMass + hotMass > 0 ? ridgeMass / (ridgeMass + hotMass) : 0;
    const ridgeCells = [...new Set(this.plates.ridgeCells)].filter(c => w.waterDepth[c] > 0);
    const sms = new Float64Array(6);
    DEPOSIT_TYPES[DEP.SMS].els.forEach((sym, k) => {
      const e = EL[sym], added = (this.mass(e, RES.OCEANIC) - before[e]) * share;
      const leached = this.move(e, RES.OCEANIC, RES.OCEAN, added * (LEACH[sym] ?? 0));
      sms[k] = leached * SMS_EFF;
    });
    L.sms = this.distribute(DEP.SMS, sms, RES.OCEAN, ridgeCells.map(c => [c, 1] as [number, number]));

    // 2. 沈み込み：海洋地殻・大陸性の地殻・堆積物 → マントル
    const subCont = Math.max(0, inp.subductedCont), subOc = Math.max(0, inp.subducted - subCont);
    this.moveRock(RES.OCEANIC, RES.MANTLE, subOc * ρo, null);
    this.moveRock(RES.CONTINENTAL, RES.MANTLE, subCont * ρc, null);
    const tect = interiorAt(w.params, w.derived, w.simTime).tectonicSpeed;
    this.released = { n2Mol: 0, co2Kg: 0 };
    const F = this.ncFlux; for (const k of Object.keys(F) as (keyof typeof F)[]) F[k] = 0;
    if (inp.sed && inp.sed.total + inp.sed.subducted + inp.sed.accreted > 0) {
      // Phase 2-11：堆積物の層のうち、沈み込んだ・付加した・岩石になった体積の割合だけ、堆積物の元素を動かす
      const all = inp.sed.total + inp.sed.subducted + inp.sed.accreted;
      const fSub = Math.min(1, inp.sed.subducted / all), fAcc = Math.min(1 - fSub, inp.sed.accreted / all);
      const fLith = Math.min(1 - fSub - fAcc, inp.sed.lithified / all);
      const relN = 1 - Math.pow(1 - NC_RELEASE0.N, tect), relC = 1 - Math.pow(1 - NC_RELEASE0.C, tect);
      const fc = Minerals.FC, fo = Minerals.FO;
      for (let e = 0; e < ELEMENT_COUNT; e++) {
        const m = this.mass(e, RES.SEDIMENT), sub = m * fSub;
        if (e === EL.N) {
          const up = this.move(e, RES.SEDIMENT, RES.ATMOSPHERE, sub * relN);
          this.released.n2Mol += up / 0.0280134; F.nArc = up / years; F.nSubducted = sub / years;
          F.nToMantle = this.move(e, RES.SEDIMENT, RES.MANTLE, sub - up) / years;
        } else if (e === C) {
          const up = this.move(e, RES.SEDIMENT, RES.ATMOSPHERE, sub * relC);
          this.move(O, RES.SEDIMENT, RES.ATMOSPHERE, up / fc * fo); // CO₂ として（酸素は堆積物の炭酸塩・有機物の酸素から。足りなければ動く分だけ）
          this.released.co2Kg += up / fc; F.cArc = up / years; F.cSubducted = sub / years;
          F.cToMantle = this.move(e, RES.SEDIMENT, RES.MANTLE, sub - up) / years;
        } else this.move(e, RES.SEDIMENT, RES.MANTLE, sub);
        const acc = this.move(e, RES.SEDIMENT, RES.CONTINENTAL, m * (fAcc + fLith));
        if (e === EL.N) F.nAccreted = acc / years; else if (e === C) F.cAccreted = acc / years;
      }
      // 変成：衝突で積み重なった大陸地殻の割合だけ、大陸地殻の窒素・炭素の F_META が大気へ
      const fStack = inp.sed.contVolume > 0 ? Math.min(1, inp.sed.stacked / inp.sed.contVolume) : 0;
      if (fStack > 0) {
        const nm = this.move(EL.N, RES.CONTINENTAL, RES.ATMOSPHERE, this.mass(EL.N, RES.CONTINENTAL) * fStack * F_META.N);
        this.released.n2Mol += nm / 0.0280134; F.nMeta = nm / years;
        const cm = this.move(C, RES.CONTINENTAL, RES.ATMOSPHERE, this.mass(C, RES.CONTINENTAL) * fStack * F_META.C);
        this.move(O, RES.CONTINENTAL, RES.ATMOSPHERE, cm / fc * fo);
        this.released.co2Kg += cm / fc; F.cMeta = cm / years;
      }
    } else {
      const oceanArea = w.stats.oceanArea ?? 0;
      if (oceanArea > 0 && inp.subductedArea > 0) {
        const f = Math.min(1, inp.subductedArea / oceanArea);
        for (let e = 0; e < ELEMENT_COUNT; e++) this.move(e, RES.SEDIMENT, RES.MANTLE, this.mass(e, RES.SEDIMENT) * f);
      }
    }

    // 3. 火山弧：マントル → 大陸地殻、その一部が斑岩銅鉱床
    const arcMass = Math.max(0, inp.arc) * ρc;
    for (let e = 0; e < ELEMENT_COUNT; e++) before[e] = this.mass(e, RES.CONTINENTAL);
    this.moveRock(RES.MANTLE, RES.CONTINENTAL, arcMass, E_ARC);
    L.arc = arcMass;
    const arcCells: [number, number][] = [...new Set(this.plates.arcCells)].map(c => [c, 1]);
    const por = new Float64Array(6);
    DEPOSIT_TYPES[DEP.PORPHYRY].els.forEach((sym, k) => { const e = EL[sym]; por[k] = (this.mass(e, RES.CONTINENTAL) - before[e]) * PORPHYRY_EFF; });
    L.porphyry = this.distribute(DEP.PORPHYRY, por, RES.CONTINENTAL, arcCells);

    // 4. 火山のガス（地殻の動きやすさに比例）：窒素は大気に、硫黄・塩素は雨で海へ
    const hasOcean = (w.stats.oceanVolume ?? 0) > 0;
    // 窒素：マントルから直接出る分（Phase 2-11：以前は元素の貯蔵領域だけで動き、大気化学エンジンの N₂ には入っていなかった）
    // Phase 2-11（S11.2）：マントルからの窒素の放出は、マントルの窒素の量（濃度）に比例する（溶けるマントルの窒素が多ければ多く出る）。
    // 基準は現在の地球の対流するマントルの窒素 約 2.5×10¹⁸ kg（Zhang et al. 2024, Natl. Sci. Rev. nwae201 の表）。中央海嶺の放出 約 0.7×10⁸ kg/年（Busigny et al. 2011）
    const nMantleFactor = Math.min(10, this.mass(EL.N, RES.MANTLE) / N_MANTLE_REF);
    { const nm = this.move(EL.N, RES.MANTLE, RES.ATMOSPHERE, DEGAS.N * (inp.sed ? DEGAS_N_MANTLE_SHARE * nMantleFactor : 1) * tect * years); F.nMantle = nm / years; if (inp.sed) this.released.n2Mol += nm / 0.0280134; }
    this.move(EL.S, RES.MANTLE, hasOcean ? RES.OCEAN : RES.ATMOSPHERE, DEGAS.S * tect * years);
    this.move(EL.Cl, RES.MANTLE, hasOcean ? RES.OCEAN : RES.ATMOSPHERE, DEGAS.Cl * tect * years);
    this.stepCarbon(inp);

    // 5. 侵食：大陸地殻 → 海水（溶ける分）と堆積物
    const erodedMass = Math.max(0, inp.eroded) * ρc;
    L.erosion = erodedMass;
    if (erodedMass > 0) {
      const ccMass = this.reservoirMass(RES.CONTINENTAL);
      const wf = Math.min(3, Math.max(0.2, inp.weatherFactor));
      // 金・すず：削られた量の 0.01% が漂砂鉱床（たまりやすい所）へ
      const placer = new Float64Array(6);
      DEPOSIT_TYPES[DEP.PLACER].els.forEach((sym, k) => { const e = EL[sym]; placer[k] = erodedMass * this.mass(e, RES.CONTINENTAL) / Math.max(1, ccMass) * PLACER_EFF; });
      L.placer += this.distribute(DEP.PLACER, placer, RES.CONTINENTAL, this.weights('placer'));
      for (let e = 0; e < ELEMENT_COUNT; e++) {
        const m = erodedMass * this.mass(e, RES.CONTINENTAL) / Math.max(1, ccMass);
        const dis = hasOcean ? m * Math.min(1, ELEMENTS[e].mob * wf) : 0;
        if (e === O) continue;
        this.move(e, RES.CONTINENTAL, RES.OCEAN, dis);
        this.move(e, RES.CONTINENTAL, RES.SEDIMENT, m - dis);
      }
      // 酸素（溶けたイオンは酸素を除いて数えるので、酸素は堆積物へ）
      this.move(O, RES.CONTINENTAL, RES.SEDIMENT, erodedMass * this.mass(O, RES.CONTINENTAL) / Math.max(1, ccMass));
    }

    // 6. 海水からの析出（滞留時間）
    if (hasOcean) {
      const evapW = this.weights('evaporite');
      const evap = new Float64Array(6);
      for (let e = 0; e < ELEMENT_COUNT; e++) {
        if (e === C || e === O) continue; // CO₂ は大気化学エンジンが扱う
        // Phase 2-11（S11.2）：窒素は滞留時間で取り除かない。海の窒素（固定された窒素）が減るのは、生物の埋没と脱窒だけ（生命エンジンが数える）。
        // 以前は窒素に既定の滞留時間（1万年）がかかり、100万年の刻みのたびに海の窒素のほぼすべてが堆積物へ移って、沈み込みでマントルへ入り、
        // 大気の N₂ が 1.3 → 0.12 気圧まで減った（生物の埋没との二重計上。scripts/era-replay.mts・n-audit.mts で特定）
        if (e === EL.N) continue;
        const m = this.mass(e, RES.OCEAN);
        if (m <= 0) continue;
        // 刻みのあいだに入った量 I は、刻みのあいだ一定の速さで入り続けたとして dm/dt = I/Δt − m/τ を厳密に解く。
        // Phase 2-7 で修正：以前は I を刻みのはじめに全部足してから m(1 − e^(−Δt/τ)) を取り除いていたので、
        // 滞留時間の短い元素（リン 約2〜5万年）は刻みの終わりにほとんど残らず、その量が e^(−Δt/τ) に比例した
        // （海のリン：25万年の刻みで 10⁻⁸ M、100万年の刻みで 10⁻¹³ M → 100万年の刻みで生物圏が育たない原因）
        // Phase 2-11（S11.2）：生物圏が生きているあいだ、リンの滞留時間（現在の地球 5万年）のうち有機物の埋没（約 25%）と鉄の酸化物への吸着（約 25%）は
        // 生命エンジン（bury・feox）が別に数えるので、残りの自生リン灰石（CFA）などの分だけ（約 50%）にする（Ruttenberg 1993, Chem. Geol. 107; Ruttenberg & Berner 1993）
        const tauE = e === EL.P && inp.bioBurial ? ELEMENTS[e].tau / P_ABIOTIC_SHARE : ELEMENTS[e].tau;
        const x = years / tauE, ex = Math.exp(-x), m0 = this.oceanStart[e], I = m - m0;
        const mEnd = I >= 0 ? m0 * ex + I * (x > 1e-9 ? (1 - ex) / x : 1) : m * ex;
        const r = m - mEnd;
        if (r <= 0) continue;
        const sym = ELEMENTS[e].symbol;
        if (sym === 'Mg') { this.move(e, RES.OCEAN, RES.OCEANIC, r); continue; }
        const k = DEPOSIT_TYPES[DEP.EVAPORITE].els.indexOf(sym);
        let toEvap = 0;
        if (k >= 0 && evapW.length > 0) { toEvap = r * (EVAPORITE_SHARE[sym] ?? 0); evap[k] = toEvap; }
        this.move(e, RES.OCEAN, RES.SEDIMENT, r - toEvap);
      }
      L.evaporite = this.distribute(DEP.EVAPORITE, evap, RES.OCEAN, evapW);
    }

    // 7. 堆積物が大陸地殻に加わる
    if (!inp.sed) {
      const fAcc = 1 - Math.exp(-years / SED_ACCRETION_TIME);
      for (let e = 0; e < ELEMENT_COUNT; e++) this.move(e, RES.SEDIMENT, RES.CONTINENTAL, this.mass(e, RES.SEDIMENT) * fAcc);
    }

    // 8. ボーキサイト
    const bW = this.weights('bauxite');
    if (bW.length > 0) {
      const cAl = this.mass(EL.Al, RES.CONTINENTAL) / Math.max(1, this.reservoirMass(RES.CONTINENTAL));
      const cells: [number, number][] = [];
      let total = 0;
      for (const [c, x] of bW) {
        // 風化した層が厚くなると増えなくなる（BAUXITE_MAX まで）
        const cap = w.area[c] * BAUXITE_MAX;
        const have = this.oreAt(c, DEP.BAUXITE);
        const kg = Math.min(x * LATERITE_RATE * years * ρc * cAl * 0.02, Math.max(0, cap - have));
        if (kg > 0) { cells.push([c, kg]); total += kg; }
      }
      if (total > 0) { const b = new Float64Array(6); b[0] = total; L.bauxite = this.distribute(DEP.BAUXITE, b, RES.CONTINENTAL, cells); }
    }
  }

  reservoirMass(r: number) { let s = 0; for (let e = 0; e < ELEMENT_COUNT; e++) s += this.w.elements[e * COLS + r]; return s; }

  /** 有望度で重みをつけたセルの一覧（0.3 以上） */
  private weights(kind: 'placer' | 'evaporite' | 'bauxite') {
    const w = this.w, out: [number, number][] = [];
    for (let c = 0; c < this.n; c++) {
      const v = resourceIndex(w, c)[kind];
      if (v >= 0.3) out.push([c, v * w.area[c]]);
    }
    return out;
  }

  /**
   * 種類 k の鉱床に、金属の量 masses（DEPOSIT_TYPES[k].els の順）を from から移して、セルに重みで配る。
   * 置ける場所が無ければ移さない（元の置き場所に残る）。返り値は移した量の合計 kg
   */
  private distribute(k: number, masses: Float64Array, from: number, cells: [number, number][]) {
    const w = this.w, pl = this.plates, pn = pl.n, type = DEPOSIT_TYPES[k];
    let any = false; for (let j = 0; j < type.els.length; j++) if (masses[j] > 0) any = true;
    if (!any) return 0;
    const ok = cells.filter(([c]) => { const p = pl.claimP[c], Lc = pl.claimL[c]; return p >= 0 && Lc >= 0 && pl.owned[p * pn + Lc]; });
    let wsum = 0; for (const [, x] of ok) wsum += x;
    if (wsum <= 0) return 0;
    let movedAll = 0;
    const take = new Float64Array(6);
    for (let j = 0; j < type.els.length; j++) take[j] = Math.min(masses[j], this.mass(EL[type.els[j]], from));
    for (const [c, x] of ok) {
      const f = x / wsum;
      const idx = this.findOrCreate(pl.claimP[c], pl.claimL[c], k);
      if (idx < 0) continue;
      const d = w.deposits;
      for (let j = 0; j < type.els.length; j++) {
        const m = this.move(EL[type.els[j]], from, RES.ORE, take[j] * f);
        d[idx + 7 + j] += m; movedAll += m;
      }
      d[idx + 4] = w.simTime;
    }
    return movedAll;
  }

  private index: Map<number, number> | null = null;
  private coarse(L: number) {
    const N = this.w.grid.N, f = Math.floor(L / (N * N)), r = L - f * N * N, j = Math.floor(r / N), i = r - j * N;
    return f * N * N + (j & ~1) * N + (i & ~1);
  }
  private findOrCreate(p: number, Lc: number, k: number) {
    const w = this.w;
    if (!this.index) this.rebuildIndex();
    const key = (p * this.n + this.coarse(Lc)) * 8 + k;
    const hit = this.index!.get(key);
    if (hit !== undefined) return hit;
    const count = w.deposits.length / DEPOSIT_STRIDE;
    if (count >= MAX_DEPOSITS) return -1;
    const grown = new Float64Array(w.deposits.length + DEPOSIT_STRIDE);
    grown.set(w.deposits);
    const idx = w.deposits.length;
    grown[idx] = p; grown[idx + 1] = Lc; grown[idx + 2] = k; grown[idx + 3] = w.simTime; grown[idx + 4] = w.simTime;
    grown[idx + 5] = DEPOSIT_TYPES[k].depth; grown[idx + 6] = DEPOSIT_TYPES[k].thick;
    w.deposits = grown;
    this.index!.set(key, idx);
    return idx;
  }
  private rebuildIndex() {
    const d = this.w.deposits;
    this.index = new Map();
    for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) this.index.set((d[i] * this.n + this.coarse(d[i + 1])) * 8 + d[i + 2], i);
  }

  /** 鉱床をプレートとともに動かし、埋まる・削られる・沈み込むを反映 */
  private updateDeposits(years: number, deposit: Float32Array | null) {
    const w = this.w, pl = this.plates, pn = pl.n;
    let d = w.deposits;
    if (d.length === 0) return;
    // プレートの再編（分裂・合体）で別のプレートへ移った格子（Phase 2-8：深さは変えない）
    if (pl.moves.length > 0) {
      const map = new Map<number, number>();
      for (let i = 0; i < pl.moves.length; i += 2) map.set(pl.moves[i], pl.moves[i + 1]);
      for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) {
        const to = map.get(d[i] * pn + d[i + 1]);
        if (to !== undefined) { d[i] = Math.floor(to / pn); d[i + 1] = to - d[i] * pn; }
      }
    }
    // 大陸衝突で上のプレートに移った格子
    if (pl.merges.length > 0) {
      const map = new Map<number, number>();
      for (let i = 0; i < pl.merges.length; i += 2) map.set(pl.merges[i], pl.merges[i + 1]);
      for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) {
        const to = map.get(d[i] * pn + d[i + 1]);
        if (to !== undefined) { d[i] = Math.floor(to / pn); d[i + 1] = to - d[i] * pn; d[i + 5] += 5000; } // 衝突で深く押し込まれる（仮定）
      }
    }
    const keep: number[] = [];
    const placerAdd: [number, number, number][] = []; // [cell, Au, Sn]
    for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) {
      const p = d[i], Lc = d[i + 1], k = d[i + 2], type = DEPOSIT_TYPES[k];
      if (!pl.owned[p * pn + Lc]) {
        // 沈み込んだ：マントルへ
        for (let j = 0; j < type.els.length; j++) { this.move(EL[type.els[j]], RES.ORE, RES.MANTLE, d[i + 7 + j]); this.last.subductedOre += d[i + 7 + j]; d[i + 7 + j] = 0; }
        continue;
      }
      const c = pl.cellOf(p, Lc);
      const buried = deposit ? deposit[c] : 0;
      const eroded = w.waterDepth[c] > 0 ? 0 : w.erosionRate[c] * years;
      let depth = d[i + 5] + buried - eroded;
      if (depth < 0) {
        const f = Math.min(1, -depth / Math.max(1, d[i + 6]));
        d[i + 6] = Math.max(0, d[i + 6] + depth);
        depth = 0;
        for (let j = 0; j < type.els.length; j++) {
          const sym = type.els[j], e = EL[sym], m = d[i + 7 + j] * f;
          if (m <= 0) continue;
          d[i + 7 + j] -= m;
          let rest = m;
          if ((sym === 'Au' || sym === 'Sn') && k !== DEP.PLACER) { const pm = m * 0.3; rest -= pm; placerAdd.push([c, sym === 'Au' ? pm : 0, sym === 'Sn' ? pm : 0]); }
          const dis = (w.stats.oceanVolume ?? 0) > 0 ? rest * ELEMENTS[e].mob : 0;
          this.move(e, RES.ORE, RES.OCEAN, dis);
          this.move(e, RES.ORE, RES.SEDIMENT, rest - dis);
        }
      }
      d[i + 5] = depth;
      let left = 0; for (let j = 0; j < type.els.length; j++) left += d[i + 7 + j];
      if (left <= 1 || d[i + 6] <= 0) {
        for (let j = 0; j < type.els.length; j++) this.move(EL[type.els[j]], RES.ORE, RES.SEDIMENT, d[i + 7 + j]);
        continue;
      }
      keep.push(i);
    }
    if (keep.length * DEPOSIT_STRIDE !== d.length) {
      const nd = new Float64Array(keep.length * DEPOSIT_STRIDE);
      keep.forEach((src, j) => nd.set(d.subarray(src, src + DEPOSIT_STRIDE), j * DEPOSIT_STRIDE));
      w.deposits = d = nd;
      this.index = null;
    }
    // 鉱床が削られてできた砂金・砂スズ（鉱床の量として移す）
    for (const [c, au, sn] of placerAdd) {
      const p = pl.claimP[c], Lc = pl.claimL[c];
      if (p < 0 || Lc < 0 || !pl.owned[p * pn + Lc]) { this.move(EL.Au, RES.ORE, RES.SEDIMENT, au); this.move(EL.Sn, RES.ORE, RES.SEDIMENT, sn); continue; }
      const idx = this.findOrCreate(p, Lc, DEP.PLACER);
      if (idx < 0) { this.move(EL.Au, RES.ORE, RES.SEDIMENT, au); this.move(EL.Sn, RES.ORE, RES.SEDIMENT, sn); continue; }
      w.deposits[idx + 7] += au; w.deposits[idx + 8] += sn; w.deposits[idx + 4] = w.simTime; // 鉱床の置き場所のまま
    }
  }

  /** セル c の種類 k の鉱床の金属の量 [kg] */
  private oreAt(c: number, k: number) {
    const pl = this.plates, p = pl.claimP[c], Lc = pl.claimL[c];
    if (p < 0 || Lc < 0) return 0;
    if (!this.index) this.rebuildIndex();
    const idx = this.index!.get((p * this.n + this.coarse(Lc)) * 8 + k);
    if (idx === undefined) return 0;
    let s = 0; for (let j = 0; j < 6; j++) s += this.w.deposits[idx + 7 + j];
    return s;
  }

  /** セル c にある鉱床の一覧 */
  depositsAt(c: number) {
    const w = this.w, pl = this.plates, d = w.deposits, out: { type: DepositType; masses: Record<string, number>; depth: number; formed: number; last: number }[] = [];
    for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) {
      if (pl.cellOf(d[i], d[i + 1]) !== c) continue;
      const type = DEPOSIT_TYPES[d[i + 2]];
      const masses: Record<string, number> = {};
      type.els.forEach((s, j) => { masses[s] = d[i + 7 + j]; });
      out.push({ type, masses, depth: d[i + 5], formed: d[i + 3], last: d[i + 4] });
    }
    return out;
  }

  /** 表示用の一覧（Float32、1件 12 個）：[セル, 種類, できた時刻, 最後に加わった時刻, 深さ, 厚さ, 金属 × 6] */
  depositList() {
    const d = this.w.deposits, pl = this.plates, out = new Float32Array(d.length / DEPOSIT_STRIDE * 12);
    for (let i = 0, j = 0; i < d.length; i += DEPOSIT_STRIDE, j += 12) {
      out[j] = pl.cellOf(d[i], d[i + 1]);
      for (let k = 0; k < 11; k++) out[j + 1 + k] = d[i + 2 + k];
    }
    return out;
  }

  /** セルごとの鉱床の金属の量 [kg]（種類ごと、n × 5） */
  depositField(out?: Float32Array) {
    const w = this.w, pl = this.plates, d = w.deposits, K = DEPOSIT_TYPES.length;
    const f = out && out.length === this.n * K ? out : new Float32Array(this.n * K);
    f.fill(0);
    for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) {
      const c = pl.cellOf(d[i], d[i + 1]), k = d[i + 2];
      let s = 0; for (let j = 0; j < 6; j++) s += d[i + 7 + j];
      f[c * K + k] += s;
    }
    return f;
  }

  stats() {
    const d = this.w.deposits, totals: Record<string, number> = {}, counts = DEPOSIT_TYPES.map(() => 0);
    for (let i = 0; i < d.length; i += DEPOSIT_STRIDE) {
      const type = DEPOSIT_TYPES[d[i + 2]];
      counts[d[i + 2]]++;
      type.els.forEach((s, j) => { totals[s] = (totals[s] ?? 0) + d[i + 7 + j]; });
    }
    const reservoirs: Record<string, number[]> = {};
    for (const sym of ['O', 'Si', 'Al', 'Fe', 'Ca', 'Na', 'K', 'Mg', 'C', 'N', 'S', 'P', 'Cl', 'Cu', 'Au', 'Ag', 'H']) {
      const e = EL[sym]; reservoirs[sym] = Array.from({ length: RES_COUNT }, (_, r) => this.mass(e, r));
    }
    return { initialized: this.initialized, error: this.initialized ? this.conservationError() : 0, deposits: d.length / DEPOSIT_STRIDE, counts, oreTotals: totals, reservoirs, last: this.last };
  }
}

/** 化学式（H2O, CO2, CH4 など）→ 元素の数 */
export function parseFormula(f: string): Record<string, number> {
  const out: Record<string, number> = {};
  const re = /([A-Z][a-z]?)(\d*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(f))) { if (!m[1]) break; out[m[1]] = (out[m[1]] ?? 0) + (m[2] ? Number(m[2]) : 1); }
  return out;
}
export function formulaMass(f: string) {
  let s = 0;
  for (const [sym, k] of Object.entries(parseFormula(f))) { const e = EL[sym]; if (e !== undefined) s += ELEMENTS[e].mass * k; }
  return s;
}
