import { Rng } from '../sim/rng';
import { SPECIES, SP, S_COUNT, type Element } from './species';
import { SparseRows, type SparsePool } from './sparse-rows';
import { G, GI, GENES, PATH_OF_MODE, MAX_COPY, phenotype, genomeFromTraits, genomeCost, sameCopies, essentialFactor, hasEssentials, dose, maxQualityDiff, Q_MERGE } from './genome';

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
export const LMAX = 32, NT = 15, RMAX = 4096;
/** 系統の容量の上限（Phase 2-12A S12.3：容量の感度の診断用。既定の容量は LMAX） */
export const CAP_MAX = 512;
/**
 * 参照計算（Phase 2-12A S12.4、チャッピーの容量診断レビュー項目1 (A)）の容量・記録の絶対の上限。
 * 参照計算は系統をまとめず・除かず、満杯になると容量を倍にする。これを超えるときは CapacityExhausted を投げて明示的に止める（黙って変異を拒否しない）
 */
export const CAP_HARD = 4096, REG_HARD = 1 << 18;
/** 参照計算で容量・記録の上限に達した（呼ぶ側は直前の整合したチェックポイントへ戻す。src/runner/long-run.ts の ReferenceStop） */
/**
 * budget（S12.10、チャッピーの S12.9 レビュー項目2）：資源の上限のどの予算に抵触したか（診断用）。
 * 'steady'：疎な格納の定常の項目の領域（maxEntries）、'peak'：疎な格納の旧新同時の一時の項目の領域（maxPeakEntries）、
 * 'dense'：密な格納の容量に比例する配列の見積もり（memLimit、バイト）。need：その予算で必要になった量（分かるとき）
 */
export type CapacityBudget = 'steady' | 'peak' | 'dense';
export class CapacityExhausted extends Error {
  constructor(readonly what: 'lineage' | 'registry' | 'memory', readonly limit: number, readonly budget?: CapacityBudget, readonly need?: number) {
    const name = what === 'lineage' ? '系統の容量' : what === 'registry' ? '系統の記録の枠'
      : budget === 'peak' ? 'セル×系統の疎な格納の一時（旧新同時）の項目の領域（maxPeakEntries）'
      : budget === 'steady' ? 'セル×系統の疎な格納の定常の項目の領域（maxEntries）'
      : budget === 'dense' ? 'セル×系統の密な格納の配列の見積もり（memLimit、バイト）' : 'セル×系統の格納の資源';
    super(`参照計算の${name}の上限 ${limit} に達しました${need !== undefined ? `（必要 ${need}）` : ''}（まとめ・除去をしない計算なので、ここで止めます）`);
    this.name = 'CapacityExhausted';
  }
}
/** 参照計算の設定（Phase 2-12A S12.4） */
/**
 * 計算の設定（Phase 2-12A S12.4・S12.8）。sparse：セル×系統の量・表示用の速さ・適応を疎な格納（src/life/sparse-rows.ts）で持つ
 * （S12.8、(B)。密な格納と演算の順番・乱数の消費・ID・保存のバイトが同じ：tests/phase212a-sparse.test.ts）。
 * maxEntries：疎な格納の項目の領域の定常の上限（9 つの格納＝3 層 ×（量・増える速さ・適応）の共有の予算。超える前に CapacityExhausted('memory')）。
 * maxPeakEntries：同じ予算の一時（行を広げる間の旧新同時）の上限（省略 = maxEntries。S12.9）。
 * memLimit：密な格納の容量に比例する配列（3 層の量・速さ・適応 ＋ 系統ごとの配列・作業の配列）の見積もりの上限（バイト）。初期化・保存の読み込み（decode が写す保存の配列を含む）・
 * 容量の拡張（旧新同時に生きている分を足す）の確保の前に判定する（S12.9）。
 * どれも「容量・セル×系統に比例する格納」の予算で、メモリ不足（OOM）を防ぐ保証ではない（実測の RSS とは別の量。疎の作業の行・1 セル分の作業配列、
 * 保存の読み込みの復元のコピー（疎）、記録、チェックポイント、V8 のヒープ・GC の遅れは含まない。S12.10）。
 * maxPeakEntries の既定を maxEntries と同じにするのは保守的な工学上の設定で、科学的な閾値ではない。
 * 上限は 1 以上の安全な整数（それ以外は Error。S12.9）。maxEntries・maxPeakEntries は sparse: true のときだけ意味があるので、sparse でないときに指定すると Error
 * （黙って無視しない。S12.10）。memLimit は密な格納の予算なので、sparse: true では使わない（疎な格納の資源は項目の予算で判定する）
 */
export interface BioOptions { reference?: boolean; capLimit?: number; regLimit?: number; sparse?: boolean; maxEntries?: number; maxPeakEntries?: number; memLimit?: number }
/** 系統ごとの配列（slot 4・形質 4·NT・部品 G＋4·G・mode 1・lastCause 1）と系統ごとの作業の配列（Float64 11 本＋pSh 8·NP・pLim 1・sCause 1）のバイト（S12.9） */
const LIN_BYTES = 6 + 4 * NT + 5 * G + (11 * 8 + 8 * 6 + 2);
/** 容量 cap のときの、容量に比例する配列のバイトの見積もり（密：3 層 ×（量 8 ＋ 速さ 4 ＋ 適応 4）× セル。疎：作業の行 16） */
export function capBytes(n: number, cap: number, sparse: boolean) { return cap * (LIN_BYTES + (sparse ? 16 : 48 * n)); }
/** 資源の上限の指定の検証（S12.9：NaN・負・0・非整数・安全な整数を超える値を拒否する） */
function limitOpt(name: string, v: number | undefined) {
  if (v === undefined) return undefined;
  if (!(typeof v === 'number' && Number.isSafeInteger(v) && v >= 1)) throw new Error(`資源の上限 ${name} の指定が不正です（${v}。1 以上の安全な整数）`);
  return v;
}
/** 系統の記録の列（版3は形質12・24列。読み込みで変換する） */
/** Phase 2-12A：記録の後ろに遺伝の部品（コピー数 G 列・質 G 列）と水平伝播の相手の番号を足した（版4。古い記録は形質から部品を作る） */
export const RK_BASE = 12 + NT;
export const RC = { ID: 0, PARENT: 1, BORN: 2, CELL: 3, MODE: 4, TR: 5, PEAK: 5 + NT, AB: 6 + NT, CELLS: 7 + NT, EXT: 8 + NT, CAUSE: 9 + NT, HYP: 10 + NT, MERGED: 11 + NT, GCP: RK_BASE, GQ: RK_BASE + G, DONOR: RK_BASE + 2 * G, KIND: RK_BASE + 2 * G + 1 } as const;
export const RK = RK_BASE + 2 * G + 2;
/** 変異の種類（記録の KIND 列。0 = 創始。MERGED 列は絶滅のときにまとめ先の番号で上書きされるので、種類は別の列に残す）：−1 点変異、−2 欠損、−3 代謝の型の変化、−4 重複、−5 水平伝播、−6 新しい機能（重複した遺伝子の新機能化） */
export const MUT_KIND: Record<number, string> = { [-1]: '点変異', [-2]: '欠損', [-3]: '代謝の型の変化', [-4]: '重複', [-5]: '水平伝播', [-6]: '新しい機能の獲得',
  [-12]: '欠損＋代謝の型の変化', [-14]: '重複＋代謝の型の変化', [-15]: '水平伝播＋代謝の型の変化', [-16]: '新しい機能の獲得＋代謝の型の変化' };
/** 変異の種類の、代謝の型の変化を除いた元の種類（−12〜−16 → −2〜−6。Phase 2-12A の修正：水平伝播などと代謝の型の変化が同時に起きても両方を残す） */
export function mutBase(kind: number) { return kind <= -12 ? kind + 10 : kind; }
/** 変異で代謝の型が変わったか */
export function mutMeta(kind: number) { return kind === -3 || kind <= -12; }
export const TRAITS = ['rate', 'fidelity', 'heat', 'cold', 'acid', 'alkali', 'salt', 'uv', 'efficiency', 'uptake', 'durability', 'membrane', 'nfix', 'oxygenic', 'o2tol'] as const;
export const TRAIT_JA = ['複製速度', '複製精度', '耐熱性', '耐寒性', '耐酸性', '耐アルカリ性', '耐塩性', '紫外線耐性', 'エネルギー利用効率', '栄養物質の利用能力', '分解されにくさ', '細胞膜', '窒素固定', '水を分解する力（酸素発生）', '酸素への耐性'];
export const T = { rate: 0, fid: 1, heat: 2, cold: 3, acid: 4, alk: 5, salt: 6, uv: 7, eff: 8, upt: 9, dur: 10, mem: 11, nfix: 12, ox: 13, o2tol: 14 } as const;
export const METABOLISMS = [
  { key: 'ferment', ja: '発酵型の従属栄養（有機物を使う）', short: '発酵', status: '近似モデル：発酵の経路は実在するが、前生物的な有機物で生きる原始的な形は仮説', eats: '有機物', makes: 'CO₂・酢酸・H₂' },
  { key: 'acetogen', ja: '水素で生きる独立栄養（アセトゲン型）', short: '酢酸生成', status: '実在する経路（ウッド・リュングダール経路）を簡略化。最古の代謝とする説（Martin & Russell 2007）は仮説', eats: 'H₂・CO₂', makes: '酢酸' },
  { key: 'methanogen', ja: 'メタン生成（水素・酢酸から）', short: 'メタン生成', status: '実在する経路（水素資化型・酢酸分解型のメタン生成）を簡略化。古い時代の代謝と考えられている（Ueno et al. 2006 の 35億年前の痕跡は議論あり）', eats: 'H₂・CO₂・酢酸', makes: 'CH₄（メタン）' },
  { key: 'phototroph', ja: '酸素を出さない光合成（硫化水素・二価鉄・水素を使う）', short: '光合成（酸素なし）', status: '実在する経路（緑色硫黄細菌・紅色細菌・鉄酸化の光合成細菌など）を簡略化。酸素を出す光合成より前に現れたと考えられている', eats: '光・CO₂・H₂S・Fe²⁺・H₂', makes: '硫酸・酸化鉄' },
  { key: 'sulfate', ja: '硫酸還元（有機物・酢酸を硫酸で分解）', short: '硫酸還元', status: '実在する経路を簡略化。約35億年前の硫黄同位体の痕跡（Shen et al. 2001）は議論あり', eats: '酢酸・有機物・硫酸', makes: 'CO₂・H₂S' },
  { key: 'oxyphoto', ja: '酸素を出す光合成（水を分解する）', short: '光合成（酸素あり）', status: '実在する経路（シアノバクテリア）。酸素を出さない光合成から「水を分解する力」を段階的に獲得するしくみは仮説のモデル', eats: '光・CO₂・水', makes: 'O₂（酸素）' },
  { key: 'ironred', ja: '鉄還元（酸化鉄で有機物を分解）', short: '鉄還元', status: '実在する経路（Geobacter など）を簡略化。古い代謝と考えられている（Vargas et al. 1998）', eats: '酢酸・有機物・酸化鉄', makes: 'CO₂・二価鉄' },
  { key: 'aerobe', ja: '好気呼吸（酸素で有機物を分解）', short: '好気呼吸', status: '実在する経路を簡略化。酸素が増えてから広がったと考えられている', eats: '有機物・酢酸・O₂', makes: 'CO₂・水' },
  { key: 'nitrifier', ja: '硝化（アンモニアを酸素で硝酸にする独立栄養）', short: '硝化', status: '実在する経路（アンモニア酸化菌・亜硝酸酸化菌・コマモックス）を1段にまとめて簡略化。酸素が要る', eats: 'NH₃・O₂・CO₂', makes: '硝酸' },
  { key: 'denitrifier', ja: '脱窒（硝酸で有機物を分解し N₂ を出す）', short: '脱窒', status: '実在する経路（硝酸 → 亜硝酸 → NO → N₂O → N₂）を1段にまとめて簡略化。酸素があると止まる', eats: '有機物・酢酸・硝酸', makes: 'CO₂・N₂' }
];
export const MODE_COUNT = 10;
/** 水素を使う代謝（アセトゲン・メタン生成・光合成の電子供与体）。大気の H₂ の配分に使う */
const USES_H2 = [false, true, true, true, false, true, false, false, false, false];
/** 基質のたまり（セルごと）：有機物（mol C）・H₂（mol）・酢酸（mol C）・H₂S（mol S）・二価鉄（mol Fe）・アンモニア（mol N） */
const PO = 0, PH = 1, PA = 2, PS = 3, PF = 4, PN = 5, NP = 6;
/** 代謝ごとに使うたまりと、その代謝の基質の単位への換算（1 mol あたり） */
const POOL_EQ: number[][] = [
  [1, 0, 0, 0, 0, 0],         // 発酵：有機物 mol C
  [0, 1, 0, 0, 0, 0],         // アセトゲン：H₂ mol
  [0, 1, 0.5, 0, 0, 0],       // メタン生成：H₂ 相当 mol（酢酸 1 mol C = ACE_EQ）
  [0, 1, 0, 4, 0.5, 0],       // 光合成：H₂ 相当 mol（H₂S 1 mol = 電子 8 = H₂ 4、Fe²⁺ 1 mol = 電子 1 = H₂ 0.5）
  [1, 0, 1, 0, 0, 0],         // 硫酸還元：mol C（有機物・酢酸）。硫酸で上限
  [0, 1, 0, 4, 0.5, 0],       // 酸素を出す光合成：水で足りない分の電子供与体（光合成と同じ）
  [1, 0, 1, 0, 0, 0],         // 鉄還元：mol C。酸化鉄で上限（1 mol C に Fe(III) 4 mol）
  [1, 0, 1, 0, 0, 0],         // 好気呼吸：mol C。O₂ で上限（1 mol C に O₂ 1 mol）
  [0, 0, 0, 0, 0, 1],         // 硝化：mol N（NH₃）。O₂ で上限（1 mol N に O₂ 2 mol）
  [1, 0, 1, 0, 0, 0]          // 脱窒：mol C。硝酸で上限（1 mol C に硝酸 0.8 mol）
];
/** 先に計算する代謝（ほかの代謝の基質を作る：発酵 → H₂・酢酸、光合成 → 硫酸・酸化鉄・O₂）。残りはその後に計算する（同じ場所で受け渡す共生） */
const PHASE1 = [true, false, false, true, false, true, false, false, true, false];
/** 偶然の「代謝の型の変化」で移れる型（酸素を出す光合成は、水を分解する形質を段階的に獲得したときだけ） */
const META_TARGETS = [0, 1, 2, 3, 4, 6, 7, 8, 9];
const TH_ONE = { aceto: 1, methH: 1, methA: 1 };
/** CO₂ を固定する代謝（酢酸生成・メタン生成・光合成2つ） */
const AUTO_CO2 = [false, true, true, true, false, true, false, false, true, false];
export const CAUSES = ['', '環境が合わなくなった（温度・pH・塩分）', '資源（エネルギー・栄養）の不足', '少数で偶然消えた（遺伝的浮動）', '近い形質の系統にまとめた（計算の集約）', '生息地が無くなった（乾燥・マグマ）', '紫外線', '競争に負けた', '光が足りない', '酸素の毒性', '記録の枠の上限で除いた（計算の都合。自然の絶滅ではない）'];
/** 記録の枠（LMAX）の上限で希少な系統を除いた原因の番号（Phase 2-12A S12.2：以前は自然の遺伝的浮動と同じ 3 で記録していた。S12.1 以前の保存では 3 のまま） */
export const CAUSE_CAPDROP = 10;

/** バイオマス 1 mol C あたりの元素 */
export const BIO: Record<Element, number> = { C: 1, H: 1.8, O: 0.5, N: 0.2, P: 0.01, S: 0.005 };
const DOC: Partial<Record<Element, number>> = { C: 1, H: 2, O: 1 };
/** よく使う分子の番号（Phase 2-7：辞書の参照を減らす速さの改善） */
const I_NH3 = SP.nh3, I_H2S = SP.h2s;
const A_O1 = { O: 1 }, A_O15 = { O: 1.5 }, A_SID = { C: 1, O: 3 }, A_S2 = { S: 2 }, A_P1 = { P: 1 };
const NH3: Partial<Record<Element, number>> = { N: 1, H: 3 }, H2S: Partial<Record<Element, number>> = { H: 2, S: 1 };
const A_CO2: Partial<Record<Element, number>> = { C: 1, O: 2 }, A_H2: Partial<Record<Element, number>> = { H: 2 }, A_P: Partial<Record<Element, number>> = { H: 3, P: 1, O: 4 }, A_H2O: Partial<Record<Element, number>> = { H: 2, O: 1 };
const A_CH4: Partial<Record<Element, number>> = { C: 1, H: 4 }, A_N2: Partial<Record<Element, number>> = { N: 2 }, A_SO4: Partial<Record<Element, number>> = { H: 2, S: 1, O: 4 };
const ELS: Element[] = ['C', 'H', 'N', 'O', 'P', 'S'];
const A_O2: Partial<Record<Element, number>> = { O: 2 };
/** 硝酸（HNO₃ として数える） */
const A_NO3: Partial<Record<Element, number>> = { H: 1, N: 1, O: 3 };

/** 仮定の値（すべて文献の桁からの仮定。docs/LIFE_ENGINE.md §17） */
export const BIO_PARAMS = {
  R_MAX: 50,          // 1/年：最も速い複製（倍加 約5日。原始の系の速さは分からない）
  M0: 0.05,           // 1/年：維持のコスト（バイオマス換算）
  D0: 0.2,            // 1/年：基本の死亡（RNA のリン酸ジエステル結合の加水分解 25 ℃ で半減期 約4年：Li & Breaker 1999 → 0.17/年）
  KCAP: 1,            // mol C/m²：セルの収容力（密度効果）
  // 有機物を使う代謝の収率（C-mol/C-mol、効率の形質で 0.5〜1.5 倍）は、異化で得るエネルギー E（下の E_FERM など、kJ/mol C）と、
  // 細胞 1 C-mol を作るのに散逸するギブズエネルギー 約 236 kJ（グルコースのような基質：Heijnen & van Dijken 1992 の相関）から Y = E/(E + 236)。
  // Phase 2-10 で、発酵 0.3・好気呼吸 0.4・脱窒 0.35 としていたのを直した（発酵が好気呼吸とほぼ同じ効率で、酸素のある海でも有機物の大半が発酵されていた）
  Y_HET: 0.129,       // 発酵：35/(35+236)
  Y_AUTO: 0.03,       // 独立栄養の収率（C-mol/mol H₂、同上）
  K_ORG: 1e-6,        // mol C/L：有機物の半飽和（取り込みの能力で下がる）
  K_H2: 1e-6,         // mol/L
  NECRO_TAU: 30,      // 年：死骸が分解して DOC と栄養に戻る
  DOC_TAU_HYD: 1e7,   // 年：DOC が熱水の循環で壊れる（CO₂ と H₂ へ）
  UNIT: 1e-16,        // mol C：1個体（原始細胞 約1 µm）の炭素
  MUT_SUPPLY: 1e-22,  // 変異の供給（個体の複製 × 変異率）のうち、形質の違う新しい系統として数える割合
  MUT_MAX: 1e-5,      // 1/年：1系統から新しい系統（計算上のまとまり）ができる速さの上限。Phase 2-6 で、1刻みに1回までの上限をやめ、ポアソン過程にした（以前の 25万年刻みの実効の速さ 4×10⁻⁶ の桁）
  MUT_SD: 0.07,       // 変異による形質の変化の大きさ（正規分布の標準偏差）
  // Phase 2-12A：遺伝の部品の変異（1つの変異体＝計算上のまとまりに入れる変異の割合。すべて仮定：細菌では重複・欠損は点変異と同じ程度に起きる
  // （Lynch 2006）、水平伝播の頻度は場所と系統で大きく違う。新しい機能の獲得（重複した遺伝子が別の働きを得る：Ohno 1970）はまれ）
  P_POINT_GENE: 0.5, // 持っている部品ごとに、質が点変異でずれる割合（以前は 15 の形質すべてが同時にずれた）
  P_DEL: 0.1,        // 部品1つのコピー数が 1 減る（以前の「形質を1つ失う 10%」に対応）
  P_DUP: 0.1,        // 部品1つのコピー数が 1 増える（最大 4）
  P_HGT: 0.1,        // 同じ場所の別の系統から部品を1つ受け取る（相手がいるとき）
  P_NEO: 0.03,       // 持っていない部品（経路・運動を除く）が低い質（0.05）でできる
  META_RATE: 1e-7,    // 1/年：1系統から別の代謝の型の系統ができる速さ（多くの遺伝子が要る大きな変化。速さは分かっていない：仮説のパラメータ。刻みの長さによらない）
  TAU_DISP: 1,        // 年：隣のセルへの拡散の時定数（水平の渦拡散 10³ m²/s、セル 約156 km）
  KP_H2: 1000,        // m/年：大気と水の H₂ の交換の速さ（ピストン速度 約3 m/日）
  HENRY_H2: 0.78,     // mol/m³/atm（7.8×10⁻⁴ M/atm）
  VENT_H2_SHARE: 0.5, // 放出される H₂ のうち海底の熱水から出る割合
  SUB_H: 31250,       // 年：競争・選択・変異・浮動の小刻みの最大の長さ（Phase 2-6：物理的な時間で決め、刻みの長さによらない。25万年の刻みで8回）
  Y_METH: 0.02,       // メタン生成の収率（C-mol/mol H₂ 相当。酢酸 1 mol C = H₂ 0.5 mol 相当）
  Y_PHOTO: 0.35,      // 光合成の収率（C-mol/mol H₂ 相当の電子供与体。CO₂ → バイオマスに H₂ 約 2.4 mol 相当 → 上限約 0.4。エネルギーは光）
  ACE_EQ: 0.5,        // メタン生成で酢酸 1 mol C を H₂ 何 mol 分とみなすか（ΔG の比の目安：酢酸分解 −31 kJ/酢酸、水素資化 −34 kJ/CH₄ ÷ 4 H₂ を、低い H₂ の濃さで比べた値。仮定）
  Y_SRB: 0.145,       // 硫酸還元：40/(40+236)
  PAR_K: 30,          // W/m²：光合成の光の半飽和（光合成に使える光 = 日射の 45%）
  BURY: 3e-5,         // 1/年：海底の死骸が埋没する速さ（生産の約 0.1% が埋没する現在の海の割合に合う桁：Berner 1982）
  SO4_HYD: 1e7,       // 年：硫酸が熱水の循環で取り除かれる時定数（硬石膏の沈殿）
  NFIX_COST: 0.4,     // 窒素固定の形質 1 のとき収率が 40% 下がる（ニトロゲナーゼ 16 ATP/N₂：Postgate 1982 の桁）
  // Phase 2-5
  Y_FERED: 0.113,     // 鉄還元：30/(30+236)
  Y_AER: 0.629,       // 好気呼吸：400/(400+236)（グルコースの好気の実測 約0.6〜0.7 の桁）
  OX_COST: 0.25,      // 水を分解する形質 1 のとき光合成の収率が 25% 下がる（光化学系II・マンガンクラスターの維持と修復：仮定）
  OX_TOX: 3,          // 1/年：酸素への耐性が 0 の系統の、酸素が多いときの追加の死亡（活性酸素の害。嫌気性菌は数 µM の酸素で増えなくなる）
  K_OXTOX: 3e-6,      // mol/L：酸素の毒性が半分になる濃さ（約 3 µM：Brune et al. 2000 の嫌気性菌の耐性の桁。仮定）
  HENRY_O2: 1.3,      // mol/m³/atm（1.3×10⁻³ M/atm）
  TAU_O2_SEA: 1000,   // 年：海の O₂ が大気と釣り合う時定数（深層まで換気される時間）
  TAU_O2_LAND: 10,    // 年：陸の水・湖
  FE_SAT: 5e-5,       // mol/L：二価鉄の溶ける上限（菱鉄鉱・緑泥石の沈殿。太古代の海 0.05〜0.5 mM の推定の下側：Holland 1984。仮定）
  FE3_BURY: 1e-4,     // 1/年：海底の酸化鉄が堆積物に埋もれる速さ（埋もれる前は鉄還元が使える）
  PYRITE: 1,          // 二価鉄と H₂S が出会うと速く黄鉄鉱になる（割合/小刻み。FeS → FeS₂ は数年〜数百年：Rickard & Luther 2007）
  DG_MIN: 20,         // kJ/mol：生物が使える最小のエネルギー（ATP の合成 約1/3：Schink 1997）
  CHI: 2,             // 熱力学の係数の化学量論数（Jin & Bethke 2003）
  K_CO2: 5e-4,        // atm：CO₂ の固定の半飽和の分圧（ルビスコの半飽和 約10〜20 µM の CO₂ の目安）
  // Phase 2-6：海の3層（表層・深層・海底堆積物）
  H_SURF: 200,        // m：表層（光の届く層と混合層）の厚さ。これより浅い海は表層と堆積物だけ
  SED_H: 0.1,         // m：堆積物の間隙水の厚さ（上 10 cm × 間隙率 約 0.8 を丸めた値）
  TAU_VENT: 1000,     // 年：深層の水が表層と入れかわる時間（深層の水の平均年齢 約千年：Primeau 2005 の桁）
  K_SED: 10,          // m/年：海底の水から堆積物への溶けた物質の移動（拡散 ＋ 生物の撹乱。O₂ の取り込み 1〜10 mmol/m²/日：Glud 2008 の桁）
  TAU_SINK_S: 120,    // 年：表層の死骸が沈む時定数（分解 30 年と競って約 2 割が深層へ出る：海の輸出の割合 10〜20% の桁）
  TAU_SINK_D: 270,    // 年：深層の死骸が海底に届く時定数（輸出の約 1 割が海底へ：Martin 曲線の桁）
  BURY_SED: 1.43e-2,  // 1/年：酸素の無い堆積物で死骸が埋没する速さ（海底に届いた有機物の約 3 割が埋もれる：Canfield 1994 の無酸素の堆積物の桁。Phase 2-7）
  K_BURY_O2: 1e-5,    // mol/L：埋没の効率が半分になる間隙水の O₂（酸素にさらされる時間が長いと分解される：Hartnett et al. 1998。現在の深海 150 µM で約 1/16 → 約 3%）
  CP_OX: 250, CP_ANOX: 4000, // 埋没する有機物の C/P（酸素のある堆積物 / 無い堆積物：Ingall & Van Cappellen 1990、Van Cappellen & Ingall 1994）
  TAU_SED_BIO: 1e5,   // 年：堆積物と海底の水の間で生き物が入れかわる時定数（再懸濁・沈降。堆積物の集団は隔離されやすい：仮定）
  TAU_DISP_SED: 1e6,  // 年：堆積物の中を横に広がる時定数（仮定）
  TAU_O2_SURF: 1,     // 年：表層の O₂ が大気と釣り合う時定数（ピストン速度 約 3 m/日 × 200 m）
  // Phase 2-6：窒素の循環
  Y_NIT: 0.1,         // 硝化の収率（C-mol/mol N。硝化菌の収率 約 0.1：Bock & Wagner 2006 の桁）
  Y_DEN: 0.640,       // 脱窒：420/(420+236)
  K_DEN_O2: 5e-6      // mol/L：脱窒が O₂ で半分に抑えられる濃さ（数 µM で止まる：Seitzinger 1988 の桁）
};
/**
 * S12.33（チャッピー S12.32 項目1）：SUB_H の収束の切り分けのための**診断用のスイッチ**（科学実験の scripts/subh-isolate.mts だけが変える）。
 * 既定（'normal'）は現行の計算と完全に同じ（乱数の消費の順も同じ。指紋のテストで確認）。保存しない（診断の計算は保存・再開しない）。
 *  - mutation：'normal' 現行／'off' 変異と代謝の型の変化を止める／'fixed' 物理時刻で固定したイベント列（点変異だけ。代謝の型の変化は止める）／
 *    'indep' 現行のポアソン過程のまま、変異専用の乱数の流れを使う（浮動・枠の解放の乱数と独立）
 *  - drift：'normal' 現行／'off' 確率的な浮動（N < 50 の e^(−N/5)）だけを止める（N < 1 の決定論的な除去は残す）／'indep' 浮動専用の乱数の流れ
 *  - fixedRate：'fixed' のイベントの速さ（1/年、物理時刻のポアソン過程。状態・刻みによらない列を作る）
 *  - salt：診断の乱数の流れの名前に足す文字列（同じ初期状態から別の乱数の実現を作る反復用）
 * 診断の流れ（'normal' 以外）では、枠の解放（fullSlot）の乱数も専用の流れにする。
 *
 * S12.36（チャッピー S12.35 項目1：A_trace）：
 *  - origin：生命の発生（src/life/engine.ts の replicators）の扱い。'normal' 現行／'off' 発生を止める（累積の起こりやすさは進めるが、しきい値の判定・
 *    乱数の消費・個体群の創始をしない）／'replay' originLog に記録した発生の列（刻みの時刻・セル・仮説）を同じ物理時刻にそのまま適用する
 *    （自然の発生の判定はしない）。発生は環境の刻みの境（生物圏の小刻みの前）に起こるので、再生の物理時刻の誤差は 0（applied − scheduled を記録）
 *  - originLog：'normal' のとき起きた発生を追記する（null なら記録しない）。'replay' のときは読む列
 *  - originApplied：'replay' で適用した発生の記録（予定時刻・適用時刻・セル・仮説・創始の量 B0 mol C/m²・結果の系統 ID）
 *  - trace：true なら N < 1 の決定論的な除去を系統 ID ごとに stepDiag.n1ById（回数・mol C）に数える（計算に使わない）
 */
