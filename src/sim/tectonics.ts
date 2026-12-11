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
/** 沈み込み帯の通り道（subduction channel）の厚さ [m]：これより上の堆積物は付加される（Cloos & Shreve 1988、von Huene & Scholl 1991 の約 0.5〜1.5 km の中ほど。Phase 2-11） */
export const H_CHANNEL = 1000;
/** 堆積物の層の平均の密度 [kg/m³]（固まった堆積岩の柱の平均：2.3〜2.6 g/cm³、CRUST 5.1 の堆積層の値の範囲：Mooney et al. 1998。Phase 2-10） */
export const RHO_SED = 2500;
export const ARC_RATE = 0.4e-3;     // m/年（Phase 2-7 まで：火山弧で加わる地殻の厚さ。Phase 2-8 から K_ARC に置き換え、テストの比較用に残す）
/**
 * Phase 2-8：地殻の生成と還流を「沈み込んだ海洋底の面積あたり」の量にした（刻みの長さ・格子によらない）。
 * 現在の地球：海洋底の沈み込み 約3 km²/年、火山弧の生産 約2.7 km³/年（Scholl & von Huene 2009）、
 * 前弧の沈み込み侵食 約1.3 km³/年・堆積物の沈み込み 約1.65 km³/年・下部地殻の剥離 約1.1 km³/年・
 * 衝突帯での大陸縁の沈み込み 約0.4 km³/年（Clift, Vannucchi & Phipps Morgan 2009）。
 */
export const K_ARC = 900;           // m：沈み込んだ面積 1 m² あたりの火山弧の地殻 [m³]（2.7 / 3.0 km）
export const K_EROSION = 430;       // m：沈み込んだ面積 1 m² あたり、上のプレートの前弧から削られてマントルへ戻る地殻 [m³]（1.3 / 3.0 km）
/** 浮力で沈み込みにくくなる地殻の厚さ。Cloos (1993)：大陸・島弧の地殻が約 15 km より厚いと沈み込み帯を詰まらせる（玄武岩の海洋台地は約 17 km でも沈み込む） */
export const H_BUOY = 15000;        // m
/**
 * 浮力を持つ地殻の厚さ：大陸・島弧の地殻（大陸らしさ 0.3 以上：苦鉄質の下部も含めて全体が浮く）は厚さ全体、
 * 海洋地殻（玄武岩）とそれにのった薄い堆積物は大陸性の成分だけ（Phase 2-8）
 */
export function buoyantThickness(thick: number, cont: number) { return cont >= 0.3 ? thick : thick * cont; }
/** 下部地殻の剥離：この厚さを超えた分が時間 TAU_DELAM でマントルへ沈む（深い下部地殻はエクロジャイトになり重くなる：Kay & Kay 1993） */
export const H_DELAM = 45000;       // m
export const TAU_DELAM = 50e6;      // 年（全球の剥離 約1.1 km³/年 の桁になる仮定）
/** 大陸衝突で下のプレートの地殻のうちその場でマントルへ沈む割合（Phase 2-8〜2-10 は 0.2 の仮定。Phase 2-11 で廃止：沈むのはエクロジャイト化した下部地殻の剥離として数える） */
export const COLLISION_LOSS = 0;
/** 大陸地殻のうち苦鉄質の下部地殻の厚さの割合（Rudnick & Fountain 1995・Rudnick & Gao 2003：下部地殻は全体の約 1/3） */
export const F_LOWER = 1 / 3;
/** 厚すぎる地殻を同じプレートの中で広げる範囲（格子の周の数。16 分割で 1 周 約 600 km。チベット高原の広がり 1000〜2000 km の桁） */
export let RELAX_RINGS = 6;
export function setRelaxRings(n: number) { RELAX_RINGS = n; }
/** S11.3：海嶺にする離れる速さの下限（相対速度に対する割合。境界の向きはまわりの配置から） */
export let DIVERGE_MIN = 0.1;
export function setDivergeMin(v: number) { DIVERGE_MIN = v; }
/** 続成作用：深さ H_LITH より下の堆積物は時間 TAU_LITH で岩石（大陸性の結晶質の地殻の密度）になる（圧密・セメント化：Allen & Allen 2013 §9、仮定の時間） */
export const H_LITH = 2000;
export const TAU_LITH = 20e6;
/**
 * プレートの再編（Phase 2-8）：大陸の分裂と、小さなプレートの合体。
 * 面積が地表の SPLIT_AREA を超えたプレートは、時間 TAU_SPLIT（内部熱が多いほど短い）で2つに割れる。割れ目は、プレートに大陸があれば
 * その大陸の中心を通る大円（大陸の下に熱がこもって割れる：超大陸の分裂の近似）、なければプレートの中心を通る大円で、向きは乱数。
 * 割れた2つは V_RIFT の速さで離れはじめる（新しい海嶺）。面積が MERGE_AREA より小さくなったプレートは、境界を最も長く接する隣と合体する。
 * どれも地球の観察の桁に合わせた仮定（超大陸のくり返し 約4〜6億年、最大のプレート 太平洋 約20%）
 */
export const SPLIT_AREA = 0.18;
export const TAU_SPLIT = 150e6;     // 年
export const V_RIFT = 0.02;         // m/年
export const MERGE_AREA = 0.008;
export const MAX_PLATES = 18;
/** 表示・API用の速さをなめらかにする時定数 [年] */
export const RATE_TAU = 5e6;
/** プレートを動かす内部の刻み [年]（Phase 2-8） */
export const DT_TECT = 1e6;
/**
 * プレートの格子を地表の格子に描き直す間隔 [年]（Phase 2-8）。回転した格子どうしの対応は1対1でないため、長く回すと
 * 同じ格子を2つのセルが使ったり（重複）、どのセルにも使われない格子（隙間）が増え、海嶺と沈み込みが運動学の約2倍に増えていた。
 * 描き直しは体積・大陸性の成分・堆積物を保つ
 */
export const REGRID = 10e6;
/** 近づく境界でない所の重なりを、沈み込ませずに上のプレートへ移すか（離散化の扱い、Phase 2-8 の検討用） */
export let TRANSFER_NONCONVERGENT = false;
export function setTransferNonconvergent(v: boolean) { TRANSFER_NONCONVERGENT = v; }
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
  /** Phase 2-8：マントルへ戻った地殻（沈み込みの侵食・下部地殻の剥離・衝突帯の沈み込み） m³ と、そのうち大陸性の成分 */
  eroded: number; erodedContinental: number;
  delaminated: number; delaminatedContinental: number;
  collisionLoss: number; collisionLossContinental: number;
  /** Phase 2-11：原因別の大陸性の成分の記録 [m³] と質量 [kg]（docs/SIMULATION_MODELS.md §36.3）。古い保存では無い */
  crust?: CrustLedger;
  continental0: number; // m³（開始時の大陸地殻の体積：厚さ×大陸らしさ×面積）
  steps: number;
  time: number;         // 年
}

/** Phase 2-11：大陸地殻（大陸性の成分）の原因別の収支。v は体積 [m³]、m は質量 [kg]（その時の物質の密度で：結晶質 ρc、堆積物 RHO_SED） */
export interface CrustLedger {
  arcV: number; arcM: number;                 // 火山弧（生成）
  accretedV: number; accretedM: number;       // 付加（沈み込む板の上の大陸性の成分が上のプレートへ）
  subductedV: number; subductedM: number;     // 沈み込み（沈み込む板にのったまま沈んだ大陸性の成分：堆積物と薄い大陸地殻）
  forearcV: number; forearcM: number;         // 前弧の沈み込み侵食
  collisionV: number; collisionM: number;     // 衝突で下へ潜りマントルへ沈んだ（Phase 2-11 からは 0：潜った地殻は積み重なり、沈むのは剥離で数える）
  delamOrogenV: number; delamOrogenM: number; // 剥離のうち衝突でできた変成岩の地殻の下（造山帯の根）
  delamOtherV: number; delamOtherM: number;   // 剥離のうちそれ以外（火山弧の根など）
  lithifiedV: number;                          // 続成作用で堆積物が岩石になって減った体積（質量は変わらない）
  erodedM: number; depositedM: number;         // 侵食で削った質量・ためた質量（大陸性の成分：等しいはず）
  transferredV: number;                        // 近づく境界でない所の重なりで、上のプレートへ移した浮く地殻（失わない）
  /** 堆積物の層の体積の動き [m³]（元素の貯蔵領域の動きに使う）：沈み込んだ・付加した・岩石になった、と衝突で積み重なった大陸性の成分 */
  sedSubductedV: number; sedAccretedV: number; sedLithifiedV: number; collisionStackV: number;
}
export function emptyCrustLedger(): CrustLedger {
  return { arcV: 0, arcM: 0, accretedV: 0, accretedM: 0, subductedV: 0, subductedM: 0, forearcV: 0, forearcM: 0, collisionV: 0, collisionM: 0, delamOrogenV: 0, delamOrogenM: 0, delamOtherV: 0, delamOtherM: 0, lithifiedV: 0, erodedM: 0, depositedM: 0, transferredV: 0, sedSubductedV: 0, sedAccretedV: 0, sedLithifiedV: 0, collisionStackV: 0 };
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
  /** Phase 2-8：まだ1刻みにならない時間 [年]、再編の回数 */
  pending?: number; reorg?: { splits: number; merges: number }; untilRegrid?: number;
}

