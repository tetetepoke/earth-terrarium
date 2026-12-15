/**
 * S12.33（チャッピー S12.32 項目1）：SUB_H の非収束の切り分けの科学実験（診断。科学計算の式は変えない）。
 *
 * 同じ初期状態（同じ世界の種）・同じ環境の刻み・同じ終了時刻で、生物圏の小刻み SUB_H を h（31,250 年）・h/2・h/4 に変え、
 * 確率的な部分を BIO_DIAG（src/life/biosphere.ts）で段階的に入れて比べる：
 *  - A「決定論」：変異なし・確率的な浮動なし（N < 1 の除去は残す）→ 決定論的な収束（同じ種の h 列の差・比）
 *  - B「変異なし＋浮動」：変異なし・浮動は現行（乱数は浮動専用の流れ）→ 浮動（小刻みごとの確率 e^(−N/5)）だけの影響
 *  - C「固定イベント列」：浮動なし・点変異を物理時刻で固定した列（BIO_DIAG.fixedRate）→ 出来事の時刻がそろったときの収束
 *  - D「独立乱数の流れ」：変異・浮動は現行の確率過程のまま、それぞれ専用の乱数の流れ。同じ初期状態から salt を変えた反復で分布を比べる
 * 量：終了時の全元素の在庫（scripts/lib/global-budget.ts の sample）、刻みごとの生物量・系統数・H₂ の供給（活動セル）/割り当て/消費・
 * CO₂ の不足の小刻み・P の残りの割合・変異の数、制限の始まりの時刻（最初に起きた刻み）。
 *
 * 使い方：
 *   npx vite-node scripts/subh-isolate.mts -- run <A|B|C|D|E> [steps=120] [seeds=subh-a,subh-b,subh-c] [reps=8] [repStart=0]
 *     → docs/data/subh-isolate-S12.34-<部>[-<種>-r<開始>].json（生の結果。S12.34 から A・C は h/8 まで、srcTree・lockHash・inputHash・最大途中残差を記録）
 *   npx vite-node scripts/subh-isolate.mts -- analyze
 *     → docs/data/subh-isolate-S12.34-summary.json（比較。結合の検査・除外・対応のある比較は scripts/lib/subh-aggregate.ts）
 * S12.33 の生データ（docs/data/subh-isolate-S12.33-*.json）は記録として残し、集計には使わない。
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { LongRun, type RunConfig } from '../src/runner/long-run';
import { BIO_PARAMS, BIO_DIAG } from '../src/life/biosphere';
import { SCIENCE_VERSION } from '../src/sim/version';
import { createHash } from 'node:crypto';
import { ELS, CLOSED, sample, checkRow, type ElRow } from './lib/global-budget';
import { mergePart, summarize, type PartFile } from './lib/subh-aggregate';

const N = 8, dtYears = 250000, lambda = 1e-14, preset = 'prebiotic';
const H0 = BIO_PARAMS.SUB_H;
// S12.34：決定論の部（A・C）は h/8 まで、確率的な部は h/4 まで（反復の計算の量のため）
const SUBS_DET = [H0, H0 / 2, H0 / 4, H0 / 8], SUBS_STO = [H0, H0 / 2, H0 / 4];
const TAG = 'S12.34'; // S12.34 で再実行（同じ clean SHA）。S12.33 の生データは記録として残す（集計は S12.34 だけを読む）
const OUT = (p: string) => `docs/data/subh-isolate-${TAG}-${p}.json`;
const PART_FILES = (p: string) => fs.readdirSync('docs/data').filter(f => f === `subh-isolate-${TAG}-${p}.json` || f.startsWith(`subh-isolate-${TAG}-${p}-`)).map(f => `docs/data/${f}`);
type Mode = { mutation: typeof BIO_DIAG.mutation; drift: typeof BIO_DIAG.drift };
const PARTS: Record<string, Mode & { label: string; stochastic: boolean }> = {
  A: { mutation: 'off', drift: 'off', label: '決定論（変異なし・浮動なし）', stochastic: false },
  B: { mutation: 'off', drift: 'indep', label: '変異なし＋浮動（浮動専用の乱数）', stochastic: true },
  C: { mutation: 'fixed', drift: 'off', label: '固定イベント列（物理時刻の点変異・浮動なし）', stochastic: false },
  D: { mutation: 'indep', drift: 'indep', label: '独立乱数の流れ（変異・浮動とも現行の過程）', stochastic: true },
  E: { mutation: 'indep', drift: 'off', label: '変異は現行の過程（専用の乱数）・浮動なし（浮動が小刻みごとの確率であることの影響の切り分け）', stochastic: true },
};

// git は引数の配列で呼ぶ（シェルを通さない：チャッピー S12.36 項目4）
function git(...args: string[]) { return execFileSync('git', args).toString().trim(); }
const okSha = (sha: string) => /^[0-9a-f]{40}$/.test(sha);
function dirty() { try { return !!git('status', '--porcelain', '--', 'src', 'scripts', 'package-lock.json'); } catch { return true; } }
function gitSha() { try { const h = git('rev-parse', 'HEAD'); return okSha(h) ? h + (dirty() ? '+dirty' : '') : 'unknown'; } catch { return 'unknown'; } }
/** S12.34：入力の記録。ソースの木（src と scripts の git の木の ID。作業ツリーに変更があれば null）・lockfile の SHA-256・入力の SHA-256（設定＋木＋lockfile） */
function provenance(config: unknown) {
  const lockHash = createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex');
  let srcTree: string | null = null;
  try { if (!dirty()) srcTree = `src:${git('rev-parse', 'HEAD:src')} scripts:${git('rev-parse', 'HEAD:scripts')}`; } catch { srcTree = null; }
  const inputHash = createHash('sha256').update(JSON.stringify({ config, srcTree, lockHash })).digest('hex');
  return { srcTree, lockHash, inputHash };
}

