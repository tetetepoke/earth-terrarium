/**
 * Phase 2-12A：世界全体の C/H/N/O/P/S/Fe の収支の時系列の本体（S12.12。S12.13 でチャッピーの S12.12 レビューの追加修正：
 * 初期行を含む有限性・物理在庫の非負の検査、0 刻みの打ち切りを成功にしない、部分検証と完走の区別、判定の範囲の明記、整数の上限）。
 * scripts/global-budget.mts（長い計算・生データ）と tests/phase212a-budget.test.ts（CI 用の短い回帰テスト）から使う。
 *
 * 貯蔵庫の列挙（重複なく数えられるかを元素ごとに明記する）：
 * - 環境の元素の台帳（src/sim/minerals.ts、kg → mol）：マントル・海洋地殻・大陸地殻・堆積物・海水・大気・鉱床・宇宙へ（水素の散逸の行き先）の 8 つ。
 *   列 RES_COUNT は「総量の基準」で、生命との交換（addOcean・addReservoir・addSediment）のたびに動く。
 * - 生命エンジンの分子（化学進化のたまり。SPECIES の原子の数 × 量 × 面積）
 * - 生物圏（Biosphere.inventory：生物・DOC・硫酸・その場の H₂・硝酸・深層と堆積物の化学の量、O は鉄の酸化物と溶けた O₂ を含む。鉄は feBalance の在庫）
 * 外部との出入り：モデルに惑星の外からの流入（隕石など）は無い。水素の散逸は「宇宙へ」の貯蔵庫に数えるので、閉じた系として合計は一定のはず。
 *
 * 元素ごとの数え方（コードの交換の経路から。simulation.ts の applyLifeExchange）：
 * - P・Fe：生物が取り込むときに台帳から出して基準も動かす（addOcean・海洋地殻の addReservoir）。埋没は生命 → 堆積物（addSediment）。
 *   → 全体 = 台帳の 8 つ + 生命エンジン + 生物圏 が重複なく数えられ、一定のはず（**判定する**）。
 *   ただしこの閉じ方は**モデルの交換の経路**（取り込みと埋没で台帳と生命の間を移すこと）に依存し、独立した科学的な証明ではない。
 * - C・H・N・O・S：台帳の海水・大気に生物の分も含めて数えている（取り込みで台帳から引かない）。CO₂・CH₄・O₂・H₂ は大気化学エンジンの量と放出の速さで
 *   別に動き、水（H₂O の H・O）は水循環エンジンが数え、台帳には入っていない。→ 台帳と生命を足すと二重に数えるので、**全体の合計は未検証**。
 *
 * 判定の範囲（JUDGED）：
 * - 失敗にする：P・Fe の全体の相対残差が許容値を超える／初期行を含む全部の行の、全元素の 8 貯蔵庫・基準・生命エンジン・生物圏・（P・Fe の）全体・
 *   診断の数が非有限／物理在庫（8 貯蔵庫・生命エンジン・生物圏）が負／P・Fe の初期の全体が 0 以下（相対残差が定義できない）／1 刻みも進まない。
 * - 記録だけ（判定しない）：環境の台帳の閉じ方（合計 − 基準）、窒素の台帳と大気化学の差、C・H・N・O・S の各量。
 *   環境の台帳の閉じ方は src/sim/minerals.ts の conservationError と同じ考えで、基準が生命との交換で動くので、ここでは台帳の内部の検査として値を並べる。
 * 完走と部分検証：容量の停止（CapacityExhausted・ReferenceStop）で止まったら status = 'partial'（止まるまでの刻みだけの検証で、科学的な結果ではない）。
 * 1 刻みも進まずに止まったら status = 'none' で失敗。最後まで進んだら 'complete'。
 *
 * 2⁻⁵² × 合計 は浮動小数点の分解能の**近似の尺度**（厳密な ulp ではない）。通常の正規化数 x（2^e ≦ |x| < 2^(e+1)）の本当の ulp は 2^(e−52) なので、
 * 2⁻⁵²×|x| に対して約 1/2〜1 倍（S12.14 で訂正。S12.13 までは「1〜2 倍」と誤って書いていた）。
 * 行の検査（checkRow）：S12.14 で、診断の欠落・全部の数の診断（sysP・modeBio の各値・初期化済みのときの mineralsError を含む）・
 * 元素ごとの approxResolutionMol・刻み（0 以上の安全な整数）・年（有限）も検査するようにした（記述の「全部の診断の有限性」と実装を一致させる）。
 */
