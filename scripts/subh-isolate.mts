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
 *   npx vite-node scripts/subh-isolate.mts -- run <A|B|C|D> [steps=120] [seeds=subh-a,subh-b,subh-c] [reps=8]
 *     → docs/data/subh-isolate-S12.33-<部>.json（生の結果）
 *   npx vite-node scripts/subh-isolate.mts -- analyze
 *     → docs/data/subh-isolate-S12.33-summary.json（比較）
 */
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { LongRun, type RunConfig } from '../src/runner/long-run';
import { BIO_PARAMS, BIO_DIAG } from '../src/life/biosphere';
import { SCIENCE_VERSION } from '../src/sim/version';
import { ELS, CLOSED, sample, checkRow, type ElRow } from './lib/global-budget';

const N = 8, dtYears = 250000, lambda = 1e-14, preset = 'prebiotic';
const H0 = BIO_PARAMS.SUB_H;
const SUBS = [H0, H0 / 2, H0 / 4];
const OUT = (p: string) => `docs/data/subh-isolate-S12.33-${p}.json`;
const PART_FILES = (p: string) => fs.readdirSync('docs/data').filter(f => f === `subh-isolate-S12.33-${p}.json` || f.startsWith(`subh-isolate-S12.33-${p}-`)).map(f => `docs/data/${f}`);
type Mode = { mutation: typeof BIO_DIAG.mutation; drift: typeof BIO_DIAG.drift };
const PARTS: Record<string, Mode & { label: string; stochastic: boolean }> = {
  A: { mutation: 'off', drift: 'off', label: '決定論（変異なし・浮動なし）', stochastic: false },
  B: { mutation: 'off', drift: 'indep', label: '変異なし＋浮動（浮動専用の乱数）', stochastic: true },
  C: { mutation: 'fixed', drift: 'off', label: '固定イベント列（物理時刻の点変異・浮動なし）', stochastic: false },
  D: { mutation: 'indep', drift: 'indep', label: '独立乱数の流れ（変異・浮動とも現行の過程）', stochastic: true },
  E: { mutation: 'indep', drift: 'off', label: '変異は現行の過程（専用の乱数）・浮動なし（浮動が小刻みごとの確率であることの影響の切り分け）', stochastic: true },
};

function gitSha() { try { return execSync('git rev-parse HEAD').toString().trim() + (execSync('git status --porcelain src scripts').toString().trim() ? '+dirty' : ''); } catch { return 'unknown'; } }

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
    for (let k = 1; k <= steps; k++) {
      try { run.step(); } catch (e) { status = `停止（${k} 刻み目：${(e as Error).message}）`; break; }
      last = sample(run, k, dtYears); failures.push(...checkRow(last));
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
    return { seed, subH, salt, nsubPerStep: Math.max(1, Math.ceil(dtYears / subH - 1e-9)), ms: Math.round(performance.now() - t0), status, failures: failures.slice(0, 20), nFailures: failures.length, onset, elements, series: S };
  } finally { Object.assign(BIO_DIAG, save); BIO_PARAMS.SUB_H = h0; }
}

const [cmd, part, stepsS = '120', seedsS = 'subh-a,subh-b,subh-c', repsS = '8', repStartS = '0'] = process.argv.slice(2).filter(a => a !== '--');
if (cmd === 'run') {
  const P = PARTS[part]; if (!P) throw new Error('部は A|B|C|D');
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
  fs.writeFileSync(OUT(tag), JSON.stringify({ note: `S12.33 SUB_H の切り分け：${P.label}`, command: `npx vite-node scripts/subh-isolate.mts -- run ${part} ${steps} ${seeds.join(',')} ${reps} ${repStart}`, gitSha: gitSha(), scienceVersion: SCIENCE_VERSION, node: process.version,
    config: { preset, N, dtYears, lambda, steps, endYears: steps * dtYears, seeds, salts, subH: SUBS, diag: { mutation: P.mutation, drift: P.drift, fixedRate: BIO_DIAG.fixedRate } }, results }));
  console.log('書き出し：', OUT(tag));
} else if (cmd === 'analyze') {
  analyze();
} else throw new Error('使い方：run <A|B|C|D> … ／ analyze');