export class Plates {
  readonly n: number;
  count: number;
  quat: Float64Array; axis: Float64Array; speed: Float64Array;
  owned: Uint8Array; thick: Float32Array; cont: Float32Array; age: Float32Array; rock: Uint8Array;
  /** Phase 2-8：プレートの格子ごとの堆積物の厚さ [m]（地殻の厚さの一部。プレートとともに動き、沈み込みで消える） */
  sed: Float32Array;
  hotspots: Float64Array;
  rng: Rng;
  budget: TectonicBudget;
  /** 直近ステップの統計 */
  last = { ridgeArea: 0, subductedArea: 0, collisions: 0, quakes: 0, maxMw: 0, magma: 0 };
  /** 地殻の格子にのった堆積物の層の体積の合計 [m³] */
  sedimentVolume() { let v = 0; for (let i = 0; i < this.count * this.n; i++) if (this.owned[i]) v += this.sed[i] * this.w.area[i % this.n]; return v; }
  /** 診断：沈み込んだ大陸性の成分の体積を、沈み込んだ地殻の大陸性の厚さ（0〜1・1〜3・3〜7・7〜15 km）で分けた累計 [m³] */
  readonly subHc = new Float64Array(4);
  /** このステップで大陸衝突により上のプレートへ移った格子の組 [i, ti, …]（鉱床を一緒に動かすため） */
  merges: number[] = [];
  /** このステップでプレートの再編により別のプレートへ移った格子の組 [i, ti, …]（深さは変えずに鉱床を動かす） */
  moves: number[] = [];
  /** プレートの再編（分裂・合体）をするか（テストで刻みの長さの比べをするときに止める） */
  reorganizeEnabled = true;
  /** 直近のステップの内部熱による速さの係数（速度の表示用） */
  lastFactor = 1;
  /** 累計：分裂・合体の回数 */
  reorg = { splits: 0, merges: 0 };
  /** このステップで新しい海洋地殻ができたセル・火山弧の地殻が加わったセル */
  ridgeCells: number[] = [];
  arcCells: number[] = [];
  events: HistoryEvent[] = [];
  /** Phase 2-8：直近のステップで地表のセルからマントルへ戻った地殻の厚さ [m]（沈み込み・侵食・剥離・衝突）と、火山弧で加わった厚さ [m]（表示・API用、保存しない） */
  recycle: Float32Array; arcAdd: Float32Array;
  /**
   * Phase 2-8：表示・API用のなめらかな速さ（時定数 RATE_TAU、保存しない）。地表のセルごと [m/年]：
   * マントルへ戻る地殻、火山弧で加わる地殻、地殻の厚さの変化（正 = 厚くなる：山脈の形成）
   */
  recycleRate: Float32Array; arcRate: Float32Array; thickenRate: Float32Array;
  /** 各セルの持ち主（プレートと、そのプレート座標系のセル）。ちらつき防止に使うので保存する */
  claimP: Int32Array; claimL: Int32Array;

  constructor(readonly w: WorldState, meta?: PlateMeta, arrays?: { owned: Uint8Array; thick: Float32Array; cont: Float32Array; age: Float32Array; rock: Uint8Array; claimP?: Int32Array; claimL?: Int32Array; sed?: Float32Array }) {
    this.n = w.grid.cellCount;
    if (meta && arrays) {
      this.count = meta.count;
      this.quat = Float64Array.from(meta.quat); this.axis = Float64Array.from(meta.axis); this.speed = Float64Array.from(meta.speed);
      this.hotspots = Float64Array.from(meta.hotspots); this.rng = new Rng(meta.rng); this.budget = { ...meta.budget }; for (const [k, v] of Object.entries({ subductedContinental: 0, eroded: 0, erodedContinental: 0, delaminated: 0, delaminatedContinental: 0, collisionLoss: 0, collisionLossContinental: 0 })) if (!(k in this.budget)) (this.budget as unknown as Record<string, number>)[k] = v; // 保存の順のまま（Phase 2-11：保存→復元で同じバイト列に）
      this.budget.crust = { ...emptyCrustLedger(), ...(meta.budget.crust ?? {}) };
      this.owned = arrays.owned; this.thick = arrays.thick; this.cont = arrays.cont; this.age = arrays.age; this.rock = arrays.rock;
      this.pending = meta.pending ?? 0;
      this.untilRegrid = meta.untilRegrid ?? REGRID;
      if (meta.reorg) this.reorg = { ...meta.reorg };
    } else {
      const init = initialPlates(w);
      this.count = init.count; this.quat = init.quat; this.axis = init.axis; this.speed = init.speed;
      this.owned = init.owned; this.thick = init.thick; this.cont = init.cont; this.age = init.age; this.rock = init.rock;
      this.hotspots = init.hotspots; this.rng = init.rng; this.budget = init.budget; this.budget.crust ??= emptyCrustLedger();
    }
    this.recycle = new Float32Array(this.n); this.arcAdd = new Float32Array(this.n);
    this.recycleRate = new Float32Array(this.n); this.arcRate = new Float32Array(this.n); this.thickenRate = new Float32Array(this.n);
    this.claimP = arrays?.claimP ?? new Int32Array(this.n).fill(-1);
    this.claimL = arrays?.claimL ?? new Int32Array(this.n).fill(-1);
    if (arrays?.sed && arrays.sed.length === this.count * this.n) this.sed = arrays.sed;
    else {
      // 古い保存・新しい世界：地表の堆積物の厚さを、そのセルの持ち主の格子へ（地殻の厚さの半分まで）
      this.sed = new Float32Array(this.count * this.n);
      for (let c = 0; c < this.n; c++) { const p = this.claimP[c], L = this.claimL[c]; if (p >= 0 && L >= 0) { const i = p * this.n + L; this.sed[i] = Math.min(w.sediment[c], this.thick[i] * 0.5); } }
    }
  }