export interface OriginEvent { t: number; cell: number; hyp: number; metabolism: number; vesicle: boolean; b0?: number; id?: number; applied?: number }
export const BIO_DIAG = {
  mutation: 'normal' as 'normal' | 'off' | 'fixed' | 'indep',
  drift: 'normal' as 'normal' | 'off' | 'indep',
  fixedRate: 2e-6,
  salt: '',
  origin: 'normal' as 'normal' | 'off' | 'replay',
  /** S12.38（チャッピー S12.37 項目1）：発生の創始の順序。既定 'after'＝bio.step の後に刻みの終わりの時刻 t で創始する（誕生前の区間を積分しない）。
   *  'before'＝S12.37 までの順序（bio.step の前に創始して、誕生より前の区間 [t − dt, t] を積分する）。旧結果との比較専用 */
  originOrder: 'after' as 'after' | 'before',
  originLog: null as OriginEvent[] | null,
  originApplied: [] as OriginEvent[],
  trace: false,
};
const MUT_PER_SUB = 3;
const E_FERED = 30, E_AER = 400, E_NIT = 300, E_DEN = 420; // kJ/mol C（硝化は kJ/mol N：NH₄⁺ → NO₃⁻ の ΔG°' 約 −350 kJ の目安）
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
  globals?: { ch4: number; h2: number; co2: number; n2: number; T: number; pH: number; nh3: number; o2?: number; o3?: number; uv?: number };
  /** 熱水からの二価鉄（mol Fe/m²/年）、大気の分圧（atm：O₂・CO₂・CH₄） */
  feProd?: Float64Array; gas?: { o2: number; co2: number; ch4: number }; atmO2?: number;
  /** h2Supply のうち海底の熱水から出る分（mol/m²/年。Phase 2-6：海では堆積物の層へ） */
  h2Vent?: Float64Array;
  /** 大気と海の CO₂ の量（交換できる炭素、mol）。生物圏が1刻みに正味で取れるのはこの半分まで（メタンとして出して大気で CO₂ に戻る分は戻す） */
  co2Mol?: number;
  /** 海の溶けたリンの総量（mol）。生物圏が1刻みに正味で取れるのはこれまで（Phase 2-10） */
  pMol?: number;
  seed: string;
  /** 化学の量から取った・返した元素（生命エンジンの台帳へ） */
  chemTake(atoms: Partial<Record<Element, number>>, mol: number): void;
  chemGive(atoms: Partial<Record<Element, number>>, mol: number): void;
}

const LG = { ENV_TAKE: 0, ENV_GIVE: 6, CHEM_TAKE: 12, CHEM_GIVE: 18, E_IN: 24, RNG: 25, RNG_INIT: 29, REG_COUNT: 30, NEXT_ID: 31, CO2: 32, H2: 33, P: 34, H2O: 35, HCOUNT: 36,
  MERGES: 40, CAPDROPS: 41, CAPFULL: 50, SO4_IN: 51, DROP_AGE: 52, DROP_PEAK: 53, MERGE_PEAK: 54, CH4: 42, N2: 43, BURY_C: 44, SO4: 45, NFIX: 46, SOX: 47, SRED: 48, METH: 49,
  FE_TAKE: 55, FE_GIVE: 56, O2: 57, FEOX: 58, OXY: 59, PYR: 60, BIF: 61, EVN: 62, SID: 63, FERED: 64, RESP: 65, PRESENT: 66, LAST_OX: 67, LAST_COLD: 68, LAST_ALIVE: 69, NITR: 70, DENIT: 71, AMM: 72, NO3_ASSIM: 73, EXT_TOTAL: 74, P_REGEN: 75, PYR_BURY: 76, LAST_T: 77, EXT_BASE: 78, EXT_UNKNOWN: 79, LEN: 80 } as const;
/** 生物圏の歴史の列：時刻・バイオマス・生きている系統・絶滅した系統・独立栄養の割合・代謝ごとのバイオマス（5）・CH₄・CO₂・窒素固定・埋没・硫黄の酸化・硫酸還元（mol/年） */
const BH_MAX = 400, BH_K = 48;
/** 出来事の記録（時刻・種類・値）：1 新しい代謝が広がった（値 = 型）、2 大量絶滅（値 = 失われた系統の割合）、3 酸素の急増、4 酸素の減少、5 全球凍結、6 全球凍結の終わり */
const EVB_MAX = 128, EVB_K = 3;
/** 16〜23：環境（大気の CH₄ ppm・H₂・CO₂・N₂ のモル分率、平均気温 ℃、海の pH、NH₃ の総量 mol、硫酸の総量 mol） */
export const BH_COLS = { T: 0, BIOMASS: 1, LINEAGES: 2, EXTINCT: 3, AUTO: 4, MODE0: 5, CH4: 10, CO2: 11, NFIX: 12, BURY: 13, SOX: 14, SRED: 15, ATM_CH4: 16, ATM_H2: 17, ATM_CO2: 18, ATM_N2: 19, TEMP: 20, PH: 21, NH3: 22, SO4: 23,
  MODE5: 24, MODE6: 25, MODE7: 26, ATM_O2: 27, SEA_O2: 28, O3: 29, UV: 30, FE2: 31, BIF: 32, OXY: 33, FEOX: 34, AEROBE: 35, PYR: 36, ACE: 37,
  MODE8: 38, MODE9: 39, NO3: 40, NITR: 41, DENIT: 42, DEEP_O2: 43, SED_O2: 44, AMM: 45, DEEP_BIO: 46, SED_BIO: 47 } as const;
/** 歴史の列の代謝ごとのバイオマスの位置 */
export const MODE_COL = [5, 6, 7, 8, 9, 24, 25, 26, 38, 39];
const WATER_DRY = 0, WATER_OCEAN = 1, WATER_ICE = 3;

export class Biosphere {
  readonly n: number;
  slot: Int32Array;        // 計算中の系統 → 記録の行（−1 = 空き）
  traits: Float32Array;    // LMAX × NT（Phase 2-12A：遺伝の部品から計算した表現型。部品が変わったときに計算し直す）
  /** Phase 2-12A：遺伝の部品（LMAX × G）：コピー数・質 */
  gcp: Uint8Array;
  gq: Float32Array;
  mode: Uint8Array;        // 代謝の型
  bio: Float64Array;       // セル × LMAX（mol C/m²）
  doc: Float64Array;       // mol C/m²：分解しやすい溶けた有機物（死骸の分解から。発酵できる）
  ace: Float64Array;       // mol C/m²：酢酸（発酵・アセトゲンの産物。発酵はできないが、メタン生成・硫酸還元が使う）
  so4: Float64Array;       // mol S/m²：硫酸（光合成で H₂S から、火山の SO₂ から。硫酸還元が使う）
  h2loc: Float64Array;     // mol/m²：その場の溶けた H₂（発酵が出し、水素を使う生物がその場で使う。刻みの終わりに残りを大気へ）
  necro: Float64Array;     // mol C/m²
  fe2: Float64Array;       // mol Fe/m²：溶けた二価鉄（FeO として数える：Fe 1・O 1）
  fe3: Float64Array;       // mol Fe/m²：海底・水中の酸化鉄（FeO₁.₅ として数える：Fe 1・O 1.5）。鉄還元が使い、ゆっくり埋没（縞状鉄鉱層）
  o2: Float64Array;        // mol O₂/m²：溶けた酸素
  bif: Float32Array;       // mol Fe/m²：埋没した酸化鉄の累計（表示用。物質は環境の堆積物へ移した）
  no3: Float64Array;       // mol N/m²：硝酸（HNO₃ として数える。Phase 2-6）
  /** mol C/m²：そのセルの堆積物に埋没した有機炭素の累計（表示・将来の資源の情報用。化石燃料のもとになる岩。物質は環境の堆積物へ移した。Phase 2-7） */
  buriedC: Float32Array;
  /**
   * 海の3層（Phase 2-6）：0 表層（陸・湖・浅い海の水はこの層）、1 深層（水深が H_SURF より深い海）、2 海底の堆積物（海のセル）。
   * 層ごとに生き物・死骸・溶けた物質を持つ。上の bio・doc などは「いまの層」の配列で、useLayer で切りかえる（既存の計算をそのまま層ごとに使う）
   */
  layers: LayerState[];
  layer = 0;
  events: Float64Array;    // EVB_MAX × EVB_K：出来事の記録
  reg: Float64Array;       // RMAX × RK
  ledger: Float64Array;
  /** 直前の刻みの値（表示用） */
  growth: Float32Array;    // セル × LMAX：正味の増える速さ 1/年
  fit: Float32Array;       // セル × LMAX：環境への適応 0〜1
  lastCause: Uint8Array;   // 系統ごとの直近のいちばん大きな死亡の原因
  pending = { co2: 0, h2: 0, p: 0, ch4: 0, n2: 0, o2: 0, orgC: 0, pyr: 0, feox: 0, nsrc: 0, nfb: 0, bury: new Float64Array(7), crust: new Float64Array(2) }; // 環境へ返す（feox：埋没した酸化鉄 mol Fe、リンの吸着に使う）（+）・取る（−）mol（埋没は元素 C,H,N,O,P,S,Fe の mol、crust は海洋地殻から取った Fe・O）
  rates = { growth: 0, death: 0, co2: 0, h2: 0, energy: 0, ch4: 0, nfix: 0, bury: 0, sox: 0, sred: 0, oxy: 0, feox: 0, bif: 0, pyr: 0, sid: 0, fered: 0, resp: 0, o2sea: 0, nitr: 0, denit: 0, amm: 0 }; // 全球の直近の速さ（/年）
  modeBio = new Float64Array(MODE_COUNT);
  private capDrop = false;
  /** 新しい系統に使える枠の数（既定は容量 cap いっぱい。枠の数の感度を確かめる検証用：これより後ろの枠は使わない。Phase 2-12A S12.2） */
  slotLimit = Infinity;
  /**
   * 同時に計算する系統の容量（Phase 2-12A S12.3：以前は定数 LMAX = 32 で、32 を超える容量を試せなかった）。既定は LMAX。
   * 保存データの容量がこれより大きいときは保存データの容量にする（読み込んだ系統を失わない）。上限 CAP_MAX
   */
  cap: number;
  /**
   * 参照計算（Phase 2-12A S12.4）：true のとき系統のまとめ・容量による除去・変異の拒否をせず、満杯になると容量を倍にする（上限 capLimit を超えると CapacityExhausted）。
   * 記録（registry）も古い記録を消さずに倍にする（祖先・水平伝播の相手の記録を失わない。上限 regLimit）。既定（false）は従来の固定の容量の計算
   */
  readonly reference: boolean;
  readonly capLimit: number;
  readonly regLimit: number;
  /** 記録の行の数の上限（固定の計算は RMAX。参照計算・大きな保存は増える） */
  regMax = RMAX;
  /** 参照計算で容量を倍にした回数（この計算の中で。保存しない：容量そのものは保存の bioSlot の長さで分かる） */
  grows = 0;
  /** 保存の容量と違う容量で読み込んだとき（容量を変える実験）：{ from: 保存の容量, to: いまの容量 }。同じ容量の継続は null（S12.4、レビュー項目4） */
  capChange: { from: number; to: number } | null = null;
  private curFix = 0;
  private rng: Rng | null = null;
  static debug = false;
  static prof = { cell: 0, dec: 0, disp: 0, rest: 0, slot: 0, slotCalls: 0 };

  constructor(n: number, readonly area: Float64Array, fields?: Record<string, { type: string; data: Uint8Array }>, cap?: number, opts: BioOptions = {}) {
    this.n = n;
    this.reference = !!opts.reference;
    this.sp = !!opts.sparse;
    if (!this.sp && (opts.maxEntries !== undefined || opts.maxPeakEntries !== undefined)) throw new Error('資源の上限 maxEntries・maxPeakEntries は疎な格納（sparse: true）のときだけ指定できます（密な格納では memLimit を使います）');
    this.maxEntries = limitOpt('maxEntries', opts.maxEntries) ?? Number.MAX_SAFE_INTEGER;
    this.maxPeakEntries = limitOpt('maxPeakEntries', opts.maxPeakEntries) ?? this.maxEntries;
    this.memLimit = limitOpt('memLimit', opts.memLimit) ?? Infinity;
    this.capLimit = Math.min(CAP_HARD, Math.max(1, Math.round(opts.capLimit ?? CAP_HARD)));
    // 記録の上限：参照計算は RMAX より小さくもできる（S12.5：記録の上限による停止を小さい上限で検証する）
    this.regLimit = Math.min(REG_HARD, Math.max(this.reference ? 1 : RMAX, Math.round(opts.regLimit ?? REG_HARD)));
    if (this.reference && this.regLimit < RMAX) this.regMax = this.regLimit;
    // 保存の容量：不正な長さ・上限超過は黙って切り捨てずにエラー（S12.4、レビュー項目4）
    const bs = fields?.bioSlot?.data.byteLength ?? 0;
    if (bs % 8 !== 0) throw new Error(`生物圏の保存データが壊れています（bioSlot の長さ ${bs} バイトが 8 の倍数でない）`);
    const stored = bs / 8;
    if (stored > CAP_HARD) throw new Error(`生物圏の保存データの系統の容量 ${stored} が上限 ${CAP_HARD} を超えています`);
    if (cap !== undefined && !(Number.isFinite(cap) && cap >= 1)) throw new Error(`系統の容量の指定が不正です（${cap}）`);
    const want = Math.round(cap ?? LMAX);
    const lim = this.reference ? this.capLimit : CAP_MAX;
    if (this.reference && stored > this.capLimit) throw new Error(`保存データの系統の容量 ${stored} が参照計算の上限 ${this.capLimit} を超えています`);
    this.cap = Math.max(Math.min(lim, want), stored);
    if (fields && stored > 0 && cap !== undefined && this.cap !== stored) this.capChange = { from: stored, to: this.cap };
    // 初期化・保存の読み込みの確保の前の見積もり（S12.9、レビュー項目1）：密な格納は容量に比例する配列。読み込みでは decode が保存の配列を写すので、その合計も足す
    if (!this.sp) {
      let copy = 0; if (fields) for (const k in fields) copy += fields[k].data.byteLength;
      const est = capBytes(n, this.cap, false) + copy;
      if (est > this.memLimit) throw new CapacityExhausted('memory', this.memLimit, 'dense', est);
    }
    this.ensureScratch(this.cap);
    this.slot = new Int32Array(this.cap).fill(-1);
    this.traits = new Float32Array(this.cap * NT);
    this.gcp = new Uint8Array(this.cap * G); this.gq = new Float32Array(this.cap * G);
    this.mode = new Uint8Array(this.cap);
    // 疎な格納（S12.8）：層ごとの量・表示用の速さ・適応は SparseRows。bio・growth・fit は 1 セル分の作業の行（長さ cap、ふだんは全部 0）を 3 層で共有し、
    // cellStep などの 1 セルの計算の間だけ、そのセルの値を集めて使う（密な格納の計算と同じ式を同じ順番で使うため）
    if (this.sp) {
      // 資源の上限は、3 層の量・増える速さ・適応の 9 つの格納の項目の領域の合計（共有の予算）。行の領域を広げる前に確かめる
      const lim = (need: number, budget: 'steady' | 'peak'): never => { throw new CapacityExhausted('memory', budget === 'peak' ? this.maxPeakEntries : this.maxEntries, budget, need); };
      const mkS = (f32: boolean) => new SparseRows(n, f32, this.spPool, lim);
      this.spPool.max = this.maxEntries; this.spPool.peakMax = this.maxPeakEntries;
      this.sB = [mkS(false), mkS(false), mkS(false)]; this.sG = [mkS(true), mkS(true), mkS(true)]; this.sF = [mkS(true), mkS(true), mkS(true)];
      this.rowB = new Float64Array(this.cap); this.rowG = new Float32Array(this.cap); this.rowF = new Float32Array(this.cap);
    }
    this.bio = this.sp ? this.rowB : new Float64Array(n * this.cap);
    this.doc = new Float64Array(n);
    this.ace = new Float64Array(n);
    this.so4 = new Float64Array(n);
    this.h2loc = new Float64Array(n);
    this.necro = new Float64Array(n);
    this.fe2 = new Float64Array(n); this.fe3 = new Float64Array(n); this.o2 = new Float64Array(n); this.bif = new Float32Array(n);
    this.no3 = new Float64Array(n);
    this.buriedC = new Float32Array(n);
    this.events = new Float64Array(EVB_MAX * EVB_K);
    this.reg = new Float64Array(RMAX * RK);
    this.ledger = new Float64Array(LG.LEN);
    this.growth = this.sp ? this.rowG : new Float32Array(n * this.cap);
    this.fit = this.sp ? this.rowF : new Float32Array(n * this.cap);
    this.lastCause = new Uint8Array(this.cap);
    const mk = (l: number): LayerState => l === 0
      ? { bio: this.bio, doc: this.doc, ace: this.ace, so4: this.so4, h2loc: this.h2loc, necro: this.necro, fe2: this.fe2, fe3: this.fe3, o2: this.o2, no3: this.no3, bif: this.bif, growth: this.growth, fit: this.fit, amt: null, h2Rate: new Float64Array(n), h2Left: new Float64Array(n), cred: new Float64Array(3 * n), wasAct: new Uint8Array(n) }
      : { bio: this.sp ? this.rowB : new Float64Array(n * this.cap), doc: new Float64Array(n), ace: new Float64Array(n), so4: new Float64Array(n), h2loc: new Float64Array(n), necro: new Float64Array(n), fe2: new Float64Array(n), fe3: new Float64Array(n), o2: new Float64Array(n), no3: new Float64Array(n), bif: new Float32Array(n), growth: this.sp ? this.rowG : new Float32Array(n * this.cap), fit: this.sp ? this.rowF : new Float32Array(n * this.cap), amt: new Float64Array(n * S_COUNT), h2Rate: new Float64Array(n), h2Left: new Float64Array(n), cred: new Float64Array(3 * n), wasAct: new Uint8Array(n) };
    this.layers = [mk(0), mk(1), mk(2)];
    this.useLayer(0);
    if (fields) this.decode(fields);
    this.useLayer(0);
  }

  /** いまの層を切りかえる（bio・doc などの配列が、その層の配列になる） */
  useLayer(l: number) {
    const L = this.layers[l];
    this.layer = l;
    this.bio = L.bio; this.doc = L.doc; this.ace = L.ace; this.so4 = L.so4; this.h2loc = L.h2loc; this.necro = L.necro;
    this.fe2 = L.fe2; this.fe3 = L.fe3; this.o2 = L.o2; this.no3 = L.no3; this.bif = L.bif; this.growth = L.growth; this.fit = L.fit;
    this.h2Rate = L.h2Rate; this.h2Left = L.h2Left; this.cred = L.cred;
  }
  /** 層 l の系統 j のセル c の量 */
  bioAt(l: number, c: number, j: number) { return this.sp ? this.sB[l].get(c, j) : this.layers[l].bio[c * this.cap + j]; }
  /** 層 l の系統 j のセル c の表示用の増える速さ・適応（保存しない） */
  growthAt(l: number, c: number, j: number) { return this.sp ? this.sG[l].get(c, j) : this.layers[l].growth[c * this.cap + j]; }
  fitAt(l: number, c: number, j: number) { return this.sp ? this.sF[l].get(c, j) : this.layers[l].fit[c * this.cap + j]; }
  /** 疎な格納（S12.8）。false なら密な格納（既定） */
  readonly sp: boolean;
  /** 疎な格納：層ごとの量・表示用の増える速さ・適応 */
  sB: SparseRows[] = []; sG: SparseRows[] = []; sF: SparseRows[] = [];
  /** 疎な格納の 1 セル分の作業の行（ふだんは全部 0） */
  private rowB = new Float64Array(0); private rowG = new Float32Array(0); private rowF = new Float32Array(0);
  /** 疎な格納の項目の領域の定常・一時の上限（9 つの格納＝3 層 ×（量・増える速さ・適応）の共有の予算）・密な格納の確保の前の見積もりの上限（バイト） */
  readonly maxEntries: number; readonly maxPeakEntries: number; readonly memLimit: number;
  /** 1 セルの計算の、作業の行の中のそのセルの先頭（密：c·cap、疎：0） */
  private curO = 0;
  /** 疎な格納の共有の予算（項目の領域の数） */
  spPool: SparsePool = { allocated: 0, max: Number.MAX_SAFE_INTEGER, peakMax: Number.MAX_SAFE_INTEGER, peak: 0, peakTransient: 0 };
  /** 疎な格納の量の項目の数（3 層の合計） */
  spEntries() { let k = 0; for (const S of this.sB) k += S.entries; return k; }