type Series = { step: number[]; biomass: number[]; lineages: number[]; driftKills: number[]; birthsMol: number[]; h2SupplyMol: number[]; h2AllocMol: number[]; h2ConsMol: number[]; co2StarvedSub: number[]; pLeftFrac: number[]; mutants: number[]; fixedEvents: number[] };
function runOne(seed: string, subH: number, mode: Mode, salt: string, steps: number) {
  const save = { ...BIO_DIAG }, h0 = BIO_PARAMS.SUB_H;
  BIO_PARAMS.SUB_H = subH; BIO_DIAG.mutation = mode.mutation; BIO_DIAG.drift = mode.drift; BIO_DIAG.salt = salt;
  try {
    const cfg: RunConfig = { preset, seed, dtYears, N, lambda };
    const run = LongRun.create(cfg, 'subh-isolate');
    const bio = run.life.bio;
    const first = sample(run, 0, dtYears), failures = checkRow(first);
    const S: Series = { step: [], biomass: [], lineages: [], driftKills: [], birthsMol: [], h2SupplyMol: [], h2AllocMol: [], h2ConsMol: [], co2StarvedSub: [], pLeftFrac: [], mutants: [], fixedEvents: [] };
    const onset: Record<string, number | null> = { life: null, co2Starved: null, pBelow1pct: null, h2Limited95: null };
    const t0 = performance.now();
    let status = 'complete', last = first;
    // S12.34：P・Fe の全体の途中の最大の相対残差（毎刻み）と、環境の台帳の閉じ方の最大（記録だけ）
    const maxResidual: Record<string, number> = { P: 0, Fe: 0 }, maxEnvClosureRel: Record<string, number> = {};
    for (const sym of ELS) maxEnvClosureRel[sym] = 0;
    for (let k = 1; k <= steps; k++) {
      try { run.step(); } catch (e) { status = `停止（${k} 刻み目：${(e as Error).message}）`; break; }
      last = sample(run, k, dtYears); failures.push(...checkRow(last));
      for (const sym of ELS) {
        const a = first[sym] as ElRow, b = last[sym] as ElRow;
        if (CLOSED.has(sym)) { const x = Math.abs(b.total! - a.total!) / a.total!; maxResidual[sym] = Number.isFinite(x) ? Math.max(maxResidual[sym], x) : NaN; }
        const y = b.envClosureAbs / Math.abs(b.envTotal); maxEnvClosureRel[sym] = Number.isFinite(y) ? Math.max(maxEnvClosureRel[sym], y) : NaN;
      }
      const D = bio.stepDiag, sm = bio.summary(false) as { biomass: number; lineages: number };
      S.step.push(k); S.biomass.push(sm.biomass); S.lineages.push(sm.lineages);
      S.h2SupplyMol.push(D.h2SupplyMol); S.h2AllocMol.push(D.h2AllocMol); S.h2ConsMol.push(D.h2ConsMol);
      S.co2StarvedSub.push(D.co2StarvedSub); S.pLeftFrac.push(D.pLeftFrac); S.mutants.push(D.mutants); S.driftKills.push(D.driftKills); S.birthsMol.push(D.birthsMol); S.fixedEvents.push(D.fixedEvents);
      const yr = k * dtYears;
      if (onset.life === null && sm.biomass > 0) onset.life = yr;
      if (onset.co2Starved === null && D.co2StarvedSub > 0) onset.co2Starved = yr;
      if (onset.pBelow1pct === null && D.nsub > 0 && D.pLeftFrac < 0.01) onset.pBelow1pct = yr;
      if (onset.h2Limited95 === null && D.h2AllocMol > 0 && D.h2ConsMol >= 0.95 * D.h2AllocMol) onset.h2Limited95 = yr;
    }
    const elements: Record<string, Record<string, number>> = {};
    for (const sym of ELS) {
      const a = first[sym] as ElRow, b = last[sym] as ElRow;
      const q: Record<string, number> = { envTotal: b.envTotal, envClosureAbs: b.envClosureAbs, lifeEngine: b.lifeEngine, biosphere: b.biosphere };
      if (CLOSED.has(sym)) { q.total = b.total!; q.totalResidualRel = Math.abs(b.total! - a.total!) / a.total!; }
      elements[sym] = q;
    }
    return { seed, subH, salt, nsubPerStep: Math.max(1, Math.ceil(dtYears / subH - 1e-9)), ms: Math.round(performance.now() - t0), status, failures: failures.slice(0, 20), nFailures: failures.length, onset, elements, maxResidual, maxEnvClosureRel, series: S };
  } finally { Object.assign(BIO_DIAG, save); BIO_PARAMS.SUB_H = h0; }
}

