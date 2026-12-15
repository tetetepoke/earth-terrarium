/**
 * S12.36（チャッピー S12.35 項目1）：A_trace ― 決定論（変異なし・浮動なし）の SUB_H の収束と系統の追跡（診断。科学計算の式は変えない）。
 * 事前登録：docs/data/subh-prereg-S12.36.json（この実験の実行の前にコミット）。
 *
 * 対照（control）：
 *  - normal：生命の発生も現行（BIO_DIAG.origin = 'normal'）。起きた発生を originLog に記録する
 *  - fixedInitial：固定初期系統。h（SUB_H の既定）の実行で最初の発生が起きる刻み k* の**直前**（k*−1 刻みの終わり）のチェックポイントを 1 つ作り、
 *    全部の h でその同じスナップショットから再開する。刻み k* の発生は現行の判定（状態が同じなので h によらない）、k*+1 刻み以降は発生を止める
 *  - fixedOrigin：固定発生列。種ごとに h の normal の実行で記録した発生（時刻・セル・仮説・代謝・区画）を、全部の h で同じ物理時刻に再生する
 *    （BIO_DIAG.origin = 'replay'）。発生は環境の刻みの境で起こるので、物理時刻の適用誤差 applied − scheduled は 0 のはず（記録する）。
 *    創始の量 B0（セルの有機物の半分まで）は再生する側のセルの状態で決まるので、記録の値との差も記録する
 * 記録：刻みごとの生物量・系統数・N < 1 の除去（回数・mol C・系統 ID ごと）、系統の表（ID・親・誕生・絶滅・原因・量・セル数）、
 * P・Fe の全体の最大途中残差（毎刻み）、行の検査の失敗。
 *
 * 使い方：
 *   npx vite-node scripts/subh-trace.mts -- run <normal|fixedInitial|fixedOrigin> [steps=120] [seeds=subh-a,subh-b,subh-c]
 *     → docs/data/subh-trace-S12.36-<control>.json（fixedOrigin は同じ種の normal のファイルの h の originLog を読む）
 *   npx vite-node scripts/subh-trace.mts -- analyze
 *     → docs/data/subh-trace-S12.37-summary.json（S12.37 版の判定：S12.36 の基準にチャッピー S12.36 項目3・4 の修正を加えた別版。
 *       S12.36 の判定 subh-trace-S12.36-summary.json は上書きしない。判定は scripts/lib/subh-trace-eval.ts）
 *
 * S12.39（チャッピー S12.38 項目2）：科学計算 S12.4（発生の創始を bio.step の後：BIO_DIAG.originOrder = 'after'）での再実行。
 *  - 生データの版の印 TAG を引数で選ぶ（既定 S12.39）。S12.36 の生データ（S12.3、originOrder 'before' 相当）は上書きしない
 *  - 事前登録は同じ（docs/data/subh-prereg-S12.36.json）。config.diag.originOrder に順序を明記。fixedOrigin の再生元（同じ TAG の normal）と
 *    その科学計算の版、fixedInitial のスナップショット（同じ TAG・版の h の normal の計算から作る）の由来を config に記録する
 *  - compare：S12.36（before）と S12.39（after）の生データを、誕生より前の絶滅・生物圏の Fe・生物量・系統数・最大途中残差で比べる
 *
 *   TAG=S12.39 npx vite-node scripts/subh-trace.mts -- run <control> [steps] [seeds]   （TAG を省くと S12.39）
 *   TAG=S12.39 npx vite-node scripts/subh-trace.mts -- analyze  → docs/data/subh-trace-S12.39-summary.json
 *   npx vite-node scripts/subh-trace.mts -- compare S12.36 S12.39 → docs/data/subh-trace-compare-S12.36-S12.39.json
 */
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { LongRun, type RunConfig, type Checkpoint } from '../src/runner/long-run';
import { BIO_PARAMS, BIO_DIAG, type OriginEvent } from '../src/life/biosphere';
import { SCIENCE_VERSION } from '../src/sim/version';
import { ELS, CLOSED, sample, checkRow, type ElRow } from './lib/global-budget';
import { evaluateTrace, PREREG_FILE, type TraceFile } from './lib/subh-trace-eval';