import { LongRun, diagSample, type RunConfig } from '../../src/runner/long-run';
import { ELEMENTS, EL, RES_COUNT, RESERVOIRS } from '../../src/sim/elements';
import { SPECIES } from '../../src/life/species';
import { METABOLISMS, CapacityExhausted } from '../../src/life/biosphere';

export const ELS = ['C', 'H', 'N', 'O', 'P', 'S', 'Fe'] as const;
export type El = typeof ELS[number];
export const CLOSED: ReadonlySet<El> = new Set<El>(['P', 'Fe']);
export const JUDGED = {
  failures: ['P・Fe の全体の相対残差 > tolerance', '全部の行（初期行を含む）の非有限値', '物理在庫（8 貯蔵庫・生命エンジン・生物圏）の負の値', 'P・Fe の初期の全体 ≤ 0', '1 刻みも進まない'],
  recordedOnly: ['環境の台帳の閉じ方（envClosureAbs）', '窒素の台帳と大気化学の差（nMismatchKg）', 'C・H・N・O・S の各量（全体は二重計上のため未検証）'],
} as const;
/** 実用上の上限（これより大きい値は計算時間・メモリの点で意図しない入力とみなす） */
export const LIMITS = { steps: 100000, N: 128, dtYears: 1e9 } as const;
const COLS = RES_COUNT + 1;

export interface BudgetOptions {
  label: string; seed: string; reference: boolean; steps: number; N: number; dtYears: number; tolerance?: number;
  /** テスト用：計算の設定の上書き（容量の上限など） */
  over?: Partial<RunConfig>;
  /** テスト用：各刻みの後、標本を取る前に状態を変える（欠損・非有限値の注入） */
  inject?: (k: number, run: LongRun) => void;
  /** テスト用：標本を取った後に行を変える（初期行 k = 0 を含む） */
  injectRow?: (k: number, row: Record<string, unknown>) => void;
}
export type ElRow = { approxResolutionMol: number; env: Record<string, number>; envTotal: number; envBase: number; envClosureAbs: number; lifeEngine: number; biosphere: number; total?: number };

export function validateOptions(o: BudgetOptions) {
  const int = (name: string, v: unknown, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw new RangeError(`${name} は ${min} 以上 ${max} 以下の整数（${String(v)}）`);
  };
  int('steps', o.steps, 1, LIMITS.steps); int('N', o.N, 2, LIMITS.N);
  if (!(typeof o.dtYears === 'number' && Number.isFinite(o.dtYears) && o.dtYears > 0 && o.dtYears <= LIMITS.dtYears)) throw new RangeError(`dtYears は 0 より大きく ${LIMITS.dtYears} 以下の有限の値（${String(o.dtYears)}）`);
  const tol = o.tolerance ?? 1e-9;
  if (!(typeof tol === 'number' && Number.isFinite(tol) && tol >= 0)) throw new RangeError(`tolerance は有限の非負の値（${String(tol)}）`);
  if (!o.label) throw new RangeError('label が空');
  if (!o.seed) throw new RangeError('seed が空');
}

/** CLI の引数を読む（数は有限の値だけ。Infinity・NaN・小数の刻み・空を受け付けない）。誤りは RangeError */
export function parseCli(args: string[]): BudgetOptions {
  const num = (s: string | undefined, name: string) => { if (s === undefined || s.trim() === '' || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s.trim())) throw new RangeError(`${name} が数ではない（${String(s)}）`); return Number(s); };
  if (args.some(x => x.startsWith('--'))) throw new RangeError(`知らないオプション：${args.filter(x => x.startsWith('--')).join(' ')}`);
  const [label, seed, kind, stepsS, NS = '16', dtS = '250000', ...rest] = args;
  if (rest.length) throw new RangeError(`余分な引数：${rest.join(' ')}`);
  if (kind !== 'ref' && kind !== 'fixed') throw new RangeError(`種類は ref か fixed（${String(kind)}）`);
  const o: BudgetOptions = { label: label ?? '', seed: seed ?? '', reference: kind === 'ref', steps: num(stepsS, 'steps'), N: num(NS, 'N'), dtYears: num(dtS, 'dtYears') };
  validateOptions(o);
  return o;
}

