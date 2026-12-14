/**
 * S12.29（チャッピー S12.28 項目4）：生物圏の小刻みの長さ SUB_H の収束の最低限の比較（探索的な診断。科学計算は変えない）。
 *
 * 同じ種・同じ環境の刻み（dtYears）・同じ物理時刻で、BIO_PARAMS.SUB_H だけを h = 31,250 年（既定）・h/2・h/4 に変えて LongRun を進め、
 * 終わりの時刻の全元素の在庫（scripts/lib/global-budget.ts の sample）を比べる。環境の刻みは変えないので、生物圏の小刻みだけの収束の試験で、
 * 環境と生命の結合の刻み（dt）そのものの収束試験ではない。
 *
 * 出すもの（種ごと・SUB_H ごと）：
 *  - 元素ごと（C・H・N・O・P・S・Fe）：環境の台帳の合計 envTotal・基準 envBase・閉じ方 |envTotal − envBase|・生命エンジン・生物圏、P・Fe は全体（閉じた系の合計）
 *    → P・Fe の全体の相対残差（初期との差）。C・H・N・O・S の「全体」は二重計上のため**定義していない**（global-budget.ts の冒頭の注意）。
 *  - 境界の出入り：モデルに惑星外からの流入は無い。外への出口は水素の散逸（台帳の「宇宙へ」の貯蔵庫）だけなので、その増分を各元素について出す。
 *  - 隣り合う SUB_H（h → h/2、h/2 → h/4）の差：各量の絶対差と対称の相対差 |a−b|/max(|a|,|b|)、比 Δ(h,h/2)/Δ(h/2,h/4)（1 次の収束なら約 2）。
 *
 * 使い方：npx vite-node scripts/subh-dt-compare.mts [steps=40] [N=8] [dtYears=250000] [出力 JSON] [種,種,...]
 */
import fs from 'node:fs';
import { LongRun, type RunConfig } from '../src/runner/long-run';
import { BIO_PARAMS } from '../src/life/biosphere';
import { RESERVOIRS, RES } from '../src/sim/elements';
import { ELS, CLOSED, sample, checkRow, type ElRow } from './lib/global-budget';

const [stepsS = '40', NS = '8', dtS = '250000', outArg, seedsS = 'subh-a,subh-b,subh-c'] = process.argv.slice(2);
const steps = Number(stepsS), N = Number(NS), dtYears = Number(dtS);
if (!Number.isSafeInteger(steps) || steps < 1 || !Number.isSafeInteger(N) || N < 2 || !(dtYears > 0)) throw new RangeError('steps・N は正の整数、dtYears は正の数');
const out = outArg ?? `docs/data/subh-dt-compare-S12.29.json`;
const seeds = seedsS.split(',').filter(Boolean);
const H0 = BIO_PARAMS.SUB_H;
const SUBS = [H0, H0 / 2, H0 / 4];
const SPACE = RESERVOIRS[RES.SPACE]; // '宇宙へ'

type Res = { seed: string; subH: number; ms: number; status: string; failures: string[]; first: Record<string, unknown>; last: Record<string, unknown>; biomass: number; nsubPerStep: number };
function runOne(seed: string, subH: number): Res {
  BIO_PARAMS.SUB_H = subH;
  try {
    const cfg: RunConfig = { preset: 'prebiotic', seed, dtYears, N, lambda: 1e-14 };
    const run = LongRun.create(cfg, 'subh');
    const first = sample(run, 0, dtYears), failures = checkRow(first);
    const t0 = performance.now();
    let status = 'complete', last = first;
    for (let k = 1; k <= steps; k++) {
      try { run.step(); } catch (e) { status = `停止（${k} 刻み目：${(e as Error).message}）`; break; }
      last = sample(run, k, dtYears); failures.push(...checkRow(last));
    }
    return { seed, subH, ms: Math.round(performance.now() - t0), status, failures: failures.slice(0, 20), first, last, biomass: (last.diag as { biomass: number }).biomass, nsubPerStep: Math.max(1, Math.ceil(dtYears / subH - 1e-9)) };
  } finally { BIO_PARAMS.SUB_H = H0; }
}

const QTY = ['envTotal', 'envBase', 'envClosureAbs', 'lifeEngine', 'biosphere'] as const;
function summarize(r: Res) {
  const o: Record<string, Record<string, number>> = {};
  for (const sym of ELS) {
    const a = r.first[sym] as ElRow, b = r.last[sym] as ElRow;
    const q: Record<string, number> = Object.fromEntries(QTY.map(k => [k, b[k]]));
    q.boundaryOutMol = b.env[SPACE] - a.env[SPACE];          // 惑星外へ出た量（水素の散逸の行き先の増分）
    q.envClosureRel = b.envClosureAbs / Math.max(Math.abs(b.envBase), 1e-300);
    if (CLOSED.has(sym)) { q.total = b.total!; q.totalResidualAbs = Math.abs(b.total! - a.total!); q.totalResidualRel = q.totalResidualAbs / a.total!; }
    o[sym] = q;
  }
  return o;
}
const rel = (a: number, b: number) => (a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300));

const results: (Res & { summary: ReturnType<typeof summarize> })[] = [];
for (const seed of seeds) for (const h of SUBS) {
  const r = runOne(seed, h);
  const s = summarize(r);
  results.push({ ...r, summary: s });
  console.log(JSON.stringify({ seed, subH: h, nsub: r.nsubPerStep, ms: r.ms, status: r.status, failures: r.failures.length, biomass: r.biomass, P_rel: s.P.totalResidualRel, Fe_rel: s.Fe.totalResidualRel }));
}
// 隣り合う SUB_H の差と比
const pairs: Record<string, unknown>[] = [];
for (const seed of seeds) {
  const rs = SUBS.map(h => results.find(x => x.seed === seed && x.subH === h)!);
  for (const sym of ELS) for (const k of ['envTotal', 'lifeEngine', 'biosphere', 'boundaryOutMol', ...(CLOSED.has(sym) ? ['total'] : [])]) {
    const v = rs.map(r => r.summary[sym][k]);
    const d1 = Math.abs(v[0] - v[1]), d2 = Math.abs(v[1] - v[2]);
    pairs.push({ seed, el: sym, qty: k, h: v[0], h2: v[1], h4: v[2], absD_h_h2: d1, absD_h2_h4: d2, relD_h_h2: rel(v[0], v[1]), relD_h2_h4: rel(v[1], v[2]), ratio: d2 > 0 ? d1 / d2 : (d1 === 0 ? null : Infinity) });
  }
}
const short = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(3)) : v]));
console.table(pairs.filter(p => p.qty !== 'envTotal' || (p as { el: string }).el === 'P').map(short));
fs.mkdirSync('docs/data', { recursive: true });
fs.writeFileSync(out, JSON.stringify({
  note: 'S12.29 SUB_H の比較（探索的。prebiotic・Λ=1e-14・同じ環境の刻みで生物圏の小刻みだけを h, h/2, h/4。C・H・N・O・S の全体は二重計上のため未定義。境界の出入りは「宇宙へ」の貯蔵庫の増分のみ）',
  config: { steps, N, dtYears, seeds, subH: SUBS, space: SPACE },
  results: results.map(r => ({ seed: r.seed, subH: r.subH, nsubPerStep: r.nsubPerStep, ms: r.ms, status: r.status, failures: r.failures, biomass: r.biomass, summary: r.summary })),
  pairs,
}, null, 1));
console.log('書き出し：', out);