// ───────── 比較 ─────────
// ゼロ近傍：|a|,|b| がともに floor 以下なら「両方ゼロ近傍」として相対差を出さない（null）。floor は量ごとの規模（同じ部の全実行の最大の絶対値）× 1e-9
function mean(a: number[]) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN; }
function analyze() {
  type R = ReturnType<typeof runOne>;
  const parts: Record<string, { config: { seeds: string[]; salts: string[]; steps: number }; gitSha: string; command: string; results: R[] }> = {};
  // 同じ部の複数のファイル（反復の追加・種の追加）は結果をまとめる
  for (const p of Object.keys(PARTS)) for (const f of PART_FILES(p)) {
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!parts[p]) parts[p] = d;
    else { const q = parts[p]; q.results.push(...d.results); q.config.seeds = [...new Set([...q.config.seeds, ...d.config.seeds])]; q.config.salts = [...new Set([...q.config.salts, ...d.config.salts])]; q.command += ' ; ' + d.command; q.gitSha += ' ; ' + d.gitSha; }
  }
  const endQ = (r: R) => ({
    biomass: r.series.biomass.at(-1)!, lineages: r.series.lineages.at(-1)!,
    h2SupplyMol_end: r.series.h2SupplyMol.at(-1)!, h2ConsMol_end: r.series.h2ConsMol.at(-1)!,
    h2ConsMol_cum: r.series.h2ConsMol.reduce((a, b) => a + b, 0), h2AllocMol_cum: r.series.h2AllocMol.reduce((a, b) => a + b, 0),
    mutants_cum: r.series.mutants.reduce((a, b) => a + b, 0), driftKills_cum: (r.series.driftKills ?? [NaN]).reduce((a, b) => a + b, 0),
    // 多様化（系統数が 16 以上になった）の有無と、終わりの生物量が 1e12 mol C を超える「急な増殖」の状態の有無（0/1。平均が割合）
    diversified: r.series.lineages.some(x => x >= 16) ? 1 : 0, boomEnd: r.series.biomass.at(-1)! > 1e12 ? 1 : 0,
    // 時間平均（刻みの終わりの瞬間の値は、物理時刻にそろった急な増減の位相に敏感なので、後半 1/3 の平均も比べる）
    birthsMol_cum: (r.series.birthsMol ?? [NaN]).reduce((a, b) => a + b, 0), birthsMol_meanLast3rd: mean((r.series.birthsMol ?? [NaN]).slice(Math.floor(r.series.biomass.length * 2 / 3))),
    biomass_meanLast3rd: mean(r.series.biomass.slice(Math.floor(r.series.biomass.length * 2 / 3))), h2ConsMol_meanLast3rd: mean(r.series.h2ConsMol.slice(Math.floor(r.series.h2ConsMol.length * 2 / 3))),
    C_biosphere: r.elements.C.biosphere, C_envTotal: r.elements.C.envTotal, H_envTotal: r.elements.H.envTotal, P_biosphere: r.elements.P.biosphere, Fe_biosphere: r.elements.Fe.biosphere, N_biosphere: r.elements.N.biosphere, S_biosphere: r.elements.S.biosphere,
    onset_co2Starved: r.onset.co2Starved ?? NaN, onset_pBelow1pct: r.onset.pBelow1pct ?? NaN, onset_h2Limited95: r.onset.h2Limited95 ?? NaN, onset_life: r.onset.life ?? NaN,
  });
  const out: Record<string, unknown> = {};
  for (const [p, d] of Object.entries(parts)) {
    const keys = Object.keys(endQ(d.results[0]));
    const scale: Record<string, number> = {};
    for (const k of keys) scale[k] = Math.max(...d.results.map(r => Math.abs((endQ(r) as Record<string, number>)[k])).filter(Number.isFinite), 0);
    const relD = (a: number, b: number, k: string) => {
      if (!Number.isFinite(a) || !Number.isFinite(b)) return (Number.isNaN(a) && Number.isNaN(b)) ? 0 : null; // 両方とも「起きない」は一致
      const fl = scale[k] * 1e-9; if (Math.abs(a) <= fl && Math.abs(b) <= fl) return null;
      return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));
    };
    if (!PARTS[p].stochastic) {
      // 決定論：種ごとに h, h/2, h/4 の値・絶対差・相対差・比（1 次の収束なら比 ≈ 2）。時系列の生物量の最大の相対差も
      const rows: Record<string, unknown>[] = [];
      for (const seed of d.config.seeds) {
        const rs = SUBS.map(h => d.results.find(r => r.seed === seed && r.subH === h)!);
        const v = rs.map(endQ) as Record<string, number>[];
        for (const k of keys) {
          const d1 = Math.abs(v[0][k] - v[1][k]), d2 = Math.abs(v[1][k] - v[2][k]);
          rows.push({ seed, qty: k, h: v[0][k], h2: v[1][k], h4: v[2][k], absD_h_h2: d1, absD_h2_h4: d2, relD_h_h2: relD(v[0][k], v[1][k], k), relD_h2_h4: relD(v[1][k], v[2][k], k), ratio: Number.isFinite(d1) && Number.isFinite(d2) ? (d2 > 0 ? d1 / d2 : (d1 === 0 ? null : 'inf')) : null });
        }
        // 時系列：生物量の各刻みの相対差の最大（両方ゼロ近傍は除く）
        const maxRel = (a: number[], b: number[]) => { let m = 0, at = -1; const fl = Math.max(...a, ...b) * 1e-9; for (let i = 0; i < Math.min(a.length, b.length); i++) { if (a[i] <= fl && b[i] <= fl) continue; const x = Math.abs(a[i] - b[i]) / Math.max(a[i], b[i]); if (x > m) { m = x; at = i + 1; } } return { max: m, atStep: at }; };
        rows.push({ seed, qty: 'biomass_series_maxRel', h_h2: maxRel(rs[0].series.biomass, rs[1].series.biomass), h2_h4: maxRel(rs[1].series.biomass, rs[2].series.biomass) });
      }
      out[p] = { label: PARTS[p].label, kind: 'deterministic', gitSha: d.gitSha, command: d.command, rows };
    } else {
      // 確率的：種ごと・h ごとに反復の平均・標準偏差・標準誤差・中央値。h と h/4、h/2 と h/4 の平均の差を標準誤差の合成で割った z
      const rows: Record<string, unknown>[] = [];
      for (const seed of d.config.seeds) for (const k of keys) {
        const st = SUBS.map(h => {
          const xs = d.results.filter(r => r.seed === seed && r.subH === h).map(r => (endQ(r) as Record<string, number>)[k]);
          const fin = xs.filter(Number.isFinite), n = fin.length, mean = n ? fin.reduce((a, b) => a + b, 0) / n : NaN;
          const sd = n > 1 ? Math.sqrt(fin.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : NaN;
          const sorted = [...fin].sort((a, b) => a - b), med = n ? (n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2) : NaN;
          return { n, nNotOccurred: xs.length - n, mean, sd, se: sd / Math.sqrt(n), median: med, min: n ? sorted[0] : null, max: n ? sorted[n - 1] : null };
        });
        const z = (a: typeof st[0], b: typeof st[0]) => { const s = Math.hypot(a.se, b.se); return s > 0 ? Math.abs(a.mean - b.mean) / s : (a.mean === b.mean ? 0 : null); };
        rows.push({ seed, qty: k, h: st[0], h2: st[1], h4: st[2], z_h_h4: z(st[0], st[2]), z_h2_h4: z(st[1], st[2]), relMeanD_h_h2: relD(st[0].mean, st[1].mean, k), relMeanD_h2_h4: relD(st[1].mean, st[2].mean, k), cv_h4: st[2].sd / Math.abs(st[2].mean) });
      }
      out[p] = { label: PARTS[p].label, kind: 'stochastic', gitSha: d.gitSha, command: d.command, reps: d.config.salts.length, rows };
    }
  }
  fs.writeFileSync(OUT('summary'), JSON.stringify({ note: 'S12.33 SUB_H の切り分けの比較（analyze）。相対差は |a−b|/max(|a|,|b|)、両方がその量の規模×1e-9 以下なら null（ゼロ近傍）。onset_* は制限が最初に起きた時刻（年）で、起きなければ NaN（両方 NaN は一致として 0）', parts: out }, null, 1));
  console.log('書き出し：', OUT('summary'));
}