/** 1 行の標本（全元素の貯蔵庫・生命の在庫と、診断） */
export function sample(run: LongRun, k: number, dtYears: number): Record<string, unknown> {
  const w = run.world, M = w.elements, eng = run.life as unknown as { totals(): Float64Array }, bio = run.life.bio;
  const tot = eng.totals(), inv = bio.inventory(), fe = bio.feBalance();
  const out: Record<string, unknown> = { step: k, years: k * dtYears };
  for (const sym of ELS) {
    const e = EL[sym], mm = ELEMENTS[e].mass / 1000;
    const env = Array.from({ length: RES_COUNT }, (_, r) => M[e * COLS + r] / mm);
    const envTotal = env.reduce((a, b) => a + b, 0), envBase = M[e * COLS + RES_COUNT] / mm;
    let life = 0; SPECIES.forEach((sp, s) => { const a = (sp.atoms as Record<string, number | undefined>)[sym]; if (a) life += tot[s] * a; });
    const bioInv = sym === 'Fe' ? fe.inventory : inv[['C', 'H', 'N', 'O', 'P', 'S'].indexOf(sym)];
    const row: ElRow = { approxResolutionMol: Math.abs(envTotal) * 2 ** -52, env: Object.fromEntries(RESERVOIRS.map((r, i) => [r, env[i]])), envTotal, envBase, envClosureAbs: Math.abs(envTotal - envBase), lifeEngine: life, biosphere: bioInv,
      ...(CLOSED.has(sym) ? { total: envTotal + life + bioInv } : {}) };
    out[sym] = row;
  }
  const d = diagSample(run), m = run.metrics();
  let o2Pool = 0; for (const L of bio.layers) for (let c = 0; c < bio.n; c++) o2Pool += L.o2[c] * bio.area[c];
  out.diag = { atmNkgLedger: d.atmN, atmN2kgChemistry: d.chemN2kg, nMismatchKg: d.chemN2kg - d.atmN, sysP: d.sysP, o2MixingRatio: m.o2, oxyphotoBiomass: m.oxyphoto, bioO2PoolMol: o2Pool,
    modeBio: Object.fromEntries(METABOLISMS.map((mt, i) => [mt.key, bio.modeBio[i] ?? 0])), biomass: m.biomass, mineralsInitialized: run.sim.minerals.initialized, mineralsError: run.sim.minerals.initialized ? run.sim.minerals.conservationError() : null };
  return out;
}

/** 診断の数の項目（全部の行で有限であることを検査する。modeBio は代謝ごとの値、mineralsError は初期化済みのときだけ数） */
export const DIAG_NUMBERS = ['atmNkgLedger', 'atmN2kgChemistry', 'nMismatchKg', 'sysP', 'o2MixingRatio', 'oxyphotoBiomass', 'bioO2PoolMol', 'biomass'] as const;

/** 1 行の有限性・非負の検査（初期行にも使う）。失敗の文を返す */
export function checkRow(row: Record<string, unknown>): string[] {
  const k = row.step as number, f: string[] = [];
  const fin = (v: unknown, what: string) => { if (typeof v !== 'number' || !Number.isFinite(v)) { f.push(`非有限値：${what}（刻み ${k}、値 ${String(v)}）`); return false; } return true; };
  if (typeof row.step !== 'number' || !Number.isSafeInteger(row.step) || row.step < 0) f.push(`刻みの番号が 0 以上の整数ではない（${String(row.step)}）`);
  fin(row.years, '年');
  for (const sym of ELS) {
    const x = row[sym] as ElRow | undefined;
    if (!x || typeof x !== 'object' || !x.env) { f.push(`行の欠落：${sym}（刻み ${k}）`); continue; }
    for (const r of RESERVOIRS) if (fin(x.env[r], `${sym} の ${r}`) && x.env[r] < 0) f.push(`負の在庫：${sym} の ${r} ${x.env[r].toExponential(3)} mol（刻み ${k}）`);
    fin(x.envTotal, `${sym} の台帳の合計`); fin(x.envBase, `${sym} の台帳の基準`); fin(x.envClosureAbs, `${sym} の台帳の閉じ方`);
    fin(x.approxResolutionMol, `${sym} の分解能の尺度`);
    if (fin(x.lifeEngine, `${sym} の生命エンジン`) && x.lifeEngine < 0) f.push(`負の在庫：${sym} の生命エンジン ${x.lifeEngine.toExponential(3)} mol（刻み ${k}）`);
    if (fin(x.biosphere, `${sym} の生物圏`) && x.biosphere < 0) f.push(`負の在庫：${sym} の生物圏 ${x.biosphere.toExponential(3)} mol（刻み ${k}）`);
    if (CLOSED.has(sym)) fin(x.total, `${sym} の全体`);
  }
  const g = row.diag as Record<string, unknown> | undefined;
  if (!g || typeof g !== 'object') { f.push(`行の欠落：診断（刻み ${k}）`); return f; }
  for (const key of DIAG_NUMBERS) fin(g[key], `診断 ${key}`);
  const mb = g.modeBio as Record<string, unknown> | undefined;
  if (!mb || typeof mb !== 'object') f.push(`行の欠落：診断 modeBio（刻み ${k}）`);
  else for (const mt of METABOLISMS) fin(mb[mt.key], `診断 modeBio.${mt.key}`);
  if (typeof g.mineralsInitialized !== 'boolean') f.push(`行の欠落：診断 mineralsInitialized（刻み ${k}、値 ${String(g.mineralsInitialized)}）`);
  else if (g.mineralsInitialized) fin(g.mineralsError, '診断 mineralsError（初期化済み）');
  else if (g.mineralsError !== null) f.push(`診断 mineralsError は未初期化のとき null のはず（刻み ${k}、値 ${String(g.mineralsError)}）`);
  return f;
}

