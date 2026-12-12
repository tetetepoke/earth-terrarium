/**
 * Phase 2-12A S12.12（S12.13 で検査を強化）：世界全体の C/H/N/O/P/S/Fe の収支の時系列。本体と判定の範囲は scripts/lib/global-budget.ts。
 * 密な格納の計算を 1 本だけ進める（疎・密の一致は scripts/sparse-verify.mts で確かめ済みなので、ここでは同じ計算を二重にしない）。
 *
 * 使い方：npx vite-node scripts/global-budget.mts <label> <seed> <ref|fixed> <steps> [N=16] [dtYears=250000] > docs/data/global-budget-<label>.json
 * 終了コード：0 完走して失敗なし／1 失敗あり（許容値超過・非有限値・負の在庫・初期の全体が不正・1 刻みも進まない）／
 *             2 引数の誤り／3 失敗なしだが容量の停止で部分検証（止まるまでの刻みだけ）。
 */
import { parseCli, runBudget } from './lib/global-budget';

let o;
try { o = parseCli(process.argv.slice(2)); } catch (e) { process.stderr.write(`引数が正しくありません：${(e as Error).message}\n`); process.exit(2); }
const out = runBudget(o);
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
const w = out.worst;
process.stderr.write(`${out.label} ${out.status} ${out.ranSteps}/${out.steps} P=${w.P.rel.toExponential(1)} Fe=${w.Fe.rel.toExponential(1)} ${out.totalSec}s\n`);
if (!out.ok) { process.stderr.write(`失敗 ${out.failures.length} 件\n${out.failures.slice(0, 10).join('\n')}\n`); process.exit(1); }
if (out.status !== 'complete') { process.stderr.write(`部分検証：${out.stopped}\n`); process.exit(3); }