const N = 8, dtYears = 250000, lambda = 1e-14, preset = 'prebiotic';
const H0 = BIO_PARAMS.SUB_H;
const SUBS = [H0, H0 / 2, H0 / 4, H0 / 8, H0 / 16];
/** 生データの版の印（S12.39：環境変数 TAG。S12.36 は S12.3 の生データ） */
const TAG = process.env.TAG ?? 'S12.39';
if (!/^S12\.\d+$/.test(TAG)) throw new Error(`TAG が S12.n の形でない（${TAG}）`);
const OUTT = (tag: string, p: string) => `docs/data/subh-trace-${tag}-${p}.json`;
const OUT = (p: string) => OUTT(TAG, p);
/** S12.37（チャッピー S12.36 項目3・4）：判定の修正は別版に書く（S12.36 の判定は上書きしない）。S12.39 の生データの判定は S12.39 の版 */
const EVAL_TAG = TAG === 'S12.36' ? 'S12.37' : TAG;
const EVAL_OUT = `docs/data/subh-trace-${EVAL_TAG}-summary.json`;
const CONTROLS = ['normal', 'fixedInitial', 'fixedOrigin'] as const;
type Control = typeof CONTROLS[number];

// git は引数の配列で呼ぶ（文字列の補間でシェルを通さない：S12.36 項目4）
function git(...args: string[]) { return execFileSync('git', args).toString().trim(); }
function gitBuf(...args: string[]) { return execFileSync('git', args); }
function dirty() { try { return !!git('status', '--porcelain', '--', 'src', 'scripts', 'package-lock.json', 'package.json', 'tsconfig.json', PREREG_FILE); } catch { return true; } }
function gitSha() { try { const h = git('rev-parse', 'HEAD'); if (!/^[0-9a-f]{40}$/.test(h)) return 'unknown'; return h + (dirty() ? '+dirty' : ''); } catch { return 'unknown'; } }
const sha256 = (x: string | Buffer) => createHash('sha256').update(x).digest('hex');
/** 入力の記録（S12.35 項目3：設定ファイル・実行環境も） */
function provenance(config: unknown) {
  const lockHash = sha256(fs.readFileSync('package-lock.json'));
  const settings = { packageJson: sha256(fs.readFileSync('package.json')), tsconfig: sha256(fs.readFileSync('tsconfig.json')), prereg: sha256(fs.readFileSync(PREREG_FILE)) };
  let srcTree: string | null = null;
  try { if (!dirty()) srcTree = `src:${git('rev-parse', 'HEAD:src')} scripts:${git('rev-parse', 'HEAD:scripts')}`; } catch { srcTree = null; }
  const env = { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model ?? 'unknown', nCpu: os.cpus().length };
  const inputHash = sha256(JSON.stringify({ config, srcTree, lockHash, settings }));
  return { srcTree, lockHash, settings, env, inputHash };
}