  get regCount() { return this.ledger[LG.REG_COUNT]; }
  get alive() { let k = 0; for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) k++; return k; }

  // ───────── 台帳 ─────────
  private add(base: number, atoms: Partial<Record<Element, number>>, mol: number) {
    const L = this.ledger;
    if (atoms.C) L[base] += atoms.C * mol; if (atoms.H) L[base + 1] += atoms.H * mol; if (atoms.N) L[base + 2] += atoms.N * mol;
    if (atoms.O) L[base + 3] += atoms.O * mol; if (atoms.P) L[base + 4] += atoms.P * mol; if (atoms.S) L[base + 5] += atoms.S * mol;
  }
  /** 元素の保存の誤差（相対）：生物圏の中の量 = 環境から − 環境へ + 化学から − 化学へ */
  /** 生物圏の中の元素の量（mol、C・H・N・O・P・S の順）：バイオマス・死骸・DOC・酢酸・硫酸・その場の H₂ */
  inventory() {
    // 1回の走査で6元素を数える（Phase 2-6：以前は元素ごとに全セルを走査していた）
    const out = new Float64Array(6), bioA = ELS.map(el => BIO[el]), docA = ELS.map(el => DOC[el] ?? 0), so4A = ELS.map(el => A_SO4[el] ?? 0), h2A = ELS.map(el => A_H2[el] ?? 0), no3A = ELS.map(el => A_NO3[el] ?? 0);
    const spA = SPECIES.map(sp => ELS.map(el => sp.atoms[el] ?? 0));
    for (let l = 0; l < 3; l++) for (let c = 0; c < this.n; c++) {
      const L = this.layers[l], a = this.area[c];
      let b = L.necro[c];
      if (this.sp) { const S = this.sB[l], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) b += vl[q]; }
      else for (let j = 0; j < this.cap; j++) b += L.bio[c * this.cap + j];
      const dc = L.doc[c] + L.ace[c], so = L.so4[c], hl = L.h2loc[c], no = L.no3[c];
      if (b === 0 && dc === 0 && so === 0 && hl === 0 && no === 0 && L.fe2[c] === 0 && L.fe3[c] === 0 && L.o2[c] === 0 && !L.amt) continue;
      for (let e = 0; e < 6; e++) out[e] += (b * bioA[e] + dc * docA[e] + so * so4A[e] + hl * h2A[e] + no * no3A[e]) * a;
      out[3] += (L.fe2[c] + 1.5 * L.fe3[c] + 2 * L.o2[c]) * a;
      // 深層・堆積物の化学の量（NH₃・H₂S・有機物）
      if (L.amt) for (let s = 0; s < S_COUNT; s++) { const v = L.amt[c * S_COUNT + s]; if (v) { const at = spA[s]; for (let e = 0; e < 6; e++) if (at[e]) out[e] += v * at[e] * a; } }
    }
    return out;
  }
  /** 生物圏の中の鉄（mol）と、台帳から決まる量（取った − 出した） */
  feBalance() {
    let inv = 0; for (const L of this.layers) for (let c = 0; c < this.n; c++) inv += (L.fe2[c] + L.fe3[c]) * this.area[c];
    return { inventory: inv, flow: this.ledger[LG.FE_TAKE] - this.ledger[LG.FE_GIVE] };
  }
  conservationError() {
    let worst = 0;
    const I = this.inventory();
    { const f = this.feBalance(); worst = Math.abs(f.inventory - f.flow) / Math.max(1e-30, this.ledger[LG.FE_TAKE]); if (!(this.ledger[LG.FE_TAKE] > 0)) worst = 0; }
    for (let e = 0; e < 6; e++) {
      const inv = I[e];
      const L = this.ledger, flow = L[LG.ENV_TAKE + e] - L[LG.ENV_GIVE + e] + L[LG.CHEM_TAKE + e] - L[LG.CHEM_GIVE + e];
      const scale = Math.max(1e-30, L[LG.ENV_TAKE + e] + L[LG.CHEM_TAKE + e]);
      worst = Math.max(worst, Math.abs(inv - flow) / scale);
    }
    return worst;
  }
  /** 化学の量 → 生物圏（生命エンジンの台帳では「化学から出た」、生物圏の台帳では「化学から入った」） */
  private fromChem(e: BioEnv, atoms: Partial<Record<Element, number>>, mol: number) { if (this.layer > 0) return; e.chemGive(atoms, mol); this.add(LG.CHEM_TAKE, atoms, mol); } // 深層・堆積物の化学の量は生物圏の中（台帳の出入りではない）
  /** 生物圏 → 化学の量 */
  private toChem(e: BioEnv, atoms: Partial<Record<Element, number>>, mol: number) { if (this.layer > 0) return; e.chemTake(atoms, mol); this.add(LG.CHEM_GIVE, atoms, mol); }
  /** 環境との交換を記録（CO₂・H₂・リン酸・水。+ は環境へ） */
  /** 鉄の出入り（mol Fe、+ は環境へ）。kind：海洋地殻から（熱水）・酸化鉄（FeO₁.₅）・菱鉄鉱（FeCO₃）・黄鉄鉱（FeS₂）が堆積物へ */
  private envFe(kind: 'crust' | 'oxide' | 'siderite' | 'pyrite', mol: number) {
    if (!(mol > 0)) return;
    const B = this.pending.bury;
    if (kind === 'crust') { this.add(LG.ENV_TAKE, A_O1, mol); this.ledger[LG.FE_TAKE] += mol; this.pending.crust[0] += mol; this.pending.crust[1] += mol; return; }
    this.ledger[LG.FE_GIVE] += mol; B[6] += mol;
    if (kind === 'oxide') { this.add(LG.ENV_GIVE, A_O15, mol); B[3] += 1.5 * mol; }
    else if (kind === 'siderite') { this.add(LG.ENV_GIVE, A_SID, mol); B[0] += mol; B[3] += 3 * mol; }
    else { this.add(LG.ENV_GIVE, A_S2, mol); B[5] += 2 * mol; this.pending.pyr += mol; this.ledger[LG.PYR_BURY] += mol; }
  }
  private env(species: 'CO2' | 'H2' | 'P' | 'H2O' | 'CH4' | 'N2' | 'SO4' | 'O2', mol: number) {
    if (mol === 0) return;
    const atoms = species === 'CO2' ? A_CO2 : species === 'H2' ? A_H2 : species === 'P' ? A_P : species === 'CH4' ? A_CH4 : species === 'N2' ? A_N2 : species === 'SO4' ? A_SO4 : species === 'O2' ? A_O2 : A_H2O;
    if (mol > 0) this.add(LG.ENV_GIVE, atoms, mol); else this.add(LG.ENV_TAKE, atoms, -mol);
    switch (species) {
      case 'CO2': this.pending.co2 += mol; this.ledger[LG.CO2] += mol; this.co2Left += mol; if (mol > 0) this.co2Cred += mol; break;
      case 'H2': this.pending.h2 += mol; this.ledger[LG.H2] += mol; break;
      case 'P': this.pending.p += mol; this.ledger[LG.P] += mol; this.pLeft += mol; break;
      // メタンは大気で光分解され（寿命 1万年：環境の CH4_LIFETIME）、刻み（最大 100万年）の中で CO₂ に戻るので、この刻みに使える CO₂ に戻す
      //（Phase 2-9 で修正：以前はメタン生成で CO₂ を使った分が戻らず、刻みの長さとともに独立栄養の生物が CO₂ を使い切ったことになり、
      //  CO₂ の少ない時代（約27億年以降）に光合成の生物が刻みの後半に増えられず、絶滅していた）
      case 'CH4': this.pending.ch4 += mol; this.ledger[LG.CH4] += mol; if (mol > 0) { this.co2Left += mol; this.co2Cred += mol; } break;
      case 'N2': this.pending.n2 += mol; this.ledger[LG.N2] += mol; break;
      case 'O2': this.pending.o2 += mol; this.ledger[LG.O2] += mol; break;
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
  /** 乱数の状態（保存データの記録用。読むだけ。まだ使っていなければ null） */
  rngState(): number[] | null { const L = this.ledger; return L[LG.RNG_INIT] === 1 ? [L[LG.RNG], L[LG.RNG + 1], L[LG.RNG + 2], L[LG.RNG + 3]] : null; }
  private r(seed: string) {
    if (this.rng) return this.rng;
    const L = this.ledger;
    this.rng = L[LG.RNG_INIT] === 1 ? new Rng([L[LG.RNG], L[LG.RNG + 1], L[LG.RNG + 2], L[LG.RNG + 3]]) : Rng.fromSeed(seed, 'life-biosphere');
    L[LG.RNG_INIT] = 1;
    return this.rng;
  }
  /** S12.33 診断の乱数の流れ（BIO_DIAG が 'normal' のときは使わない。保存しない） */
  private dRng: { mut: Rng; drift: Rng; slot: Rng; seed: string; salt: string } | null = null;
  private diagR(seed: string) {
    if (!this.dRng || this.dRng.seed !== seed || this.dRng.salt !== BIO_DIAG.salt) {
      const x = BIO_DIAG.salt;
      this.dRng = { mut: Rng.fromSeed(seed, 'diag-mut' + x), drift: Rng.fromSeed(seed, 'diag-drift' + x), slot: Rng.fromSeed(seed, 'diag-slot' + x), seed, salt: x };
    }
    return this.dRng;
  }
  private diagOn() { return BIO_DIAG.mutation !== 'normal' || BIO_DIAG.drift !== 'normal'; }
  private rSlot(seed: string) { return this.diagOn() ? this.diagR(seed).slot : this.r(seed); }
  /** S12.33 'fixed'：物理時刻で固定したイベント列（次のイベントの時刻と番号）。状態・小刻みの長さに依存しない流れから作る */
  private fixedEv: { next: number; k: number; times: Rng } | null = null;
  /** S12.33 診断の記録（保存しない・計算に使わない）。刻みごとに 0 から */
  stepDiag = { h2SupplyMol: 0, h2AllocMol: 0, h2ConsMol: 0, co2StarvedSub: 0, nsub: 0, pLeftFrac: 1, fixedEvents: 0, mutants: 0, driftKills: 0, birthsMol: 0, n1Kills: 0, n1KillMol: 0, n1ById: new Map<number, [number, number]>() };
  /** S12.36 診断（BIO_DIAG.trace）：N < 1 の決定論的な除去の記録（計算に使わない） */
  private traceN1(j: number, B: number, c: number) {
    const D = this.stepDiag, mol = B * this.area[c]; D.n1Kills++; D.n1KillMol += mol;
    if (!BIO_DIAG.trace) return;
    const id = this.idOf(j), x = D.n1ById.get(id); if (x) { x[0]++; x[1] += mol; } else D.n1ById.set(id, [1, mol]);
  }
  private saveRng() { if (this.rng) { const s = this.rng.state(); for (let i = 0; i < 4; i++) this.ledger[LG.RNG + i] = s[i]; } }
  private gauss(r: Rng) { const u = Math.max(1e-12, r.next()), v = r.next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

  // ───────── 系統の記録 ─────────
  /** 新しい系統の遺伝の部品（newRecord と setSlot の受け渡し用） */
  private nCp = new Uint8Array(G); private nQ = new Float32Array(G); private nTr = new Float32Array(NT);
  /** 計算中の系統 k に、記録の行 row と、nCp・nQ の遺伝の部品を入れ、表現型（traits）を計算する */
  private setSlot(k: number, row: number, mode: number) {
    this.slot[k] = row; this.mode[k] = mode; this.lastCause[k] = 0;
    this.gcp.set(this.nCp, k * G); this.gq.set(this.nQ, k * G);
    phenotype(this.gcp, this.gq, k * G, mode, this.traits, k * NT);
  }
  private newRecord(parent: number, t: number, cell: number, mode: number, tr: ArrayLike<number>, hyp: number): number {
    let row = this.regCount;
    if (row >= this.regMax && this.reference) {
      // 参照計算：古い記録を消さない（祖先・水平伝播の相手を失わない）。枠を倍にし、上限なら明示的に止める
      if (this.regMax >= this.regLimit) throw new CapacityExhausted('registry', this.regLimit);
      this.growReg(Math.min(this.regLimit, 2 * this.regMax));
    }
    if (row >= this.regMax) { row = this.prune(); if (row < 0) return -1; } else this.ledger[LG.REG_COUNT] = row + 1;
    const id = ++this.ledger[LG.NEXT_ID];
    const R = this.reg, o = row * RK;
    R.fill(0, o, o + RK);
    R[o] = id; R[o + 1] = parent; R[o + 2] = t; R[o + 3] = cell; R[o + 4] = mode;
    for (let i = 0; i < NT; i++) R[o + RC.TR + i] = tr[i] ?? 0;
    R[o + RC.EXT] = -1; R[o + RC.HYP] = hyp; R[o + RC.MERGED] = -1;
    for (let g = 0; g < G; g++) { R[o + RC.GCP + g] = this.nCp[g]; R[o + RC.GQ + g] = this.nQ[g]; }
    return row;
  }
  /** 記録がいっぱいのとき：生きている系統の祖先でない、絶滅した古い記録を1つ消す。消した行を返す */
  /**
   * 消してよい記録の候補をまとめて探し、1つずつ使う（Phase 2-7：以前は新しい系統を作るたびに 4096 件を調べていた）。
   * 候補（絶滅していて、子が無く、生きている系統の祖先でない）は、あとから候補でなくなることは無い
   * （絶滅した系統に子はできず、新しい系統は生きている系統の子なので祖先の関係は変わらない）
   */
  private pruneQueue: number[] = [];
  private prune(): number {
    while (this.pruneQueue.length) { const r = this.pruneQueue.pop()!; if (r < this.regCount && this.reg[r * RK + RC.EXT] >= 0) return r; }
    const R = this.reg, cnt = this.regCount, keep = new Set<number>();
    const byId = new Map<number, number>();
    for (let i = 0; i < cnt; i++) byId.set(R[i * RK], i);
    for (let j = 0; j < this.cap; j++) {
      let row = this.slot[j];
      while (row >= 0 && !keep.has(row)) { keep.add(row); const p = R[row * RK + 1]; row = p > 0 ? (byId.get(p) ?? -1) : -1; }
    }
    // 子のいる記録は残す（系統樹がつながるように）
    const hasChild = new Set<number>();
    for (let i = 0; i < cnt; i++) { const p = R[i * RK + 1]; if (p > 0) hasChild.add(p); }
    const cand: number[] = [];
    for (let i = 0; i < cnt; i++) if (!keep.has(i) && R[i * RK + RC.EXT] >= 0 && !hasChild.has(R[i * RK])) cand.push(i);
    if (!cand.length) return -1;
    cand.sort((x, y) => R[x * RK + RC.EXT] - R[y * RK + RC.EXT] || x - y); // 古い絶滅から
    const take = cand.slice(0, 256);
    this.pruneQueue = take.slice(1).reverse(); // pop で古い順に出る
    return take[0];
  }
  /** 系統 j の形質（traits）から遺伝の部品を作り直す（テスト・道具用：形質を直接書いたあとに呼ぶ。Phase 2-12A） */
  syncGenomeFromTraits(j: number) {
    genomeFromTraits(this.traits, j * NT, this.mode[j], this.gcp, this.gq, j * G);
    phenotype(this.gcp, this.gq, j * G, this.mode[j], this.traits, j * NT);
    const row = this.slot[j]; if (row < 0) return;
    for (let g = 0; g < G; g++) { this.reg[row * RK + RC.GCP + g] = this.gcp[j * G + g]; this.reg[row * RK + RC.GQ + g] = this.gq[j * G + g]; }
  }
  /** 系統 j の遺伝の部品を書きかえたあとに表現型（traits）と記録を計算し直す（テスト・道具用） */
  syncPhenotype(j: number) {
    phenotype(this.gcp, this.gq, j * G, this.mode[j], this.traits, j * NT);
    const row = this.slot[j]; if (row < 0) return;
    for (let g = 0; g < G; g++) { this.reg[row * RK + RC.GCP + g] = this.gcp[j * G + g]; this.reg[row * RK + RC.GQ + g] = this.gq[j * G + g]; }
  }
  /**
   * 容量を nc に広げる（参照計算。Phase 2-12A S12.4）。系統 j は同じ枠 j のまま、セル×系統の並び c·cap + j を c·nc + j に移すだけで、
   * 量・遺伝の部品・記録・乱数は変えない（tests/phase212a-reference.test.ts で、最初から大きな容量の計算と全部の量が一致することを確かめる）
   */
  private grow(nc: number) {
    const oc = this.cap, n = this.n;
    if (!(nc > oc)) return;
    // 判定は何も確保・置換しない前に行う（S12.10、チャッピーの S12.9 レビュー項目1：拒否したときに系統ごとの配列だけ新しい大きさになり、cap が旧いままになるのを防ぐ）。
    // 確保の前の見積もりの判定で、実際の確保の失敗（JavaScript の致命的なメモリ不足）を捕まえられる保証ではない
    if (!this.sp) {
      // 容量に比例する配列の見積もりを上限と比べる（S12.8。S12.9：拡張の間は旧い配列が生きたまま新しい配列を確保するので、旧＋新の同時の大きさで保守的に判定する）
      const est = capBytes(n, oc, false) + capBytes(n, nc, false);
      if (est > this.memLimit) throw new CapacityExhausted('memory', this.memLimit, 'dense', est);
    }
    const ext = <A extends Int32Array | Float32Array | Uint8Array>(a: A, per: number, fillv = 0): A => { const b = new (a.constructor as new (k: number) => A)(nc * per); if (fillv) b.fill(fillv); b.set(a); return b; };
    this.slot = ext(this.slot, 1, -1); this.traits = ext(this.traits, NT); this.gcp = ext(this.gcp, G); this.gq = ext(this.gq, G); this.mode = ext(this.mode, 1); this.lastCause = ext(this.lastCause, 1);
    if (this.sp) {
      // 疎な格納：系統 j は同じ枠 j のまま（行の中身は変えない）。作業の行だけ広げる（ふだんは全部 0）
      this.rowB = new Float64Array(nc); this.rowG = new Float32Array(nc); this.rowF = new Float32Array(nc);
      for (const L of this.layers) { L.bio = this.rowB; L.growth = this.rowG; L.fit = this.rowF; }
    } else {
      const lay = <A extends Float64Array | Float32Array>(a: A): A => { const b = new (a.constructor as new (k: number) => A)(n * nc); for (let c = 0; c < n; c++) b.set(a.subarray(c * oc, c * oc + oc), c * nc); return b; };
      for (const L of this.layers) { L.bio = lay(L.bio); L.growth = lay(L.growth); L.fit = lay(L.fit); }
    }
    this.ensureScratch(nc);
    this.cap = nc; this.grows++;
    this.useLayer(this.layer);
  }
  /** 系統ごとの作業用の配列（既定 CAP_MAX）を nc 以上にする（中身は写す） */
  private ensureScratch(nc: number) {
    if (nc <= this.sMu.length) return;
    const up = <A extends Float64Array | Uint8Array | Int8Array>(a: A, per = 1): A => { const b = new (a.constructor as new (k: number) => A)(nc * per); b.set(a); return b; };
    this.pB1 = up(this.pB1); this.pInt = up(this.pInt); this.pSR = up(this.pSR); this.pKc = up(this.pKc); this.pSh = up(this.pSh, NP); this.pCap = up(this.pCap); this.pLim = up(this.pLim); this.pNN = up(this.pNN); this.pNS = up(this.pNS);
    this.sMu = up(this.sMu); this.sWt = up(this.sWt); this.sFit = up(this.sFit); this.sDth = up(this.sDth); this.sCause = up(this.sCause);
  }
  /** 記録の枠を広げる（参照計算・大きな保存の読み込み。行の中身・番号は変えない） */
  private growReg(rows: number) {
    if (!(rows > this.regMax)) return;
    if (rows * RK > this.reg.length) { const r = new Float64Array(rows * RK); r.set(this.reg); this.reg = r; }
    this.regMax = rows;
  }
  rowOf(j: number) { return this.slot[j]; }
  idOf(j: number) { return this.slot[j] >= 0 ? this.reg[this.slot[j] * RK] : 0; }

  /** 最初の自己複製系をつくる（生命エンジンの誕生のしきい値を超えたとき）。創始の炭素はセルの有機物から取る */
  /** S12.36 診断：直前の found の創始の量（mol C/m²。計算に使わない） */
  lastFoundB0 = 0;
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
    this.lastFoundB0 = B0; // S12.36 診断の記録（計算に使わない）
    if (!(B0 > 0)) return -1;
    genomeFromTraits(tr, 0, metabolism, this.nCp, this.nQ, 0);
    phenotype(this.nCp, this.nQ, 0, metabolism, tr, 0);
    const row = this.newRecord(0, t, cell, metabolism, tr, hyp);
    if (row < 0) return -1;
    this.setSlot(j, row, metabolism);
    this.curJ = j; this.curH = 0;
    if (this.sp) {
      // 疎な格納：作業の行にこのセルの系統 j の量を集めて、同じ計算をしてから戻す（S12.8）
      const S = this.sB[this.layer]; this.curO = 0; this.rowB[j] = S.get(cell, j);
      try { this.consumeOrganics(cell, B0, env, B0); } finally { S.set(cell, j, this.rowB[j]); this.rowB[j] = 0; }
      return j;
    }
    this.curO = cell * this.cap;
    this.consumeOrganics(cell, B0, env, B0); // 有機物 B0 mol C をそのままバイオマスへ（余りは水・H₂ で合わせる）
    return j;
  }

  private freeSlot(seed: string, newMode = -1) {
    if (this.reference) {
      // 参照計算：まとめ・除去・拒否をしない。空きが無ければ容量を倍にする（上限を超えるなら明示的に止める）
      for (let j = 0; j < this.cap; j++) if (this.slot[j] < 0) return j;
      if (this.cap >= this.capLimit) throw new CapacityExhausted('lineage', this.capLimit);
      const j0 = this.cap;
      this.grow(Math.min(this.capLimit, 2 * this.cap));
      return j0;
    }
    const lim = Math.min(this.cap, this.slotLimit);
    for (let j = 0; j < lim; j++) if (this.slot[j] < 0) return j;
    // 満杯のときの探索（まとめる組の全ペア探索は容量の 2 乗に比例する）の時間を測る（S12.4：時間が容量に比例するとは仮定せず計測で確かめる）
    const tS = performance.now(); Biosphere.prof.slotCalls++;
    try { return this.fullSlot(seed, newMode); } finally { Biosphere.prof.slot += performance.now() - tS; }
  }
  private fullSlot(seed: string, newMode: number) {
    // 空きが無い：近い形質の2系統をまとめる、それでも無ければ最も少ない希少な系統を消す（遺伝的浮動として）
    // まとめてよいのは、同じ場所に住んでいる（少ない方の生息セルがすべて多い方と重なる）近い系統だけ。隔離された集団はまとめない
    const tot = this.totals(), root = this.roots();
    let a = -1, b = -1, dmin = Infinity;
    for (let i = 0; i < this.cap; i++) for (let k = i + 1; k < this.cap; k++) {
      if (!this.mergeable(i, k, root)) continue;
      let d = 0; for (let x = 0; x < NT; x++) d += Math.abs(this.traits[i * NT + x] - this.traits[k * NT + x]);
      if (d >= dmin || d >= 0.25) continue;
      const [bg, sm] = tot[i] >= tot[k] ? [i, k] : [k, i];
      let overlap = true;
      overlap = this.inside(sm, bg);
      if (!overlap) continue;
      dmin = d; a = i; b = k;
    }
    if (a >= 0) {
      const [big, small] = tot[a] >= tot[b] ? [a, b] : [b, a];
      this.mergeInto(small, big);
      this.extinguish(small, 4, this.idOf(big));
      return small;
    }
    // 消す候補は、系統の数がいちばん多い代謝の型の中から（新しい系統と同じ型が最多ならその型から）。少ない代謝の型が上限で消されないように（Phase 2-5）
    const cnt = new Array(MODE_COUNT).fill(0); for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) cnt[this.mode[j]]++;
    let top = 0; for (let m = 1; m < MODE_COUNT; m++) if (cnt[m] > cnt[top]) top = m;
    if (newMode >= 0 && cnt[newMode] === cnt[top]) top = newMode;
    let s = -1, sm = Infinity;
    for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0 && this.mode[j] === top && tot[j] < sm) { sm = tot[j]; s = j; }
    const individuals = sm / BIO_PARAMS.UNIT;
    if (s >= 0 && individuals < 1e6 && this.rSlot(seed).next() < Math.exp(-individuals / 1e5)) {
      if (this.sp) for (let l = 0; l < 3; l++) { const L = this.layers[l], S = this.sB[l]; for (let c = 0; c < this.n; c++) { const p = S.find(c, s); if (p >= 0) { L.necro[c] += S.val[c][p]; S.removeAt(c, p); } } }
      else for (const L of this.layers) for (let c = 0; c < this.n; c++) { L.necro[c] += L.bio[c * this.cap + s]; L.bio[c * this.cap + s] = 0; }
      this.capDrop = true; this.extinguish(s, CAUSE_CAPDROP, -1); this.capDrop = false;
      return s;
    }
    // それでも空かなければ、いちばん多い型のいちばん少ない系統を、同じ型でいちばん形質の近い系統にまとめる（バイオマスは保存。Phase 2-5：
    // 以前は空きが無いと新しい系統を作れず、代謝の多様化が止まっていた）
    // まとめる相手は、少ない系統の住むセルをすべて含む系統だけ（隔離された集団はまとめない）。少ない順に相手を探す
    const order: number[] = []; for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0 && this.mode[j] === top) order.push(j);
    order.sort((x, y) => tot[x] - tot[y]);
    for (let oi = 0; oi < Math.min(6, order.length); oi++) {
      const sj = order[oi];
      let near = -1, dn = Infinity;
      for (let j = 0; j < this.cap; j++) {
        if (j === sj || this.slot[j] < 0 || !this.mergeable(j, sj, root)) continue;
        if (!this.inside(sj, j)) continue;
        let d = 0; for (let x = 0; x < NT; x++) d += Math.abs(this.traits[j * NT + x] - this.traits[sj * NT + x]);
        if (d < dn && d < 0.25) { dn = d; near = j; } // 最初の探索と同じ形質の距離の上限（S12.2：以前は最後の手段に上限が無かった）
      }
      if (near >= 0) {
        const s = sj;
        this.mergeInto(s, near);
        this.extinguish(s, 4, this.idOf(near));
        return s;
      }
    }
    this.ledger[LG.CAPFULL]++; // 上限で新しい系統を作れなかった回数
    return -1;
  }

  /**
   * まとめてよい2系統か（Phase 2-12A の修正 S12.1・再修正 S12.2）：同じ代謝の型・部品のコピー数がすべて同じ・部品の質の差が Q_MERGE 以下・
   * 同じ創始の系統の子孫で、直近の祖先も同じ（兄弟、または親と子）。品質の違う系統・別の枝の系統は生きていればまとめない。
   * 注意（S12.3、チャッピーの S12.2 再レビュー項目2）：これでも近似で、遺伝情報を厳密には保存しない。質の差 Q_MERGE 以下の違い・親子や兄弟の区別は、まとめると失われる（バイオマスと元素は保存する）。
   * 以前（S12.1）は創始とコピー数だけを見て、質や直近の祖先の違う系統をまとめていた
   */
  private mergeable(i: number, k: number, root: Float64Array) {
    if (!(this.slot[i] >= 0 && this.slot[k] >= 0 && this.mode[i] === this.mode[k] && root[i] > 0 && root[i] === root[k])) return false;
    if (!sameCopies(this.gcp, i * G, k * G) || maxQualityDiff(this.gq, i * G, k * G) > Q_MERGE) return false;
    const ri = this.slot[i] * RK, rk = this.slot[k] * RK, pi = this.reg[ri + RC.PARENT], pk = this.reg[rk + RC.PARENT];
    return (pi > 0 && pi === pk) || pi === this.reg[rk + RC.ID] || pk === this.reg[ri + RC.ID];
  }
  /** 計算中の系統ごとの、創始の系統の番号（記録の親をたどる。生きている系統の祖先の記録は消さないので途切れない。途切れたら 0 = まとめない） */
  private roots() {
    const R = this.reg, byId = new Map<number, number>(), out = new Float64Array(this.cap);
    for (let i = 0; i < this.regCount; i++) byId.set(R[i * RK], i);
    for (let j = 0; j < this.cap; j++) {
      if (this.slot[j] < 0) continue;
      let cur = this.reg[this.slot[j] * RK], guard = 0, ok = true;
      while (guard++ < this.regMax) { const row = byId.get(cur); if (row === undefined) { ok = false; break; } const p = R[row * RK + 1]; if (!(p > 0)) break; cur = p; }
      out[j] = ok ? cur : 0;
    }
    return out;
  }
  /** 系統 sm の住む（層・セル）がすべて系統 bg の住む所に含まれるか（隔離された集団はまとめない） */
  private inside(sm: number, bg: number) {
    if (this.sp) { for (const S of this.sB) for (let c = 0; c < this.n; c++) if (S.get(c, sm) > 0 && !(S.get(c, bg) > 0)) return false; return true; }
    for (const L of this.layers) for (let c = 0; c < this.n; c++) if (L.bio[c * this.cap + sm] > 0 && !(L.bio[c * this.cap + bg] > 0)) return false;
    return true;
  }
  /** 系統 s の量をすべて系統 big に移す（どの層も） */
  private mergeInto(s: number, big: number) {
    if (this.sp) { for (const S of this.sB) for (let c = 0; c < this.n; c++) { const p = S.find(c, s); if (p < 0) continue; const v = S.val[c][p]; S.removeAt(c, p); S.set(c, big, S.get(c, big) + v); } return; }
    for (const L of this.layers) for (let c = 0; c < this.n; c++) { L.bio[c * this.cap + big] += L.bio[c * this.cap + s]; L.bio[c * this.cap + s] = 0; }
  }
  private extinguish(j: number, cause: number, mergedInto: number) {
    const row = this.slot[j]; if (row < 0) return;
    const o = row * RK;
    this.reg[o + RC.EXT] = this.reg[o + RC.EXT] >= 0 ? this.reg[o + RC.EXT] : this.lastT; this.reg[o + RC.CAUSE] = cause; this.reg[o + RC.MERGED] = mergedInto;
    this.reg[o + RC.AB] = 0;
    this.ledger[LG.EXT_TOTAL]++; // 記録を閉じた系統の累計（自然の絶滅＋計算の都合のまとめ・除去。S12.3：自然の絶滅は summary の extinctNatural = 累計 − まとめた − 枠で除いた で別に数える。記録の上限で古い記録を消しても数え続ける）
    // 上限の影響の検証：上限で消した・まとめた系統の、年齢の合計と存在量の最大（大きな系統が消されていないかを見る）
    if (cause === 4) { this.ledger[LG.MERGES]++; this.ledger[LG.MERGE_PEAK] = Math.max(this.ledger[LG.MERGE_PEAK], this.reg[o + RC.PEAK]); }
    else if (cause === CAUSE_CAPDROP && this.capDrop) { this.ledger[LG.CAPDROPS]++; this.ledger[LG.DROP_AGE] += this.lastT - this.reg[o + RC.BORN]; this.ledger[LG.DROP_PEAK] = Math.max(this.ledger[LG.DROP_PEAK], this.reg[o + RC.PEAK]); }
    this.slot[j] = -1;
  }
  /** 直前の刻みの時刻（Phase 2-11：保存→復元で同じ記録になるよう台帳に置く。刻みの外で絶滅を記録するときに使う） */
  private get lastT() { return this.ledger[LG.LAST_T]; }
  private set lastT(v: number) { this.ledger[LG.LAST_T] = v; }
  private curJ = 0;
  private curH = 0;
  private curSubH = 0; // S12.33 診断の記録用（小刻みの長さ。計算には使わない）
  private h2Rate: Float64Array = new Float64Array(0);
  private cred: Float64Array = new Float64Array(0);
  private h2Left: Float64Array = new Float64Array(0);
  private delta: Float64Array = new Float64Array(0);

  /** 系統ごとの全球の量（mol C） */
  totals() {
    const t = new Float64Array(this.cap);
    if (this.sp) { for (const S of this.sB) for (let c = 0; c < this.n; c++) { const a = this.area[c], ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) if (vl[q] > 0) t[ix[q]] += vl[q] * a; } return t; }
    for (const L of this.layers) for (let c = 0; c < this.n; c++) { const a = this.area[c], o = c * this.cap; for (let j = 0; j < this.cap; j++) if (L.bio[o + j] > 0) t[j] += L.bio[o + j] * a; }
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
    // 酸素の毒性：溶けた O₂ が多いほど、酸素への耐性の低い系統は死ぬ（活性酸素）。海では堆積物の中の酸素の無い所に一部が逃げられる（3割：仮定）
    const o2c = this.o2[c] / (Math.max(1e-3, e.depth[c]) * 1000);
    const oxD = BIO_PARAMS.OX_TOX * (o2c / (o2c + BIO_PARAMS.K_OXTOX)) * (1 - tr[o + T.o2tol]) * (isSea(e, c) ? 0.7 : 1);
    // 結果は使い回す（呼ぶ側はすぐ読む。Phase 2-7：毎回の生成をやめてガベージコレクションを減らす）
    const r = this.sEnvFit; r.fit = fit; r.stress = stress; r.uv = uvD; r.dry = dry; r.ox = oxD;
    return r;
  }
  private sEnvFit = { fit: 0, stress: 0, uv: 0, dry: false, ox: 0 };

  /** 形質から決まる速さ（トレードオフ：どの形質にもコストがある） */
  kinetics(j: number) { return kineticsOf(this.traits, j * NT, this.mode[j], this.gcp, this.gq, j * G); }

  // ───────── 1刻み ─────────
  step(years: number, t: number, e: BioEnv) {
    this.lastT = t;
    if (years <= 0) return;
    { const D = this.stepDiag; D.h2SupplyMol = 0; D.h2AllocMol = 0; D.h2ConsMol = 0; D.co2StarvedSub = 0; D.nsub = 0; D.pLeftFrac = 1; D.fixedEvents = 0; D.mutants = 0; D.driftKills = 0; D.birthsMol = 0; D.n1Kills = 0; D.n1KillMol = 0; D.n1ById.clear(); } // S12.33 診断の記録（計算に使わない）
    this.pruneQueue.length = 0; // 刻みの境で空にする（保存→復元しても同じ記録を消すように）
    const P = BIO_PARAMS;
    this.useLayer(0);
    const live: number[] = []; for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) live.push(j);
    // 死骸と DOC の分解（生き物がいなくても進む）
    if (live.length === 0 && !this.anyMatter() && !e.feProd?.some(x => x > 0)) { this.record(t, e); this.detectEvents(t, e, years); return; }
    // 小刻みは物理的な時間で決める（Phase 2-6）：h ≤ SUB_H（31,250 年）。刻みが 62,500 年でも 25万年でも 100万年でも
    // 同じ長さの小刻みになり、競争・選択・変異・浮動・拡散が刻みの長さによらない（以前は最大8回で、h が刻みに比例していた）
    const nsub = Math.max(1, Math.ceil(years / P.SUB_H - 1e-9));
    const h = years / nsub;
    let kin = live.map(j => this.kinetics(j));
    for (const k of Object.keys(this.rates) as (keyof Biosphere['rates'])[]) this.rates[k] = 0;
    // 表示用の増える速さ・適応（保存しない）は刻みごとに 0 から計算する（S12.5、レビュー項目3：以前は、拡散で来た・その場で消えた系統の枠に前の刻みの値が残り、
    // 保存→再開した計算と表示が違った。科学計算には使っていない値なので結果は変わらない）
    if (this.sp) for (let l = 0; l < 3; l++) { this.sG[l].clearAll(); this.sF[l].clearAll(); }
    else for (const L of this.layers) { L.growth.fill(0); L.fit.fill(0); }
    let births = new Float64Array(this.cap);
    this.co2Left = e.co2Mol !== undefined ? 0.5 * e.co2Mol : Infinity; this.co2Start = this.co2Left; this.pLeft = e.pMol !== undefined ? e.pMol : Infinity; this.pStart = this.pLeft; this.co2Cred = 0; this.co2RetRate = 0; this.wAutoAcc = 0; this.wAutoPrev = 0; // 刻みの中だけで使う（保存しない）。 1刻みに正味で取れるのは大気＋海の炭素の半分まで（環境は刻みの境でしか更新されないため）
    const envs = this.layerEnvs(e);
    this.co2Diag.start = this.co2Left; this.co2Diag.starved = 0; this.co2Diag.nsub = nsub;
    { const D = this.stepDiag; D.h2SupplyMol = 0; D.h2AllocMol = 0; D.h2ConsMol = 0; D.co2StarvedSub = 0; D.nsub = nsub; D.pLeftFrac = 1; D.fixedEvents = 0; D.mutants = 0; D.driftKills = 0; D.birthsMol = 0; D.n1Kills = 0; D.n1KillMol = 0; D.n1ById.clear(); this.curSubH = h; }
    if (this.o2Prod.length !== this.n) { this.o2Prod = new Float32Array(this.n); this.o2Cons = new Float32Array(this.n); }
    this.o2Prod.fill(0); this.o2Cons.fill(0);
    for (let s = 0; s < nsub; s++) {
      births.fill(0);
      if (this.co2Left <= 0) this.co2Diag.starved++;
      // 前の小刻みに呼吸・分解・メタンの光分解で戻った CO₂ の速さ（mol/年）と、独立栄養の生物の取り込みの重みの合計（Phase 2-9）
      if (s > 0) this.co2RetRate = this.co2Cred / h;
      this.co2Cred = 0;
      this.wAutoPrev = this.wAutoAcc; this.wAutoAcc = 0;
      this.chemSupply(envs[0], h);
      let t0 = performance.now();
      // 層ごとの活動しているセル（生き物のいるセル）だけを計算する（疎な計算：Phase 2-6）
      const acts = [0, 1, 2].map(l => this.activeCells(l, envs[l], live));
      this.allocateH2(envs, acts, live);
      for (let l = 0; l < 3; l++) {
        if (l > 0 && !this.layerUsed(l, envs[l])) continue;
        this.supplyCredits(envs, h, l);
        this.useLayer(l);
        const el = envs[l];
        if (this.sp) { const pos = this.livePos(live); for (const c of acts[l]) this.cellStepSp(c, h, live, pos, kin, el, births); }
        else for (const c of acts[l]) this.cellStep(c, h, live, kin, el, births);
        Biosphere.prof.cell += performance.now() - t0; t0 = performance.now();
        this.decompose(h, el);
        this.mixOcean(el);
        if (l === 0) this.exchangeO2(h, el);
        this.settleCredits(l, envs);
        Biosphere.prof.dec += performance.now() - t0; t0 = performance.now();
        this.disperse(h, live, el);
        this.drift(live, e.seed);
        Biosphere.prof.disp += performance.now() - t0; t0 = performance.now();
      }
      this.useLayer(0);
      this.ocean3(h, envs);
      // 変異は小刻みごと（物理的な時間 h あたりの確率）。新しい系統は次の小刻みから競争に加わる
      for (const j of live) this.stepDiag.birthsMol += births[j]; // S12.33 診断の記録：総生産（成長の合計、mol C。変異の供給の元）
      if (BIO_DIAG.mutation === 'normal' || BIO_DIAG.mutation === 'indep') this.mutate(h, t - years + (s + 1) * h, live, kin, births, e);
      else if (BIO_DIAG.mutation === 'fixed') this.fixedEvents(t - years + s * h, t - years + (s + 1) * h, live, e);
      if (births.length !== this.cap) births = new Float64Array(this.cap); // 参照計算で容量を広げたとき（次の小刻みから使う。中身は小刻みの最初に 0 にする）
      // 絶滅の判定も小刻みごと（空いた枠を次の変異が使う順序が、刻みの長さによらないように）
      this.lastT = t - years + (s + 1) * h;
      live.length = 0; for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) live.push(j);
      this.bookkeep(live);
      this.lastT = t;
      if (s < nsub - 1) {
        live.length = 0; for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) live.push(j);
        kin = live.map(j => this.kinetics(j));
      }
      Biosphere.prof.rest += performance.now() - t0;
    }
    const t1 = performance.now();
    this.co2Diag.end = this.co2Left;
    { const D = this.stepDiag; D.co2StarvedSub = this.co2Diag.starved; D.h2ConsMol = -this.rates.h2; /* この時点の rates は刻みの合計（mol）。負の符号で消費を正に */ D.pLeftFrac = Number.isFinite(this.pStart) && this.pStart > 0 ? this.pLeft / this.pStart : 1; }
    for (let c = 0; c < this.n; c++) { this.o2Prod[c] /= years; this.o2Cons[c] /= years; }
    live.length = 0; for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) live.push(j);
    this.bookkeep(live);
    for (const k of Object.keys(this.rates) as (keyof Biosphere['rates'])[]) this.rates[k] /= years;
    const sm = this.summary(false); // 1刻みに1回だけまとめる
    this.record(t, e, sm); // 速さ（/年）にしてから記録する
    this.detectEvents(t, e, years, sm);
    Biosphere.prof.rest += performance.now() - t1;
    this.saveRng();
  }

  /**
   * 化学の量の小刻みごとの補給（Phase 2-7：100万年の刻みで光合成が広がらなかった原因）。
   * 生命エンジンの化学（火山の H₂S・熱水の NH₃）は環境の1刻みに1回だけ計算され、たまりは「できる速さ ÷ 分解の速さ」の釣り合いになる。
   * 生物圏は小刻みごとにこのたまりしか使えなかったため、1年あたりに使える H₂S・NH₃ が刻みの長さに反比例していた
   * （100万年の刻みは 25万年の 1/4）。有機物（prodOrgC）と同じく、小刻み h のあいだにできて分解される前の分を、
   * 小刻みごとに化学の量へ足す（化学の台帳では分解して環境へ返した分を取り戻す形：元素は保存）。
   */
  private chemSupply(e: BioEnv, h: number) {
    const A = e.amounts, n = this.n;
    for (let c = 0; c < n; c++) {
      const a = e.area[c];
      for (let q = 0; q < 2; q++) {
        const prod = q === 0 ? e.prodS[c] : e.prodN[c]; if (!(prod > 0)) continue;
        const idx = q === 0 ? I_H2S : I_NH3, i = c * S_COUNT + idx, atoms = q === 0 ? H2S : NH3;
        const x = prod * h * decayShare(A[i], prod, h);
        if (!(x > 0)) continue;
        this.add(LG.ENV_TAKE, atoms, x * a); this.toChem(e, atoms, x * a); A[i] += x;
        if (q === 1) this.pending.nsrc += x * a; // S11.2：熱水の N₂ の還元でできた NH₃（環境の元素の台帳でも大気 → 海へ動かす）
      }
    }
  }

  /** 層 l を使うか（深層・堆積物は海があるときだけ） */
  private layerUsed(l: number, el: BioEnv) {
    if (l === 0) return true;
    for (let c = 0; c < this.n; c++) if (el.kind[c] !== WATER_DRY) return true;
    return false;
  }

  /** 疎な格納：系統の枠 j の live の中の位置（無ければ −1）。live は j の昇順 */
  private livePosBuf = new Int32Array(0);
  private livePos(live: number[]) {
    if (this.livePosBuf.length < this.cap) this.livePosBuf = new Int32Array(this.cap);
    const pos = this.livePosBuf; pos.fill(-1);
    for (let i = 0; i < live.length; i++) pos[live[i]] = i;
    return pos;
  }
  /** 生き物のいるセル（どれかの系統の量が 0 より大きい）。前回いて今回いないセルは表示用の値を 0 にする */
  private activeCells(l: number, el: BioEnv, live: number[]) {
    const L = this.layers[l], out: number[] = [];
    if (this.sp) {
      const pos = this.livePos(live), S = this.sB[l];
      for (let c = 0; c < this.n; c++) {
        let any = false;
        if (l === 0 || el.kind[c] !== WATER_DRY) { const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) if (pos[ix[q]] >= 0 && vl[q] > 0) { any = true; break; } }
        if (any) { out.push(c); L.wasAct[c] = 1; }
        else if (L.wasAct[c]) { L.wasAct[c] = 0; this.sG[l].clearRow(c); this.sF[l].clearRow(c); }
      }
      return out;
    }
    for (let c = 0; c < this.n; c++) {
      let any = false;
      if (l === 0 || el.kind[c] !== WATER_DRY) for (const j of live) if (L.bio[c * this.cap + j] > 0) { any = true; break; }
      if (any) { out.push(c); L.wasAct[c] = 1; }
      else if (L.wasAct[c]) { L.wasAct[c] = 0; for (let j = 0; j < this.cap; j++) { L.growth[c * this.cap + j] = 0; L.fit[c * this.cap + j] = 0; } }
    }
    return out;
  }

  /** H₂ の全球の上限を、水素を食べる系統のいる場所（どの層でも）に、その量に比例して配る（その場の供給を超えない） */
  private allocateH2(envs: BioEnv[], acts: number[][], live: number[]) {
    let autoSum = 0;
    for (let l = 0; l < 3; l++) {
      const L = this.layers[l]; L.h2Rate.fill(0);
      if (this.sp) {
        const pos = this.livePos(live), S = this.sB[l];
        for (const c of acts[l]) { let b = 0; const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) { const j = ix[q]; if (pos[j] >= 0 && USES_H2[this.mode[j]]) b += vl[q]; } L.h2Rate[c] = b; autoSum += b * envs[l].area[c]; }
      } else for (const c of acts[l]) { let b = 0; for (const j of live) if (USES_H2[this.mode[j]]) b += L.bio[c * this.cap + j]; L.h2Rate[c] = b; autoSum += b * envs[l].area[c]; }
    }
    const cap = envs[0].h2Cap;
    for (let l = 0; l < 3; l++) {
      const L = this.layers[l];
      for (const c of acts[l]) L.h2Rate[c] = autoSum > 0 ? Math.min(envs[l].h2Supply[c], cap * L.h2Rate[c] / autoSum) : 0;
      // S12.33 診断の記録（計算には使わない）：活動しているセルの H₂ の供給と割り当て（mol、小刻みの長さを掛けて合計）
      for (const c of acts[l]) { this.stepDiag.h2SupplyMol += envs[l].h2Supply[c] * envs[l].area[c] * this.curSubH; this.stepDiag.h2AllocMol += L.h2Rate[c] * envs[l].area[c] * this.curSubH; }
      L.h2Left.set(L.h2Rate);
    }
  }

  /**
   * 酸化剤（O₂・硝酸・硫酸）の補給（Phase 2-6）：深層は表層の水との入れかわり（TAU_VENT）、堆積物は上の水からの拡散（K_SED）で、
   * 小刻みのあいだ続けて補給される。たまっている量を使い切った分は、この補給（上限 = 上の水の濃さ × 入れかわる水の量）から使い、
   * 使った分を上の層（深層の O₂ は表層を通して大気）から取る（settleCredits）。cred は層ごとに [O₂, 硝酸, 硫酸] × セル
   */
  private supplyCredits(envs: BioEnv[], h: number, layer: number) {
    // 補給の上限は、上流に実際にある量を超えない（Phase 2-6 の検証で修正：以前は硫酸・硝酸の不足分を「環境から」取っており、
    // ただで現れた酸化剤が有機物を分解して O₂ の消費を肩代わりし、大気の O₂ が際限なく増えた）
    // - 深層：O₂ は大気と釣り合った表層の水の濃さ × 入れかわる水（大気が支える）。硝酸・硫酸は表層にある量まで
    // - 堆積物：上の水の濃さ × K_SED·h、ただし上の水にある量 ＋（深層の上なら）深層の補給の残りまで
    const P = BIO_PARAMS, n = this.n, L0 = this.layers[0], L1 = this.layers[1], L2 = this.layers[2];
    if (layer === 1) {
      L1.cred.fill(0);
      const eqC = P.HENRY_O2 * 1e-3 * (envs[0].gas?.o2 ?? 0) * 1000; // mol/m³
      for (let c = 0; c < n; c++) {
        if (envs[1].kind[c] === WATER_DRY) continue;
        const hs = Math.max(1e-3, envs[0].depth[c]), q = envs[1].depth[c] / P.TAU_VENT * h; // 入れかわる水の柱の高さ m（小刻みの合計）
        L1.cred[c] = Math.max(eqC, L0.o2[c] / hs) * q;
        L1.cred[n + c] = Math.min(L0.no3[c] / hs * q, L0.no3[c]); L1.cred[2 * n + c] = Math.min(L0.so4[c] / hs * q, L0.so4[c]);
      }
    } else if (layer === 2) {
      L2.cred.fill(0);
      const eqC = P.HENRY_O2 * 1e-3 * (envs[0].gas?.o2 ?? 0) * 1000;
      for (let c = 0; c < n; c++) {
        if (envs[2].kind[c] === WATER_DRY) continue;
        const deep = envs[1].kind[c] !== WATER_DRY, up = deep ? L1 : L0, hu = Math.max(1e-3, deep ? envs[1].depth[c] : envs[0].depth[c]), q = P.K_SED * h;
        const capO2 = deep ? up.o2[c] + L1.cred[c] : Infinity; // 浅い海の表層は大気と釣り合う
        L2.cred[c] = Math.min(Math.max(deep ? 0 : eqC, up.o2[c] / hu) * q, capO2);
        L2.cred[n + c] = Math.min(up.no3[c] / hu * q, up.no3[c] + (deep ? L1.cred[n + c] : 0));
        L2.cred[2 * n + c] = Math.min(up.so4[c] / hu * q, up.so4[c] + (deep ? L1.cred[2 * n + c] : 0));
      }
    }
  }
  /** 補給の上限のうち使った分を上流から取る：まず上の層のたまり、残りは深層の補給と同じ元（O₂ は表層を通して大気、硝酸・硫酸は表層のたまり） */
  private settleCredits(l: number, envs: BioEnv[]) {
    if (l === 0) return;
    const n = this.n, U = this.used, P = this.layers;
    for (let c = 0; c < n; c++) for (let k = 0; k < 3; k++) {
      const x = U[k * n + c]; if (!(x > 0)) continue;
      U[k * n + c] = 0;
      const deepUp = l === 2 && envs[1].kind[c] !== WATER_DRY, up = deepUp ? P[1] : P[0];
      const arr = k === 0 ? up.o2 : k === 1 ? up.no3 : up.so4;
      const take = Math.min(arr[c], x); arr[c] -= take;
      let rest = x - take;
      if (rest > 0 && deepUp) { P[1].cred[k * n + c] = Math.max(0, P[1].cred[k * n + c] - rest); } // 深層の補給の残りを使う
      if (rest > 0 && k > 0) { const a0 = k === 1 ? P[0].no3 : P[0].so4, t0 = Math.min(a0[c], rest); a0[c] -= t0; rest -= t0; }
      if (rest > 0) {
        if (k === 0) this.env('O2', -rest * envs[0].area[c]);
        else if (k === 1) { this.add(LG.ENV_TAKE, A_NO3, rest * envs[0].area[c]); this.pending.nfb += rest * envs[0].area[c]; } // 上限で抑えているので、ふつうは 0（丸めの誤差）。S11.3：環境の元素の台帳でも大気の N₂ から取る
        else this.env('SO4', -rest * envs[0].area[c]);
      }
    }
  }
  /** 酸化剤 k（0 O₂・1 硝酸・2 硫酸）のセル c で使える量（たまり＋補給の残り） */
  private avail(k: number, c: number) { const arr = k === 0 ? this.o2 : k === 1 ? this.no3 : this.so4; return arr[c] + (this.layer > 0 ? this.cred[k * this.n + c] : 0); }
  /** 酸化剤 k を x だけ使う（たまりから先に、残りは補給から） */
  private draw(k: number, c: number, x: number) {
    if (!(x > 0)) return;
    if (k === 0) this.o2Cons[c] += x;
    const arr = k === 0 ? this.o2 : k === 1 ? this.no3 : this.so4;
    const fromPool = Math.min(arr[c], x); arr[c] -= fromPool;
    const rest = x - fromPool;
    if (rest > 0 && this.layer > 0) { const i = k * this.n + c, use = Math.min(rest, this.cred[i]); this.cred[i] -= use; this.used[i] += use; }
  }
  private used = new Float64Array(0);

  /**
   * 層ごとの環境（Phase 2-6）。表層は水深 H_SURF までの水（陸・湖・浅い海はそのまま）。
   * 深層：水温は深層の水ができる高緯度の冷たい海の水温（海の面積で最も冷たい 15% の平均、凍る温度以上）、光・紫外線なし、海流なし。
   * 堆積物：間隙水 SED_H、水温は上の水と同じ、鉱物の表面が多い、光は浅い海だけ（exp(−水深/20 m)）、熱水の H₂ はここへ。
   * 熱水の二価鉄は海底の水（深層、浅い海では表層）へ
   */
  private layerEnvs(e: BioEnv): BioEnv[] {
    const n = this.n, P = BIO_PARAMS;
    if (this.used.length !== 3 * n) this.used = new Float64Array(3 * n);
    if (!this.envBuf || this.envBuf.n !== n) {
      const f32 = () => new Float32Array(n), f64 = () => new Float64Array(n);
      this.envBuf = { n, d0: f32(), k1: new Uint8Array(n), k2: new Uint8Array(n), T1: f32(), d1: f32(), d2: f32(), par2: f32(), min2: f32(), zero32: f32(), zero64: f64(), h0: f64(), h2s: f64(), c0: f64(), c2: f64(), fe0: f64(), fe1: f64(), riv: new Int32Array(n).fill(-1) };
    }
    const B = this.envBuf;
    // 深層の水温：海の最も冷たい 15%（面積）の表層水温の平均
    const sea: number[] = []; for (let c = 0; c < n; c++) if (isSea(e, c)) sea.push(c);
    sea.sort((x, y) => e.T[x] - e.T[y]);
    let A = 0; for (const c of sea) A += e.area[c];
    let acc = 0, ts = 0, ta = 0; for (const c of sea) { if (acc > 0.15 * A) break; const tc = Math.max(271.35, e.T[c]); ts += tc * e.area[c]; ta += e.area[c]; acc += e.area[c]; }
    const Tdeep = ta > 0 ? ts / ta : 275;
    const vent = e.h2Vent;
    for (let c = 0; c < n; c++) {
      const s = isSea(e, c), D = e.depth[c];
      B.d0[c] = s ? Math.min(D, P.H_SURF) : D;
      const deep = s && D > P.H_SURF;
      B.k1[c] = deep ? WATER_OCEAN : WATER_DRY; B.d1[c] = deep ? D - P.H_SURF : 0; B.T1[c] = deep ? Math.min(Math.max(271.35, e.T[c]), Tdeep) : e.T[c];
      B.k2[c] = s ? WATER_OCEAN : WATER_DRY; B.d2[c] = P.SED_H;
      B.par2[c] = s && D <= P.H_SURF ? e.par[c] * Math.exp(-D / 20) * (e.kind[c] === WATER_ICE ? 0.05 : 1) : 0;
      B.min2[c] = 1;
      const v = vent ? vent[c] : 0;
      B.h0[c] = s && vent ? Math.max(0, e.h2Supply[c] - v) : e.h2Supply[c];
      B.h2s[c] = s ? v : 0;
      B.c0[c] = s && vent ? Math.max(0, e.h2Conc[c] - v / P.KP_H2 / 1000) : e.h2Conc[c];
      B.c2[c] = s ? v / P.KP_H2 / 1000 : 0;
      const f = e.feProd ? e.feProd[c] : 0;
      B.fe0[c] = deep ? 0 : f; B.fe1[c] = deep ? f : 0;
    }
    const zero = () => {};
    const e0: BioEnv = { ...e, depth: B.d0, h2Supply: B.h0, h2Conc: B.c0, feProd: B.fe0 };
    const base = { ...e, par: B.zero32, uv: B.zero32, current: null, riverEnd: B.riv, prodOrgC: B.zero64, prodN: B.zero64, prodS: B.zero64, so4Prod: B.zero64, chemGive: zero, chemTake: zero };
    const e1: BioEnv = { ...base, kind: B.k1, depth: B.d1, T: B.T1, amounts: this.layers[1].amt!, h2Supply: B.zero64, h2Conc: B.zero64, feProd: B.fe1, mineral: e.mineral };
    const e2: BioEnv = { ...base, kind: B.k2, depth: B.d2, T: B.T1, amounts: this.layers[2].amt!, h2Supply: B.h2s, h2Conc: B.c2, feProd: B.zero64, mineral: B.min2, par: B.par2 };
    return [e0, e1, e2];
  }
  private envBuf: { n: number; d0: Float32Array; k1: Uint8Array; k2: Uint8Array; T1: Float32Array; d1: Float32Array; d2: Float32Array; par2: Float32Array; min2: Float32Array; zero32: Float32Array; zero64: Float64Array; h0: Float64Array; h2s: Float64Array; c0: Float64Array; c2: Float64Array; fe0: Float64Array; fe1: Float64Array; riv: Int32Array } | null = null;

  /**
   * 層のあいだの物質の移動（Phase 2-6）：
   * - 表層 ⇄ 深層：水の入れかわり（TAU_VENT）で、溶けた物質（DOC・酢酸・硫酸・二価鉄・O₂・硝酸・NH₃・H₂S）と生き物の濃さが近づく（2つの箱の厳密解で、量は保存）。
   *   深層で分解されてできた栄養（NH₃・硝酸）が表層へ戻る（栄養の再循環）
   * - 水 ⇄ 堆積物：溶けた物質は拡散（K_SED）で、生き物は再懸濁・沈降（TAU_SED_BIO）でゆっくり入れかわる
   * - 酸化鉄の粒子は小刻みのうちに海底へ沈む
   * 死骸の沈降は decompose の中（分解と競う）
   */
  private ocean3(h: number, envs: BioEnv[]) {
    const P = BIO_PARAMS, n = this.n, L = this.layers;
    const fBio = 1 - Math.exp(-h / P.TAU_SED_BIO);
    let o2Net = 0;
    for (let c = 0; c < n; c++) {
      const hasDeep = envs[1].kind[c] !== WATER_DRY, hasSed = envs[2].kind[c] !== WATER_DRY;
      const a = envs[0].area[c];
      // 海が浅くなった・陸になったセル：無くなった層（深層・堆積物）の中身を表層（陸では陸の水）へ移す
      // （Phase 2-6 の検証で修正：以前は無くなった層に生き物・O₂・栄養が取り残され、計算されないまま数えられていた）
      if (!hasDeep) this.collapseLayer(1, c, a, envs[0]);
      if (!hasSed) { this.collapseLayer(2, c, a, envs[0]); continue; }
      if (hasDeep) {
        const hs = Math.max(1e-3, envs[0].depth[c]), hd = envs[1].depth[c];
        const k = (hd / P.TAU_VENT) * (1 / hs + 1 / hd), g = Math.exp(-k * h), fs = hs / (hs + hd);
        const mix = (x: Float64Array, y: Float64Array) => { const M = x[c] + y[c]; if (!(M > 0)) return; const xs = M * fs + (x[c] - M * fs) * g; x[c] = xs; y[c] = M - xs; };
        mix(L[0].doc, L[1].doc); mix(L[0].ace, L[1].ace); mix(L[0].so4, L[1].so4); mix(L[0].fe2, L[1].fe2); mix(L[0].no3, L[1].no3);
        // O₂ は気体：表層は大気とすぐ（約1年）釣り合うので、深層は「大気と釣り合った表層の水」との入れかわり（TAU_VENT）で釣り合いへ近づく。
        // 差は表層を通して大気と出し入れする（2つの箱の混合では、長い小刻みのあいだに表層が何度も大気と釣り合うことを表せないため）
        const eqD = P.HENRY_O2 * 1e-3 * (envs[0].gas?.o2 ?? 0) * hd * 1000;
        const dO2 = (L[1].o2[c] - eqD) * (1 - Math.exp(-h / P.TAU_VENT));
        if (dO2 !== 0) { L[1].o2[c] -= dO2; o2Net += dO2 * a; }
        if (this.sp) { const S0 = this.sB[0], S1 = this.sB[1]; for (const j of this.unionRow(S0, S1, c)) if (this.slot[j] >= 0) { const x = S0.get(c, j), M = x + S1.get(c, j); if (M > 0) { const xs = M * fs + (x - M * fs) * g; S0.set(c, j, xs); S1.set(c, j, M - xs); } } }
        else for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) { const o = c * this.cap + j; const M = L[0].bio[o] + L[1].bio[o]; if (M > 0) { const xs = M * fs + (L[0].bio[o] - M * fs) * g; L[0].bio[o] = xs; L[1].bio[o] = M - xs; } }
        // 化学の量（表層は生命エンジンの化学、深層は生物圏の中）：NH₃・H₂S・有機物
        this.mixChem(c, a, envs[0], L[1].amt!, fs, g);
        // 酸化鉄の粒子は海底へ
        if (L[0].fe3[c] > 0) { L[2].fe3[c] += L[0].fe3[c]; L[0].fe3[c] = 0; }
        if (L[1].fe3[c] > 0) { L[2].fe3[c] += L[1].fe3[c]; L[1].fe3[c] = 0; }
      } else if (L[0].fe3[c] > 0) { L[2].fe3[c] += L[0].fe3[c]; L[0].fe3[c] = 0; }
      // 堆積物 ⇄ 海底の水
      const W = hasDeep ? L[1] : L[0], hw = Math.max(1e-3, hasDeep ? envs[1].depth[c] : envs[0].depth[c]), hz = P.SED_H;
      const k2 = P.K_SED * (1 / hw + 1 / hz), g2 = Math.exp(-k2 * h), fw = hw / (hw + hz);
      const mix2 = (x: Float64Array, y: Float64Array) => { const M = x[c] + y[c]; if (!(M > 0)) return; const xs = M * fw + (x[c] - M * fw) * g2; x[c] = xs; y[c] = M - xs; };
      mix2(W.doc, L[2].doc); mix2(W.ace, L[2].ace); mix2(W.so4, L[2].so4); mix2(W.fe2, L[2].fe2); mix2(W.o2, L[2].o2); mix2(W.no3, L[2].no3);
      if (hasDeep) { for (const s of MIX_SP) { const i = c * S_COUNT + s, x = L[1].amt!, y = L[2].amt!, M = x[i] + y[i]; if (M > 0) { const xs = M * fw + (x[i] - M * fw) * g2; x[i] = xs; y[i] = M - xs; } } }
      else this.mixChem(c, a, envs[0], L[2].amt!, fw, g2);
      if (this.sp) {
        const SW = this.sB[hasDeep ? 1 : 0], S2 = this.sB[2];
        for (const j of this.unionRow(SW, S2, c)) if (this.slot[j] >= 0) {
          const x = SW.get(c, j), y = S2.get(c, j);
          if (x > 0 || y > 0) { const d = (x - y) * fBio * 0.5; SW.set(c, j, x - d); S2.set(c, j, y + d); }
        }
      } else for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) {
        const o = c * this.cap + j, x = W.bio[o], y = L[2].bio[o];
        if (x > 0 || y > 0) { const d = (x - y) * fBio * 0.5; W.bio[o] = x - d; L[2].bio[o] = y + d; }
      }
    }
    if (o2Net !== 0) this.env('O2', o2Net);
  }
  /** 疎な格納：2 つの格納の行 c の系統の枠の和集合（j の昇順。書きかえる前に写す） */
  private unionBuf: number[] = [];
  private unionRow(A: SparseRows, B: SparseRows, c: number) {
    const out = this.unionBuf; out.length = 0;
    const ia = A.idx[c], ib = B.idx[c], na = A.len[c], nb = B.len[c];
    let p = 0, q = 0;
    while (p < na || q < nb) {
      if (q >= nb || (p < na && ia[p] < ib[q])) out.push(ia[p++]);
      else if (p >= na || ib[q] < ia[p]) out.push(ib[q++]);
      else { out.push(ia[p]); p++; q++; }
    }
    return out;
  }
  /** 層 l（1 深層・2 堆積物）のセル c の中身をすべて表層へ移す（量は保存。化学の量は生命エンジンの化学へ返す） */
  private collapseLayer(l: number, c: number, a: number, e0: BioEnv) {
    const L = this.layers[l], T0 = this.layers[0];
    let any = false;
    if (this.sp) { const S = this.sB[l], S0 = this.sB[0]; const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) { const j = ix[q]; S0.set(c, j, S0.get(c, j) + vl[q]); any = true; } S.clearRow(c); }
    else for (let j = 0; j < this.cap; j++) { const o = c * this.cap + j; if (L.bio[o] !== 0) { T0.bio[o] += L.bio[o]; L.bio[o] = 0; any = true; } }
    for (const k of ['doc', 'ace', 'so4', 'h2loc', 'necro', 'fe2', 'fe3', 'o2', 'no3'] as const) { const x = L[k][c]; if (x !== 0) { T0[k][c] += x; L[k][c] = 0; any = true; } }
    if (L.bif[c] !== 0) { T0.bif[c] += L.bif[c]; L.bif[c] = 0; }
    const amt = L.amt!;
    for (let s = 0; s < S_COUNT; s++) {
      const i = c * S_COUNT + s, x = amt[i]; if (x === 0) continue;
      amt[i] = 0; e0.amounts[i] += x; this.toChem(e0, SPECIES[s].atoms, x * a); any = true;
    }
    if (any) L.wasAct[c] = 1; // 表示用の値を次の小刻みで 0 にする
  }
  /** 表層（生命エンジンの化学の量）と、生物圏の中の化学の量 dst のあいだで NH₃・H₂S・有機物を混ぜる（fs：表層の体積の割合、g：残る割合） */
  private mixChem(c: number, a: number, e0: BioEnv, dst: Float64Array, fs: number, g: number) {
    const A = e0.amounts;
    for (const s of MIX_SP) {
      const i = c * S_COUNT + s, M = A[i] + dst[i]; if (!(M > 0)) continue;
      const xs = M * fs + (A[i] - M * fs) * g, d = A[i] - xs; // d > 0：表層 → 下へ
      if (d === 0) continue;
      const at = SPECIES[s].atoms;
      if (d > 0) { A[i] -= d; dst[i] += d; this.fromChem(e0, at, d * a); }
      else { A[i] -= d; dst[i] += d; this.toChem(e0, at, -d * a); }
    }
  }

  /** 硫酸は海の中でよく混ざっている（滞留時間が混合の時間 約千年より長い）とし、海のセルで面積の重みで平らにする */
  private mixOcean(e: BioEnv) {
    // 硫酸・酢酸・二価鉄・O₂ は海の中でよく混ざっているとする（どれも滞留時間が海の混合 約千年より長い。仮定）
    // 層ごとに混ぜる（表層は表層どうし、深層は深層どうし、堆積物は混ぜない：Phase 2-6）
    if (this.layer === 2) return;
    const sea = (c: number) => this.layer === 0 ? isSea(e, c) : e.kind[c] !== WATER_DRY;
    let ar = 0; const tot = [0, 0, 0, 0, 0], arrs = [this.so4, this.ace, this.fe2, this.o2, this.no3];
    for (let c = 0; c < this.n; c++) if (sea(c)) { const a = e.area[c] * Math.max(1e-3, e.depth[c]); ar += a; for (let k = 0; k < 5; k++) tot[k] += arrs[k][c] * e.area[c]; }
    if (!(ar > 0)) return;
    // 量は水の深さに比例して配る（濃さが一様）
    for (let c = 0; c < this.n; c++) if (sea(c)) { const f = Math.max(1e-3, e.depth[c]) / ar; for (let k = 0; k < 5; k++) arrs[k][c] = tot[k] * f; }
  }

  private anyMatter() { for (const L of this.layers) for (let c = 0; c < this.n; c++) if (L.doc[c] > 0 || L.ace[c] > 0 || L.necro[c] > 0 || L.so4[c] > 0 || L.h2loc[c] > 0 || L.fe2[c] > 0 || L.fe3[c] > 0 || L.o2[c] > 0 || L.no3[c] > 0) return true; return false; }

  /**
   * 1つのセルの個体群（小刻み h 年）。系統 j のバイオマス B について
   *   dB/dt = min(μ·B, Y·s − m·B) − δ·B
   * （μ：資源が十分なときの増える速さ、s：配分された基質の供給 mol/m²/年、Y：収率、m：維持、δ：死亡）を厳密に解く：
   * 資源が十分なあいだは指数的に増え、B が Y·s/(μ+m) に達すると資源で制限され、B∞ = Y·s/(m+δ) へ近づく（どの刻みの長さでも安定）。
   * 供給は「取り込みの能力（μ·B/Y × 取り込みの形質）」に比例して分ける（小刻みごとに配分し直すので、効率のよい系統が増える＝選択）
   */
  /**
   * 疎な格納の cellStep（S12.8）：セル c の行の中で live にいる系統（j の昇順）だけを作業の行（長さ cap）に集め、密な格納と同じ cellStep を
   * その系統の並び（liveC）と速さ（kinC）で呼び、終わったら行へ戻す。密な格納の cellStep は live の全系統を回して量 0 の系統を飛ばすので、
   * 量 0 でない系統を同じ順番で回すこの計算と演算の順番が同じになる（量 0 の系統の和への寄与 +0 は値を変えない）
   */
  private liveC: number[] = []; private kinC: ReturnType<Biosphere['kinetics']>[] = [];
  private cellStepSp(c: number, h: number, live: number[], pos: Int32Array, kin: ReturnType<Biosphere['kinetics']>[], e: BioEnv, births: Float64Array) {
    const l = this.layer, S = this.sB[l], SG = this.sG[l], SF = this.sF[l], rb = this.rowB, rg = this.rowG, rf = this.rowF;
    const lc = this.liveC, kc = this.kinC; lc.length = 0; kc.length = 0;
    { const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) { const j = ix[q], i = pos[j]; if (i < 0) continue; lc.push(j); kc.push(kin[i]); rb[j] = vl[q]; } }
    for (const j of lc) { rg[j] = SG.get(c, j); rf[j] = SF.get(c, j); }
    this.spClear = false;
    try { this.cellStep(c, h, lc, kc, e, births); }
    finally {
      for (const j of lc) { S.set(c, j, rb[j]); SG.set(c, j, rg[j]); SF.set(c, j, rf[j]); rb[j] = 0; rg[j] = 0; rf[j] = 0; }
    }
    // 量の合計が 0 以下のセル：密な格納は live の全系統の表示用の値を 0 にする
    if (this.spClear) { SG.filterRow(c, j => pos[j] < 0); SF.filterRow(c, j => pos[j] < 0); }
  }
  private spClear = false;
  private cellStep(c: number, h: number, live: number[], kin: ReturnType<Biosphere['kinetics']>[], e: BioEnv, births: Float64Array) {
    const o = this.sp ? 0 : c * this.cap;
    this.curO = o;
    let Btot = 0; for (const j of live) Btot += this.bio[o + j];
    if (!(Btot > 0)) { if (this.sp) this.spClear = true; for (const j of live) { this.growth[o + j] = 0; this.fit[o + j] = 0; } return; }
    // 収容力（密度の効果）は代謝の型ごと（生産者と分解者は同じ「すきま」を取り合わない：捕食・ウイルスは型ごとに効くとする。Phase 2-5）
    const Bm = this.sBm; Bm.fill(0); for (const j of live) Bm[this.mode[j]] += this.bio[o + j];
    const P = BIO_PARAMS, a = e.area[c], depthL = Math.max(1e-3, e.depth[c]) * 1000, A = e.amounts, base = c * S_COUNT;
    // 供給の速さ（mol/m²/年）：たまっている量をこの小刻みで使える分 + その場でできる速さ
    let orgStock = this.doc[c]; for (let q = 0; q < ORG.length; q++) orgStock += A[base + ORG[q]] * ORG_C[q];
    // その場でできる量のうち、この小刻みのあいだに分解されてしまう分だけを「先に取れる」とする（長く残る分は、すでにたまっている量に入っている）
    const orgRate = orgStock / h + e.prodOrgC[c] * decayShare(orgStock, e.prodOrgC[c], h);
    const h2Rate = this.h2Rate[c];
    const nCap = (A[base + I_NH3] + this.no3[c]) / BIO.N, pCap = e.phosphate[c] * depthL / BIO.P * (Number.isFinite(this.pStart) && this.pStart > 0 ? Math.max(0, Math.min(1, this.pLeft / this.pStart)) : Number.isFinite(this.pStart) ? 0 : 1), sCap = (A[base + I_H2S] + this.so4[c]) / BIO.S; // 栄養で作れるバイオマス（mol C/m²）
    // 濃さ：たまっている量 ＋ この小刻みにできて分解される前の量（できる速さだけで、たまりが無い場所でも 0 にしない）
    const orgConc = orgRate * h / depthL, h2Conc = e.h2Conc[c] + this.h2loc[c] / depthL;
    const aceConc = this.ace[c] / depthL, h2sConc = A[base + I_H2S] / depthL, so4Conc = this.so4[c] / depthL;
    const fe2Conc = this.fe2[c] / depthL, fe3Conc = this.fe3[c] / depthL, o2Conc = this.o2[c] / depthL;
    const nh4Conc = A[base + I_NH3] / depthL, no3Conc = this.no3[c] / depthL;
    // 深層・堆積物：酸化剤は補給される（たまりが少なくても、補給の濃さで速さを決める）
    const o2Eff = this.layer > 0 ? Math.max(o2Conc, this.avail(0, c) / depthL / Math.max(1, h)) : o2Conc;
    const no3Eff = this.layer > 0 ? Math.max(no3Conc, this.avail(1, c) / depthL / Math.max(1, h)) : no3Conc;
    const so4Eff = this.layer > 0 ? Math.max(so4Conc, this.avail(2, c) / depthL / Math.max(1, h)) : so4Conc;
    // 熱力学の制限（Jin & Bethke 2003：F = 1 − exp((ΔG + ΔG_min)/(χRT))）。酢酸生成・メタン生成は、産物がたまり H₂ が薄いと進まない
    let needTh = false; for (const j of live) if ((this.mode[j] === 1 || this.mode[j] === 2) && this.bio[o + j] > 0) { needTh = true; break; }
    const th = needTh ? this.thermo(c, e, h2Conc, aceConc) : TH_ONE;
    // この刻みに CO₂ を使った分だけ、大気と海の CO₂ は減っている（環境は刻みの境でしか更新されないので、残りの割合で分圧を下げる。Phase 2-9：
    // 以前は残りが 0 になるまで分圧はそのままで、0 になった小刻みで独立栄養の生物が一斉に増えられなくなり、光合成の生物が絶滅していた）
    // 使い切っても、呼吸・分解で戻る CO₂（前の小刻みの速さ × 小刻み）の分の分圧は残る
    const pco2 = (e.gas?.co2 ?? 0.1) * (this.co2Start > 0 && Number.isFinite(this.co2Start) ? Math.max(0, Math.min(1, Math.max(this.co2Left, this.co2RetRate * h) / this.co2Start)) : 1);
    const fCO2 = pco2 / (pco2 + BIO_PARAMS.K_CO2);
    // 光：年平均の日射のうち光合成に使える分（光合成をする生物は水の表層の光の届く層に住むとする）。氷の下は 5%（仮定）
    const kd = e.kind[c];
    const light = (e.par[c] / (e.par[c] + P.PAR_K)) * (kd === WATER_ICE ? 0.05 : 1);
    const L = live.length;
    const mu = this.sMu.length >= L ? this.sMu : (this.sMu = new Float64Array(this.cap));
    const wt = this.sWt, fitv = this.sFit, dth = this.sDth, cause = this.sCause;
    const W = this.sW; W.fill(0); // 0〜4：1回目の代謝の重み、5〜9：2回目の代謝の重み（たまりごと）
    let wAll = 0;
    const WX = this.sWX; WX.fill(0); const Wm = this.sWm; Wm.fill(0);
    for (let i = 0; i < L; i++) {
      mu[i] = 0; wt[i] = 0;
      const j = live[i], B = this.bio[o + j]; if (!(B > 0)) continue;
      // 局所でごくわずか（セルの 10⁻⁹ 未満）になった系統は、その場の競争で消えたとする（計算の集約。死骸へ）
      if (B < 1e-9 * Btot) { this.necro[c] += B; this.bio[o + j] = 0; continue; }
      const kx = kin[i], f = this.envFit(j, c, e), md = this.mode[j];
      const photo = md === 3 || md === 5;
      // 光合成：電子供与体の濃さ。水を分解する形質の割合だけ、水（いつも十分）から電子を取れる
      const donor = Math.max(h2Conc, 4 * h2sConc, 0.5 * fe2Conc);
      const conc = md === 0 ? orgConc : md === 1 ? h2Conc * th.aceto : md === 2 ? Math.max(h2Conc * th.methH, P.ACE_EQ * aceConc * th.methA)
        : photo ? (1 - kx.ox) * donor + kx.ox * 1e-3 : md === 4 ? Math.min(orgConc + aceConc, 2 * so4Eff)
        : md === 6 ? Math.min(orgConc + aceConc, 0.25 * fe3Conc) : md === 7 ? Math.min(orgConc + aceConc, o2Eff)
        : md === 8 ? Math.min(nh4Conc, 0.5 * o2Eff)
        : Math.min(orgConc + aceConc, 1.25 * no3Eff) * P.K_DEN_O2 / (P.K_DEN_O2 + o2Conc); // 脱窒は O₂ があると抑えられる
      const fL = photo ? light : 1;
      // CO₂ を固定する代謝は、CO₂ が少ないと遅くなり、この刻みに使える CO₂ を使い切ると止まる（大気＋海の炭素を超えて取らない）
      const fC = AUTO_CO2[md] ? fCO2 : 1;
      mu[i] = kx.rmax * f.fit * fL * fC * conc / (kx.K + conc);
      wt[i] = (mu[i] + kx.maint) * B / kx.Y * (1 + 3 * this.traits[j * NT + T.upt]);
      const eq = POOL_EQ[md], off = PHASE1[md] ? 0 : NP; for (let p = 0; p < NP; p++) if (eq[p] > 0) W[off + p] += wt[i];
      wAll += wt[i]; Wm[md] += wt[i]; if (md === 4 || md >= 6) WX[md] += wt[i];
      if (AUTO_CO2[md]) this.wAutoAcc += wt[i] * a;
      fitv[i] = f.fit; dth[i] = kx.death + f.stress + f.uv + f.ox;
      cause[i] = f.dry ? 5 : photo && light < 0.05 ? 8 : f.ox > Math.max(kx.death, f.uv, f.stress) ? 9 : f.stress > Math.max(kx.death, f.uv) ? 1 : f.uv > kx.death ? 6 : 7;
    }
    const nutCap = Math.min(nCap, pCap, sCap);
    const rate = this.sRate;
    let newB = 0, deadB = 0;
    for (let phase = 1; phase <= 2; phase++) {
      // たまりの供給の速さ（mol/m²/年）。2回目は、1回目の代謝が作った H₂・酢酸・硫酸を含めて計算し直す（その場の受け渡し）
      if (phase === 1) { rate[PO] = orgRate; rate[PH] = h2Rate + this.h2loc[c] / h; rate[PA] = this.ace[c] / h; rate[PS] = A[base + I_H2S] / h; rate[PF] = this.fe2[c] / h; rate[PN] = A[base + I_NH3] / h; }
      else {
        let st = this.doc[c]; for (let q = 0; q < ORG.length; q++) st += A[base + ORG[q]] * ORG_C[q];
        rate[PO] = Math.min(orgRate, st / h + e.prodOrgC[c] * decayShare(st, e.prodOrgC[c], h));
        rate[PH] = this.h2Left[c] + this.h2loc[c] / h; rate[PA] = this.ace[c] / h; rate[PS] = A[base + I_H2S] / h; rate[PF] = this.fe2[c] / h; rate[PN] = A[base + I_NH3] / h;
      }
      // Phase 2-12A：栄養（N・S）の取り合いを公平にする。以前は系統の並び順に N・S を先取りでき、先に計算された系統が
      // この場の NH₃ を使い切ると、後の系統（より環境に合っていても）は増えられなかった（並び順の偏り）。
      // 先にすべての系統の必要量を計算し、足りないときは同じ割合 φ で配る
      const undec = h > 0 ? Math.min(1, P.NECRO_TAU / h * (1 - Math.exp(-h / P.NECRO_TAU))) : 1;
      let needN = 0, needS = 0;
      const pB1 = this.pB1, pInt = this.pInt, pSR = this.pSR, pKc = this.pKc, pCap = this.pCap, pLim = this.pLim, pNN = this.pNN, pNS = this.pNS;
      for (let i = 0; i < L; i++) {
        pLim[i] = -1;
        const j = live[i], B0 = this.bio[o + j]; if (!(B0 > 0) || !(wt[i] > 0)) continue;
        const md = this.mode[j]; if (PHASE1[md] !== (phase === 1)) continue;
        const kx = kin[i], eq = POOL_EQ[md], sh = this.sSh, off = phase === 1 ? 0 : NP;
        let sRate = 0;
        // 1回目の代謝は、たまりを1回目と2回目の代謝の重みの比で分けた分だけ使い、2回目の代謝は残りを2回目どうしで分ける（どちらも先に取る有利は無い）
        for (let p = 0; p < NP; p++) { sh[p] = eq[p] > 0 ? rate[p] * wt[i] / Math.max(1e-300, phase === 1 ? W[p] + W[NP + p] : W[off + p]) * eq[p] : 0; sRate += sh[p]; }
        // 酸化剤で上限：硫酸 1 mol で有機物 2 mol C、Fe(III) 4 mol で 1 mol C、O₂ 1 mol で 1 mol C（同じ酸化剤を使う系統で重みの比で分ける）
        if (md === 4) sRate = Math.min(sRate, 2 * (this.avail(2, c) / h) * wt[i] / Math.max(1e-300, WX[4]));
        else if (md === 6) sRate = Math.min(sRate, 0.25 * (this.fe3[c] / h) * wt[i] / Math.max(1e-300, WX[6]));
        else if (md === 7) sRate = Math.min(sRate, (this.avail(0, c) / h) * wt[i] / Math.max(1e-300, WX[7] + WX[8]));
        else if (md === 8) sRate = Math.min(sRate, 0.5 * (this.avail(0, c) / h) * wt[i] / Math.max(1e-300, WX[7] + WX[8]));
        else if (md === 9) sRate = Math.min(sRate, 1.25 * (this.avail(1, c) / h) * wt[i] / Math.max(1e-300, WX[9]));
        // 光合成：水から取れる分だけ電子供与体が少なくて済む（水を分解する形質 1 なら電子供与体は要らない）
        if (md === 3 || md === 5) sRate = kx.ox >= 0.999 ? 1e300 : sRate / (1 - kx.ox);
        // CO₂ の供給で上限（Phase 2-9）：この刻みに残っている CO₂ と、呼吸・分解で戻る速さを、独立栄養の生物の取り込みの重みで分ける。
        // CO₂ が足りないとき、生物は供給で支えられる量（B∞ = Y·s/(m+δ)）へ近づく（以前は使い切った小刻みに一斉に増えられなくなり、絶滅した）
        if (AUTO_CO2[md] && Number.isFinite(this.co2Left) && this.wAutoPrev > 0) {
          const sup = (Math.max(0, this.co2Left) / h + this.co2RetRate) * wt[i] * a / this.wAutoPrev / a; // mol C/m²/年
          sRate = Math.min(sRate, sup / Math.max(1e-30, kx.Y));
        }
        // 栄養（N・P・S）は死骸の分解（約30年）でくり返し使われるので、上限は「その場にいられる量」にかける
        const capShare = B0 + nutCap * (wt[i] / Math.max(1e-300, wAll));
        const Bmd = Bm[md], Kc = Math.min(P.KCAP * B0 / Math.max(1e-300, Bmd) + Math.max(0, P.KCAP - Bmd) * wt[i] / Math.max(1e-300, Wm[md]), capShare);
        const r = solvePop(B0, mu[i], kx.maint, dth[i], kx.Y * sRate, h, Kc);
        for (let p = 0; p < NP; p++) this.pSh[i * NP + p] = sh[p];
        pB1[i] = r.B1; pInt[i] = r.intB; pSR[i] = sRate; pKc[i] = Kc; pCap[i] = capShare; pLim[i] = r.limited ? 1 : 0;
        const gross = Math.max(0, r.B1 - B0) + dth[i] * r.intB * undec;
        pNN[i] = gross * BIO.N * (1 - kx.nfix); pNS[i] = gross * BIO.S; needN += pNN[i]; needS += pNS[i];
      }
      const availN0 = A[base + I_NH3] + this.no3[c], availS0 = A[base + I_H2S] + this.so4[c];
      const phiN = needN > availN0 && needN > 0 ? Math.max(0, availN0 / needN) : 1, phiS = needS > availS0 && needS > 0 ? Math.max(0, availS0 / needS) : 1;
      for (let i = 0; i < L; i++) {
        if (pLim[i] < 0) continue;
        const j = live[i], B0 = this.bio[o + j];
        const md = this.mode[j];
        const kx = kin[i], sh = this.sSh;
        for (let p = 0; p < NP; p++) sh[p] = this.pSh[i * NP + p]; // 先の計算で残した基質の割合
        let sRate = pSR[i];
        const Kc = pKc[i], capShare = pCap[i];
        const r = { limited: pLim[i] === 1 };
        let B1 = pB1[i], intB = pInt[i];
        // CO₂ の上限は、前の系統・セルが使った後の残りで確かめ直す（CO₂ は全体で共有。先に計算した上限のままだと使い切って次の小刻みに一斉に止まる。Phase 2-9 の扱いを保つ）
        if (AUTO_CO2[md] && Number.isFinite(this.co2Left) && this.wAutoPrev > 0) {
          const sup = (Math.max(0, this.co2Left) / h + this.co2RetRate) * wt[i] / this.wAutoPrev;
          const cap = sup / Math.max(1e-30, kx.Y);
          if (cap < sRate) {
            sRate = cap;
            const r2 = solvePop(B0, mu[i], kx.maint, dth[i], kx.Y * sRate, h, Kc);
            B1 = r2.B1; intB = r2.intB; r.limited = r2.limited;
          }
        }
        { const phi = Math.min(pNN[i] > 0 ? phiN : 1, pNS[i] > 0 ? phiS : 1);
          if (phi < 1) { if (B1 > B0) B1 = B0 + phi * (B1 - B0); intB *= phi; cause[i] = 2; } } // 死亡・維持（∫B）も φ で縮む：既知の問題（docs/LIFE_ENGINE.md）。2-12B で刻みの中の N・S の供給と合わせて直す
        // 収容力（密度）で頭打ちのとき：増える分は密度に応じた死亡（ウイルス・捕食など）で入れかわる。生産と基質の消費は μ で続く
        //（Phase 2-5：以前は頭打ちになると消費が死亡の分だけになり、酸素の多い海で有機物が分解されずにたまり続けた）
        let extraTurn = 0;
        const capped = Kc > 0 && B1 >= 0.999 * Kc && mu[i] > 0;
        // N・S の正確な確認（上の公平な配分の後の、丸めの安全のため）：このセルの NH₃・H₂S で足りる分しか作れない（窒素固定の形質の割合は大気の N₂ から取れる）
        for (let q = 0; q < 2; q++) {
          const f = q === 0 ? BIO.N * (1 - kx.nfix) : BIO.S, avail = q === 0 ? A[base + I_NH3] + this.no3[c] : A[base + I_H2S] + this.so4[c];
          const need = (Math.max(0, B1 - B0) + dth[i] * intB * undec) * f;
          if (need > avail && need > 0) {
            const phi = Math.max(0, avail / need);
            if (B1 > B0) B1 = B0 + phi * (B1 - B0);
            intB *= phi;
            cause[i] = 2;
          }
        }
        if (capped) {
          extraTurn = Math.max(0, Math.min(mu[i] * intB, kx.Y * sRate * h - kx.maint * intB) - (Math.max(0, B1 - B0) + dth[i] * intB));
          // 入れかわった分のうち分解しきれない死骸に入る N・S が、この場に残っている量を超えないように
          for (let q = 0; q < 2; q++) {
            const f = q === 0 ? BIO.N * (1 - kx.nfix) : BIO.S, avail = q === 0 ? A[base + I_NH3] + this.no3[c] : A[base + I_H2S] + this.so4[c];
            const used0 = (Math.max(0, B1 - B0) + dth[i] * intB * undec) * f;
            const room = Math.max(0, avail - used0), need = extraTurn * undec * f;
            if (need > room) extraTurn = need > 0 ? extraTurn * room / need : 0;
          }
        }
        const Pg = Math.max(0, B1 - B0 + dth[i] * intB) + extraTurn;
        const used = (Pg + kx.maint * intB) / kx.Y;
        if (r.limited && B1 < B0) cause[i] = B1 < capShare - B0 * 1e-9 ? 2 : cause[i];
        const dead = Math.max(0, B0 + Pg - B1);
        const necroPart = dead * undec, recycled = dead - necroPart;
        this.curJ = j; this.curH = h; this.curFix = 0;
        if (recycled > 0) this.exportDead(c, recycled, e);
        const before = this.bio[o + j];
        this.curFix = kx.nfix;
        let tot = 0; for (let p = 0; p < NP; p++) tot += sh[p];
        for (let p = 0; p < NP; p++) sh[p] = tot > 0 ? sh[p] / tot : 0; // 使った基質の、たまりごとの割合
        this.curOx = kx.ox;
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
  private pB1 = new Float64Array(CAP_MAX); private pInt = new Float64Array(CAP_MAX); private pSR = new Float64Array(CAP_MAX); private pKc = new Float64Array(CAP_MAX);
  private pSh = new Float64Array(CAP_MAX * NP); private pCap = new Float64Array(CAP_MAX); private pLim = new Int8Array(CAP_MAX); private pNN = new Float64Array(CAP_MAX); private pNS = new Float64Array(CAP_MAX);
  private sMu = new Float64Array(CAP_MAX); private sWt = new Float64Array(CAP_MAX); private sFit = new Float64Array(CAP_MAX); private sDth = new Float64Array(CAP_MAX);
  private sCause = new Uint8Array(CAP_MAX); private sW = new Float64Array(2 * NP); private sRate = new Float64Array(NP); private sSh = new Float64Array(NP);
  private curOx = 0;
  private sTh = { aceto: 1, methH: 1, methA: 1 };
  private co2Left = Infinity;
  /** この刻みに残っている海のリン（mol）と初めの量（Phase 2-10：以前は海に無いリンも取れて、元素エンジンが 0 で打ち切った分のリンが生まれていた） */
  private pLeft = Infinity; private pStart = Infinity;
  private co2Cred = 0; private co2RetRate = 0; private wAutoAcc = 0; private wAutoPrev = 0;
  private co2Start = Infinity;
  /** 診断（Phase 2-9）：この刻みの初めに使えた CO₂、刻みの終わりの残り、CO₂ を使い切った後の小刻みの数 */
  co2Diag = { start: 0, end: 0, starved: 0, nsub: 0 };
  /** 診断・表示（Phase 2-10）：セルごとの O₂ の生成（光合成）と消費（呼吸・硝化・鉄と硫化物の酸化）[mol O₂/m²/年]（直前の刻み、全層の合計。保存しない） */
  o2Prod = new Float32Array(0); o2Cons = new Float32Array(0);
  private sWX = new Float64Array(MODE_COUNT); private sWm = new Float64Array(MODE_COUNT); private sBm = new Float64Array(MODE_COUNT);

  /**
   * 熱力学の係数（0〜1）：F = max(0, 1 − exp((ΔG + ΔG_min)/(χRT)))。ΔG は気体の分圧（atm）と溶けた酢酸・炭酸水素の濃さ（M）で
   * - 酢酸生成：4 H₂ + 2 HCO₃⁻ + H⁺ → CH₃COO⁻ + 4 H₂O、ΔG°' = −104.6 kJ
   * - 水素資化のメタン生成：4 H₂ + CO₂ → CH₄ + 2 H₂O、ΔG°' = −131 kJ
   * - 酢酸分解のメタン生成：CH₃COO⁻ + H₂O → CH₄ + HCO₃⁻、ΔG°' = −31 kJ（Thauer, Jungermann & Decker 1977）
   * 溶けた H₂ の分圧 = 濃さ ÷ ヘンリー定数。炭酸水素 = 0.034·p_CO₂·10^(pH−6.35)
   */
  private thermo(c: number, e: BioEnv, h2Conc: number, aceConc: number) {
    const P = BIO_PARAMS, RT = 0.008314 * Math.max(250, e.T[c]);
    const g = e.gas ?? { o2: 0, co2: 0.1, ch4: 1e-5 };
    const pH2 = Math.max(1e-12, h2Conc * 1000 / P.HENRY_H2), pCO2 = Math.max(1e-6, g.co2), pCH4 = Math.max(1e-9, g.ch4);
    const hco3 = Math.max(1e-6, 0.034 * pCO2 * Math.pow(10, e.pH[c] - 6.35)), ace = Math.max(1e-12, aceConc / 2);
    const k = 1 / (P.CHI * RT), lH = Math.log(pH2), lC = Math.log(hco3), lA = Math.log(ace), lM = Math.log(pCH4), dm = P.DG_MIN;
    const t = this.sTh;
    t.aceto = Math.max(0, 1 - Math.exp((-104.6 + RT * (lA - 4 * lH - 2 * lC) + dm) * k));
    t.methH = Math.max(0, 1 - Math.exp((-131 + RT * (lM - 4 * lH - Math.log(pCO2)) + dm) * k));
    t.methA = Math.max(0, 1 - Math.exp((-31 + RT * (lM + lC - lA) + dm) * k));
    return t;
  }

  /** 代謝ごとの物質の出入り（used：使った基質（代謝の単位）、g：作ったバイオマス mol C/m²、fr：基質のたまりごとの割合） */
  private metabolize(md: number, c: number, used: number, g: number, fr: Float64Array, e: BioEnv) {
    if (!(used > 0)) return;
    if (md === 0) this.heterotroph(c, used, g, e);
    else if (md === 1) this.autotroph(c, used, g, e);
    else if (md === 2) this.methanogen(c, used, g, fr, e);
    else if (md === 3 || md === 5) this.phototroph(c, g, fr, e);
    else if (md === 4) this.sulfateReducer(c, used, g, fr, e);
    else if (md === 6) this.ironReducer(c, used, g, fr, e);
    else if (md === 7) this.aerobe(c, used, g, fr, e);
    else if (md === 8) this.nitrifier(c, used, g, e);
    else this.denitrifier(c, used, g, fr, e);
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
    this.bio[this.curO + this.curJ] += g;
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
    const a = e.area[c], A = e.amounts, i = c * S_COUNT + I_H2S;
    const { dH, dO, h2Ana } = this.assimilateCO2(c, g, e);
    // 水を分解する形質の割合だけ水から電子（2 H₂O → O₂ + 2 H₂ 相当）、残りを H₂S・Fe²⁺・H₂ から（供給の割合で）
    const ox = this.curOx, hw = h2Ana * ox;
    if (hw > 0) {
      this.env('H2O', -hw * a); this.o2[c] += hw / 2; this.h2loc[c] += hw; this.o2Prod[c] += hw / 2;
      this.rates.oxy += hw / 2 * a; this.ledger[LG.OXY] += hw / 2 * a;
    }
    const rest = h2Ana - hw, fd = fr[PS] + fr[PF] + fr[PH];
    const fS = fd > 0 ? fr[PS] / fd : 0, fF = fd > 0 ? fr[PF] / fd : 0;
    const s = Math.min(A[i], rest * fS / 4); // 酸化する H₂S（mol S/m²）：H₂S + 4 H₂O → H₂SO₄ + 4 H₂ 相当
    if (s > 0) {
      A[i] -= s; this.fromChem(e, H2S, s * a);
      this.env('H2O', -4 * s * a);
      this.so4[c] += s; this.h2loc[c] += 4 * s;
      this.rates.sox += s * a; this.ledger[LG.SOX] += s * a;
    }
    const fe = Math.min(this.fe2[c], rest * fF / 0.5); // 酸化する Fe²⁺：2 FeO + H₂O → 2 FeO₁.₅ + H₂ 相当（鉄を酸化する光合成：Widdel et al. 1993）
    if (fe > 0) {
      this.fe2[c] -= fe; this.fe3[c] += fe;
      this.env('H2O', -fe / 2 * a); this.h2loc[c] += fe / 2;
      this.rates.feox += fe * a; this.ledger[LG.FEOX] += fe * a;
    }
    this.closeHO(dH, dO, c);
    this.bio[this.curO + this.curJ] += g;
    this.rates.co2 -= g * a;
  }

  /**
   * 酸化剤で有機物を分解する呼吸（同化は基質の有機物から）
   * - 鉄還元：CH₂O + 4 FeO₁.₅ → CO₂ + H₂O + 4 FeO（Lovley 1991）
   * - 好気呼吸：CH₂O + O₂ → CO₂ + H₂O
   */
  private respire(c: number, used: number, g: number, fr: Float64Array, e: BioEnv, kind: 'fe' | 'o2' | 'no3') {
    const a = e.area[c];
    const fA = fr[PA] + fr[PO] > 0 ? fr[PA] / (fr[PA] + fr[PO]) : 0;
    const xa = Math.min(this.ace[c], used * fA);
    this.ace[c] -= xa;
    const el = this.consumeOrganics(c, used - xa, e, 0);
    el.C += xa; el.H += 2 * xa; el.O += xa;
    g = Math.min(g, el.C);
    let cat = el.C - g;
    const ox = Math.min(cat, kind === 'fe' ? this.fe3[c] / 4 : kind === 'o2' ? this.avail(0, c) : this.avail(1, c) / 0.8);
    const back = cat - ox; cat = ox;
    if (back > 0) this.doc[c] += back;
    let xH = 0, xO = 0;
    if (kind === 'fe') { this.fe3[c] -= 4 * cat; this.fe2[c] += 4 * cat; this.rates.fered += 4 * cat * a; this.ledger[LG.FERED] += 4 * cat * a; }
    else if (kind === 'o2') { this.draw(0, c, cat); this.rates.resp += cat * a; this.ledger[LG.RESP] += cat * a; }
    else {
      // 脱窒：5 CH₂O + 4 HNO₃ → 2 N₂ + 5 CO₂ + 7 H₂O（硝酸 0.8 mol で 1 mol C）。N₂ は大気へ
      this.draw(1, c, 0.8 * cat); this.env('N2', 0.4 * cat * a);
      xH = 0.8 * cat; xO = 0.4 * cat; // 硝酸の H と、CO₂ の O（2·cat）を除いた残りの O（2.4·cat − 2·cat）
      this.rates.denit += 0.8 * cat * a; this.ledger[LG.DENIT] += 0.8 * cat * a;
    }
    this.env('CO2', cat * a);
    // O：基質 − バイオマス − DOC − CO₂ ＋ 酸化剤の O（鉄：FeO₁.₅ → FeO で 0.5 × 4、O₂：2）。どちらも 2·cat なので CO₂ の分と打ち消す
    let dH = el.H - g * BIO.H - 2 * back + xH, dO = el.O - g * BIO.O - back + xO;
    ({ dH, dO } = this.nutrients(c, el.N - g * BIO.N, el.P - g * BIO.P, el.S - g * BIO.S, dH, dO, e));
    this.closeHO(dH, dO, c);
    this.bio[this.curO + this.curJ] += g;
    const eIn = cat * (kind === 'fe' ? E_FERED : kind === 'o2' ? E_AER : E_DEN) * a;
    this.ledger[LG.E_IN] += eIn; this.rates.energy += eIn; this.rates.co2 += cat * a;
  }
  private ironReducer(c: number, used: number, g: number, fr: Float64Array, e: BioEnv) { this.respire(c, used, g, fr, e, 'fe'); }
  private aerobe(c: number, used: number, g: number, fr: Float64Array, e: BioEnv) { this.respire(c, used, g, fr, e, 'o2'); }
  private denitrifier(c: number, used: number, g: number, fr: Float64Array, e: BioEnv) { this.respire(c, used, g, fr, e, 'no3'); }

  /**
   * 硝化（Phase 2-6）：異化 NH₃ + 2 O₂ → HNO₃ + H₂O で得たエネルギーで CO₂ を固定する。
   * 同化に要る還元力（H₂ 相当）も NH₃ を硝酸にして得る（NH₃ + 3 H₂O → HNO₃ + 4 H₂ 相当：逆向きの電子伝達の簡略化）。
   * used = 硝酸にした N の合計（mol N/m²）
   */
  private nitrifier(c: number, used: number, g: number, e: BioEnv) {
    const a = e.area[c], A = e.amounts, i = c * S_COUNT + I_NH3;
    let { dH, dO, h2Ana } = this.assimilateCO2(c, g, e);
    const nAna = Math.min(A[i], h2Ana / 4);
    let cat = Math.min(Math.max(0, used - nAna), A[i] - nAna, this.avail(0, c) / 2);
    if (!(cat > 0)) cat = 0;
    const nTot = nAna + cat;
    if (nTot > 0) { A[i] -= nTot; this.fromChem(e, NH3, nTot * a); this.no3[c] += nTot; }
    this.draw(0, c, 2 * cat);
    // 元素：NH₃（H 3）→ HNO₃（H 1・O 3）。同化の分は水の O、異化の分は O₂ の O を使う
    dH += 3 * nTot - nTot; dO -= 3 * nAna - 2 * cat * 2 + 3 * cat; // 異化：O₂ の O 4·cat のうち 3·cat が硝酸、cat が水
    this.closeHO(dH, dO, c);
    this.bio[this.curO + this.curJ] += g;
    const eIn = cat * E_NIT * a;
    this.ledger[LG.E_IN] += eIn; this.rates.energy += eIn; this.rates.co2 -= g * a;
    this.rates.nitr += nTot * a; this.ledger[LG.NITR] += nTot * a;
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
    const ox = Math.min(cat, 2 * this.avail(2, c));
    const back = cat - ox; cat = ox;
    if (back > 0) this.doc[c] += back;
    const sRed = cat / 2;
    this.draw(2, c, sRed);
    A[c * S_COUNT + I_H2S] += sRed; this.toChem(e, H2S, sRed * a);
    this.env('CO2', cat * a);
    // H：基質 − バイオマス − DOC へ戻した分 + 硫酸の H − H₂S の H（同じ量なので打ち消す）。O：基質 − バイオマス − DOC − CO₂ + 硫酸の O
    let dH = el.H - g * BIO.H - 2 * back, dO = el.O - g * BIO.O - back - 2 * cat + 4 * sRed;
    ({ dH, dO } = this.nutrients(c, el.N - g * BIO.N, el.P - g * BIO.P, el.S - g * BIO.S, dH, dO, e));
    this.closeHO(dH, dO, c);
    this.bio[this.curO + this.curJ] += g;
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
    this.bio[this.curO + this.curJ] += g;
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
    this.bio[this.curO + this.curJ] += g;
    const h2Cat = 4 * ace;
    this.ledger[LG.E_IN] += h2Cat * E_ACETO * a;
    this.rates.energy += h2Cat * E_ACETO * a; this.rates.h2 -= (h2Ana + h2Cat) * a; this.rates.co2 -= (g + 2 * ace) * a;
  }

  /** N・P・S の過不足を NH₃・リン酸（環境）・H₂S で合わせ、それに伴う H・O の変化を返す（d は mol/m²、正 = 余り） */
  private nutrients(c: number, dN: number, dP: number, dS: number, dH: number, dO: number, e: BioEnv) {
    // 余れば化学の量へ返す。足りなければたまっている量から取る（それでも足りない分は環境から：丸めの誤差程度）
    dH -= this.nut(c, dN, I_NH3, NH3, 3, e);
    // S：足りなければ H₂S、それでも足りなければ硫酸から（同化型の硫酸還元：H₂SO₄ + 4 H₂ → H₂S + 4 H₂O、H₂ は closeHO で）
    if (dS < 0) {
      const want = -dS, A = e.amounts, i = c * S_COUNT + I_H2S, a = e.area[c];
      const fromH2S = Math.min(want, A[i]); A[i] -= fromH2S; this.fromChem(e, H2S, fromH2S * a);
      const fromSO4 = Math.min(want - fromH2S, this.so4[c]); this.so4[c] -= fromSO4;
      const rest = want - fromH2S - fromSO4;
      if (rest > 0) this.add(LG.ENV_TAKE, H2S, rest * a);
      dH += 2 * (fromH2S + rest) + 2 * fromSO4; dO += 4 * fromSO4;
    } else dH -= this.nut(c, dS, I_H2S, H2S, 2, e);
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
    // 窒素固定：まずたまっている NH₃ を使い、足りない分だけ（形質の割合まで）大気の N₂ から取る（N₂ + 3 H₂ → 2 NH₃。H は呼ぶ側が H₂ で合わせる）。
    // NH₃ があるときはニトロゲナーゼを使わない（アンモニアによる抑制：Phase 2-5 で修正。以前は NH₃ があっても形質の割合を固定していた）
    // Phase 2-6：NH₃ が足りなければ硝酸を取り込む（同化型の硝酸還元 HNO₃ + H₂O → NH₃ + 2 O₂ 相当：還元力は光合成・有機物の酸化から来るとし、O₂ として数える）。
    // それでも足りない分だけ窒素固定（ニトロゲナーゼはアンモニア・硝酸で抑えられる）
    const no3 = idx === I_NH3 ? this.no3[c] : 0;
    const fixed = idx === I_NH3 && this.curFix > 0 ? Math.min(want * this.curFix, Math.max(0, want - A[i] - no3)) : 0;
    if (fixed > 0) { this.env('N2', -fixed / 2 * a); this.rates.nfix += fixed * a; this.ledger[LG.NFIX] += fixed * a; }
    const rest = want - fixed, fromStock = Math.min(rest, A[i]);
    A[i] -= fromStock; this.fromChem(e, atoms, fromStock * a);
    // 光合成でない生物は、硝酸を還元する有機物（DOC、硝酸 1 mol に 2 mol C）がある分だけ硝酸を取り込める（遊離の O₂ を作らない）
    const photoJ = this.mode[this.curJ] === 3 || this.mode[this.curJ] === 5;
    const fromNo3 = Math.max(0, Math.min(rest - fromStock, no3, photoJ ? Infinity : this.doc[c] / 2));
    if (fromNo3 > 0) {
      this.no3[c] -= fromNo3; this.env('H2O', -fromNo3 * a); this.ledger[LG.NO3_ASSIM] += fromNo3 * a;
      // 還元力：光合成の生物は光から（O₂ として出す）。それ以外は有機物を酸化して得る（HNO₃ + 2 CH₂O → NH₃ + 2 CO₂ + H₂O）：
      // 暗い深層・堆積物で、硝酸を取り込むだけで遊離の O₂ ができてしまわないように
      const y = photoJ ? 0 : 2 * fromNo3;
      if (y > 0) { this.doc[c] -= y; this.env('CO2', y * a); this.env('H2O', y * a); }
      this.o2[c] += 2 * fromNo3 - y;
    }
    if (rest > fromStock + fromNo3) {
      this.add(LG.ENV_TAKE, atoms, (rest - fromStock - fromNo3) * a);
      // S11.2：足りない窒素を環境から取った分（ふつうは小さい）。環境の元素の台帳でも大気の N₂ から取る（以前はどこからも引かず、窒素が増えていた）
      if (idx === I_NH3) this.pending.nfb += (rest - fromStock - fromNo3) * a;
    }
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
        this.add(LG.ENV_TAKE, DOC, fromProd * a);
        out.C += fromProd; out.H += 2 * fromProd; out.O += fromProd;
        need -= fromProd;
      }
    }
    if (toBio > 0) {
      // 創始：取った有機物をそのままバイオマスへ。N・P・S と H・O の差を合わせる
      const g = out.C;
      this.bio[this.curO + this.curJ] += g;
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

  /** 堆積物の死骸 mb（mol C/m²）を埋没させる（リンの選んだ再生を含む。Phase 2-10 で decompose から切り出した） */
  private buryOrg(c: number, mb: number, anox: number, e: BioEnv) {
    const P = BIO_PARAMS, a = e.area[c];
    const B = this.pending.bury, x = mb * a;
    // リン：酸素の無い堆積物では有機物のリンが選んで再生され、埋没する有機物の C/P が大きい（250 → 4000）。
    // 再生したリンは海へ（Phase 2-7：酸素が減ると海のリンが増え、生産と O₂ の源が増える負のフィードバック）
    const cpb = P.CP_OX + (P.CP_ANOX - P.CP_OX) * anox, keepP = Math.min(1, 1 / (BIO.P * cpb));
    const pBack = mb * BIO.P * (1 - keepP);
    B[0] += x; B[1] += x * BIO.H; B[2] += x * BIO.N; B[3] += x * BIO.O; B[4] += x * BIO.P * keepP; B[5] += x * BIO.S;
    this.add(LG.ENV_GIVE, BIO, x);
    if (pBack > 0) {
      // 埋めたことにした P のうち再生した分を、リン酸として海へ（H・O は水と H₂ で合わせる）
      this.add(LG.ENV_TAKE, A_P1, pBack * a);
      this.env('P', pBack * a); this.closeHO(-3 * pBack, -4 * pBack, c);
      this.ledger[LG.P_REGEN] += pBack * a;
    }
    this.rates.bury += x; this.ledger[LG.BURY_C] += x; this.pending.orgC += x; this.buriedC[c] += mb;
  }

  /**
   * 死んだ生き物のうち、小刻みの中で分解される分（cellStep の recycled）も、分解と競って沈む・埋もれる（Phase 2-10）。
   * 以前は小刻み（3.1万年）≫ 分解（30年）のため死骸の 99.9% をその場で分解したことにし、沈降・埋没は残りの 0.1% だけにかかっていた
   * （輸出・埋没の割合が小刻みの長さに依存し、有機炭素の埋没＝O₂ の源が約千分の1になっていた）。割合は decompose と同じ速さの比
   */
  private exportDead(c: number, m: number, e: BioEnv) {
    const P = BIO_PARAMS, ocean = isSea(e, c), L = this.layer;
    let rest = m;
    if (ocean && m > 0) {
      const deepHere = this.envBuf ? this.envBuf.k1[c] !== WATER_DRY : false;
      const ks = L === 0 ? 1 / P.TAU_SINK_S : L === 1 ? 1 / P.TAU_SINK_D : 0;
      const o2pw = L === 2 ? this.o2[c] / (Math.max(1e-3, e.depth[c]) * 1000) : 0, anox = P.K_BURY_O2 / (P.K_BURY_O2 + o2pw);
      const kb = L === 2 ? P.BURY_SED * anox : 0, kt = ks + kb + 1 / P.NECRO_TAU;
      const ms = m * ks / kt, mb = m * kb / kt;
      if (ms > 0) this.layers[L === 0 && deepHere ? 1 : 2].necro[c] += ms;
      if (mb > 0) this.buryOrg(c, mb, anox, e);
      rest = m - ms - mb;
    }
    if (rest > 0) this.remineralize(c, rest, e);
  }

  /** 死骸 → DOC + NH₃ + リン酸 + H₂S（時定数 30 年）、DOC → 熱水の循環で CO₂ + H₂（10⁷ 年） */
  private decompose(h: number, e: BioEnv) {
    const P = BIO_PARAMS, fD = 1 - Math.exp(-h / P.DOC_TAU_HYD);
    for (let c = 0; c < this.n; c++) {
      const a = e.area[c];
      if (this.necro[c] > 0) {
        // Phase 2-6：海の表層・深層の死骸は分解と競って沈み（表層 → 深層 → 堆積物）、堆積物の死骸のごく一部が分解される前に埋もれる（有機炭素の埋没）
        const ocean = isSea(e, c), L = this.layer;
        const deepHere = this.envBuf ? this.envBuf.k1[c] !== WATER_DRY : false;
        const ks = ocean && L === 0 ? 1 / P.TAU_SINK_S : ocean && L === 1 ? 1 / P.TAU_SINK_D : 0;
        // 埋没の効率は間隙水の O₂ で下がる（Phase 2-7：O₂ が増えると有機炭素の埋没＝O₂ の源が減る、負のフィードバック）
        const o2pw = L === 2 ? this.o2[c] / (Math.max(1e-3, e.depth[c]) * 1000) : 0, anox = P.K_BURY_O2 / (P.K_BURY_O2 + o2pw);
        const kb = ocean && L === 2 ? P.BURY_SED * anox : 0, kd = 1 / P.NECRO_TAU, f = 1 - Math.exp(-h * (kb + kd + ks));
        const m = this.necro[c] * f, mb = m * kb / (kb + kd + ks), ms = m * ks / (kb + kd + ks);
        this.necro[c] -= m;
        if (ms > 0) this.layers[L === 0 && deepHere ? 1 : 2].necro[c] += ms;
        this.remineralize(c, m - mb - ms, e);
        this.rates.amm += (m - mb - ms) * BIO.N * a; this.ledger[LG.AMM] += (m - mb - ms) * BIO.N * a;
        if (mb > 0) this.buryOrg(c, mb, anox, e);
      }
      // 硫酸：火山の SO₂ からできる分（海）、熱水の循環で取り除かれる分
      if (isSea(e, c)) {
        const add = e.so4Prod[c] * h;
        if (add > 0) { this.so4[c] += add; this.env('SO4', -add * a); }
        if (this.so4[c] > 0) { const rm = this.so4[c] * (1 - Math.exp(-h / P.SO4_HYD)); this.so4[c] -= rm; this.env('SO4', rm * a); }
      }
      this.ironOxygen(c, h, e);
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

  /**
   * 鉄と酸素の化学（生物によらない反応。元素は正確に数える）
   * - 熱水から二価鉄（FeO として海洋地殻から）
   * - O₂ による二価鉄の酸化（4 FeO + O₂ → 4 FeO₁.₅、中性の水では数分〜数時間：Millero et al. 1987 → 小刻みのうちに終わる）
   * - O₂ による H₂S の酸化（H₂S + 2 O₂ → H₂SO₄）
   * - 黄鉄鉱の沈殿（FeO + 2 H₂S → FeS₂ + H₂O + H₂：Rickard 1997）→ 堆積物
   * - 二価鉄が溶ける上限を超えた分は菱鉄鉱（FeO + CO₂ → FeCO₃）→ 堆積物
   * - 海底の酸化鉄はゆっくり埋没（縞状鉄鉱層・鉄に富む堆積物）
   */
  private ironOxygen(c: number, h: number, e: BioEnv) {
    const P = BIO_PARAMS, a = e.area[c], A = e.amounts, ih = c * S_COUNT + I_H2S, sea = isSea(e, c);
    const depthL = Math.max(1e-3, e.depth[c]) * 1000;
    if (e.feProd && e.feProd[c] > 0) { const x = e.feProd[c] * h; this.fe2[c] += x; this.envFe('crust', x * a); }
    if (this.o2[c] > 0 && this.fe2[c] > 0) {
      const x = Math.min(this.fe2[c], 4 * this.o2[c]);
      this.fe2[c] -= x; this.fe3[c] += x; this.o2Cons[c] += Math.min(this.o2[c], x / 4); this.o2[c] = Math.max(0, this.o2[c] - x / 4);
      this.rates.feox += x * a; this.ledger[LG.FEOX] += x * a;
    }
    if (this.o2[c] > 0 && A[ih] > 0) {
      const sx = Math.min(A[ih], this.o2[c] / 2);
      A[ih] -= sx; this.fromChem(e, H2S, sx * a); this.so4[c] += sx; this.o2Cons[c] += Math.min(this.o2[c], 2 * sx); this.o2[c] = Math.max(0, this.o2[c] - 2 * sx);
      this.rates.sox += sx * a; this.ledger[LG.SOX] += sx * a;
    }
    if (this.fe2[c] > 0 && A[ih] > 0) {
      const x = Math.min(this.fe2[c], A[ih] / 2) * Math.min(1, P.PYRITE);
      if (x > 0) {
        this.fe2[c] -= x; A[ih] -= 2 * x; this.fromChem(e, H2S, 2 * x * a);
        this.env('H2O', x * a); this.env('H2', x * a); this.envFe('pyrite', x * a);
        this.rates.pyr += x * a; this.ledger[LG.PYR] += x * a;
      }
    }
    const cap = P.FE_SAT * depthL;
    if (this.fe2[c] > cap) {
      // 炭酸が無ければ菱鉄鉱はできない（この刻みに残っている CO₂ まで。Phase 2-9）
      const x = Math.min(this.fe2[c] - cap, Number.isFinite(this.co2Left) ? Math.max(0, this.co2Left) / a : Infinity);
      this.fe2[c] -= x; this.env('CO2', -x * a); this.envFe('siderite', x * a);
      this.rates.sid += x * a; this.ledger[LG.SID] += x * a;
    }
    if (sea && this.layer === 2 && this.fe3[c] > 0) {
      const y = this.fe3[c] * (1 - Math.exp(-h * P.FE3_BURY));
      this.fe3[c] -= y; this.bif[c] += y; this.envFe('oxide', y * a);
      // リンの吸着は埋没する酸化鉄の分だけ（堆積物で鉄還元されると吸着したリンは戻る：Roden & Edmonds 1997。Phase 2-10）
      this.pending.feox += y * a;
      this.rates.bif += y * a; this.ledger[LG.BIF] += y * a;
    }
  }

  /** 海の O₂ を大気と釣り合う量（ヘンリー則 × 水の深さ）へ近づける（海は約千年、陸の水は約10年）。大気から取る量は大気にある量まで */
  private exchangeO2(h: number, e: BioEnv) {
    const P = BIO_PARAMS, pO2 = e.gas?.o2 ?? 0;
    let want = 0;
    const d = this.sD.length === this.n ? this.sD : (this.sD = new Float64Array(this.n));
    for (let c = 0; c < this.n; c++) {
      d[c] = 0;
      if (e.kind[c] === WATER_DRY && !(this.o2[c] > 0)) continue;
      const eq = P.HENRY_O2 * 1e-3 * pO2 * Math.max(1e-3, e.depth[c]) * 1000;
      // 表層の水（Phase 2-6：深層は層のあいだの入れかわりで）。海氷の下は交換が弱い（10倍遅い：仮定）
      const tau = isSea(e, c) ? P.TAU_O2_SURF * (e.kind[c] === WATER_ICE ? 10 : 1) : P.TAU_O2_LAND;
      d[c] = (this.o2[c] - eq) * (1 - Math.exp(-h / tau)); // + は大気へ
      if (d[c] < 0) want -= d[c] * e.area[c];
    }
    const avail = Math.max(0, e.atmO2 ?? 0) * 0.5, sc = want > avail ? avail / want : 1;
    let net = 0;
    for (let c = 0; c < this.n; c++) {
      if (d[c] === 0) continue;
      const x = d[c] < 0 ? d[c] * sc : d[c];
      this.o2[c] -= x; net += x * e.area[c];
    }
    if (net !== 0) this.env('O2', net);
    this.rates.o2sea += net;
  }
  private sD = new Float64Array(0);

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
        let rate = this.layer === 2 ? 1 / P.TAU_DISP_SED : 1 / P.TAU_DISP;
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
    if (this.sp) this.disperseSp(live, out, nb, wet, h, e);
    else for (const j of live) move(c => this.bio[c * this.cap + j], (c, v) => { this.bio[c * this.cap + j] = v; });
    move(c => this.doc[c], (c, v) => { this.doc[c] = v; });
    move(c => this.ace[c], (c, v) => { this.ace[c] = v; });
  }

  /**
   * 疎な格納の移動（S12.8）：密な格納の move と同じ計算を、系統ごとに量が正のセル（c の昇順）だけで行う。
   * 系統 j の移動は j の量だけを変えるので、先に全系統の（セル・量）を c の昇順に集めてから回しても、読む量は密な格納と同じ。
   * delta の足し算の順番（送り出すセル c の昇順・向き q の順）も同じ。delta が 0 でないセルだけに書く
   */
  private dsCells: number[][] = []; private dsVals: number[][] = []; private dsTouch: number[] = []; private dsMark = new Int32Array(0); private dsStamp = 0;
  private disperseSp(live: number[], out: Float32Array | Float64Array, nb: ArrayLike<number>, wet: (c: number) => boolean, h: number, e: BioEnv) {
    const n = this.n, S = this.sB[this.layer], pos = this.livePos(live), delta = this.delta;
    delta.fill(0); // 前の move（DOC・酢酸）の値が残っている
    if (this.dsMark.length !== n) { this.dsMark = new Int32Array(n); this.dsStamp = 0; }
    while (this.dsCells.length < live.length) { this.dsCells.push([]); this.dsVals.push([]); }
    for (let i = 0; i < live.length; i++) { this.dsCells[i].length = 0; this.dsVals[i].length = 0; }
    for (let c = 0; c < n; c++) { const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) { const i = pos[ix[q]]; if (i >= 0 && vl[q] > 0) { this.dsCells[i].push(c); this.dsVals[i].push(vl[q]); } } }
    const touch = this.dsTouch, mark = this.dsMark;
    for (let i = 0; i < live.length; i++) {
      const j = live[i], cells = this.dsCells[i], vals = this.dsVals[i];
      if (!cells.length) continue;
      touch.length = 0;
      const st = ++this.dsStamp;
      const hit = (c: number) => { if (mark[c] !== st) { mark[c] = st; touch.push(c); } };
      for (let k = 0; k < cells.length; k++) {
        const c = cells[k], v = vals[k];
        if (wet(c)) {
          for (let q = 0; q < 4; q++) {
            const f = out[c * 4 + q]; if (!f) continue;
            const d = nb[c * 4 + q], mol = v * f * e.area[c] / 4;
            hit(c); hit(d); delta[c] -= mol; delta[d] += mol;
          }
        } else {
          const end = e.riverEnd[c];
          if (end >= 0 && end !== c) { const f = 1 - Math.exp(-h / 10), mol = v * f * e.area[c]; hit(c); hit(end); delta[c] -= mol; delta[end] += mol; }
        }
      }
      for (const c of touch) { if (delta[c] !== 0) S.set(c, j, Math.max(0, S.get(c, j) + delta[c] / e.area[c])); delta[c] = 0; }
    }
  }

  /** 遺伝的浮動：とても少ない局所の集団は偶然に消える（個体数 N のとき確率 e^(−N/5)） */
  private drift(live: number[], seed: string) {
    const r = BIO_DIAG.drift === 'normal' ? this.r(seed) : this.diagR(seed).drift, U = BIO_PARAMS.UNIT;
    const off = BIO_DIAG.drift === 'off'; // S12.33 診断：確率的な浮動だけを止める（N < 1 の除去は残す）
    if (this.sp) {
      // 疎な格納：セル c の昇順・系統 j の昇順（live の順）で、量が正の系統だけ（密な格納と同じ乱数の使い方）
      const pos = this.livePos(live), S = this.sB[this.layer], js: number[] = [];
      for (let c = 0; c < this.n; c++) {
        js.length = 0; { const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) if (pos[ix[q]] >= 0 && vl[q] > 0) js.push(ix[q]); }
        for (const j of js) {
          const B = S.get(c, j);
          const N = B * this.area[c] / U;
          if (N < 1 || (!off && N < 50 && r.next() < Math.exp(-N / 5))) { if (N >= 1) this.stepDiag.driftKills++; else this.traceN1(j, B, c); this.necro[c] += B; S.set(c, j, 0); }
        }
      }
      return;
    }
    for (let c = 0; c < this.n; c++) for (const j of live) {
      const B = this.bio[c * this.cap + j]; if (!(B > 0)) continue;
      const N = B * this.area[c] / U;
      if (N < 1 || (!off && N < 50 && r.next() < Math.exp(-N / 5))) { if (N >= 1) this.stepDiag.driftKills++; else this.traceN1(j, B, c); this.necro[c] += B; this.bio[c * this.cap + j] = 0; }
    }
  }

  /** 突然変異：複製の数 × 変異率に比例して、形質の違う新しい系統ができる（向きはランダムで、環境に合わせない） */
  /** 代謝の型の違う系統を親 j から作る（親がいちばん多いセルで、親の 0.1%） */
  private spawn(j: number, t: number, r: Rng, e: BioEnv, mode: number) {
    // 場所：親のいる（層・セル）から、親の量に比例した確率で選ぶ（新しい代謝に合う場所を選ぶことはしない）
    const at = (l: number, c: number) => this.sp ? this.sB[l].get(c, j) : this.layers[l].bio[c * this.cap + j];
    let tot = 0; for (let l = 0; l < 3; l++) for (let c = 0; c < this.n; c++) tot += at(l, c) * this.area[c];
    if (!(tot > 0)) return;
    let x = r.next() * tot, cell = -1, lay = 0;
    outer: for (let l = 0; l < 3; l++) for (let c = 0; c < this.n; c++) { const v = at(l, c) * this.area[c]; if (v > 0) { cell = c; lay = l; x -= v; if (x <= 0) break outer; } }
    if (cell < 0) return;
    const k = this.freeSlot(e.seed, mode);
    if (k < 0 || this.slot[j] < 0) return;
    // Phase 2-12A：親の遺伝の部品を写し、新しい代謝の経路の部品を得て（無ければコピー 1・質 0.5）、前の主な経路は失う
    this.nCp.set(this.gcp.subarray(j * G, j * G + G)); this.nQ.set(this.gq.subarray(j * G, j * G + G));
    const pOld = PATH_OF_MODE[this.mode[j]], pNew = PATH_OF_MODE[mode];
    if (pOld !== pNew) { this.nCp[pOld] = 0; this.nQ[pOld] = 0; }
    if (this.nCp[pNew] === 0) { this.nCp[pNew] = 1; this.nQ[pNew] = 0.5; }
    if (mode !== 5) { this.nCp[GI.woc] = 0; this.nQ[GI.woc] = 0; } // 光合成を新しく獲得した系統は、水を分解する力をもたない状態から始まる
    const tr = this.nTr; phenotype(this.nCp, this.nQ, 0, mode, tr, 0);
    const row = this.newRecord(this.idOf(j), t, cell, mode, tr, this.reg[this.slot[j] * RK + RC.HYP]);
    if (row < 0) return;
    this.reg[row * RK + RC.MERGED] = -3; this.reg[row * RK + RC.KIND] = -3;
    this.setSlot(k, row, mode);
    this.splitOff(lay, cell, j, k);
  }

  /**
   * 突然変異（Phase 2-6）：小刻み h 年ごとに、系統ごとの新しい系統のでき方をポアソン過程として数える
   * （平均 λ·h 回、λ = min(複製の数 × 変異率 × MUT_SUPPLY, MUT_MAX)）。以前は1刻みに1回までだったため、刻みが短いほど進化が速かった。
   * 代謝の型の変化（まれな出来事、META_RATE）も小刻みごと
   */
  private mutate(h: number, t: number, live: number[], kin: ReturnType<Biosphere['kinetics']>[], births: Float64Array, e: BioEnv) {
    const r = BIO_DIAG.mutation === 'indep' ? this.diagR(e.seed).mut : this.r(e.seed), P = BIO_PARAMS;
    const poisson = (mean: number) => { if (!(mean > 0)) return 0; if (mean > 30) return Math.max(0, Math.round(mean + Math.sqrt(mean) * this.gauss(r))); let k = 0, p = Math.exp(-mean), s = p; const u = r.next(); while (u > s && k < 100) { k++; p *= mean / k; s += p; } return k; };
    live.forEach((j, i) => {
      if (this.slot[j] < 0) return;
      // 代謝の型の変化：形質の小さな変異とは別の、まれな出来事
      if (births[j] > 0) {
        const km = poisson(P.META_RATE * h);
        for (let q = 0; q < km && this.slot[j] >= 0; q++) {
          const cand = META_TARGETS.filter(m => m !== this.mode[j]);
          this.spawn(j, t, r, e, cand[Math.floor(r.next() * cand.length)]);
        }
      }
      const theta = births[j] / P.UNIT / Math.max(1e-30, h) * kin[i].mut; // 変異の供給 /年
      const lam = Math.min(P.MUT_MAX, theta * P.MUT_SUPPLY);
      // 1小刻みに1系統から作る新しい系統は MUT_PER_SUB まで（それより多い変異は同じまとまりに入るとみなす計算の集約。
      // MUT_MAX × SUB_H ≈ 0.3 なので、ふつうはこの上限に届かず、刻みの長さによらない）
      const km = Math.min(MUT_PER_SUB, poisson(lam * h));
      for (let q = 0; q < km && this.slot[j] >= 0; q++) { this.mutant(j, t, r, e); this.stepDiag.mutants++; }
    });
  }
  /**
   * S12.33 診断 'fixed'：物理時刻 τ_k のイベント列（速さ BIO_DIAG.fixedRate のポアソン過程。時刻の列は状態・小刻みの長さによらない専用の流れ）。
   * 小刻み (t0, t1] に入るイベントを、その小刻みの終わりに順に適用する（時刻の誤差は h 以下）。イベント k の選択（親・変異の中身）は
   * イベントごとの流れ Rng.fromSeed(seed, 'diag-ev-k') を使い、親は生物量（量 × 面積の全層の和）に比例して選ぶ。点変異だけ（代謝の型の変化は止める）
   */
  private fixedEvents(t0: number, t1: number, live: number[], e: BioEnv) {
    if (!this.fixedEv) { const times = Rng.fromSeed(e.seed, 'diag-fixed-times' + BIO_DIAG.salt); this.fixedEv = { times, k: 0, next: t0 + -Math.log(1 - times.next()) / BIO_DIAG.fixedRate }; }
    const F = this.fixedEv;
    while (F.next <= t1) {
      const tau = F.next, k = F.k;
      F.k++; F.next = tau + -Math.log(1 - F.times.next()) / BIO_DIAG.fixedRate;
      this.stepDiag.fixedEvents++;
      const r = Rng.fromSeed(e.seed, 'diag-ev-' + k + BIO_DIAG.salt);
      const w: number[] = []; let tot = 0;
      for (const j of live) { let b = 0; if (this.slot[j] >= 0) for (let l = 0; l < 3; l++) for (let c = 0; c < this.n; c++) b += (this.sp ? this.sB[l].get(c, j) : this.layers[l].bio[c * this.cap + j]) * this.area[c]; w.push(b); tot += b; }
      if (!(tot > 0)) continue;
      let x = r.next() * tot, pick = -1;
      for (let i = 0; i < live.length; i++) { if (w[i] > 0) { pick = live[i]; x -= w[i]; if (x <= 0) break; } }
      if (pick >= 0 && this.slot[pick] >= 0) { this.mutant(pick, tau, r, e); this.stepDiag.mutants++; }
    }
  }
  /** 親 j から形質の少し違う系統を1つ作る（親がいちばん多い層・セルで、親の 0.1%） */
  private mutant(j: number, t: number, r: Rng, e: BioEnv) {
    const P = BIO_PARAMS;
    let cell = -1, best = 0, lay = 0;
    if (this.sp) { for (let l = 0; l < 3; l++) { const S = this.sB[l]; for (let c = 0; c < this.n; c++) { const v = S.get(c, j) * this.area[c]; if (v > best) { best = v; cell = c; lay = l; } } } }
    else for (let l = 0; l < 3; l++) { const B = this.layers[l].bio; for (let c = 0; c < this.n; c++) { const v = B[c * this.cap + j] * this.area[c]; if (v > best) { best = v; cell = c; lay = l; } } }
    if (cell < 0) return;
    const k = this.freeSlot(e.seed, this.mode[j]);
    if (k < 0 || this.slot[j] < 0) return;
    // Phase 2-12A：親の遺伝の部品を写して、点変異・欠損・重複・水平伝播・新しい機能の獲得を入れる（変異の向きはランダムで、環境に合わせない）
    const cp = this.nCp, q = this.nQ, jo = j * G;
    cp.set(this.gcp.subarray(jo, jo + G)); q.set(this.gq.subarray(jo, jo + G));
    for (let g = 0; g < G; g++) if (cp[g] > 0 && r.next() < P.P_POINT_GENE) q[g] = clamp01(q[g] + P.MUT_SD * this.gauss(r));
    // 水を分解する部品は光合成の系統でだけ変わる（光化学系をもたない系統では意味がない）
    if (this.mode[j] !== 3 && this.mode[j] !== 5) q[GI.woc] = this.gq[jo + GI.woc];
    let kind = -1, donor = 0;
    const present: number[] = []; for (let g = 0; g < G; g++) if (cp[g] > 0) present.push(g);
    const u = r.next();
    if (u < P.P_DEL && present.length) { const g = present[Math.floor(r.next() * present.length)]; cp[g]--; if (cp[g] === 0) q[g] = 0; kind = -2; }
    else if (u < P.P_DEL + P.P_DUP && present.length) { const g = present[Math.floor(r.next() * present.length)]; if (cp[g] < MAX_COPY) { cp[g]++; kind = -4; } }
    else if (u < P.P_DEL + P.P_DUP + P.P_HGT) { const d = this.hgtDonor(j, lay, cell, r); if (d.slot >= 0) { cp[d.gene] = Math.max(cp[d.gene], 1); q[d.gene] = Math.max(q[d.gene], this.gq[d.slot * G + d.gene]); kind = -5; donor = this.idOf(d.slot); } }
    else if (u < P.P_DEL + P.P_DUP + P.P_HGT + P.P_NEO) {
      const absent: number[] = []; for (let g = 0; g < G; g++) if (cp[g] === 0 && GENES[g].kind !== 'path' && GENES[g].key !== 'mot') absent.push(g);
      if (absent.length) { const g = absent[Math.floor(r.next() * absent.length)]; cp[g] = 1; q[g] = 0.05; kind = -6; }
    }
    if (this.mode[j] !== 3 && this.mode[j] !== 5 && kind !== -5) { cp[GI.woc] = this.gcp[jo + GI.woc]; q[GI.woc] = this.gq[jo + GI.woc]; }
    // 光合成の系統は、水を分解する形質が 0.5 以上になると「酸素を出す光合成」、0.5 未満なら「酸素を出さない光合成」と呼ぶ（形質は少しずつ変わる）
    let mode = this.mode[j];
    const tr = this.nTr; phenotype(cp, q, 0, mode === 5 ? 5 : mode, tr, 0);
    // 代謝の型の変化は、点変異なら −3、欠損・重複・水平伝播・新しい機能の獲得と同時なら −12〜−16（元の種類と相手の記録を残す）
    const meta = (k0: number) => k0 === -1 ? -3 : k0 - 10;
    if (mode === 3) { phenotype(cp, q, 0, 3, tr, 0); if (tr[T.ox] >= 0.5) { mode = 5; kind = meta(kind); } }
    else if (mode === 5 && tr[T.ox] < 0.5) { mode = 3; kind = meta(kind); }
    phenotype(cp, q, 0, mode, tr, 0);
    const row = this.newRecord(this.idOf(j), t, cell, mode, tr, this.reg[this.slot[j] * RK + RC.HYP]);
    if (row < 0) return;
    this.reg[row * RK + RC.MERGED] = kind; this.reg[row * RK + RC.KIND] = kind;
    this.reg[row * RK + RC.DONOR] = donor;
    this.setSlot(k, row, mode);
    // 親の集団の 0.1% を変異体として分ける（質量は保存）
    this.splitOff(lay, cell, j, k);
  }
  /** 層 lay・セル cell の親 j の量の 0.1% を新しい系統 k に移す（質量は保存） */
  private splitOff(lay: number, cell: number, j: number, k: number) {
    if (this.sp) { const S = this.sB[lay], m = S.get(cell, j) * 1e-3; S.set(cell, j, S.get(cell, j) - m); S.set(cell, k, S.get(cell, k) + m); return; }
    const B = this.layers[lay].bio, m = B[cell * this.cap + j] * 1e-3;
    B[cell * this.cap + j] -= m; B[cell * this.cap + k] += m;
  }

  /**
   * 水平伝播の相手（Phase 2-12A）：同じ層・セルにいる別の系統を量に比例して選び、相手が持っていて自分が持たない（または質の低い）部品を1つ選ぶ。
   * 経路の部品も受け取れる（2-12A では潜在：主な代謝は変わらない）。相手がいなければ slot = −1
   */
  private hgtDonor(j: number, lay: number, cell: number, r: Rng) {
    const none = { slot: -1, gene: -1 };
    let d = -1;
    if (this.sp) {
      // 疎な格納：行の中を j の昇順に（密な格納の k の順と同じ）
      const S = this.sB[lay], ix = S.idx[cell], vl = S.val[cell], K = S.len[cell];
      let tot = 0; for (let q = 0; q < K; q++) { const k = ix[q]; if (k !== j && this.slot[k] >= 0 && vl[q] > 0) tot += vl[q]; }
      if (!(tot > 0)) return none;
      let x = r.next() * tot;
      for (let q = 0; q < K; q++) { const k = ix[q]; if (k === j || this.slot[k] < 0 || !(vl[q] > 0)) continue; d = k; x -= vl[q]; if (x <= 0) break; }
    } else {
      const B = this.layers[lay].bio, o = cell * this.cap;
      let tot = 0; for (let k = 0; k < this.cap; k++) if (k !== j && this.slot[k] >= 0 && B[o + k] > 0) tot += B[o + k];
      if (!(tot > 0)) return none;
      let x = r.next() * tot;
      for (let k = 0; k < this.cap; k++) { if (k === j || this.slot[k] < 0 || !(B[o + k] > 0)) continue; d = k; x -= B[o + k]; if (x <= 0) break; }
    }
    if (d < 0) return none;
    const cand: number[] = [];
    for (let g = 0; g < G; g++) if (this.gcp[d * G + g] > 0 && (this.gcp[j * G + g] === 0 || this.gq[j * G + g] < this.gq[d * G + g])) cand.push(g);
    if (!cand.length) return none;
    return { slot: d, gene: cand[Math.floor(r.next() * cand.length)] };
  }

  /** 存在量・生息セル数を記録し、全球で 0 になった系統を絶滅とする */
  private bookkeep(live: number[]) {
    const tot = this.totals();
    let cnt: Int32Array | null = null;
    if (this.sp) {
      // 疎な格納：系統ごとの生息セルの数（どれかの層で量が正のセル）を、全行を 1 回回して数える
      cnt = new Int32Array(this.cap); const last = new Int32Array(this.cap).fill(-1);
      for (let c = 0; c < this.n; c++) for (const S of this.sB) { const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) { const j = ix[q]; if (vl[q] > 0 && last[j] !== c) { last[j] = c; cnt[j]++; } } }
    }
    for (const j of live) {
      const row = this.slot[j]; if (row < 0) continue;
      const o = row * RK;
      let cells = 0;
      if (cnt) cells = cnt[j];
      else for (let c = 0; c < this.n; c++) if (this.layers[0].bio[c * this.cap + j] > 0 || this.layers[1].bio[c * this.cap + j] > 0 || this.layers[2].bio[c * this.cap + j] > 0) cells++;
      this.reg[o + RC.AB] = tot[j]; this.reg[o + RC.CELLS] = cells;
      if (tot[j] > this.reg[o + RC.PEAK]) this.reg[o + RC.PEAK] = tot[j];
      if (!(tot[j] > 0)) this.extinguish(j, this.lastCause[j] || 7, -1);
    }
  }

  /** 生物圏の歴史（時刻・バイオマス・生きている系統・絶滅した系統・独立栄養の割合）を間引いて記録（最大 BH_MAX 行） */
  hist = new Float64Array(BH_MAX * BH_K);
  
  private record(t: number, e?: BioEnv, sm?: ReturnType<Biosphere['summary']>) {
    const L = this.ledger, cnt = L[LG.HCOUNT];
    const last = cnt > 0 ? this.hist[((cnt - 1) % BH_MAX) * BH_K] : -Infinity;
    if (cnt > 0 && t - last < Math.max(1, t / 400) && t >= last) return;
    const s = sm ?? this.summary(false);
    const r = s.rates, G = e?.globals;
    this.hist.set([t, s.biomass, s.lineages, s.extinct, s.lineages ? s.autotrophs / s.lineages : 0, ...s.byMode.slice(0, 5), r.ch4, r.co2, r.nfix, r.bury, r.sox, r.sred,
      ...(G ? [G.ch4, G.h2, G.co2, G.n2, G.T, G.pH, G.nh3, s.pools.so4] : [0, 0, 0, 0, 0, 0, 0, s.pools.so4]),
      s.byMode[5], s.byMode[6], s.byMode[7], G?.o2 ?? 0, s.pools.o2, G?.o3 ?? 0, G?.uv ?? 0, s.pools.fe2, r.bif, r.oxy, r.feox, s.biomass > 0 ? s.aerobic / s.biomass : 0, r.pyr, s.pools.ace,
      s.byMode[8], s.byMode[9], s.pools.no3, r.nitr, r.denit, s.layerO2[1], s.layerO2[2], r.amm, s.byLayer[1], s.byLayer[2]], (cnt % BH_MAX) * BH_K);
    L[LG.HCOUNT] = cnt + 1;
  }
  /** 好気性（好気呼吸、または酸素への耐性 0.5 以上） */
  isAerobic(j: number) { return this.mode[j] === 7 || this.mode[j] === 8 || this.traits[j * NT + T.o2tol] >= 0.5; }
  /** 出来事を記録する（時刻・種類・値） */
  private addEvent(t: number, kind: number, v: number) {
    const L = this.ledger, k = L[LG.EVN];
    this.events.set([t, kind, v], (k % EVB_MAX) * EVB_K);
    L[LG.EVN] = k + 1;
  }
  eventRows() {
    const k = this.ledger[LG.EVN], out: { time: number; kind: number; value: number; index: number }[] = [];
    for (let i = Math.max(0, k - EVB_MAX); i < k; i++) { const o = (i % EVB_MAX) * EVB_K; out.push({ time: this.events[o], kind: this.events[o + 1], value: this.events[o + 2], index: i }); }
    return out;
  }
  /**
   * 歴史年表へ自動で記録する出来事（閾値はどれも表示のための目安で、計算には影響しない）
   * - 新しい代謝が広がった：その型のバイオマスが初めて全体の 1%（かつ 10⁶ mol C）を超えた
   * - 大量絶滅：1刻みでバイオマスが 1/10 以下になった（10⁶ mol C 以上から）
   * - 酸素の急増：大気の O₂ が 10⁻³（現在の約 0.5%）を超えた／減少：10⁻⁴ を下回った
   * - 全球凍結：平均気温が −15 ℃ を下回った／終わり：0 ℃ を超えた
   */
  private detectEvents(t: number, e: BioEnv, years = 0, sm?: ReturnType<Biosphere['summary']>) {
    const L = this.ledger, s = sm ?? this.summary(false);
    for (let m = 0; m < MODE_COUNT; m++) if (s.byMode[m] > Math.max(1e6, 0.01 * s.biomass) && !((L[LG.PRESENT] >> m) & 1)) { L[LG.PRESENT] += 1 << m; this.addEvent(t, 1, m); }
    // 大量絶滅：バイオマスが、最近（約100万年）の最大の 1/10 以下になった（Phase 2-6：刻みの長さによらない判定。以前は1刻みでの減少）
    const ref = L[LG.LAST_ALIVE];
    if (ref > 1e6 && s.biomass < 0.1 * ref) { this.addEvent(t, 2, 1 - s.biomass / ref); L[LG.LAST_ALIVE] = s.biomass; }
    else L[LG.LAST_ALIVE] = Math.max(s.biomass, ref * Math.exp(-years / 1e6));
    const G = e.globals;
    if (G) {
      const o2 = G.o2 ?? 0;
      if (L[LG.LAST_OX] !== 1 && o2 > 1e-3) { L[LG.LAST_OX] = 1; this.addEvent(t, 3, o2); }
      else if (L[LG.LAST_OX] === 1 && o2 < 1e-4) { L[LG.LAST_OX] = 0; this.addEvent(t, 4, o2); }
      if (L[LG.LAST_COLD] !== 1 && G.T < -15) { L[LG.LAST_COLD] = 1; this.addEvent(t, 5, G.T); }
      else if (L[LG.LAST_COLD] === 1 && G.T > 0) { L[LG.LAST_COLD] = 0; this.addEvent(t, 6, G.T); }
    }
  }

  historyRows() {
    const cnt = this.ledger[LG.HCOUNT], out: number[][] = [];
    for (let i = Math.max(0, cnt - BH_MAX); i < cnt; i++) out.push(Array.from(this.hist.subarray((i % BH_MAX) * BH_K, (i % BH_MAX + 1) * BH_K)));
    return out;
  }

  /** 環境へ渡す物質（取ったら −、出したら +）を取り出す */
  drainExchange() { const p = { ...this.pending }; this.pending = { co2: 0, h2: 0, p: 0, ch4: 0, n2: 0, o2: 0, orgC: 0, pyr: 0, feox: 0, nsrc: 0, nfb: 0, bury: new Float64Array(7), crust: new Float64Array(2) }; return p; }

  // ───────── 表示・保存 ─────────
  /** セルの水の柱全体（表層＋深層＋堆積物）の生き物の量（mol C/m²） */
  cellTotal(c: number) { let s = 0; if (this.sp) { for (const S of this.sB) for (let q = 0; q < S.len[c]; q++) s += S.val[c][q]; return s; } for (const L of this.layers) for (let j = 0; j < this.cap; j++) s += L.bio[c * this.cap + j]; return s; }
  /** セルの層ごとの量（mol C/m²） */
  cellLayers(c: number) { return this.layers.map((L, l) => { let s = 0; if (this.sp) { const S = this.sB[l]; for (let q = 0; q < S.len[c]; q++) s += S.val[c][q]; return s; } for (let j = 0; j < this.cap; j++) s += L.bio[c * this.cap + j]; return s; }); }
  /** 系統の記録の一覧（系統樹用） */
  tree() {
    const out: LineageRecord[] = [], R = this.reg;
    const aliveRow = new Map<number, number>(); for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) aliveRow.set(this.slot[j], j);
    for (let i = 0; i < this.regCount; i++) {
      const o = i * RK;
      out.push({ id: R[o], parent: R[o + 1], born: R[o + 2], cell: R[o + 3], mode: R[o + 4], traits: Array.from(R.subarray(o + RC.TR, o + RC.TR + NT)), peak: R[o + RC.PEAK], abundance: R[o + RC.AB], cells: R[o + RC.CELLS], extinct: R[o + RC.EXT] >= 0 ? R[o + RC.EXT] : null, cause: R[o + RC.CAUSE], hypothesis: R[o + RC.HYP], mergedInto: R[o + RC.MERGED], alive: aliveRow.has(i), genes: Array.from(R.subarray(o + RC.GCP, o + RC.GCP + G)), geneQuality: Array.from(R.subarray(o + RC.GQ, o + RC.GQ + G)), donor: R[o + RC.DONOR], kind: R[o + RC.KIND] });
    }
    return out;
  }
  /**
   * 共通祖先（Phase 2-12A）：系統の番号の集まりの、いちばん近い共通の祖先の番号（記録の親をたどる。記録が消えて途切れたら 0）。
   * ids を省くと、いま生きているすべての系統の共通祖先（このシミュレーションの中の「最後の共通祖先」）
   */
  commonAncestor(ids?: number[]) {
    const R = this.reg, byId = new Map<number, number>();
    for (let i = 0; i < this.regCount; i++) byId.set(R[i * RK], i);
    const list = ids ?? Array.from({ length: this.cap }, (_, j) => this.idOf(j)).filter(x => x > 0);
    if (!list.length) return 0;
    const path = (id: number) => { const p: number[] = []; let cur = id, guard = 0; while (cur > 0 && guard++ < this.regMax) { p.push(cur); const row = byId.get(cur); if (row === undefined) break; cur = R[row * RK + 1]; } return p; };
    let common = path(list[0]);
    for (let k = 1; k < list.length && common.length; k++) { const s = new Set(path(list[k])); common = common.filter(x => s.has(x)); }
    return common[0] ?? 0;
  }
  /** 系統の深さ（祖先の数）。記録が途切れたらそこまで */
  depthOf(id: number) {
    const R = this.reg, byId = new Map<number, number>();
    for (let i = 0; i < this.regCount; i++) byId.set(R[i * RK], i);
    let d = 0, cur = id; while (cur > 0 && d < this.regMax) { const row = byId.get(cur); if (row === undefined) break; cur = R[row * RK + 1]; if (cur > 0) d++; }
    return d;
  }
  /** 全体のまとめ。withError = false なら元素の保存の誤差（全セルの在庫の計算）を省く（毎刻みの記録用：Phase 2-6 の速さの改善） */
  summary(withError = true) {
    const tot = this.totals();
    const byMode = new Array(MODE_COUNT).fill(0), linMode = new Array(MODE_COUNT).fill(0);
    let biomass = 0, aliveN = 0, auto = 0, membrane = 0, fixers = 0, aerobic = 0;
    for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) {
      aliveN++; biomass += tot[j]; byMode[this.mode[j]] += tot[j]; linMode[this.mode[j]]++;
      if ((this.mode[j] >= 1 && this.mode[j] <= 3) || this.mode[j] === 5) auto++;
      if (this.isAerobic(j)) aerobic += tot[j];
      if (this.traits[j * NT + T.mem] >= 0.5) membrane++;
      if (this.traits[j * NT + T.nfix] >= 0.5) fixers++;
    }
    let extinct = 0; for (let i = 0; i < this.regCount; i++) if (this.reg[i * RK + RC.EXT] >= 0) extinct++;
    let cells = 0; for (let c = 0; c < this.n; c++) if (this.cellTotal(c) > 0) cells++;
    const L = this.ledger;
    let so4 = 0, ace = 0, fe2 = 0, fe3 = 0, o2 = 0, bif = 0, no3 = 0;
    const layerO2 = [0, 0, 0], byLayer = [0, 0, 0], layerNO3 = [0, 0, 0], layerOrg = [0, 0, 0];
    this.layers.forEach((Ly, l) => {
      for (let c = 0; c < this.n; c++) {
        const a = this.area[c];
        so4 += Ly.so4[c] * a; ace += Ly.ace[c] * a; fe2 += Ly.fe2[c] * a; fe3 += Ly.fe3[c] * a; o2 += Ly.o2[c] * a; bif += Ly.bif[c] * a; no3 += Ly.no3[c] * a;
        layerO2[l] += Ly.o2[c] * a; layerNO3[l] += Ly.no3[c] * a; layerOrg[l] += (Ly.doc[c] + Ly.necro[c] + Ly.ace[c]) * a;
        if (this.sp) { const S = this.sB[l], ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) if (this.slot[ix[q]] >= 0) byLayer[l] += vl[q] * a; }
        else for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) byLayer[l] += Ly.bio[c * this.cap + j] * a;
      }
    });
    return {
      biomass, lineages: aliveN, extinctTotal: L[LG.EXT_TOTAL], extinctNatural: Math.max(0, L[LG.EXT_TOTAL] - (L[LG.MERGES] + L[LG.CAPDROPS] - L[LG.EXT_BASE])), extinctNaturalComplete: !(L[LG.EXT_UNKNOWN] > 0), extinctCompute: L[LG.MERGES] + L[LG.CAPDROPS], born: L[LG.NEXT_ID], autotrophs: auto, protocells: membrane, fixers, aerobic, byMode, linMode, recorded: this.regCount, extinct, cells, rates: { ...this.rates },
      exchange: { co2: L[LG.CO2], h2: L[LG.H2], p: L[LG.P], water: L[LG.H2O], ch4: L[LG.CH4], n2: L[LG.N2], buriedC: L[LG.BURY_C], fallbackN: L[LG.ENV_TAKE + 2] - L[LG.NFIX], fallbackS: L[LG.ENV_TAKE + 5] - L[LG.SO4_IN] },
      totals: { methane: L[LG.METH], nfix: L[LG.NFIX], sox: L[LG.SOX], sred: L[LG.SRED], oxygen: L[LG.OXY], feox: L[LG.FEOX], bif: L[LG.BIF], pyrite: L[LG.PYR], siderite: L[LG.SID], fered: L[LG.FERED], resp: L[LG.RESP], o2ToAir: L[LG.O2], nitr: L[LG.NITR], denit: L[LG.DENIT], amm: L[LG.AMM], no3Assim: L[LG.NO3_ASSIM] },
      pools: { so4, ace, fe2, fe3, o2, bif, no3 }, layerO2, layerNO3, layerOrg, byLayer,
      iron: this.feBalance(),
      cap: { size: this.cap, reference: this.reference, grows: this.grows, changedFrom: this.capChange?.from ?? null, merges: L[LG.MERGES], drops: L[LG.CAPDROPS], full: L[LG.CAPFULL], dropMeanAge: L[LG.CAPDROPS] > 0 ? L[LG.DROP_AGE] / L[LG.CAPDROPS] : 0, dropMaxPeak: L[LG.DROP_PEAK], mergeMaxPeak: L[LG.MERGE_PEAK] },
      energy: L[LG.E_IN], error: withError ? this.conservationError() : NaN
    };
  }
  /** 地点の生命 */
  cellInfo(c: number) {
    const out: CellLineage[] = [];
    const L0 = this.layers[0];
    for (let j = 0; j < this.cap; j++) {
      if (this.slot[j] < 0) continue;
      const bl = [0, 1, 2].map(l => this.bioAt(l, c, j)), B = bl[0] + bl[1] + bl[2]; if (!(B > 0)) continue;
      out.push({ id: this.idOf(j), mode: this.mode[j], biomass: B, individuals: B * this.area[c] / BIO_PARAMS.UNIT, growth: this.growthAt(0, c, j), fit: this.fitAt(0, c, j), traits: Array.from(this.traits.subarray(j * NT, j * NT + NT)), layers: bl });
    }
    const lay = this.layers.map(L => ({ o2: L.o2[c], no3: L.no3[c], doc: L.doc[c], necro: L.necro[c], so4: L.so4[c], fe2: L.fe2[c], nh3: L.amt ? L.amt[c * S_COUNT + I_NH3] : NaN }));
    return { lineages: out.sort((a, b) => b.biomass - a.biomass), doc: L0.doc[c], ace: L0.ace[c], necro: L0.necro[c], so4: L0.so4[c], fe2: L0.fe2[c], fe3: L0.fe3[c] + this.layers[2].fe3[c], o2: L0.o2[c], bif: this.layers[2].bif[c], no3: L0.no3[c], layers: lay };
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
    // 疎な格納（S12.8）：行を c の昇順・行の中を j の昇順に書く（番号 c·cap + j の昇順＝密な格納の書き方と同じ。0 は行に無い）
    const spBio = (l: number) => {
      const S = this.sB[l], idx: number[] = [], val: number[] = [];
      for (let c = 0; c < this.n; c++) { const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) { idx.push(c * this.cap + ix[q]); val.push(vl[q]); } }
      return { idx: Float64Array.from(idx), val: Float64Array.from(val), stride: this.cap };
    };
    const L0 = this.layers[0];
    const b = this.sp ? spBio(0) : sparse(L0.bio, this.cap), dc = sparse(L0.doc, 1), ne = sparse(L0.necro, 1), ac = sparse(L0.ace, 1), so = sparse(L0.so4, 1), f2 = sparse(L0.fe2, 1), f3 = sparse(L0.fe3, 1), ox = sparse(L0.o2, 1), bf = sparse(Float64Array.from(L0.bif), 1);
    // Phase 2-6：硝酸と、深層（L1）・堆積物（L2）の層
    const extra: Record<string, { type: string; data: Uint8Array }> = {};
    const put = (key: string, arr: Float64Array, stride = 1) => { const x = sparse(arr, stride); extra[key + 'Idx'] = f64(x.idx); extra[key + 'Val'] = f64(x.val); };
    put('no3', L0.no3); put('buriedC', Float64Array.from(this.buriedC));
    for (const l of [1, 2]) {
      const L = this.layers[l], p = 'L' + l;
      if (this.sp) { const x = spBio(l); extra[p + 'bioIdx'] = f64(x.idx); extra[p + 'bioVal'] = f64(x.val); } else put(p + 'bio', L.bio, this.cap);
      put(p + 'doc', L.doc); put(p + 'necro', L.necro); put(p + 'ace', L.ace); put(p + 'so4', L.so4); put(p + 'fe2', L.fe2); put(p + 'fe3', L.fe3); put(p + 'o2', L.o2); put(p + 'no3', L.no3); put(p + 'amt', L.amt!, S_COUNT);
      put(p + 'bif', Float64Array.from(L.bif));
    }
    return {
      ...extra, bioLayers: f64(Float64Array.of(3, S_COUNT)),
      bioSlot: f64(Float64Array.from(this.slot)), bioTraits: f32(this.traits), bioMode: f64(Float64Array.from(this.mode)), bioCause: f64(Float64Array.from(this.lastCause)),
      bioIdx: f64(b.idx), bioVal: f64(b.val), docIdx: f64(dc.idx), docVal: f64(dc.val), necroIdx: f64(ne.idx), necroVal: f64(ne.val), aceIdx: f64(ac.idx), aceVal: f64(ac.val), so4Idx: f64(so.idx), so4Val: f64(so.val), bioNT: f64(Float64Array.of(NT, BH_K, G)), bioGenCp: f64(Float64Array.from(this.gcp)), bioGenQ: f32(this.gq),
      fe2Idx: f64(f2.idx), fe2Val: f64(f2.val), fe3Idx: f64(f3.idx), fe3Val: f64(f3.val), o2Idx: f64(ox.idx), o2Val: f64(ox.val), bifIdx: f64(bf.idx), bifVal: f64(bf.val), bioEvents: f64(this.events),
      bioReg: f64(this.reg.slice(0, this.regCount * RK)), bioLedger: f64(this.ledger), bioHist: f64(this.hist)
    };
  }
  private decode(fields: Record<string, { type: string; data: Uint8Array }>) {
    const f64 = (k: string) => { const x = fields[k]; return x ? new Float64Array(x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength)) : null; };
    const f32 = (k: string) => { const x = fields[k]; return x ? new Float32Array(x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength)) : null; };
    const slot = f64('bioSlot'); if (!slot) return;
    // 保存したときの容量 c0（S12.3：容量を変えられるようにした。版の古い保存は 32）。系統 j は同じ枠 j に読む（c0 ≤ cap）
    const c0 = slot.length;
    // 不正な長さ・番号は黙って切り捨てずにエラー（S12.4、レビュー項目4）
    const bad = (msg: string) => { throw new Error(`生物圏の保存データが壊れています（${msg}）`); };
    if (c0 > this.cap) bad(`系統の容量 ${c0} が いまの容量 ${this.cap} より大きい`);
    // 版3（形質12・記録24列・歴史5列）からの変換：窒素固定の形質は 0、新しい列は 0
    const dims = f64('bioNT'), nt0 = dims ? dims[0] : 12, bk0 = dims ? dims[1] : 5, g0 = dims && dims.length > 2 ? dims[2] : 0, rk0 = nt0 + 12 + (g0 > 0 ? 2 * g0 + 2 : 0);
    // S12.5（レビュー項目4）：現行の形式（遺伝の部品のある Phase 2-12A 以降の保存）は、必須の項目の欠落・形の不一致をエラーにする。
    // 旧形式（遺伝の部品の無い保存）は、無い項目を初期値で補う従来の扱いのまま（形式で分ける）
    // S12.6（レビュー項目2）：形式の判定を g0 > 0 だけにしない。bioNT の長さは 2（Phase 2-12A より前）か 3（現行）だけ。長さ 3 なら部品の数は
    // いまの G に限り、0・負・別の数は旧形式へ落とさずエラー。遺伝の部品（bioGenCp・bioGenQ）がある保存は現行の形式に限る（bioNT の欠落・長さ 2 と矛盾）
    if (dims && dims.length !== 2 && dims.length !== 3) bad(`bioNT の長さ ${dims.length} が 2（旧形式）・3（現行の形式）でない`);
    const current = !!dims && dims.length === 3;
    if (!current && (fields['bioGenCp'] || fields['bioGenQ'])) bad('遺伝の部品があるのに bioNT に部品の数が無い（現行の形式の bioNT の欠落・旧形式との矛盾）');
    // S12.7（S12.6 レビュー項目2）：bioNT と遺伝の部品の両方が欠けた現行の保存を旧形式に誤分類しない。bioNT は Phase 2-4、層（bioLayers）は Phase 2-6 からなので、
    // 層があって bioNT が無い保存は矛盾。bioNT の無い保存（Phase 2-3 以前）の形（形質 12・歴史 5 列・記録 24 列）と合わない形質・歴史・記録の長さは下でエラーになる
    if (!dims && fields['bioLayers']) bad('層（bioLayers、Phase 2-6 以降）があるのに bioNT（Phase 2-4 以降）が無い');
    if (current) {
      if (g0 !== G || nt0 !== NT || bk0 !== BH_K) bad(`形式の大きさ（形質 ${nt0}・歴史の列 ${bk0}・部品 ${g0}）が いまの形式（${NT}・${BH_K}・${G}）と違う`);
      const miss = CURRENT_REQUIRED.filter(k => !fields[k]);
      if (miss.length) bad(`必須の項目が無い：${miss.join('、')}`);
      const lyr = f64('bioLayers')!;
      if (lyr.length !== 2 || lyr[0] !== 3 || lyr[1] !== S_COUNT) bad(`層の形（bioLayers ${Array.from(lyr).join(',')}）が 3 層・${S_COUNT} 分子と違う`);
      const lgr = f64('bioLedger')!; if (lgr.length !== LG.LEN) bad(`台帳の長さ ${lgr.length} ≠ ${LG.LEN}`);
      if (f64('bioEvents')!.length !== this.events.length) bad('出来事の記録の長さが違う');
      if (f64('bioHist')!.length !== BH_MAX * BH_K) bad('歴史の記録の長さが違う');
    }
    // 数値でない値（NaN・Infinity）はどの形式でも拒否する
    const finite = (k: string, a: ArrayLike<number> | null) => { if (a) for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) bad(`${k} の ${i} 番目が数値でない（${a[i]}）`); };
    for (const k of ['bioTraits', 'bioGenQ']) finite(k, f32(k));
    for (const k of ['bioMode', 'bioCause', 'bioGenCp', 'bioReg', 'bioLedger', 'bioEvents', 'bioHist', 'bioNT', 'bioLayers']) finite(k, f64(k));
    const rg = f64('bioReg');
    if (rg && rg.length % rk0 !== 0) bad(`記録の長さ ${rg.length} が列の数 ${rk0} の倍数でない`);
    const rows = rg ? rg.length / rk0 : 0;
    if (rows > REG_HARD) bad(`記録の行の数 ${rows} が上限 ${REG_HARD} を超える`);
    if (this.reference && rows > this.regLimit) bad(`記録の行の数 ${rows} が参照計算の記録の上限 ${this.regLimit} を超える`);
    if (rows > this.regMax) this.growReg(rows);
    for (let j = 0; j < c0; j++) { const v = slot[j]; if (!(Number.isInteger(v) && v >= -1 && v < rows)) bad(`系統の枠 ${j} の記録の番号 ${v} が範囲外`); }
    // 同じ記録の行を2つの枠が指す保存はエラー（S12.6）
    { const seen = new Set<number>(); for (let j = 0; j < c0; j++) { const v = slot[j]; if (v < 0) continue; if (seen.has(v)) bad(`系統の枠 ${j} の記録の番号 ${v} が別の枠と重複`); seen.add(v); } }
    for (let j = 0; j < this.cap; j++) this.slot[j] = j < c0 ? slot[j] : -1;
    const tr = f32('bioTraits');
    if (tr && tr.length !== c0 * nt0) bad(`形質の長さ ${tr.length} ≠ ${c0}×${nt0}`);
    if (tr) for (let j = 0; j < c0; j++) for (let x = 0; x < Math.min(nt0, NT); x++) this.traits[j * NT + x] = tr[j * nt0 + x];
    const md = f64('bioMode'); if (md && md.length !== c0) bad(`代謝の型の長さ ${md.length} ≠ ${c0}`);
    if (md) for (let j = 0; j < c0; j++) { if (!(Number.isInteger(md[j]) && md[j] >= 0 && md[j] < MODE_COUNT)) bad(`系統の枠 ${j} の代謝の型 ${md[j]} が範囲外`); this.mode[j] = md[j]; }
    // Phase 2-12A：遺伝の部品。無い（古い保存）ときは形質から作る。表現型は部品から計算し直す
    const gc = f64('bioGenCp'), gqq = f32('bioGenQ');
    if ((gc || gqq) && !(gc && gqq && gc.length === c0 * G && gqq.length === c0 * G)) bad(`遺伝の部品の長さが ${c0}×${G} でない`);
    if (gc && gqq) {
      // 部品のコピー数は 0〜MAX_COPY の整数、質は 0〜1（S12.5）
      for (let i = 0; i < c0 * G; i++) { if (!(Number.isInteger(gc[i]) && gc[i] >= 0 && gc[i] <= MAX_COPY)) bad(`部品のコピー数 ${gc[i]}（${i} 番目）が 0〜${MAX_COPY} の整数でない`); if (!(gqq[i] >= 0 && gqq[i] <= 1)) bad(`部品の質 ${gqq[i]}（${i} 番目）が 0〜1 でない`); }
      for (let i = 0; i < c0 * G; i++) this.gcp[i] = gc[i]; this.gq.set(gqq);
    }
    else for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) genomeFromTraits(this.traits, j * NT, this.mode[j], this.gcp, this.gq, j * G);
    for (let j = 0; j < this.cap; j++) if (this.slot[j] >= 0) phenotype(this.gcp, this.gq, j * G, this.mode[j], this.traits, j * NT);
    const cs = f64('bioCause'); if (cs && cs.length !== c0) bad(`死亡の原因の長さ ${cs.length} ≠ ${c0}`);
    if (cs) for (let j = 0; j < c0; j++) this.lastCause[j] = cs[j] ?? 0;
    const pair = (ik: string, vk: string) => { const i = f64(ik), v = f64(vk); if (!i && !v) return null; if (!i || !v || i.length !== v.length) bad(`${ik}・${vk} の長さが合わない`); return [i!, v!] as const; };
    // 疎な格納の検証（S12.5）：番号の重複、数値でない量、負の在庫はどの形式でも拒否する（encode は 0 でない量を番号の順に1回ずつ書く）
    const checkVal = (vk: string, x: number, v: number) => { if (!Number.isFinite(v)) bad(`${vk} の量が数値でない（番号 ${x}：${v}）`); if (v < 0) bad(`${vk} の量が負（番号 ${x}：${v}）`); };
    const dup = (ik: string, i: Float64Array) => { const o = Float64Array.from(i).sort(); for (let q = 1; q < o.length; q++) if (o[q] === o[q - 1]) bad(`${ik} の番号 ${o[q]} が重複`); };
    const fill = (arr: Float64Array, ik: string, vk: string) => { const p = pair(ik, vk); if (!p) return; const [i, v] = p; for (let q = 0; q < i.length; q++) { const x = i[q]; if (!(Number.isInteger(x) && x >= 0 && x < arr.length)) bad(`${ik} の番号 ${x} が範囲外（0〜${arr.length - 1}）`); checkVal(vk, x, v[q]); } dup(ik, i); for (let q = 0; q < i.length; q++) arr[i[q]] = v[q]; };
    // セル × 系統の量：保存の並び（c·c0 + j）を いまの容量の並び（c·cap + j）に直す
    const fillBio = (l: number, ik: string, vk: string) => { const p = pair(ik, vk); if (!p) return; const [i, v] = p; for (let q = 0; q < i.length; q++) { const x = i[q]; if (!(Number.isInteger(x) && x >= 0 && x < this.n * c0)) bad(`${ik} の番号 ${x} が範囲外（セル ${this.n}×容量 ${c0}）`); checkVal(vk, x, v[q]); } dup(ik, i); for (let q = 0; q < i.length; q++) { const x = i[q], c = Math.floor(x / c0), j = x - c * c0; if (this.slot[j] < 0 && v[q] > 0) bad(`${vk} の空きの枠 ${j}（セル ${c}）に正の生物量 ${v[q]}`); if (this.sp) this.sB[l].set(c, j, v[q]); else this.layers[l].bio[c * this.cap + j] = v[q]; } };
    const L0 = this.layers[0];
    fillBio(0, 'bioIdx', 'bioVal'); fill(L0.doc, 'docIdx', 'docVal'); fill(L0.necro, 'necroIdx', 'necroVal'); fill(L0.ace, 'aceIdx', 'aceVal'); fill(L0.so4, 'so4Idx', 'so4Val'); fill(L0.fe2, 'fe2Idx', 'fe2Val'); fill(L0.fe3, 'fe3Idx', 'fe3Val'); fill(L0.o2, 'o2Idx', 'o2Val');
    fill(L0.no3, 'no3Idx', 'no3Val');
    { const bc = new Float64Array(this.n); fill(bc, 'buriedCIdx', 'buriedCVal'); this.buriedC.set(bc); }
    { const bf = new Float64Array(this.n); fill(bf, 'bifIdx', 'bifVal'); L0.bif.set(bf); }
    // 版5以前の保存データには深層・堆積物の層が無い（表層の量だけで続ける）
    const ly = f64('bioLayers');
    if (ly && ly[1] === S_COUNT) for (const l of [1, 2]) {
      const L = this.layers[l], p = 'L' + l;
      fillBio(l, p + 'bioIdx', p + 'bioVal'); fill(L.doc, p + 'docIdx', p + 'docVal'); fill(L.necro, p + 'necroIdx', p + 'necroVal'); fill(L.ace, p + 'aceIdx', p + 'aceVal');
      fill(L.so4, p + 'so4Idx', p + 'so4Val'); fill(L.fe2, p + 'fe2Idx', p + 'fe2Val'); fill(L.fe3, p + 'fe3Idx', p + 'fe3Val'); fill(L.o2, p + 'o2Idx', p + 'o2Val'); fill(L.no3, p + 'no3Idx', p + 'no3Val'); fill(L.amt!, p + 'amtIdx', p + 'amtVal');
      const bf = new Float64Array(this.n); fill(bf, p + 'bifIdx', p + 'bifVal'); L.bif.set(bf);
    }
    // 出来事の記録の長さは Phase 2-5 から変わっていない。違う長さは黙って捨てずにエラー（S12.7）
    const ev = f64('bioEvents'); if (ev && ev.length !== this.events.length) bad(`出来事の記録の長さ ${ev.length} ≠ ${this.events.length}`); if (ev) this.events.set(ev);
    if (rg) {
      for (let i = 0; i < rows; i++) {
        const a = i * rk0, o = i * RK;
        for (let k = 0; k < 5; k++) this.reg[o + k] = rg[a + k];
        for (let x = 0; x < NT; x++) this.reg[o + RC.TR + x] = x < nt0 ? rg[a + 5 + x] : 0;
        for (let k = 0; k < 7; k++) this.reg[o + RC.PEAK + k] = rg[a + 5 + nt0 + k];
        if (g0 === G) { for (let k = 0; k < 2 * G + 2; k++) this.reg[o + RC.GCP + k] = rg[a + 12 + nt0 + k]; }
        else {
          // Phase 2-12A より前の記録：形質から遺伝の部品を作る（表示・系統樹用。科学計算の版が違うので続きの計算には使わない）
          genomeFromTraits(this.reg, o + RC.TR, this.reg[o + RC.MODE], this.nCp, this.nQ, 0);
          for (let g = 0; g < G; g++) { this.reg[o + RC.GCP + g] = this.nCp[g]; this.reg[o + RC.GQ + g] = this.nQ[g]; }
        }
      }
    }
    const lg = f64('bioLedger');
    if (lg) {
      // 台帳の整数のカウンタ・乱数の状態・フラグの範囲（S12.6、レビュー項目2。どの形式でも）
      const at = (k: number) => k < lg.length ? lg[k] : 0;
      // S12.7（S12.6 レビュー項目2）：Number.isInteger は安全な整数（±2⁵³−1 以内で +1 が正確）を保証しないので Number.isSafeInteger。
      // 累計のカウンタ（NEXT_ID・HCOUNT・EVN・MERGES・CAPDROPS・CAPFULL・EXT_TOTAL・EXT_BASE）は安全な整数まで。HCOUNT・EVN は累計で、
      // 輪の添字は（累計 mod 行数）なので行数の上限は無い。REG_COUNT は記録の行の数（添字の上限）なので REG_HARD まで、PRESENT は代謝の型のビットの集合なので 2^MODE_COUNT 未満
      for (const [name, k] of [['REG_COUNT', LG.REG_COUNT], ['NEXT_ID', LG.NEXT_ID], ['HCOUNT', LG.HCOUNT], ['MERGES', LG.MERGES], ['CAPDROPS', LG.CAPDROPS], ['CAPFULL', LG.CAPFULL], ['EVN', LG.EVN], ['PRESENT', LG.PRESENT], ['EXT_TOTAL', LG.EXT_TOTAL], ['EXT_BASE', LG.EXT_BASE]] as const) {
        const v = at(k); if (!(Number.isSafeInteger(v) && v >= 0)) bad(`台帳の ${name}（${k} 番）${v} が 0 以上の安全な整数でない`);
      }
      if (at(LG.REG_COUNT) > REG_HARD) bad(`台帳の REG_COUNT ${at(LG.REG_COUNT)} が記録の上限 ${REG_HARD} を超える`);
      if (at(LG.PRESENT) >= 2 ** MODE_COUNT) bad(`台帳の PRESENT ${at(LG.PRESENT)} が代謝の型 ${MODE_COUNT} 個のビットの集合でない`);
      // 乱数の生成器 sfc32 は 32 ビットの計数器 d を持ち、どの状態（全ゼロを含む）からも周期は 2³² 以上なので、禁止の状態は無い（rng.ts）。範囲だけを確かめる
      for (const [name, k] of [['RNG_INIT', LG.RNG_INIT], ['EXT_UNKNOWN', LG.EXT_UNKNOWN]] as const) { const v = at(k); if (v !== 0 && v !== 1) bad(`台帳の ${name}（${k} 番）${v} が 0・1 でない`); }
      if (at(LG.RNG_INIT) === 1) for (let i = 0; i < 4; i++) { const v = at(LG.RNG + i); if (!(Number.isInteger(v) && v >= 0 && v <= 0xffffffff)) bad(`乱数の状態（${LG.RNG + i} 番）${v} が 32 ビットの符号なし整数でない`); }
      if (at(LG.REG_COUNT) > at(LG.NEXT_ID)) bad(`記録の数 ${at(LG.REG_COUNT)} が配った ID の数 ${at(LG.NEXT_ID)} より多い`);
      if (at(LG.EXT_BASE) > at(LG.MERGES) + at(LG.CAPDROPS)) bad(`EXT_BASE ${at(LG.EXT_BASE)} がまとめた＋除いた回数より多い`);
      this.ledger.set(lg.subarray(0, Math.min(lg.length, this.ledger.length)));
    }
    // 記録の ID：1 以上の整数・重複なし・台帳の配った ID の数以下（S12.6）
    if (rg) {
      const ids = new Set<number>(), maxId = lg && lg.length > LG.NEXT_ID ? lg[LG.NEXT_ID] : Infinity;
      for (let i = 0; i < rows; i++) { const id = rg[i * rk0]; if (!(Number.isSafeInteger(id) && id >= 1 && id <= maxId)) bad(`記録 ${i} 行目の ID ${id} が範囲外（1〜${maxId}）`); if (ids.has(id)) bad(`記録の ID ${id} が重複`); ids.add(id); }
    }
    // 旧版（Phase 2-6 より前）の保存は記録を閉じた系統の累計 EXT_TOTAL が無く、まとめた・除いた回数だけがある。読み込んだ時点の
    // まとめた＋除いた回数を EXT_BASE に置き、自然の絶滅 = EXT_TOTAL −（まとめた＋除いた − EXT_BASE）とする（以前の自然の絶滅は数えられないので不完全と表示。S12.4、レビュー項目4）
    // 現行の形式（EXT_TOTAL を数えている版）はこの補いをせず、下の整合の検証でエラーにする（S12.7）
    if (!current && this.ledger[LG.EXT_TOTAL] === 0 && this.ledger[LG.EXT_BASE] === 0 && this.ledger[LG.MERGES] + this.ledger[LG.CAPDROPS] > 0) this.ledger[LG.EXT_BASE] = this.ledger[LG.MERGES] + this.ledger[LG.CAPDROPS];
    // 自然の絶滅の数の完全性は別のフラグ（EXT_UNKNOWN）で表す（S12.5、レビュー項目4：EXT_BASE が 0 でも、旧版の自然の絶滅の数が分からない場合がある）。
    // 台帳が EXT_TOTAL より前の版、EXT_BASE を置いた保存、累計が 0 なのに絶滅した記録がある保存は、それ以前の自然の絶滅を数えていない
    // 台帳の無い保存は、自然の絶滅の数が分からない（完全と表示しない。S12.6）
    if (!lg) this.ledger[LG.EXT_UNKNOWN] = 1;
    if (lg) {
      let extRows = false;
      for (let i = 0; i < Math.min(rows, this.regCount) && !extRows; i++) if (this.reg[i * RK + RC.EXT] >= 0) extRows = true;
      if (lg.length <= LG.EXT_TOTAL || this.ledger[LG.EXT_BASE] > 0 || (this.ledger[LG.EXT_TOTAL] === 0 && extRows)) this.ledger[LG.EXT_UNKNOWN] = 1;
    }
    if (rg && lg && lg.length > LG.REG_COUNT && this.ledger[LG.REG_COUNT] !== rows) bad(`記録の数 ${this.ledger[LG.REG_COUNT]} が保存の行の数 ${rows} と合わない`);
    // 系統の枠の記録の番号と、記録の数の対応（記録の数より後ろの行を指していない）
    for (let j = 0; j < c0; j++) if (this.slot[j] >= this.regCount && lg) bad(`系統の枠 ${j} の記録の番号 ${this.slot[j]} が記録の数 ${this.regCount} 以上`);
    if (current) {
      // S12.7（S12.6 レビュー項目2）：記録の生存・絶滅と枠の整合（現行の形式）。extinguish は記録を閉じる（EXT ≥ 0）と同時に枠を空け、
      // newRecord は EXT = −1 の行を作って枠に入れるので、枠が指す行は生きていて（EXT < 0）、生きている行はちょうど1つの枠に指される
      const pointed = new Uint8Array(this.regCount);
      for (let j = 0; j < c0; j++) { const r = this.slot[j]; if (r < 0) continue; pointed[r] = 1; if (this.reg[r * RK + RC.EXT] >= 0) bad(`系統の枠 ${j} が絶滅した記録 ${r} 行目（ID ${this.reg[r * RK]}）を指す`); }
      let extRowsN = 0;
      for (let i = 0; i < this.regCount; i++) { const x = this.reg[i * RK + RC.EXT]; if (x >= 0) extRowsN++; else if (x !== -1) bad(`記録 ${i} 行目の絶滅の時刻 ${x} が −1（生存）・0 以上でない`); else if (!pointed[i]) bad(`生きている記録 ${i} 行目（ID ${this.reg[i * RK]}）を指す枠が無い`); }
      // EXT_TOTAL（記録を閉じた累計）は、まとめた・除いた回数（EXT_BASE 以後）と、残っている絶滅の記録の数（記録の整理で減るだけ）以上
      const L = this.ledger, forced = L[LG.MERGES] + L[LG.CAPDROPS] - L[LG.EXT_BASE];
      if (L[LG.EXT_TOTAL] < forced) bad(`EXT_TOTAL ${L[LG.EXT_TOTAL]} がまとめた・除いた回数 ${forced} より少ない（自然の絶滅が負）`);
      if (L[LG.EXT_TOTAL] < extRowsN) bad(`EXT_TOTAL ${L[LG.EXT_TOTAL]} が絶滅の記録の数 ${extRowsN} より少ない`);
    }
    else if (this.ledger[LG.EXT_TOTAL] < this.ledger[LG.MERGES] + this.ledger[LG.CAPDROPS] - this.ledger[LG.EXT_BASE]) this.ledger[LG.EXT_UNKNOWN] = 1; // 旧形式：途中の版をまたいだ保存は合わないことがある（不完全と表示）
    const bh = f64('bioHist');
    // 歴史の行数（BH_MAX）は Phase 2-3 から同じ。列の数（bk0）と合わない長さは黙って捨てずにエラー（S12.7：bioNT の欠落した現行の保存を旧形式として読まない）
    if (bh && bh.length !== BH_MAX * bk0) bad(`歴史の記録の長さ ${bh.length} ≠ ${BH_MAX}×${bk0}`);
    if (bh) for (let i = 0; i < BH_MAX; i++) for (let k = 0; k < Math.min(bk0, BH_K); k++) this.hist[i * BH_K + k] = bh[i * bk0 + k];
  }
}

