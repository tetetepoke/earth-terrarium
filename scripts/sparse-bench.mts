/**
 * Phase 2-12A S12.8：疎な格納 (B) と密な格納の計測（チャッピーの S12.7 中間レビュー項目3）。
 * 同じ参照計算（まとめ・除去なし、容量の上限 4096）を、格納だけ変えて別々のプロセスで走らせ、刻みごとに次を別に計る：
 * - 刻みの時間（うち 1 セルの計算・分解・移動と浮動・残り）
 * - セル×系統の格納のメモリ（密：3 層 ×（量 8 + 速さ 4 + 適応 4 バイト）× セル × 容量、疎：行の領域。項目の数）
 * - 系統の記録（registry）の配列のバイト
 * - チェックポイント（環境の全フィールド＋生命の保存）のバイトと作る時間、そこからの復元の時間と、復元で読む生物の量の一時配列（番号・量）のバイト
 * - 表示用の速さ・適応の刻みの初めの 0 にする時間（密：配列の fill、疎：行を空にする）
 * - プロセスのヒープ・RSS・ArrayBuffer の最大
 * 使い方：npx vite-node scripts/sparse-bench.mts <dense|sparse> <seed> <steps> [N] > docs/data/...json
 * 結果は探索的な計測（同じ計算機・同じ版の比較）。格納の違いで科学計算の結果は変わらない（tests/phase212a-sparse.test.ts）
 */
import { LongRun, ReferenceStop } from '../src/runner/long-run';
import { Biosphere } from '../src/life/biosphere';

const mode = process.argv[2] === 'sparse' ? 'sparse' : 'dense', seed = process.argv[3] ?? 'cap-a', steps = +(process.argv[4] ?? 12), N = +(process.argv[5] ?? 8);
const r = LongRun.create({ preset: 'prebiotic', seed, dtYears: 1e6, N, lambda: 1e-14, reference: true, sparse: mode === 'sparse' }, 'bench');
const rows: Record<string, unknown>[] = [];
let peak = { heap: 0, rss: 0, ab: 0 };
const mem = () => { const m = process.memoryUsage(); peak = { heap: Math.max(peak.heap, m.heapUsed), rss: Math.max(peak.rss, m.rss), ab: Math.max(peak.ab, m.arrayBuffers) }; return m; };
const MB = (x: number) => Math.round(x / 1e5) / 10;
let stopped: string | null = null;
for (let k = 0; k < steps; k++) {
  const P = Biosphere.prof; for (const key of Object.keys(P) as (keyof typeof P)[]) P[key] = 0;
  const t0 = performance.now();
  try { r.step(); } catch (err) { if (err instanceof ReferenceStop) { stopped = `${err.cause.what}（${k + 1} 刻み目）`; break; } throw err; }
  const tStep = performance.now() - t0;
  const b = r.life.bio, m = mem();
  const n = b.n;
  const store = b.sp ? b.sB.concat(b.sG, b.sF).reduce((s, S) => s + S.bytes(), 0) : 3 * 16 * n * b.cap;
  // 表示用の速さ・適応を 0 にする時間（刻みの初めと同じ処理を、いまの大きさで 20 回）
  let tClear = performance.now();
  for (let q = 0; q < 20; q++) { if (b.sp) for (let l = 0; l < 3; l++) { b.sG[l].len.fill(0); b.sF[l].len.fill(0); } else for (const L of b.layers) { L.growth.fill(0); L.fit.fill(0); } }
  tClear = (performance.now() - tClear) / 20;
  // チェックポイントと復元（参照計算は刻みごとに刻みの前のチェックポイントを取る）
  let t1 = performance.now(); const ck = r.checkpoint(); const tCk = performance.now() - t1;
  const ckLife = Object.values(ck.life).reduce((s, x) => s + x.data.byteLength, 0), ckEnv = Object.values(ck.fields).reduce((s, x) => s + x.data.byteLength, 0);
  const bioTmp = ['bioIdx', 'bioVal', 'L1bioIdx', 'L1bioVal', 'L2bioIdx', 'L2bioVal'].reduce((s, key) => s + (ck.life[key]?.data.byteLength ?? 0), 0);
  t1 = performance.now(); const re = LongRun.restore(ck, 'bench'); const tRe = performance.now() - t1; void re; mem();
  const sm = b.summary(false);
  rows.push({
    step: k + 1, alive: b.alive, cap: b.cap, born: sm.born, regRows: b.regCount, biomass: sm.biomass,
    sec: +(tStep / 1000).toFixed(3), cellSec: +(Biosphere.prof.cell / 1000).toFixed(3), decSec: +(Biosphere.prof.dec / 1000).toFixed(3), dispSec: +(Biosphere.prof.disp / 1000).toFixed(3), restSec: +(Biosphere.prof.rest / 1000).toFixed(3),
    entries: b.sp ? b.spEntries() : null, allocated: b.sp ? b.spPool.allocated : null, occupancy: null as number | null,
    storeMB: MB(store), denseEquivMB: MB(3 * 16 * n * b.cap), regMB: MB(b.reg.byteLength), ckLifeMB: MB(ckLife), ckEnvMB: MB(ckEnv), ckSec: +(tCk / 1000).toFixed(3), restoreSec: +(tRe / 1000).toFixed(3), restoreBioTmpMB: MB(bioTmp),
    clearMs: +tClear.toFixed(3), heapMB: MB(m.heapUsed), rssMB: MB(m.rss), abMB: MB(m.arrayBuffers)
  });
  if (b.sp) { let live = 0; for (let j = 0; j < b.cap; j++) if (b.slot[j] >= 0) live++; (rows[rows.length - 1] as { occupancy: number | null }).occupancy = +(b.spEntries() / Math.max(1, 3 * n * live)).toFixed(4); }
  process.stderr.write(`${mode} ${seed} ${JSON.stringify(rows[rows.length - 1])}\n`);
}
console.log(JSON.stringify({ mode, seed, N, steps, stopped, peakMB: { heap: MB(peak.heap), rss: MB(peak.rss), arrayBuffers: MB(peak.ab) }, node: process.version, rows }));