type Lin = { id: number; parent: number; born: number; extinct: number | null; cause: number; abundance: number; cells: number; alive: boolean; hypothesis: number; mode: number };
function runOne(seed: string, subH: number, control: Control, steps: number, opts: { replay?: OriginEvent[]; snapshot?: { ck: Checkpoint; k: number } }) {
  const save = { ...BIO_DIAG, originApplied: [] as OriginEvent[] }, h0 = BIO_PARAMS.SUB_H;
  BIO_PARAMS.SUB_H = subH; BIO_DIAG.mutation = 'off'; BIO_DIAG.drift = 'off'; BIO_DIAG.salt = ''; BIO_DIAG.trace = true;
  BIO_DIAG.origin = control === 'fixedOrigin' ? 'replay' : 'normal';
  const originLog: OriginEvent[] = [];
  BIO_DIAG.originLog = control === 'fixedOrigin' ? (opts.replay ?? []) : originLog;
  BIO_DIAG.originApplied = [];
  try {
    const cfg: RunConfig = { preset, seed, dtYears, N, lambda };
    const kStart = opts.snapshot ? opts.snapshot.k : 0;
    const run = opts.snapshot ? LongRun.restore(opts.snapshot.ck, 'subh-trace') : LongRun.create(cfg, 'subh-trace');
    const bio = run.life.bio;
    // 残差の基準は刻み 0 の全体（fixedInitial はスナップショットの全体：k*−1 までは h の実行で normal と同じ計算）
    const first = sample(run, kStart, dtYears), failures = checkRow(first);
    const S = { step: [] as number[], biomass: [] as number[], lineages: [] as number[], n1Kills: [] as number[], n1KillMol: [] as number[], pResid: [] as number[], feResid: [] as number[] };
    const lineageSeries: Record<string, number[]> = {}; // 系統 ID → 刻みごとの全球の量（mol C）
    const n1ById: Record<string, { count: number; mol: number }> = {};
    const t0 = performance.now();
    let status = 'complete', last = first;
    const maxResidual: Record<string, number> = { P: 0, Fe: 0 };
    for (let k = kStart + 1; k <= steps; k++) {
      // 固定初期系統：刻み k* だけ発生を現行の判定で起こし、その後は止める
      if (control === 'fixedInitial') BIO_DIAG.origin = k === kStart + 1 ? 'normal' : 'off';
      try { run.step(); } catch (e) { status = `停止（${k} 刻み目：${(e as Error).message}）`; break; }
      last = sample(run, k, dtYears); failures.push(...checkRow(last));
      const res: Record<string, number> = {};
      for (const sym of ELS) if (CLOSED.has(sym)) {
        const a = first[sym] as ElRow, b = last[sym] as ElRow; const x = Math.abs(b.total! - a.total!) / a.total!;
        res[sym] = x; maxResidual[sym] = Number.isFinite(x) ? Math.max(maxResidual[sym], x) : NaN;
      }
      const D = bio.stepDiag, sm = bio.summary(false) as { biomass: number; lineages: number };
      S.step.push(k); S.biomass.push(sm.biomass); S.lineages.push(sm.lineages); S.n1Kills.push(D.n1Kills); S.n1KillMol.push(D.n1KillMol); S.pResid.push(res.P); S.feResid.push(res.Fe);
      for (const [id, [c, m]] of D.n1ById) { const o = n1ById[id] ??= { count: 0, mol: 0 }; o.count += c; o.mol += m; }
      for (const x of bio.tree()) if (x.alive) { const a = lineageSeries[x.id] ??= Array(k - kStart - 1).fill(0); a.push(x.abundance); }
      for (const a of Object.values(lineageSeries)) while (a.length < k - kStart) a.push(0);
    }
    const lineages: Lin[] = bio.tree().map(x => ({ id: x.id, parent: x.parent, born: x.born, extinct: x.extinct, cause: x.cause, abundance: x.abundance, cells: x.cells, alive: x.alive, hypothesis: x.hypothesis, mode: x.mode }));
    const elements: Record<string, Record<string, number>> = {};
    for (const sym of ELS) { const b = last[sym] as ElRow; elements[sym] = { envTotal: b.envTotal, lifeEngine: b.lifeEngine, biosphere: b.biosphere, ...(CLOSED.has(sym) ? { total: b.total! } : {}) }; }
    const origins = control === 'fixedOrigin' ? BIO_DIAG.originApplied.slice() : originLog.slice();
    return { seed, subH, control, kStart, nsubPerStep: Math.max(1, Math.ceil(dtYears / subH - 1e-9)), ms: Math.round(performance.now() - t0), status, failures: failures.slice(0, 20), nFailures: failures.length, maxResidual, elements, origins, lineages, n1ById, lineageSeries, series: S };
  } finally { Object.assign(BIO_DIAG, save); BIO_PARAMS.SUB_H = h0; }
}

/** 固定初期系統のスナップショット：h の normal で最初の発生が起きる刻み k* を探し、k*−1 の終わりのチェックポイントを作る */
function snapshotBeforeFirstOrigin(seed: string, steps: number) {
  const save = { ...BIO_DIAG }, h0 = BIO_PARAMS.SUB_H;
  BIO_PARAMS.SUB_H = H0; BIO_DIAG.mutation = 'off'; BIO_DIAG.drift = 'off'; BIO_DIAG.salt = ''; BIO_DIAG.origin = 'normal';
  const log: OriginEvent[] = []; BIO_DIAG.originLog = log;
  try {
    const run = LongRun.create({ preset, seed, dtYears, N, lambda }, 'subh-trace');
    let ck = run.checkpoint();
    for (let k = 1; k <= steps; k++) {
      run.step();
      if (log.length) return { ck, k: k - 1, firstOrigin: log[0] };
      ck = run.checkpoint();
    }
    throw new Error(`${seed}：${steps} 刻みで発生が起きない`);
  } finally { Object.assign(BIO_DIAG, save); BIO_PARAMS.SUB_H = h0; }
}