const [cmd, part, stepsS = '120', seedsS = 'subh-a,subh-b,subh-c', repsS = '8', repStartS = '0'] = process.argv.slice(2).filter(a => a !== '--');
if (cmd === 'run') {
  const P = PARTS[part]; if (!P) throw new Error('部は A|B|C|D|E');
  const SUBS = P.stochastic ? SUBS_STO : SUBS_DET;
  const steps = Number(stepsS), seeds = seedsS.split(',').filter(Boolean), reps = Number(repsS);
  const repStart = Number(repStartS), tag = repStart > 0 || seedsS !== 'subh-a,subh-b,subh-c' ? `${part}-${seeds.join('+')}-r${repStart}` : part;
  const salts = P.stochastic ? Array.from({ length: reps }, (_, i) => `#r${repStart + i}`) : [''];
  const results = [];
  for (const seed of seeds) for (const salt of salts) for (const h of SUBS) {
    const r = runOne(seed, h, P, salt, steps);
    results.push(r);
    console.log(JSON.stringify({ part, seed, salt, subH: h, ms: r.ms, status: r.status, fail: r.nFailures, biomass: r.series.biomass.at(-1), lineages: r.series.lineages.at(-1), mutants: r.series.mutants.reduce((a, b) => a + b, 0) }));
  }
  fs.mkdirSync('docs/data', { recursive: true });
  const config = { preset, N, dtYears, lambda, steps, endYears: steps * dtYears, seeds, salts, subH: SUBS, diag: { mutation: P.mutation, drift: P.drift, fixedRate: BIO_DIAG.fixedRate } };
  fs.writeFileSync(OUT(tag), JSON.stringify({ format: 2, note: `${TAG} SUB_H の切り分け：${P.label}`, command: `npx vite-node scripts/subh-isolate.mts -- run ${part} ${steps} ${seeds.join(',')} ${reps} ${repStart}`, gitSha: gitSha(), scienceVersion: SCIENCE_VERSION, node: process.version,
    ...provenance(config), config, results }));
  console.log('書き出し：', OUT(tag));
} else if (cmd === 'analyze') {
  analyze();
} else throw new Error('使い方：run <A|B|C|D> … ／ analyze');

// ───────── 比較（S12.34：結合の検査・除外の分類・対応のある比較は scripts/lib/subh-aggregate.ts） ─────────
function analyze() {
  const srcTreeOf = (sha: string) => { if (!okSha(sha)) return null; try { return `src:${git('rev-parse', `${sha}:src`)} scripts:${git('rev-parse', `${sha}:scripts`)}`; } catch { return null; } };
  const out: Record<string, unknown> = {};
  for (const p of Object.keys(PARTS)) {
    const files = PART_FILES(p); if (!files.length) continue;
    // S12.36：S12.34 の記録（format なし・inputHash あり）は互換経路。対象 SHA の木と lockfile から独立に照合する
    const lockOf = (sha: string) => { if (!okSha(sha)) return null; try { return createHash('sha256').update(execFileSync('git', ['show', `${sha}:package-lock.json`])).digest('hex'); } catch { return null; } };
    const M = mergePart(p, files.map(f => ({ name: f.replace('docs/data/', ''), ...JSON.parse(fs.readFileSync(f, 'utf8')) }) as PartFile), srcTreeOf, { allowCompat: true, lockOf });
    out[p] = { label: PARTS[p].label, provenance: M.provenance, config: M.config, ...summarize(M, PARTS[p].stochastic) };
  }
  fs.writeFileSync(OUT('summary'), JSON.stringify({ note: 'S12.34 SUB_H の切り分けの比較（analyze）。結合：設定・ソースの木・lockfile の一致と、部・種・salt・SUB_H のキーの重複なしを検査（不一致・重複は拒否）。除外：途中停止・時系列の長さ・行の検査の失敗・P/Fe の最大途中残差・非有限値（exclusion に数と理由）。量の状態：value・notOccurred（未発生）・missing（欠測）・nonFinite。決定論：隣り合う SUB_H の差・相対差 |a−b|/max(|a|,|b|)（両方が規模×1e-9 以下なら null）・比。確率的：同じ salt は対応のある組。連続量は対応のある差の平均・95% 区間（t）・符号検定、二値は対応表と正確 McNemar（Fisher は独立の仮定の参考）、Holm の補正。差が検出されないことは同等性の証明ではない', parts: out }, null, 1));
  console.log('書き出し：', OUT('summary'));
}