/** 現行の形式（Phase 2-12A 以降）の保存に必須の項目（S12.5） */
const CURRENT_REQUIRED = (() => {
  const pairs = (p: string, ks: string[]) => ks.flatMap(k => [p + k + 'Idx', p + k + 'Val']);
  return ['bioSlot', 'bioTraits', 'bioMode', 'bioCause', 'bioNT', 'bioGenCp', 'bioGenQ', 'bioLayers', 'bioEvents', 'bioReg', 'bioLedger', 'bioHist',
    ...pairs('', ['bio', 'doc', 'necro', 'ace', 'so4', 'fe2', 'fe3', 'o2', 'bif', 'no3', 'buriedC']),
    ...pairs('L1', ['bio', 'doc', 'necro', 'ace', 'so4', 'fe2', 'fe3', 'o2', 'no3', 'amt', 'bif']), ...pairs('L2', ['bio', 'doc', 'necro', 'ace', 'so4', 'fe2', 'fe3', 'o2', 'no3', 'amt', 'bif'])];
})();

/** genes：部品ごとのコピー数（genome.ts の GENES の順）、geneQuality：質、donor：水平伝播の相手の系統（0 = なし）、kind：生まれたときの変異の種類（MUT_KIND） */
export interface LineageRecord { id: number; parent: number; born: number; cell: number; mode: number; traits: number[]; peak: number; abundance: number; cells: number; extinct: number | null; cause: number; hypothesis: number; mergedInto: number; alive: boolean; genes?: number[]; geneQuality?: number[]; donor?: number; kind?: number }
export interface CellLineage { id: number; mode: number; biomass: number; individuals: number; growth: number; fit: number; traits: number[]; layers?: number[] }