const [cmd, ctl, stepsS = '120', seedsS = 'subh-a,subh-b,subh-c'] = process.argv.slice(2).filter(a => a !== '--');
if (cmd === 'run') {
  const control = ctl as Control; if (!CONTROLS.includes(control)) throw new Error('対照は normal|fixedInitial|fixedOrigin');
  const steps = Number(stepsS), seeds = seedsS.split(',').filter(Boolean);
  const results = [];
  const snaps: Record<string, { k: number; firstOrigin: OriginEvent }> = {};
  let replayFrom: string | null = null, replaySourceHash: string | null = null, replaySourceMeta: { gitSha: string; scienceVersion: string; originOrder: string | null } | null = null;
  for (const seed of seeds) {
    let opts: Parameters<typeof runOne>[4] = {};
    if (control === 'fixedOrigin') {
      const nf = OUT('normal'); replayFrom = nf;
      const raw = fs.readFileSync(nf); replaySourceHash = sha256(raw); // 再生元のデータの hash（S12.36 項目4）
      const nd = JSON.parse(raw.toString('utf8')) as TraceFile;
      // S12.39：再生元の版を記録し、今の計算と科学計算の版・順序が違う列は使わない（版をまたいだ再生を防ぐ）
      const ndo = (nd as unknown as { config: { diag?: { originOrder?: string } } }).config.diag?.originOrder ?? null;
      replaySourceMeta = { gitSha: nd.gitSha, scienceVersion: nd.scienceVersion, originOrder: ndo };
      if (nd.scienceVersion !== SCIENCE_VERSION) throw new Error(`再生元 ${nf} の科学計算の版 ${nd.scienceVersion} ≠ 今の ${SCIENCE_VERSION}`);
      if ((ndo ?? 'before') !== BIO_DIAG.originOrder) throw new Error(`再生元 ${nf} の originOrder ${ndo} ≠ 今の ${BIO_DIAG.originOrder}`);
      const r0 = nd.results.find(r => r.seed === seed && r.subH === H0);
      if (!r0) throw new Error(`${seed}：normal の h の実行が無い（${nf}）`);
      opts = { replay: r0.origins.map(o => ({ t: o.t, cell: o.cell, hyp: o.hyp, metabolism: o.metabolism, vesicle: o.vesicle, b0: o.b0 })) };
    } else if (control === 'fixedInitial') {
      const sn = snapshotBeforeFirstOrigin(seed, steps); snaps[seed] = { k: sn.k, firstOrigin: sn.firstOrigin };
      opts = { snapshot: { ck: sn.ck, k: sn.k } };
    }
    for (const h of SUBS) {
      const r = runOne(seed, h, control, steps, opts);
      results.push(r);
      console.log(JSON.stringify({ control, seed, subH: h, ms: r.ms, status: r.status, fail: r.nFailures, biomass: r.series.biomass.at(-1), lineages: r.series.lineages.at(-1), origins: r.origins.length, maxP: r.maxResidual.P, maxFe: r.maxResidual.Fe }));
    }
  }
  const config = { preset, N, dtYears, lambda, steps, endYears: steps * dtYears, seeds, subH: SUBS, control, diag: { mutation: 'off', drift: 'off', origin: control === 'fixedOrigin' ? 'replay' : control === 'fixedInitial' ? 'normal→off' : 'normal', originOrder: BIO_DIAG.originOrder }, ...(replayFrom ? { replayFrom, replaySource: replaySourceMeta } : {}), ...(control === 'fixedInitial' ? { snapshots: snaps, snapshotSource: { tag: TAG, scienceVersion: SCIENCE_VERSION, originOrder: BIO_DIAG.originOrder, subH: H0, note: '同じ版の h の normal の計算（発生は現行の判定）から k*−1 の終わりで作る' } } : {}) };
  fs.mkdirSync('docs/data', { recursive: true });
  if (fs.existsSync(OUT(control))) throw new Error(`${OUT(control)} がすでにあります（上書きしない）`);
  fs.writeFileSync(OUT(control), JSON.stringify({ format: 4, note: `${TAG} A_trace（${control}）`, command: `npx vite-node scripts/subh-trace.mts -- run ${control} ${steps} ${seeds.join(',')}`, gitSha: gitSha(), scienceVersion: SCIENCE_VERSION, ...(replaySourceHash ? { replaySourceHash } : {}), ...provenance(config), config, results }));
  console.log('書き出し：', OUT(control));
} else if (cmd === 'analyze') {
  const files: Record<string, TraceFile> = {}, rawHash: Record<string, string> = {};
  for (const c of CONTROLS) if (fs.existsSync(OUT(c))) { const raw = fs.readFileSync(OUT(c)); rawHash[c] = sha256(raw); files[c] = JSON.parse(raw.toString('utf8')); }
  const preregRaw = fs.readFileSync(PREREG_FILE);
  const prereg = JSON.parse(preregRaw.toString('utf8'));
  const okSha = (sha: string) => /^[0-9a-f]{40}$/.test(sha);
  const srcTreeOf = (sha: string) => { if (!okSha(sha)) return null; try { return `src:${git('rev-parse', `${sha}:src`)} scripts:${git('rev-parse', `${sha}:scripts`)}`; } catch { return null; } };
  const fileHashOf = (sha: string, path: string) => { if (!okSha(sha)) return null; try { return sha256(gitBuf('show', `${sha}:${path}`)); } catch { return null; } };
  const out0 = evaluateTrace(files, prereg, { srcTreeOf, fileHashOf }, { preregHashNow: sha256(preregRaw), rawHash });
  const order = (files.normal as unknown as { config: { diag?: { originOrder?: string } } } | undefined)?.config.diag?.originOrder ?? 'before（S12.3 まで：記録なし）';
  const out = TAG === 'S12.36' ? out0 : { ...out0, note: `${EVAL_TAG} 版の A_trace の判定（生データ ${TAG}、科学計算 ${files.normal?.scienceVersion}、originOrder ${order}）。判定の基準は S12.37 版と同じ（事前登録 ${PREREG_FILE}・scripts/lib/subh-trace-eval.ts）。S12.36・S12.37 の生データと判定は上書きしない`,
    audit: { ...out0.audit, note: `originOrder ${order}：${order === 'after' ? '発生は bio.step の後に刻みの終わりの時刻 t で創始する（S12.4）。誕生より前の絶滅は起こらないはず' : '発生は bio.step の前に創始（S12.3 まで）'}` } };
  if (fs.existsSync(EVAL_OUT) && TAG !== 'S12.36') throw new Error(`${EVAL_OUT} がすでにあります（上書きしない）`);
  fs.writeFileSync(EVAL_OUT, JSON.stringify(out, null, 1));
  console.log('書き出し：', EVAL_OUT);
  console.log(JSON.stringify(out.decision, null, 1));
} else if (cmd === 'compare') {
  // S12.39：2 つの版の生データを比べる（ctl = 旧の TAG、stepsS の位置 = 新の TAG）
  const [ta, tb] = [ctl ?? 'S12.36', process.argv.slice(2).filter(a => a !== '--')[2] ?? 'S12.39'];
  const rows: Record<string, unknown>[] = [];
  const meta: Record<string, unknown> = {};
  for (const c of CONTROLS) {
    const fa = OUTT(ta, c), fb = OUTT(tb, c);
    if (!fs.existsSync(fa) || !fs.existsSync(fb)) continue;
    const A = JSON.parse(fs.readFileSync(fa, 'utf8')) as TraceFile & { config: { diag?: { originOrder?: string } } }, B = JSON.parse(fs.readFileSync(fb, 'utf8')) as typeof A;
    meta[c] = { [ta]: { file: fa, sha256: sha256(fs.readFileSync(fa)), gitSha: A.gitSha, scienceVersion: A.scienceVersion, originOrder: A.config.diag?.originOrder ?? 'before（記録なし）' }, [tb]: { file: fb, sha256: sha256(fs.readFileSync(fb)), gitSha: B.gitSha, scienceVersion: B.scienceVersion, originOrder: B.config.diag?.originOrder ?? 'before（記録なし）' } };
    for (const ra of A.results) {
      const rb = B.results.find(x => x.seed === ra.seed && x.subH === ra.subH);
      if (!rb) continue;
      const pick = (r: typeof ra) => {
        const lin = r.lineages as Lin[];
        const ebb = lin.filter(x => x.extinct !== null && x.extinct < x.born).length;
        const el = r.elements as Record<string, Record<string, number>>;
        return { status: r.status, biomassEnd: r.series.biomass.at(-1) ?? null, lineagesEnd: r.series.lineages.at(-1) ?? null, origins: r.origins.length, born: lin.length, extinctBeforeBirth: ebb, feBiosphere: el.Fe?.biosphere ?? null, maxResidualP: r.maxResidual.P, maxResidualFe: r.maxResidual.Fe, nFailures: r.nFailures };
      };
      rows.push({ control: c, seed: ra.seed, subH: ra.subH, [ta]: pick(ra), [tb]: pick(rb) });
    }
  }
  const OUTC = `docs/data/subh-trace-compare-${ta}-${tb}.json`;
  if (fs.existsSync(OUTC)) throw new Error(`${OUTC} がすでにあります（上書きしない）`);
  fs.writeFileSync(OUTC, JSON.stringify({ note: `A_trace の生データ ${ta} と ${tb} の比較（判定はしない：誕生より前の絶滅・生物圏の Fe・生物量・系統数・最大途中残差）`, gitSha: gitSha(), meta, rows }, null, 1));
  console.log('書き出し：', OUTC, rows.length, '行');
} else throw new Error('使い方：run <normal|fixedInitial|fixedOrigin> … ／ analyze ／ compare <旧TAG> <新TAG>');