  meta(): PlateMeta {
    return { count: this.count, quat: [...this.quat], axis: [...this.axis], speed: [...this.speed], hotspots: [...this.hotspots], rng: this.rng.state(), budget: { ...this.budget, crust: { ...this.budget.crust! } }, solidifiedCells: 0, pending: this.pending, reorg: { ...this.reorg }, untilRegrid: this.untilRegrid };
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
  /** 地表のどのセルにも持ち主として使われていない地殻の体積（他のプレートの下に隠れた地殻）[m³]（診断用） */
  hiddenVolume() {
    const n = this.n, a = this.w.area;
    let gap = 0, under = 0, dead = 0;
    const areas = this.plateAreas();
    for (let p = 0; p < this.count; p++) for (let L = 0; L < n; L++) {
      const i = p * n + L; if (!this.owned[i]) continue;
      const c = this.cellOf(p, L);
      if (this.claimP[c] === p && this.claimL[c] === L) continue;
      const v = this.thick[i] * a[L];
      if (areas[p] <= 0) dead += v; else if (this.claimP[c] === p) gap += v; else under += v;
    }
    return { gap, under, dead, total: gap + under + dead };
  }
  totalVolume() {
    let v = 0;
    const a = this.w.area;
    for (let p = 0; p < this.count; p++) for (let c = 0; c < this.n; c++) { const i = p * this.n + c; if (this.owned[i]) v += this.thick[i] * a[c]; }
    return v;
  }

  /** まだプレートの1刻みにならない時間 [年]（保存する） */
  pending = 0;
  /** 次にプレートの格子を描き直すまでの時間 [年]（保存する） */
  untilRegrid = REGRID;
  /**
   * dt 年進める。プレートは内部では DT_TECT（100万年）ごとに動かす（Phase 2-8：外の刻みの長さで沈み込み・海嶺の面積が
   * 変わっていた：25万年刻みでは 100万年刻みの約2倍。格子の上でプレートを動かす離散化のため）。返り値は内部で進んだ刻みの数
   */
  step(dt: number) {
    this.pending += dt;
    let k = 0;
    // この呼び出しの統計（内部の刻みが2回以上なら合計・最大）
    this.last = { ridgeArea: 0, subductedArea: 0, collisions: 0, quakes: 0, maxMw: 0, magma: 0 };
    this.merges = []; this.moves = []; this.ridgeCells = []; this.arcCells = []; this.events = [];
    while (this.pending >= DT_TECT * (1 - 1e-9)) {
      this.pending -= DT_TECT; this.stepCore(DT_TECT); k++;
      this.untilRegrid -= DT_TECT;
      if (this.untilRegrid <= 0) { this.untilRegrid += REGRID; for (let p = 0; p < this.count; p++) this.regrid(p); this.relaxThickness(); this.rebuild(); this.normalizeSpeeds(); }
    }
    if (Math.abs(this.pending) < 1e-6) this.pending = 0;
    return k;
  }

  private stepCore(dt: number) {
    const w = this.w, n = this.n, g = w.grid, P = this.count;
    const interior = interiorAt(w.params, w.derived, w.simTime);
    const factor = interior.tectonicSpeed;
    this.lastFactor = factor;
    const molten = w.surfaceState.reduce((s, v) => s + v, 0) > n / 2;
    this.recycle.fill(0); this.arcAdd.fill(0);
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

    // 1b. プレートの再編（分裂・合体）
    if (this.reorganizeEnabled) this.reorganize(dt, factor);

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
          // 浮きやすさ：大陸性の地殻が H_BUOY より厚い（沈み込まない）> 若い海洋 > 古い海洋（Phase 2-8：大陸らしさではなく大陸性の地殻の厚さで決める。
          // 以前は堆積物で大陸らしさが 0.5 を超えた海洋プレートが沈み込まなくなり、地殻が厚くなり続けた）
          const hc = buoyantThickness(this.thick[i], this.cont[i]);
          const score = (hc >= H_BUOY ? 1e4 : 0) + hc / 1000 - this.age[i] / 1e6;
          if (score > topScore) { topScore = score; top = p; topL = L; }
        }
      }
      // 格子の離散化でできた小さな隙間（離れる境界でない所）は、新しい地殻をつくらず、隣の格子の地殻で覆う（Phase 2-8）
      if (claims.length === 0 && !this.diverging(c, factor)) {
        for (let k = 0; k < nc && top < 0; k++) {
          const p = cands[k], L0 = this.local(p, g.center, c);
          let best = -1, bd = -2;
          for (let q = 0; q < 4; q++) { const L = g.neighbors[L0 * 4 + q]; if (!this.owned[p * n + L]) continue; const dd = this.dotTo(p, L, c); if (dd > bd) { bd = dd; best = L; } }
          if (best >= 0) { top = p; topL = best; }
        }
      }
      if (claims.length === 0 && top < 0) {
        // 海嶺：最初の候補のプレートに新しい海洋地殻
        const p = cands[0] >= 0 ? cands[0] : 0;
        const L = this.local(p, g.center, c);
        const i = p * n + L;
        this.owned[i] = 1; this.thick[i] = w.params.oceanicCrustThickness; this.cont[i] = 0; this.age[i] = 0; this.rock[i] = ROCK.BASALT; this.sed[i] = 0;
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
          const r = this.conflict(i, L, ti, topL, c, subductCells);
          subducted += r[0]; arc += r[1];
        }
      }
      this.claimP[c] = top; this.claimL[c] = topL;
    }

    { const r = this.resolveHidden(subductCells); subducted += r[0]; arc += r[1]; }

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

    // 4. 年齢、下部地殻の剥離（Phase 2-8）、厚すぎる地殻の広がり
    for (let i = 0; i < P * n; i++) if (this.owned[i]) this.age[i] += dt;
    subducted += this.delaminate(dt);
    this.lithify(dt);
    this.relaxThickness();

    const b = this.budget;
    b.created += created; b.subducted += subducted; b.arc += arc; b.hotspot += hot; b.steps++; b.time += dt;
    this.last.magma = (created + arc + hot) / dt;
    const th0 = w.crustThickness.slice(), pid0 = w.plateId.slice();
    this.rebuild();
    // 表示用の速さ（なめらかにする）
    const al = 1 - Math.exp(-dt / RATE_TAU);
    for (let c = 0; c < n; c++) {
      this.recycleRate[c] += al * (this.recycle[c] / dt - this.recycleRate[c]);
      this.arcRate[c] += al * (this.arcAdd[c] / dt - this.arcRate[c]);
      const dth = pid0[c] === w.plateId[c] ? (w.crustThickness[c] - th0[c]) / dt : 0;
      this.thickenRate[c] += al * (dth - this.thickenRate[c]);
    }
    this.earthquakes(factor, subductCells);
  }

  /**
   * 2つのプレートの地殻が同じ場所で重なったときの処理（Phase 2-8 でまとめた）：下の地殻 i（格子 L）が上の地殻 ti（格子 topL）の下へ
   * 沈み込むか（浮力を持つ地殻が H_BUOY 未満）、衝突して上へ移るか。返り値は [マントルへ戻った体積, 火山弧の体積] [m³]
   */
  private conflict(i: number, L: number, ti: number, topL: number, c: number, subductCells: number[]): [number, number] {
    const w = this.w, area = w.area;
    let subducted = 0, arc = 0;
    // Phase 2-11：浮く地殻（大陸・島弧）どうしの重なりは、近づく境界でない所（離れる・横ずれ）では格子の離散化によるものなので、
    // 衝突として扱わず上のプレートへ移す（以前は衝突の約 4 割がこれで、そのたびに地殻の 20% を失っていた：scripts/collision-diag.mts）
    const buoyant = buoyantThickness(this.thick[i], this.cont[i]) >= H_BUOY;
    if ((TRANSFER_NONCONVERGENT || buoyant) && !this.converging(c)) {
      if (buoyant) this.budget.crust!.transferredV += this.thick[i] * this.cont[i] * area[L];
      // 近づく境界でない所の重なりは格子の離散化によるもの：沈み込ませず、上のプレートの格子へ移す（体積を保つ。Phase 2-8）
      const add = this.thick[i] * area[L] / area[topL];
      this.cont[ti] = (this.cont[ti] * this.thick[ti] + this.cont[i] * add) / (this.thick[ti] + add);
      this.thick[ti] += add;
      this.sed[ti] += this.sed[i] * area[L] / area[topL];
      this.owned[i] = 0; this.sed[i] = 0;
      this.moves.push(i, ti);
      return [0, 0];
    }
    if (buoyantThickness(this.thick[i], this.cont[i]) < H_BUOY) {
      // 沈み込み。沈み込む地殻にのった大陸性の成分（堆積物など）の 30% は削り取られて上のプレートに付く（付加体：
      // Scholl & von Huene 2007・Clift & Vannucchi 2004 の、海溝に入る堆積物のうち付加される割合の世界平均の概数：Phase 1-10）
      // Phase 2-11：堆積物は、沈み込み帯の通り道（subduction channel）の厚さ H_CHANNEL までしか一緒に沈まず、それより上は削り取られて付加体になる
      // （Cloos & Shreve 1988 の subduction channel、von Huene & Scholl 1991。海溝の堆積物が 1 km を超える沈み込み帯は付加型：Clift & Vannucchi 2004）。
      // 堆積物以外の大陸性の成分と、通り道に入る分のうち付加される割合は以前と同じ ACCRETION
      const sd0 = Math.min(this.sed[i], this.thick[i]), hcAll = this.thick[i] * this.cont[i];
      const sedC = Math.min(hcAll, 0.9 * sd0), accH = ACCRETION * (hcAll - sedC) + Math.max(ACCRETION * sedC, 0.9 * Math.max(0, sd0 - H_CHANNEL));
      const acc = Math.min(hcAll, accH) * area[L];
      { const hc0 = this.thick[i] * this.cont[i]; this.subHc[hc0 < 1000 ? 0 : hc0 < 3000 ? 1 : hc0 < 7000 ? 2 : 3] += hc0 * area[L] - acc; }
      subducted += this.thick[i] * area[L] - acc;
      this.budget.subductedContinental += this.thick[i] * this.cont[i] * area[L] - 0.9 * acc; // 付加した分は大陸らしさ 0.9 で上へ
      {
        const L0 = this.budget.crust!, sedV = Math.min(0.9 * sd0 * area[L], this.thick[i] * this.cont[i] * area[L]), allV = this.thick[i] * this.cont[i] * area[L];
        const ρc = this.w.params.continentalCrustDensity, sedAcc = Math.min(0.9 * acc, sedV), xAcc = 0.9 * acc - sedAcc;
        L0.accretedV += 0.9 * acc; L0.accretedM += sedAcc * RHO_SED + xAcc * ρc;
        const sAcc = Math.min(acc, Math.max(ACCRETION * sd0, sd0 - H_CHANNEL) * area[L]);
        L0.sedAccretedV += sAcc; L0.sedSubductedV += Math.max(0, sd0 * area[L] - sAcc);
        L0.subductedV += allV - 0.9 * acc; L0.subductedM += (sedV - sedAcc) * RHO_SED + Math.max(0, allV - sedV - xAcc) * ρc;
      }
      if (acc > 0) {
        const dha = acc / area[topL];
        this.cont[ti] = (this.cont[ti] * this.thick[ti] + 0.9 * dha) / (this.thick[ti] + dha);
        this.thick[ti] += dha;
        this.sed[ti] += Math.min(dha, Math.max(ACCRETION * sd0, sd0 - H_CHANNEL) * area[L] / area[topL]); // 付加体は堆積物
      }
      this.owned[i] = 0; this.sed[i] = 0;
      this.last.subductedArea += area[c];
      this.recycle[c] += this.thick[i] - acc / area[L];
      subductCells.push(c);
      // 前弧の沈み込み侵食（Phase 2-8）：上のプレートの地殻を、沈み込んだ面積 × K_EROSION だけマントルへ（5 km は残す）
      const eroV = Math.min(K_EROSION * area[L], Math.max(0, this.thick[ti] - 5000) * area[topL]);
      if (eroV > 0) {
        this.thick[ti] -= eroV / area[topL];
        this.sed[ti] = Math.min(this.sed[ti], this.thick[ti]);
        this.budget.eroded += eroV; this.budget.erodedContinental += eroV * this.cont[ti];
        this.budget.crust!.forearcV += eroV * this.cont[ti]; this.budget.crust!.forearcM += eroV * this.cont[ti] * this.w.params.continentalCrustDensity;
        subducted += eroV; this.budget.subductedContinental += eroV * this.cont[ti];
        this.recycle[c] += eroV / area[c];
      }
      // 火山弧（Phase 2-8：沈み込んだ面積 × K_ARC。刻みの長さによらない）：上のプレートに大陸性の地殻を加える
      const dh = K_ARC * area[L] / area[topL];
      this.cont[ti] = (this.cont[ti] * this.thick[ti] + dh) / (this.thick[ti] + dh);
      this.thick[ti] += dh;
      if (this.rock[ti] === ROCK.BASALT) this.rock[ti] = ROCK.ARC;
      arc += dh * area[topL];
      this.budget.crust!.arcV += dh * area[topL]; this.budget.crust!.arcM += dh * area[topL] * this.w.params.continentalCrustDensity;
      this.arcAdd[c] += dh;
      w.volcanism[c] = 1;
      this.arcCells.push(c);
    } else {
      // 大陸衝突：下のプレートの地殻は上のプレートの下に潜り込み、積み重なって厚くなる（Phase 2-11：その場では失わない）。
      // 潜った地殻のうち苦鉄質の下部は、深さ H_DELAM を超えるとエクロジャイトになって重くなり、剥離（delaminate）でマントルへ沈む。
      // 以前（Phase 2-8〜2-10）は衝突のたびに地殻全体の COLLISION_LOSS(20%) を失い、さらに積み重なった厚さの剥離でも失って二重に数えていた
      const vol = this.thick[i] * area[L];
      this.budget.crust!.collisionStackV += vol * this.cont[i];
      const hTop = this.thick[ti];
      const addH = vol / area[topL];
      this.cont[ti] = (this.cont[ti] * hTop + this.cont[i] * addH) / (hTop + addH);
      this.thick[ti] = hTop + addH;
      this.rock[ti] = ROCK.METAMORPHIC;
      this.sed[ti] += this.sed[i] * area[L] / area[topL];
      this.owned[i] = 0; this.sed[i] = 0;
      this.merges.push(i, ti);
      this.last.collisions++;
    }
    return [subducted, arc];
  }

  /** 地表のセル c の持ち主とはならずに、別のプレートの地殻の下に残った地殻を、重なりとして処理する（Phase 2-8：以前は隠れたまま残った） */
  private resolveHidden(subductCells: number[]): [number, number] {
    const n = this.n;
    let sub = 0, arc = 0;
    for (let p = 0; p < this.count; p++) for (let L = 0; L < n; L++) {
      const i = p * n + L;
      if (!this.owned[i]) continue;
      const c = this.cellOf(p, L), tp = this.claimP[c], tL = this.claimL[c];
      if (tp < 0 || tp === p || tL < 0 || !this.owned[tp * n + tL]) continue;
      const r = this.conflict(i, L, tp * n + tL, tL, c, subductCells);
      sub += r[0]; arc += r[1];
    }
    return [sub, arc];
  }

  /** プレート p の格子 L の地殻と、地表のセル c の中心の向きの内積 */
  private dotTo(p: number, L: number, c: number) {
    const q = this.quat, o = p * 4, g = this.w.grid.center;
    const v = qrot(q[o], q[o + 1], q[o + 2], q[o + 3], g[L * 3], g[L * 3 + 1], g[L * 3 + 2]);
    return v[0] * g[c * 3] + v[1] * g[c * 3 + 1] + v[2] * g[c * 3 + 2];
  }

  /** セル c のまわりで、隣どうしの別のプレートが離れているか（相対速度の、隣のセルを結ぶ向きの成分が負） */
  private diverging(c: number, factor: number) {
    const w = this.w, g = w.grid;
    for (let a = 0; a < 4; a++) {
      const ja = g.neighbors[c * 4 + a], pa = w.plateId[ja];
      if (pa < 0) continue;
      for (let b = a + 1; b < 4; b++) {
        const jb = g.neighbors[c * 4 + b], pb = w.plateId[jb];
        if (pb < 0 || pb === pa) continue;
        // S11.3：境界の向きは格子の辺ではなく、まわりのセルの配置（2つ先の隣まで）から決める。格子の辺の向きを使うと、斜めの境界が階段になり、
        // 横ずれの動きでも半分の辺が「離れる」と判定され、見かけの海嶺で海洋地殻がつくられていた（N=8 で離れる量の約半分：scripts/plate-audit.mts）。
        // 離れる速さが相対速度の 0.4 倍（境界の種類の判定 boundaryType と同じ）より大きいときだけ離れる境界とする
        const d = g.center.subarray(c * 3, c * 3 + 3);
        const nrm = boundaryNormal(this, c, pa, pb);
        if (!nrm) continue;
        const va = this.velocity(pa, d, factor), vb = this.velocity(pb, d, factor);
        const rx = vb[0] - va[0], ry = vb[1] - va[1], rz = vb[2] - va[2];
        const opening = rx * nrm[0] + ry * nrm[1] + rz * nrm[2], rel = Math.hypot(rx, ry, rz);
        if (opening > DIVERGE_MIN * rel) return true;
      }
    }
    return false;
  }

  /** セル c が近づく境界（直前の地表のプレートの配置で）にあるか。境界の判定ができない所（内部）は近づくとみなす */
  private converging(c: number) {
    const t = boundaryType(this, c);
    return t === 2 || t === 0;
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
   * 75 km を超えた地殻を、同じプレートの 75 km 未満の隣へ入るだけ広げ、入りきらない分はマントルへ（Phase 2-8）。
   */
  /**
   * S11.4：同じプレートの中に入りきらなかった厚すぎる地殻を、地表で隣り合う別のプレートの地殻（75 km 未満の所）へも広げる。
   * 下部地殻の流動はプレートの境界で止まらない（衝突帯の厚い地殻は両側へ広がる：Clark & Royden 2000、Beaumont et al. 2001 の流路の流れ）。
   * 以前は衝突帯の縁で、同じプレートに空きが無いと珪長質の地殻が 75 km を超えたまま残った（最大 約 180 km）。体積は保つ。残りを返す
   */
  private spreadAcross(p: number, L: number, excess: number, k0: number) {
    const w = this.w, g = w.grid, a = w.area, n = this.n;
    const c0 = this.cellOf(p, L);
    const seen = new Set<number>([c0]); let ring = [c0];
    for (let r = 0; r < RELAX_RINGS && excess > 0 && ring.length; r++) {
      const nxt: number[] = [];
      for (const m of ring) for (let q = 0; q < 4; q++) { const j = g.neighbors[m * 4 + q]; if (!seen.has(j)) { seen.add(j); nxt.push(j); } }
      const targets: [number, number][] = [], used = new Set<number>();
      let room = 0;
      for (const c of nxt) {
        const pp = this.claimP[c], LL = this.claimL[c];
        if (pp < 0 || pp === p) continue;
        const k = pp * n + LL; if (used.has(k) || !this.owned[k] || this.thick[k] >= MAX_CRUST) continue; // 同じ格子を2回数えない（体積を保つ）
        used.add(k); targets.push([k, LL]); room += (MAX_CRUST - this.thick[k]) * a[LL];
      }
      if (room > 0) {
        const fr = Math.min(1, excess / room);
        for (const [k] of targets) {
          const addH = (MAX_CRUST - this.thick[k]) * fr; if (addH <= 0) continue;
          this.cont[k] = (this.cont[k] * this.thick[k] + k0 * addH) / (this.thick[k] + addH);
          this.thick[k] += addH;
        }
        excess -= Math.min(excess, room);
      }
      ring = nxt;
    }
    return excess;
  }

  private relaxThickness() {
    // Phase 2-8：75 km を超えた分は、同じプレートの 75 km 未満の所へ広げる（重力による広がり＝高原の拡大の近似）。
    // Phase 2-11：隣だけでなく同じプレートの中を RELAX_RINGS 周まで広げる（チベットの下部地殻の流動は数百〜千 km：Clark & Royden 2000）。
    // それでも入りきらない分のうち、苦鉄質の部分（大陸性の成分の 1/3 と海洋性の成分）だけがエクロジャイトとしてマントルへ沈み、
    // 珪長質の部分は浮くので残る（75 km を超えたままになる）。以前は入りきらない分が珪長質の上部地殻ごと沈んでいた
    const n = this.n, g = this.w.grid, a = this.w.area, ρc = this.w.params.continentalCrustDensity;
    for (let i = 0; i < this.count * n; i++) {
      if (!this.owned[i] || this.thick[i] <= MAX_CRUST) continue;
      const p = Math.floor(i / n), L = i - p * n;
      let excess = (this.thick[i] - MAX_CRUST) * a[L];
      const k0 = this.cont[i];
      this.thick[i] = MAX_CRUST;
      const seen = new Set<number>([L]); let ring = [L];
      for (let r = 0; r < RELAX_RINGS && excess > 0 && ring.length; r++) {
        const nxt: number[] = [];
        for (const m of ring) for (let q = 0; q < 4; q++) { const j = g.neighbors[m * 4 + q]; if (!seen.has(j) && this.owned[p * n + j]) { seen.add(j); nxt.push(j); } }
        let room = 0; for (const j of nxt) room += Math.max(0, MAX_CRUST - this.thick[p * n + j]) * a[j];
        if (room <= 0) { ring = nxt; continue; }
        const fr = Math.min(1, excess / room);
        for (const j of nxt) {
          const k = p * n + j, v = Math.max(0, MAX_CRUST - this.thick[k]) * a[j] * fr, addH = v / a[j];
          if (addH <= 0) continue;
          this.cont[k] = (this.cont[k] * this.thick[k] + k0 * addH) / (this.thick[k] + addH);
          this.thick[k] += addH;
          if (addH > 100) this.rock[k] = ROCK.METAMORPHIC;
        }
        excess -= room * fr;
        ring = nxt;
      }
      if (excess > 0) {
        // 苦鉄質の部分だけ沈む
        const mf = 1 - k0 * (1 - F_LOWER), sink = excess * mf, keep = excess - sink;
        const kSink = mf > 0 ? k0 * F_LOWER / mf : 0;
        // S11.4：残る珪長質の部分は、地表で隣り合う別のプレートの地殻へも広げる（spreadAcross）。入りきらない分だけここに積む
        const kKeep = keep > 0 ? Math.min(1, (k0 * excess - kSink * sink) / keep) : 0;
        const left = keep > 0 ? this.spreadAcross(p, L, keep, kKeep) : 0;
        this.thick[i] += left / a[L];
        this.cont[i] = Math.min(1, (k0 * (MAX_CRUST * a[L] + excess) - kSink * sink - kKeep * (keep - left)) / (this.thick[i] * a[L]));
        this.budget.delaminated += sink; this.budget.delaminatedContinental += sink * kSink;
        this.budget.subducted += sink; this.budget.subductedContinental += sink * kSink;
        this.budget.crust!.delamOrogenV += sink * kSink; this.budget.crust!.delamOrogenM += sink * kSink * ρc;
        this.recycle[this.cellOf(p, L)] += sink / a[L];
      }
    }
  }

  /**
   * プレート p の地殻を、いまの位置の地表の格子に描き直す（回転を単位にする）。体積・大陸性の成分・堆積物を保つ。
   * 地表のセルの持ち主になっている格子は、そのセルたちに体積を等分し、どのセルにも使われていない格子は、
   * その格子のある地表のセル（同じプレートのものなら）か、その隣の同じプレートのセルに足す
   */
  regrid(p: number) {
    const n = this.n, a = this.w.area, g = this.w.grid;
    const vol = new Float64Array(n), vc = new Float64Array(n), vs = new Float64Array(n), va = new Float64Array(n), rk = new Int16Array(n).fill(-1), rv = new Float64Array(n);
    const claimCount = new Int32Array(n);
    let any = false;
    for (let c = 0; c < n; c++) if (this.claimP[c] === p && this.claimL[c] >= 0 && this.owned[p * n + this.claimL[c]]) claimCount[this.claimL[c]]++;
    const put = (c: number, i: number, frac: number) => {
      const v = this.thick[i] * a[i % n] * frac;
      vol[c] += v; vc[c] += v * this.cont[i]; vs[c] += this.sed[i] * a[i % n] * frac; va[c] += v * this.age[i];
      if (v > rv[c]) { rv[c] = v; rk[c] = this.rock[i]; }
    };
    const firstNew = new Int32Array(n).fill(-1), bestDot = new Float64Array(n).fill(-2);
    // 同じ格子を2つ以上のセルが使っている（引き伸ばし）ときは、いちばん近いセルにだけ地殻を置く。ほかのセルは空にして、
    // 次の刻みで、離れる境界なら新しい海洋地殻を、そうでなければ隣の地殻で覆う
    for (let c = 0; c < n; c++) {
      if (this.claimP[c] !== p) continue;
      const L = this.claimL[c]; if (L < 0 || !this.owned[p * n + L]) continue;
      const d = this.dotTo(p, L, c);
      if (d > bestDot[L]) { bestDot[L] = d; firstNew[L] = c; }
    }
    for (let L = 0; L < n; L++) if (firstNew[L] >= 0) { put(firstNew[L], p * n + L, 1); any = true; }
    for (let c = 0; c < n; c++) if (this.claimP[c] === p && (this.claimL[c] < 0 || firstNew[this.claimL[c]] !== c)) { this.claimP[c] = -1; this.claimL[c] = -1; }
    if (!any) return;
    for (let L = 0; L < n; L++) {
      const i = p * n + L;
      if (!this.owned[i] || claimCount[L] > 0) continue;
      let c = this.cellOf(p, L);
      if (this.claimP[c] !== p) {
        let to = -1;
        for (let q = 0; q < 4; q++) { const j = g.neighbors[c * 4 + q]; if (this.claimP[j] === p && vol[j] > 0) { to = j; break; } }
        if (to < 0) continue; // 他のプレートの下：次の刻みで重なりとして処理する（格子は残す）
        c = to;
      }
      put(c, i, 1);
      firstNew[L] = c;
    }
    // 移す（鉱床の参照のため、古い格子 → 新しい格子を記録）
    for (let L = 0; L < n; L++) {
      const i = p * n + L;
      if (!this.owned[i]) continue;
      if (firstNew[L] >= 0) { this.moves.push(i, p * n + firstNew[L]); this.owned[i] = 0; }
    }
    // 残った格子（他のプレートの下）は新しい格子の座標へそのまま写す
    const keep: number[] = [];
    for (let L = 0; L < n; L++) { const i = p * n + L; if (this.owned[i]) { keep.push(this.cellOf(p, L), this.thick[i], this.cont[i], this.age[i], this.rock[i], this.sed[i], L); this.owned[i] = 0; } }
    for (let c = 0; c < n; c++) {
      if (vol[c] <= 0) continue;
      const i = p * n + c;
      this.owned[i] = 1; this.thick[i] = vol[c] / a[c]; this.cont[i] = vc[c] / vol[c]; this.age[i] = va[c] / vol[c]; this.rock[i] = Math.max(0, rk[c]); this.sed[i] = Math.min(vs[c] / a[c], this.thick[i]);
      this.claimL[c] = c;
    }
    for (let k = 0; k < keep.length; k += 7) {
      const c = keep[k], i = p * n + c, L = keep[k + 6];
      const v = keep[k + 1] * a[L];
      if (this.owned[i]) { const add = v / a[c]; this.cont[i] = (this.cont[i] * this.thick[i] + keep[k + 2] * add) / (this.thick[i] + add); this.thick[i] += add; this.sed[i] += keep[k + 5] * a[L] / a[c]; }
      else { this.owned[i] = 1; this.thick[i] = v / a[c]; this.cont[i] = keep[k + 2]; this.age[i] = keep[k + 3]; this.rock[i] = keep[k + 4]; this.sed[i] = keep[k + 5] * a[L] / a[c]; }
      this.moves.push(p * n + L, i);
    }
    // 回転を単位に（新しい格子の番号 = 地表のセルの番号）
    this.quat[p * 4] = 1; this.quat[p * 4 + 1] = 0; this.quat[p * 4 + 2] = 0; this.quat[p * 4 + 3] = 0;
    for (let c = 0; c < n; c++) if (this.claimP[c] === p) this.claimL[c] = c;
  }

  /**
   * プレートの速さを、大陸の割合で決まる値に戻す（初期配置と同じ規則：海洋 V_OCEANIC、大陸の多いプレート V_CONTINENTAL）。
   * 回転の向き（オイラー極）はそのまま。分裂のたびに離れる速さを足すと速さが増え続けたため（Phase 2-8）
   */
  private normalizeSpeeds() {
    const w = this.w, area = new Float64Array(this.count), cont = new Float64Array(this.count);
    for (let c = 0; c < this.n; c++) { const p = this.claimP[c]; if (p < 0) continue; area[p] += w.area[c]; cont[p] += w.area[c] * w.continentality[c]; }
    for (let p = 0; p < this.count; p++) if (area[p] > 0) { const f = cont[p] / area[p]; this.speed[p] = V_OCEANIC + (V_CONTINENTAL - V_OCEANIC) * Math.min(1, f * 2); }
  }

  /** 地表に持ち主のセルが無くなったプレートに残った地殻を、その場所の持ち主のプレートへ移す（空いた番号を使えるように） */
  private absorbDead(p: number) {
    const n = this.n, a = this.w.area, g = this.w.grid;
    for (let L = 0; L < n; L++) {
      const i = p * n + L;
      if (!this.owned[i]) continue;
      const c = this.cellOf(p, L);
      let to = this.claimP[c];
      if (to < 0 || to === p) for (let q = 0; q < 4 && (to < 0 || to === p); q++) to = this.claimP[g.neighbors[c * 4 + q]];
      if (to < 0 || to === p) continue;
      const Lt = this.local(to, g.center, c), ti = to * n + Lt, v = this.thick[i] * a[L];
      if (this.owned[ti]) { const add = v / a[Lt]; this.cont[ti] = (this.cont[ti] * this.thick[ti] + this.cont[i] * add) / (this.thick[ti] + add); this.thick[ti] += add; this.sed[ti] += this.sed[i] * a[L] / a[Lt]; }
      else { this.owned[ti] = 1; this.thick[ti] = v / a[Lt]; this.cont[ti] = this.cont[i]; this.age[ti] = this.age[i]; this.rock[ti] = this.rock[i]; this.sed[ti] = this.sed[i] * a[L] / a[Lt]; }
      this.owned[i] = 0; this.sed[i] = 0;
      this.moves.push(i, ti);
    }
  }

  /** プレート p の格子に地殻が1つも無いか（空きの番号として使えるか） */
  private empty(p: number) { const n = this.n; for (let L = 0; L < n; L++) if (this.owned[p * n + L]) return false; return true; }

  /** プレートの数を増やす（配列を広げる） */
  private grow() {
    const n = this.n, P = this.count, Q = P + 1;
    const g8 = (a: Uint8Array) => { const b = new Uint8Array(Q * n); b.set(a); return b; };
    const g32 = (a: Float32Array) => { const b = new Float32Array(Q * n); b.set(a); return b; };
    this.owned = g8(this.owned); this.rock = g8(this.rock); this.thick = g32(this.thick); this.cont = g32(this.cont); this.age = g32(this.age); this.sed = g32(this.sed);
    const q = new Float64Array(Q * 4); q.set(this.quat); this.quat = q;
    const ax = new Float64Array(Q * 3); ax.set(this.axis); this.axis = ax;
    const sp = new Float64Array(Q); sp.set(this.speed); this.speed = sp;
    this.count = Q;
    return P;
  }

  /** 各プレートの地表での面積（直前の持ち主の判定から） */
  plateAreas() {
    const out = new Float64Array(this.count), w = this.w;
    for (let c = 0; c < this.n; c++) { const p = this.claimP[c]; if (p >= 0 && p < this.count) out[p] += w.area[c]; }
    return out;
  }

  /** プレートの角速度ベクトル [rad/年]（地表の座標系） */
  private omega(p: number, factor: number): [number, number, number] {
    const k = this.speed[p] / this.w.params.planetRadius * factor;
    return [this.axis[p * 3] * k, this.axis[p * 3 + 1] * k, this.axis[p * 3 + 2] * k];
  }
  private setOmega(p: number, om: number[], factor: number) {
    const l = Math.hypot(om[0], om[1], om[2]);
    if (l <= 0) return;
    this.axis[p * 3] = om[0] / l; this.axis[p * 3 + 1] = om[1] / l; this.axis[p * 3 + 2] = om[2] / l;
    this.speed[p] = l * this.w.params.planetRadius / factor;
  }

  /** プレートの再編（Phase 2-8）：大きなプレートの分裂と、小さなプレートの合体 */
  private reorganize(dt: number, factor: number) {
    const w = this.w, n = this.n, g = w.grid, total = 4 * Math.PI;
    const areas = this.plateAreas();
    let sum = 0; for (const a of areas) sum += a;
    if (sum <= 0) return;
    // 合体：小さすぎるプレート（0 より大きい）を、境界を最も長く接する隣へ
    for (let p = 0; p < this.count; p++) {
      if (areas[p] <= 0 || areas[p] / sum >= MERGE_AREA) continue;
      const contact = new Float64Array(this.count);
      for (let c = 0; c < n; c++) {
        if (this.claimP[c] !== p) continue;
        for (let q = 0; q < 4; q++) { const pj = this.claimP[g.neighbors[c * 4 + q]]; if (pj >= 0 && pj !== p) contact[pj] += 1; }
      }
      let to = -1, best = 0;
      for (let k = 0; k < this.count; k++) if (contact[k] > best) { best = contact[k]; to = k; }
      if (to < 0) continue;
      this.mergeInto(p, to);
      areas[to] += areas[p]; areas[p] = 0;
      this.reorg.merges++;
    }
    // 地表から消えたプレートに残った地殻を、その場所のプレートへ
    for (let p = 0; p < this.count; p++) if (areas[p] <= 0 && !this.empty(p)) this.absorbDead(p);
    // 分裂：面積が SPLIT_AREA を超えたプレートが、時間 TAU_SPLIT / 内部熱の係数 で割れる
    const prob = 1 - Math.exp(-dt * factor / TAU_SPLIT);
    for (let p = 0; p < this.count; p++) {
      if (areas[p] / sum < SPLIT_AREA) continue;
      const u = this.rng.next();
      if (u >= prob) continue;
      let slot = -1;
      for (let k = 0; k < this.count; k++) if (areas[k] <= 0 && k !== p && this.empty(k)) { slot = k; break; }
      if (slot < 0) { if (this.count >= MAX_PLATES) continue; slot = this.grow(); }
      this.split(p, slot, factor);
      areas[slot] = 1; // この刻みでは同じ空きを使わない
      this.reorg.splits++;
      void total;
    }
  }

  /** プレート p をプレート to へ合体する（p の地殻を to の座標系へ移す。重なりは厚さを足す） */
  private mergeInto(p: number, to: number) {
    const n = this.n, a = this.w.area;
    for (let L = 0; L < n; L++) {
      const i = p * n + L;
      if (!this.owned[i]) continue;
      const c = this.cellOf(p, L), Lt = this.local(to, this.w.grid.center, c), ti = to * n + Lt;
      const v = this.thick[i] * a[L];
      if (this.owned[ti]) {
        const add = v / a[Lt];
        this.cont[ti] = (this.cont[ti] * this.thick[ti] + this.cont[i] * add) / (this.thick[ti] + add);
        this.thick[ti] += add;
        this.sed[ti] += this.sed[i] * a[L] / a[Lt];
      } else {
        this.owned[ti] = 1; this.thick[ti] = v / a[Lt]; this.cont[ti] = this.cont[i]; this.age[ti] = this.age[i]; this.rock[ti] = this.rock[i]; this.sed[ti] = this.sed[i] * a[L] / a[Lt];
      }
      this.owned[i] = 0; this.sed[i] = 0;
      this.moves.push(i, ti);
    }
    // 持ち主を合体先に付け替える。次の刻みの持ち主の候補は前の持ち主（plateId）とその隣なので、plateId も付け替える
    // （Phase 2-9 で修正：以前は -1 にしただけで、合体した所の候補が消えたプレートだけになり、そこに新しい海洋地殻ができて、
    //  移した地殻が下に隠れて沈み込んだことになっていた）
    for (let c = 0; c < n; c++) if (this.claimP[c] === p) {
      const Lt = this.local(to, this.w.grid.center, c);
      if (this.owned[to * n + Lt]) { this.claimP[c] = to; this.claimL[c] = Lt; } else { this.claimP[c] = -1; this.claimL[c] = -1; }
      this.w.plateId[c] = to;
    }
    this.events.push({ time: this.w.simTime, kind: 'plateMerge', cause: `小さくなったプレートが隣のプレートと合体（プレート ${p} → ${to}）` });
  }

  /** プレート p を大円で2つに割り、片側を新しいプレート q にする（大陸の分裂） */
  private split(p: number, q: number, factor: number) {
    const w = this.w, n = this.n, gc = w.grid.center, a = w.area;
    // プレートの中心と、大陸の中心（地表の座標）
    const cen = [0, 0, 0], ccen = [0, 0, 0];
    let contA = 0, plA = 0;
    for (let c = 0; c < n; c++) {
      if (this.claimP[c] !== p) continue;
      const k = w.continentality[c] > 0.5 ? 1 : 0;
      for (let d = 0; d < 3; d++) { cen[d] += gc[c * 3 + d] * a[c]; ccen[d] += gc[c * 3 + d] * a[c] * k; }
      plA += a[c]; contA += a[c] * k;
    }
    const pick = contA > 0.3 * plA ? ccen : cen;
    const gl = Math.hypot(pick[0], pick[1], pick[2]) || 1;
    const G = [pick[0] / gl, pick[1] / gl, pick[2] / gl];
    // 割れ目の大円の法線：G に垂直な乱数の向き
    const r = [this.rng.next() - 0.5, this.rng.next() - 0.5, this.rng.next() - 0.5];
    const dot = r[0] * G[0] + r[1] * G[1] + r[2] * G[2];
    let N = [r[0] - dot * G[0], r[1] - dot * G[1], r[2] - dot * G[2]];
    const nl = Math.hypot(N[0], N[1], N[2]) || 1; N = N.map(v => v / nl);
    // 新しいプレート：p と同じ回転で、法線の側の地殻を移す
    this.quat.copyWithin(q * 4, p * 4, p * 4 + 4);
    let moved = 0;
    for (let L = 0; L < n; L++) {
      const i = p * n + L;
      if (!this.owned[i]) continue;
      const c = this.cellOf(p, L);
      if (gc[c * 3] * N[0] + gc[c * 3 + 1] * N[1] + gc[c * 3 + 2] * N[2] <= 0) continue;
      const j = q * n + L;
      this.owned[j] = 1; this.thick[j] = this.thick[i]; this.cont[j] = this.cont[i]; this.age[j] = this.age[i]; this.rock[j] = this.rock[i]; this.sed[j] = this.sed[i];
      this.owned[i] = 0; this.sed[i] = 0;
      this.moves.push(i, j);
      moved++;
    }
    // 持ち主を新しいプレートに付け替える（plateId も。Phase 2-9 で修正：以前は claimP だけを変え、次の刻みの持ち主の候補
    //（前の持ち主 plateId とその隣）に新しいプレートが入らず、新しいプレートは地表に出ないまま、その地殻は隠れて沈み込んだことになっていた）
    for (let c = 0; c < n; c++) if (this.claimP[c] === p && this.claimL[c] >= 0 && this.owned[q * n + this.claimL[c]]) { this.claimP[c] = q; w.plateId[c] = q; }
    // 離れる向きの回転：軸は割れ目の大円の上で G に垂直（A = N × G）。G の点で新しいプレートが +N の向きへ動く
    const A = [N[1] * G[2] - N[2] * G[1], N[2] * G[0] - N[0] * G[2], N[0] * G[1] - N[1] * G[0]];
    const k = V_RIFT / w.params.planetRadius * factor / 2;
    const op = this.omega(p, factor);
    // A のまわりの回転で G は A × G = -N の向きへ動くので、新しいプレートには -A、もとのプレートには +A を足す
    this.setOmega(q, [op[0] - A[0] * k, op[1] - A[1] * k, op[2] - A[2] * k], factor);
    this.setOmega(p, [op[0] + A[0] * k, op[1] + A[1] * k, op[2] + A[2] * k], factor);
    const lat = Math.asin(Math.max(-1, Math.min(1, G[1]))) * 180 / Math.PI, lon = Math.atan2(G[0], G[2]) * 180 / Math.PI;
    this.events.push({ time: w.simTime, kind: 'rift', cause: contA > 0.3 * plA ? `大陸が割れはじめた（プレート ${p} が2つに分かれ、新しい海嶺ができる）` : `大きなプレートが2つに分かれた（プレート ${p}）`, location: { lat, lon }, detail: { plate: p, newPlate: q, moved } });
  }

  /**
   * 下部地殻の剥離（Phase 2-8）：H_DELAM を超えた分が時間 TAU_DELAM でマントルへ沈む（体積は収支に記録）。返り値はマントルへ戻った体積 [m³]
   */
  /**
   * 下部地殻の剥離（Phase 2-11 で作り直し）：深さ H_DELAM より下にある苦鉄質の地殻だけが、エクロジャイトになってマントルより重くなり、
   * 時間 TAU_DELAM で沈む（Kay & Kay 1993・Krystopowicz & Currie 2013）。地殻は上から、珪長質（大陸性の成分の 2/3）、苦鉄質（大陸性の成分の 1/3
   * ＋海洋性の成分）の順に重なるとみなす。珪長質の地殻はエクロジャイトにならず、深くても浮くので沈まない。
   * 以前は H_DELAM を超えた厚さ全体が沈んだ（珪長質の上部地殻まで）。
   */
  private delaminate(dt: number) {
    const n = this.n, a = this.w.area, f = 1 - Math.exp(-dt / TAU_DELAM), ρc = this.w.params.continentalCrustDensity, L0 = this.budget.crust!;
    let tot = 0;
    for (let i = 0; i < this.count * n; i++) {
      if (!this.owned[i] || this.thick[i] <= H_DELAM) continue;
      const th = this.thick[i], k = this.cont[i];
      const mafic = th * (1 - k * (1 - F_LOWER));
      const deep = Math.min(mafic, th - H_DELAM);
      if (deep <= 0) continue;
      const L = i % n, dh = deep * f, v = dh * a[L];
      const kc = mafic > 0 ? k * F_LOWER * th / mafic : 0; // 苦鉄質の層のうち大陸性の成分の割合
      this.cont[i] = th - dh > 0 ? Math.min(1, Math.max(0, (k * th - kc * dh) / (th - dh))) : 0;
      this.thick[i] = th - dh;
      this.sed[i] = Math.min(this.sed[i], this.thick[i]);
      tot += v;
      this.budget.delaminated += v; this.budget.delaminatedContinental += v * kc;
      this.budget.subductedContinental += v * kc;
      if (this.rock[i] === ROCK.METAMORPHIC) { L0.delamOrogenV += v * kc; L0.delamOrogenM += v * kc * ρc; } else { L0.delamOtherV += v * kc; L0.delamOtherM += v * kc * ρc; }
      const c = this.cellOf(Math.floor(i / n), L);
      this.recycle[c] += dh;
    }
    return tot;
  }

  /** 続成作用（Phase 2-11）：深さ H_LITH より下の堆積物を、質量を保って岩石に（体積は RHO_SED/ρc に縮む） */
  private lithify(dt: number) {
    const n = this.n, a = this.w.area, f = 1 - Math.exp(-dt / TAU_LITH), shrink = 1 - RHO_SED / this.w.params.continentalCrustDensity;
    for (let i = 0; i < this.count * n; i++) {
      if (!this.owned[i] || this.sed[i] <= H_LITH) continue;
      const ds = (this.sed[i] - H_LITH) * f, dv = ds * shrink;
      this.sed[i] -= ds;
      const th = this.thick[i];
      // 縮む体積は大陸性の成分（堆積物は大陸性の成分 0.9 として数える）から
      this.cont[i] = th - dv > 0 ? Math.min(1, Math.max(0, (this.cont[i] * th - 0.9 * dv) / (th - dv))) : 0;
      this.thick[i] = th - dv;
      this.budget.crust!.lithifiedV += 0.9 * dv * a[i % n]; this.budget.crust!.sedLithifiedV += ds * a[i % n];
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
      this.owned[i] = 1; this.thick[i] = 10000; this.cont[i] = 0; this.age[i] = 0; this.rock[i] = ROCK.BASALT; this.sed[i] = 0;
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
      const i = p * n + L, th = this.thick[i], sd = Math.min(this.sed[i], th);
      // 堆積物と結晶質の地殻を分ける（Phase 2-10）：プレートの大陸らしさ cont は堆積物を 0.9 で混ぜた値なので、堆積物の分を除いた
      // 結晶質の地殻（基盤）の大陸らしさを地表の continentality にし、密度は堆積物の層（ρ_sed）と基盤の厚さで重みをつける。
      // 以前は数 km の堆積物ののった海洋地殻が「大陸」に数えられ、密度も大陸の値に近づいていた
      const kc = th - sd > 1 ? Math.max(0, Math.min(1, (this.cont[i] * th - 0.9 * sd) / (th - sd))) : this.cont[i];
      const k = kc;
      w.plateId[c] = p;
      w.crustThickness[c] = th;
      w.continentality[c] = kc;
      w.crustAge[c] = this.age[i];
      w.rockType[c] = this.rock[i];
      w.sediment[c] = sd;
      w.crustDensity[c] = th > 0 ? ((ρo + (ρc - ρo) * kc) * (th - sd) + RHO_SED * sd) / th : ρo;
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
      this.last.maxMw = Math.max(this.last.maxMw, Mw);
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
  const budget: TectonicBudget = { created: 0, subducted: 0, subductedContinental: 0, arc: 0, hotspot: 0, continental0: cv, steps: 0, time: 0, eroded: 0, erodedContinental: 0, delaminated: 0, delaminatedContinental: 0, collisionLoss: 0, collisionLossContinental: 0 };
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
    // 境界の種類（表示・地震・浮く地殻の重なりの扱い）は格子の辺の向きのまま（S11.3 ではまわりの配置の向き boundaryNormal を海嶺の判定だけに使う。
    // こちらにも使うと横ずれの境界の浮く地殻の重なりが上のプレートへ積み重なる回数が増え、75 km を超える地殻が増えたため：既知の問題）
    const dj = g.center.subarray(j * 3, j * 3 + 3);
    const nx = dj[0] - d[0], ny = dj[1] - d[1], nz = dj[2] - d[2], nl = Math.hypot(nx, ny, nz);
    const closing = ((a[0] - b[0]) * nx + (a[1] - b[1]) * ny + (a[2] - b[2]) * nz) / nl;
    const rel = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    if (Math.abs(closing) < rel * 0.4) return 3;
    return closing > 0 ? 2 : 1;
  }
  return 0;
}

/**
 * S11.3：セル c の近くの、プレート pa から pb へ向かう境界の法線（地表に沿った単位ベクトル）。c と、その 2 つ先の隣までのセルのうち、
 * pa のセルの中心の平均から pb のセルの中心の平均へ向かう向き（境界の向きを格子の辺ではなく、面の配置から決める。指示関数の勾配の近似）。
 */
export function boundaryNormal(pl: Plates, c: number, pa: number, pb: number): [number, number, number] | null {
  const w = pl.w, g = w.grid, nb = g.neighbors, pid = w.plateId, C = g.center;
  let ax = 0, ay = 0, az = 0, na = 0, bx = 0, by = 0, bz = 0, nbn = 0;
  const seen = BN_SEEN.length >= w.grid.cellCount ? BN_SEEN : (BN_SEEN = new Int32Array(w.grid.cellCount).fill(-1));
  const stamp = ++BN_STAMP;
  const visit = (j: number) => {
    if (seen[j] === stamp) return; seen[j] = stamp;
    const p = pid[j];
    if (p === pa) { ax += C[j * 3]; ay += C[j * 3 + 1]; az += C[j * 3 + 2]; na++; }
    else if (p === pb) { bx += C[j * 3]; by += C[j * 3 + 1]; bz += C[j * 3 + 2]; nbn++; }
  };
  // S11.4：まわりを見る範囲を、格子の数ではなく長さ（BN_RADIUS ≈ 2300 km：N=8 の 2 つ先）で決める。N=16 では 4 つ先まで。
  // 以前は 2 つ先まで（N=16 では約 1150 km）で、細かい格子ほど境界の小さな凹凸を拾い、見かけの離れる量が残った（scripts/plate-audit.mts）
  const rings = bnRings(w);
  visit(c);
  let ring = [c];
  for (let r = 0; r < rings; r++) {
    const nxt: number[] = [];
    for (const m of ring) for (let q = 0; q < 4; q++) { const j = nb[m * 4 + q]; if (seen[j] !== stamp) { visit(j); nxt.push(j); } }
    ring = nxt;
  }
  if (!na || !nbn) return null;
  let nx = bx / nbn - ax / na, ny = by / nbn - ay / na, nz = bz / nbn - az / na;
  const ux = C[c * 3], uy = C[c * 3 + 1], uz = C[c * 3 + 2], dot = nx * ux + ny * uy + nz * uz; // 地表に沿う成分だけ
  nx -= dot * ux; ny -= dot * uy; nz -= dot * uz;
  const l = Math.hypot(nx, ny, nz);
  return l > 0 ? [nx / l, ny / l, nz / l] : null;
}
let BN_SEEN = new Int32Array(0), BN_STAMP = 0;
/** S11.4：境界の向きを決めるときにまわりを見る長さ [m] */
export const BN_RADIUS = 2.3e6;
function bnRings(w: WorldState) {
  const width = Math.sqrt(4 * Math.PI * w.params.planetRadius ** 2 / w.grid.cellCount);
  return Math.max(2, Math.round(BN_RADIUS / width));
}