/** 従属栄養が使える有機物（生命エンジンの分子） */
export const ORG = [SP.hcho, SP.aa, SP.sugar, SP.base, SP.fa, SP.nt, SP.pep, SP.rna];
/** ORG の分子 1 mol あたりの炭素（Phase 2-12A：毎回の辞書の参照をやめる） */
const ORG_C = ORG.map(s => SPECIES[s].atoms.C ?? 0);
/** 層のあいだで混ぜる化学の量（NH₃・H₂S・有機物） */
const MIX_SP = [I_NH3, I_H2S, ...ORG];
export interface LayerState {
  bio: Float64Array; doc: Float64Array; ace: Float64Array; so4: Float64Array; h2loc: Float64Array; necro: Float64Array;
  fe2: Float64Array; fe3: Float64Array; o2: Float64Array; no3: Float64Array; bif: Float32Array; growth: Float32Array; fit: Float32Array;
  /** 深層・堆積物の化学の量（セル × 分子、mol/m²）。表層は生命エンジンの化学の量なので null */
  amt: Float64Array | null;
  h2Rate: Float64Array; h2Left: Float64Array; cred: Float64Array; wasAct: Uint8Array;
}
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
 * 形質・代謝の型・遺伝の部品から決まる速さ（トレードオフ：どの形質にもコストがある）。生物圏の計算と観察画面で同じ式を使う（Phase 2-12A）。
 * rmax：最大の増える速さ（1/年）、Y：収率、maint：維持のエネルギー（バイオマス換算 1/年）、death：基本の死亡（1/年）、K：半飽和、mut：有害な変異の割合
 */
