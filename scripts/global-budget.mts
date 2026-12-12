/**
 * Phase 2-12A S12.12：世界全体の C/H/N/O/P/S/Fe の収支の時系列（チャッピーの S12.10 レビュー項目3・S12.11 レビュー）。
 * 密な格納の計算を 1 本だけ進める（疎・密の一致は scripts/sparse-verify.mts で確かめ済みなので、ここでは同じ計算を二重にしない）。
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
 *   → 全体 = 台帳の 8 つ + 生命エンジン + 生物圏 が重複なく数えられ、一定のはず（**検証する**）。
 * - C・H・N・O・S：台帳の海水・大気に生物の分も含めて数えている（取り込みで台帳から引かない）。CO₂・CH₄・O₂・H₂ は大気化学エンジンの量と放出の速さで
 *   別に動き、水（H₂O の H・O）は水循環エンジンが数え、台帳には入っていない。O は鉄の酸化物の分だけ海洋地殻から基準を動かす。
 *   → 台帳と生命を足すと二重に数えるので、**全体の合計は未検証**。ここでは台帳それ自身の閉じ方（合計と基準の差）と、
 *     窒素の台帳の大気と大気化学の N₂ の差（既存の異常検出と同じ量）、生命側の在庫を並べて出すだけ。
 *
 * 使い方：npx vite-node scripts/global-budget.mts <label> <seed> <ref|fixed> <steps> [N=16] [dtYears=250000] > docs/data/global-budget-<label>.json
 * 終了コード：P・Fe の全体の相対残差が 1e-9 を超える、または非有限値なら 1。引数の誤りは 2。
 */
import { LongRun, diagSample, type RunConfig } from '../src/runner/long-run';
import { ELEMENTS, EL, RES_COUNT, RESERVOIRS } from '../src/sim/elements';
import { SPECIES } from '../src/life/species';
import { METABOLISMS, CapacityExhausted } from '../src/life/biosphere';

const args = process.argv.slice(2);
const [label, seed, kind, stepsS, NS = '16', dtS = '250000'] = args;
const steps = Number(stepsS), N = Number(NS), dtYears = Number(dtS);
if (!label || !seed || (kind !== 'ref' && kind !== 'fixed') || !Number.isInteger(steps) || steps < 1 || !Number.isInteger(N) || N < 2 || !(Number.isFinite(dtYears) && dtYears > 0)) {
  process.stderr.write('引数が正しくありません\n'); process.exit(2);
}
const TOL = 1e-9;
const ELS = ['C', 'H', 'N', 'O', 'P', 'S', 'Fe'] as const;
const CLOSED = new Set(['P', 'Fe']);
const COLS = RES_COUNT + 1;
const cfg: RunConfig = { preset: 'prebiotic', seed, dtYears, N, lambda: 1e-14, ...(kind === 'ref' ? { reference: true } : {}) };
const run = LongRun.create(cfg, 'budget');
const OXY = METABOLISMS.findIndex(m => m.key === 'oxyphoto');

function sample(k: number) {
  const w = run.world, M = w.elements, eng = run.life as unknown as { totals(): Float64Array }, bio = run.life.bio;
  const tot = eng.totals(), inv = bio.inventory(), fe = bio.feBalance();
  const out: Record<string, unknown> = { step: k, years: k * dtYears };
  for (const sym of ELS) {
    const e = EL[sym], mm = ELEMENTS[e].mass / 1000;
    const env = Array.from({ length: RES_COUNT }, (_, r) => M[e * COLS + r] / mm);
    const envTotal = env.reduce((a, b) => a + b, 0), envBase = M[e * COLS + RES_COUNT] / mm;
    let life = 0; SPECIES.forEach((sp, s) => { const a = (sp.atoms as Record<string, number | undefined>)[sym]; if (a) life += tot[s] * a; });
    const bioInv = sym === 'Fe' ? fe.inventory : inv[['C', 'H', 'N', 'O', 'P', 'S'].indexOf(sym)];
    out[sym] = { ulpEnvTotalMol: envTotal * 2 ** -52, env: Object.fromEntries(RESERVOIRS.map((r, i) => [r, env[i]])), envTotal, envBase, envClosureAbs: Math.abs(envTotal - envBase), lifeEngine: life, biosphere: bioInv,
      ...(CLOSED.has(sym) ? { total: envTotal + life + bioInv } : {}) };
  }
  const d = diagSample(run), m = run.metrics();
  let o2Pool = 0; for (const L of bio.layers) for (let c = 0; c < bio.n; c++) o2Pool += L.o2[c] * bio.area[c];
  out.diag = { atmNkgLedger: d.atmN, atmN2kgChemistry: d.chemN2kg, nMismatchKg: d.chemN2kg - d.atmN, sysP: d.sysP, o2MixingRatio: m.o2, oxyphotoBiomass: m.oxyphoto, bioO2PoolMol: o2Pool,
    modeBio: Object.fromEntries(METABOLISMS.map((mt, i) => [mt.key, bio.modeBio[i] ?? 0])), biomass: m.biomass, mineralsInitialized: run.sim.minerals.initialized, mineralsError: run.sim.minerals.initialized ? run.sim.minerals.conservationError() : null };
  return out;
}

