/**
 * S12.37（チャッピー S12.36 項目1）の予備の切り分け：生命のいない惑星（BIO_DIAG.origin = 'off'・変異と浮動も off）で、
 * 生物圏の鉄の過程のフラックスを過程ごとに累積して SUB_H（h〜h/16）で比べる。科学計算の式は変えない（診断だけ）。
 * どの過程の累積が h に 1 次で依存するかを見て、単一セル・固定外部入力・解析解との比較（次の段）の対象を決める。
 *
 * 記録（刻みごと、全球の mol Fe）：生物圏の Fe の在庫（fe2 + fe3）、累積の熱水の供給（台帳 FE_TAKE = 在庫 + 出た量）、
 * O₂ による酸化（feox）、黄鉄鉱（pyrite）、菱鉄鉱（siderite）、酸化鉄の埋没（bif）、鉄還元（fered）、層ごとの fe2・fe3。
 *
 *   npx vite-node scripts/fe-abiotic-trace.mts -- [steps=120] [seeds=subh-a,subh-b]
 *     → docs/data/fe-abiotic-S12.37.json
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { LongRun } from '../src/runner/long-run';
import { BIO_PARAMS, BIO_DIAG } from '../src/life/biosphere';
import { SCIENCE_VERSION } from '../src/sim/version';

const N = 8, dtYears = 250000, lambda = 1e-14, preset = 'prebiotic';
const H0 = BIO_PARAMS.SUB_H;
const SUBS = [H0, H0 / 2, H0 / 4, H0 / 8, H0 / 16];
const OUT = 'docs/data/fe-abiotic-S12.37.json';
const git = (...a: string[]) => { try { return execFileSync('git', a).toString().trim(); } catch { return 'unknown'; } };

type Tot = { feox: number; bif: number; pyrite: number; siderite: number; fered: number };
function runOne(seed: string, subH: number, steps: number) {
  const save = { ...BIO_DIAG }, h0 = BIO_PARAMS.SUB_H;
  BIO_PARAMS.SUB_H = subH; BIO_DIAG.mutation = 'off'; BIO_DIAG.drift = 'off'; BIO_DIAG.salt = ''; BIO_DIAG.origin = 'off'; BIO_DIAG.originLog = null;
  try {
    const run = LongRun.create({ preset, seed, dtYears, N, lambda }, 'fe-abiotic');
    const bio = run.life.bio;
    const S: Record<string, number[]> = { inv: [], take: [], feox: [], bif: [], pyrite: [], siderite: [], fered: [], fe2: [], fe3: [], fe2L0: [], fe2L1: [], fe2L2: [] };
    const t0 = performance.now();
    for (let k = 1; k <= steps; k++) {
      run.step();
      const sm = bio.summary(false) as unknown as { totals: Tot; pools: { fe2: number; fe3: number }; byLayer?: unknown };
      const fb = bio.feBalance();
      const T = sm.totals;
      S.inv.push(fb.inventory);
      S.take.push(fb.inventory + T.pyrite + T.siderite + T.bif); // 台帳 FE_TAKE = 在庫 + 出た量（FE_GIVE は酸化鉄・菱鉄鉱・黄鉄鉱）
      S.feox.push(T.feox); S.bif.push(T.bif); S.pyrite.push(T.pyrite); S.siderite.push(T.siderite); S.fered.push(T.fered);
      S.fe2.push(sm.pools.fe2); S.fe3.push(sm.pools.fe3);
      const L = (bio as unknown as { layers: { fe2: Float64Array }[]; area: Float64Array }).layers, A = (bio as unknown as { area: Float64Array }).area;
      for (let l = 0; l < 3; l++) { let x = 0; for (let c = 0; c < A.length; c++) x += L[l].fe2[c] * A[c]; S[`fe2L${l}`].push(x); }
    }
    return { seed, subH, ms: Math.round(performance.now() - t0), conservationErr: bio.conservationError(), series: S };
  } finally { Object.assign(BIO_DIAG, save); BIO_PARAMS.SUB_H = h0; }
}

const [stepsS = '120', seedsS = 'subh-a,subh-b'] = process.argv.slice(2).filter(a => a !== '--');
const steps = Number(stepsS), seeds = seedsS.split(',').filter(Boolean);
const results = [];
for (const seed of seeds) for (const h of SUBS) {
  const r = runOne(seed, h, steps); results.push(r);
  const e = (k: string) => r.series[k].at(-1)!.toExponential(4);
  console.log(JSON.stringify({ seed, subH: h, ms: r.ms, inv: e('inv'), take: e('take'), pyr: e('pyrite'), sid: e('siderite'), bif: e('bif'), feox: e('feox'), fered: e('fered') }));
}
// 過程ごとの終わりの累積の h/8→h/16 の相対差と観測された次数（診断）
const keys = ['inv', 'take', 'feox', 'bif', 'pyrite', 'siderite', 'fered', 'fe2', 'fe3', 'fe2L0', 'fe2L1', 'fe2L2'];
const compare: Record<string, unknown> = {};
for (const seed of seeds) {
  const rs = SUBS.map(h => results.find(r => r.seed === seed && r.subH === h)!);
  compare[seed] = Object.fromEntries(keys.map(k => {
    const v = rs.map(r => r.series[k].at(-1)!);
    const d = v.slice(1).map((x, i) => Math.abs(x - v[i]));
    const rel = d.map((x, i) => x === 0 ? 0 : x / Math.max(Math.abs(v[i]), Math.abs(v[i + 1])));
    return [k, { values: v, relDiffs: rel, p_h4h8_h8h16: d[3] > 0 && d[2] > 0 ? Math.log2(d[2] / d[3]) : null }];
  }));
}
fs.writeFileSync(OUT, JSON.stringify({ note: 'S12.37 予備の切り分け（診断）：生命のいない惑星の生物圏の鉄の過程の累積を SUB_H で比べる。式は変えない', gitSha: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--', 'src', 'scripts') !== '', scienceVersion: SCIENCE_VERSION, config: { preset, N, dtYears, lambda, steps, seeds, subH: SUBS, diag: { origin: 'off', mutation: 'off', drift: 'off' } }, compare, results }));
console.log(JSON.stringify(compare, (k, v) => typeof v === 'number' ? Number(v.toPrecision(4)) : v, 1));
console.log('書き出し：', OUT);