export type Worst = { abs: number; rel: number; denom: number; step: number; relToLife: number; approxResolutionMol: number; lifeMax: number };

export function runBudget(o: BudgetOptions) {
  validateOptions(o);
  const tol = o.tolerance ?? 1e-9;
  const cfg: RunConfig = { preset: 'prebiotic', seed: o.seed, dtYears: o.dtYears, N: o.N, lambda: 1e-14, ...(o.reference ? { reference: true } : {}), ...o.over };
  const run = LongRun.create(cfg, 'budget');
  const failures: string[] = [];
  const fail = (m: string) => { if (failures.length < 50) failures.push(m); };
  const take = (k: number) => { const r = sample(run, k, o.dtYears); o.injectRow?.(k, r); checkRow(r).forEach(fail); return r; };
  const rows: Record<string, unknown>[] = [take(0)];
  const first = rows[0] as Record<string, ElRow>;
  const worst: Record<string, Worst> = {};
  const baseOk: Record<string, boolean> = {};
  for (const sym of CLOSED) {
    const t0 = first[sym].total;
    baseOk[sym] = typeof t0 === 'number' && Number.isFinite(t0) && t0 > 0;
    if (!baseOk[sym]) fail(`初期の全体が正の有限値ではない：${sym}（${String(t0)}）。相対残差を定義できない`);
    worst[sym] = { abs: 0, rel: 0, denom: t0 ?? NaN, step: 0, relToLife: 0, approxResolutionMol: Math.abs(t0 ?? NaN) * 2 ** -52, lifeMax: 0 };
  }
  let stopped: string | null = null;
  const T0 = performance.now();
  for (let k = 1; k <= o.steps; k++) {
    try { run.step(); } catch (e) {
      const c = (e as { cause?: unknown }).cause;
      if (e instanceof CapacityExhausted || c instanceof CapacityExhausted) { stopped = `打ち切り（${k} 刻み目、${(c instanceof CapacityExhausted ? c : e as CapacityExhausted).message}）`; break; }
      throw e;
    }
    o.inject?.(k, run);
    const r = take(k); rows.push(r);
    for (const sym of CLOSED) {
      const x = r[sym] as ElRow, t = x.total!;
      if (!baseOk[sym] || !Number.isFinite(t)) continue; // 失敗は checkRow・初期の検査で記録済み
      const t0 = first[sym].total!, lifeInv = x.lifeEngine + x.biosphere;
      const abs = Math.abs(t - t0), rel = abs / t0;
      worst[sym].lifeMax = Math.max(worst[sym].lifeMax, lifeInv);
      // 生命の在庫（生命エンジン＋生物圏）に対する残差：全体の合計は環境の台帳が大きく、生命の分の誤りが相対残差に現れにくいので並べて出す
      worst[sym].relToLife = Math.max(worst[sym].relToLife, lifeInv > 0 ? abs / lifeInv : 0);
      if (rel > worst[sym].rel) Object.assign(worst[sym], { abs, rel, step: k });
      if (rel > tol) fail(`許容値超過：${sym} の全体の相対残差 ${rel.toExponential(2)}（絶対 ${abs.toExponential(2)} mol、刻み ${k}）`);
    }
  }
  const ranSteps = rows.length - 1;
  const status: 'complete' | 'partial' | 'none' = ranSteps === o.steps ? 'complete' : ranSteps > 0 ? 'partial' : 'none';
  if (status === 'none') fail(`1 刻みも進まなかった（${stopped ?? '理由不明'}）。検証していない`);
  return {
    label: o.label, config: cfg, steps: o.steps, ranSteps, status, stopped, tolerance: tol, closedElements: [...CLOSED], unverifiedElements: ELS.filter(s => !CLOSED.has(s)), judged: JUDGED,
    worst, ok: failures.length === 0, failures, totalSec: +((performance.now() - T0) / 1000).toFixed(1), rows,
  };
}