const rows: Record<string, unknown>[] = [sample(0)];
const first = rows[0] as Record<string, { total?: number }>;
const failures: string[] = [];
let stopped: string | null = null;
/** 浮動小数点の分解能：合計の大きさの 1 ulp（2⁻⁵² × 合計）。これより小さい残差は数値として区別できない */
const ulp = (x: number) => Math.abs(x) * 2 ** -52;
type W = { abs: number; rel: number; denom: number; step: number; relToLife: number; ulpMol: number; lifeMax: number };
const worst: Record<string, W> = {};
for (const sym of CLOSED) worst[sym] = { abs: 0, rel: 0, denom: first[sym].total ?? 0, step: 0, relToLife: 0, ulpMol: ulp(first[sym].total ?? 0), lifeMax: 0 };
const T0 = performance.now();
for (let k = 1; k <= steps; k++) {
  try { run.step(); } catch (e) {
    const c = (e as { cause?: unknown }).cause;
    if (c instanceof CapacityExhausted) { stopped = `打ち切り（${k} 刻み目、${c.message}）`; break; }
    throw e;
  }
  const r = sample(k); rows.push(r);
  for (const sym of CLOSED) {
    const t = (r[sym] as { total: number }).total, t0 = first[sym].total!;
    if (!Number.isFinite(t)) { failures.push(`非有限値：${sym} の全体（刻み ${k}）`); continue; }
    const x = r[sym] as { lifeEngine: number; biosphere: number }, lifeInv = x.lifeEngine + x.biosphere;
    const abs = Math.abs(t - t0), rel = abs / Math.max(1e-300, Math.abs(t0));
    worst[sym].lifeMax = Math.max(worst[sym].lifeMax, lifeInv);
    // 生命の在庫（生命エンジン＋生物圏）に対する残差：全体の合計は環境の台帳が大きく、生命の分の誤りが相対残差に現れにくいので並べて出す
    worst[sym].relToLife = Math.max(worst[sym].relToLife, lifeInv > 0 ? abs / lifeInv : 0);
    if (rel > worst[sym].rel) Object.assign(worst[sym], { abs, rel, denom: t0, step: k });
    if (rel > TOL) failures.push(`許容値超過：${sym} の全体の相対残差 ${rel.toExponential(2)}（絶対 ${abs.toExponential(2)} mol、刻み ${k}）`);
  }
  const g = r.diag as { o2MixingRatio: number; oxyphotoBiomass: number; nMismatchKg: number };
  process.stderr.write(`${label} ${k} P=${worst.P.rel.toExponential(1)} Fe=${worst.Fe.rel.toExponential(1)} O2=${g.o2MixingRatio.toExponential(1)} oxy=${g.oxyphotoBiomass.toExponential(1)} dN=${g.nMismatchKg.toExponential(1)}\n`);
}
const out = { label, config: cfg, steps, ranSteps: rows.length - 1, stopped, tolerance: TOL, closedElements: [...CLOSED], unverifiedElements: ELS.filter(s => !CLOSED.has(s)), worst, ok: failures.length === 0, failures: failures.slice(0, 50), totalSec: +((performance.now() - T0) / 1000).toFixed(1), rows };
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
if (failures.length) { process.stderr.write(`失敗 ${failures.length} 件\n${failures.slice(0, 10).join('\n')}\n`); process.exit(1); }