export function kineticsOf(tr: ArrayLike<number>, o: number, md: number, gcp: Uint8Array, gq: Float32Array, go: number) {
  const P = BIO_PARAMS;
  const invest = 0.25 * (tr[o + T.heat] + tr[o + T.cold] + tr[o + T.acid] + tr[o + T.alk] + tr[o + T.salt] + tr[o + T.uv])
    + 0.3 * (tr[o + T.upt] + tr[o + T.dur] + tr[o + T.mem]) + 0.2 * tr[o + T.rate] + 0.25 * tr[o + T.o2tol];
  const eff = tr[o + T.eff], fid = tr[o + T.fid];
  const mut = 0.02 + 0.3 * (1 - fid);                    // 複製1回あたりの有害な変異の割合（Eigen の誤りのしきい値の考え方の簡略化）
  const viable = Math.pow(1 - mut, 10);                 // 子のうち生きられる割合
  const rmax = P.R_MAX * (0.2 + 0.8 * tr[o + T.rate]) * (1 - 0.5 * eff) * (1 - 0.5 * fid) * viable / (1 + invest);
  const yieldF = 0.5 + eff;                             // 速さと収率のトレードオフ（Pfeiffer, Schuster & Bonhoeffer 2001）
  const nfix = tr[o + T.nfix], photo = md === 3 || md === 5;
  const Y0 = [P.Y_HET, P.Y_AUTO, P.Y_METH, P.Y_PHOTO, P.Y_SRB, P.Y_PHOTO, P.Y_FERED, P.Y_AER, P.Y_NIT, P.Y_DEN][md];
  // 窒素固定の酵素（ニトロゲナーゼ）を持つコスト、水を分解するしくみ（光化学系II）のコスト（光合成だけ）
  const Y = Y0 * yieldF * (1 - P.NFIX_COST * nfix) * (photo ? 1 - P.OX_COST * tr[o + T.ox] : 1);
  // Phase 2-12A：遺伝の部品の構造のコスト（コピーの総数）と細胞分裂の部品（無いと増えられない。質が下がると遅くなる）
  // 必須の部品（複製・たんぱく質合成・ATP 合成酵素・いまの代謝の主な経路）が1つでも無いと増えられない（修正：以前は細胞分裂だけで、
  // ATP 合成酵素を失うと効率の形質が 0 になり、速さと収率のトレードオフでかえって速く増えていた）
  // S12.2：コピー数だけでなく働き（質 × 量の効果）も見る。複製・たんぱく質合成・（化学浸透の型の）ATP 合成酵素・主な経路の働きが最低限（F_FUNC）未満なら
  // 比例して増えられなくなる（機能の喪失）。最低限以上では速さと収率のトレードオフ（効率の違い）だけが効く。発酵は ATP 合成酵素を必須にしない（genome.ts）
  const gc = genomeCost(gcp, go), dv = hasEssentials(gcp, go, md) ? Math.min(1, 2 * gq[go + GI.div] * dose(gcp[go + GI.div])) * essentialFactor(gcp, gq, go, md) : 0;
  const rmaxG = rmax * dv / gc;
  const maint = P.M0 * (1 + 2 * invest) * gc;
  const death = P.D0 * (1 - 0.8 * tr[o + T.dur]) * (1 - 0.5 * tr[o + T.mem]);
  const K = (md === 0 || md === 4 || md === 6 || md === 7 || md === 9 ? P.K_ORG : P.K_H2) * (1 - 0.9 * tr[o + T.upt]);
  return { rmax: rmaxG, Y, maint, death, K, mut, invest, nfix, ox: photo ? tr[o + T.ox] : 0, genomeCost: gc };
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
    // B∞ が資源で制限される範囲（Bsw 以上）より下なら（μ < δ：光が無い・環境が合わないなど）、B は Bsw まで減ったあと
    // 資源が十分な範囲の式（増える速さ μ − δ < 0）で減る。Phase 2-6 の検証で修正：以前は資源の式のまま B∞ へ近づき、
    // μ = 0 の系統（暗い深層の光合成の生物など）が、取り込んだ基質で「増えた」ことになっていた
    if (k > 0 && Binf < Bsw && B > Bsw) {
      const ts = Math.log((B - Binf) / (Bsw - Binf)) / k;
      if (ts < rem) {
        intB += Binf * ts + (B - Binf) * (1 - Math.exp(-k * ts)) / k;
        B = Bsw;
        const r = mu - d, t2 = rem - ts, B1 = Math.abs(r) < 1e-12 ? B : B * Math.exp(r * t2);
        intB += Math.abs(r) < 1e-12 ? B * t2 : (B1 - B) / r;
        SP_OUT.B1 = Math.max(0, B1); SP_OUT.intB = Math.max(0, intB); SP_OUT.limited = limited; return SP_OUT;
      }
    }
    const e = Math.exp(-k * rem);
    const B1 = Binf + (B - Binf) * e;
    intB += k > 0 ? Binf * rem + (B - Binf) * (1 - e) / k : B * rem;
    B = B1;
  }
  SP_OUT.B1 = Math.max(0, B); SP_OUT.intB = Math.max(0, intB); SP_OUT.limited = limited; return SP_OUT;
}
/** solvePop の結果（使い回す。呼ぶ側はすぐ読む：Phase 2-12A） */
const SP_OUT = { B1: 0, intB: 0, limited: false };
