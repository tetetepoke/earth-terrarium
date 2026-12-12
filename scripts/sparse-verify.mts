/**
 * Phase 2-12A S12.10・S12.11：疎な格納 (B) と密な格納の厳密比較（チャッピーの S12.8 レビュー項目2・S12.9 レビュー項目3・S12.10 レビュー項目1・2）。
 * 本体は scripts/lib/sparse-compare.ts（比べる対象・失敗の条件はそちらの説明を参照）。
 *
 * 終了コード：0＝失敗なし（期待された容量の停止による打ち切りは失敗ではない。結果の truncated に記録）、
 * 1＝失敗あり（比較の不一致・残差の許容値超過・非有限値・負の在庫・想定外の停止・保存→復元の比較の未完了または不一致）、2＝引数の誤り。
 *
 * 使い方：npx vite-node scripts/sparse-verify.mts <label> <seed> <ref|fixed> <steps> [N=16] [dtYears=250000] [--every k] [--restoreAt k] [--refCapLimit n] > docs/data/sparse-verify-<label>.json
 */
import { compareRun } from './lib/sparse-compare';

const argv = process.argv.slice(2);
const opt = (k: string, d: number) => { const i = argv.indexOf(k); if (i < 0) return d; const v = +argv[i + 1]; argv.splice(i, 2); return v; };
const every = opt('--every', 1), restoreAt = opt('--restoreAt', 0), refCapLimit = opt('--refCapLimit', 0);
const [label = 'x', seed = 'sv-e', kind = 'ref', stepsS = '20', NS = '16', dtS = '250000'] = argv;
const steps = +stepsS, N = +NS, dtYears = +dtS;
if (!(kind === 'ref' || kind === 'fixed') || !(steps > 0) || !(N > 0) || !(dtYears > 0) || !(every >= 1)) { process.stderr.write('引数が正しくありません\n'); process.exit(2); }
const out = compareRun({ label, seed, reference: kind === 'ref', steps, N, dtYears, every, restoreAt, over: refCapLimit ? { refCapLimit } : undefined, log: l => process.stderr.write(l + '\n') });
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
if (out.truncated) process.stderr.write(`打ち切り（期待された停止）：${out.truncated.what}・上限 ${out.truncated.limit}・刻み ${out.truncated.step + 1}\n`);
if (!out.ok) { process.stderr.write(`失敗 ${out.failures.length} 件：\n${out.failures.join('\n')}\n`); process.exit(1); }
