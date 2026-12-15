/**
 * S12.36（チャッピー S12.35 項目1）：A_trace（scripts/subh-trace.mts）の結果の検査と、事前登録（docs/data/subh-prereg-S12.36.json）の
 * 合格の基準の判定。純粋な関数（ファイル・git は引数の関数で渡す）にして tests/subh-trace-eval.test.ts で回帰テストをする。
 *
 * 検査（例外で拒否：集計を書き出さない）：
 *  - format が 3 でない（未知の形式は拒否）／gitSha が +dirty／srcTree・lockHash・inputHash・settings・env が無い
 *  - inputHash の再計算の不一致／srcTree・lockHash が gitSha の git の木・lockfile と一致しない（対象 SHA から独立に照合）
 *  - ファイルの間で srcTree・lockHash・settings・env.node・scienceVersion・共通設定（preset・N・dtYears・lambda・steps・subH）の不一致
 *  - 予定（事前登録の plannedManifest）にない対照・種・SUB_H、同じキーの重複
 * 実行の検査（無効は除外して理由を出す）：途中停止・系列の長さ ≠ steps・step が 1..steps の昇順で重複なし（fixedInitial は k*+1..steps）・
 *  非有限・負の物理量（生物量・N < 1 の除去の mol・残差）・整数のはずの数（系統数・回数・nFailures）が非負の整数でない・
 *  maxResidual がオブジェクトでない／P・Fe が無い・P/Fe の最大途中残差 > 1e-9（集計の有効性。合格の基準 1e-12 とは別）
 *
 * S12.37（チャッピー S12.36 項目3・4）の修正。判定は別版（docs/data/subh-trace-S12.37-summary.json）に書き、S12.36 の判定は上書きしない：
 *  - 時系列 L1：S12.36 の事前登録の『Σ|b_k| ≤ n × absFloor なら絶対許容値の内』は細かい側だけを見るので、粗い側が大きくても合格になった。
 *    絶対許容値の内は両側の差 max_k |a_k − b_k| ≤ absFloor に限り、そうでなければ L1 = Σ|a−b| / Σ|b|（Σ|b| = 0 なら ∞）で判定する。
 *    共通の時刻が予定の全部（n = steps − kStart、両側の長さと一致）でなければ不合格（共通 0 件も不合格）
 *  - validateRun：kStart が整数・0 ≤ kStart < steps・対照ごとの予定（normal/fixedOrigin は 0、fixedInitial は config.snapshots[種].k）と一致。
 *    maxResidual.P/Fe が系列 pResid/feResid の最大とビット単位で一致
 *  - 再生（fixedOrigin）の必須判定：h の自己照合（生物量の時系列が normal の h と一致）・全部の h で適用した発生の列が normal の h の列と同じ
 *    （時刻・セル・仮説・代謝・区画）で数も同じ・適用時刻の誤差 ≤ 1e-9·dt・創始の失敗 0・h での B0 の差 0。どれかが偽なら不合格
 *  - 出どころ：gitSha は 40 桁の 16 進だけ。settings（package.json・tsconfig.json・事前登録）の SHA-256 を対象 SHA の git の内容から独立に照合し、
 *    分析時の事前登録のファイルの SHA-256 とも照合。preset・N・dtYears・lambda・種・diag を事前登録の設計と比べる。
 *    fixedOrigin の再生元（normal のファイル）の SHA-256 を記録した形式（format 4）はその一致を、記録の無い format 3 は内容の照合だけ（互換）
 *  - 誕生より前の絶滅の時刻（S12.36 の既知の問題）を系統ごとに監査して記録する（発生は刻みの終わりの時刻 t で記録され、同じ刻みの
 *    生物圏の積分 [t − dt, t] より前に創始される：src/life/engine.ts の replicators → bio.step の順。収束の判定とは別の監査）
 */
import { createHash } from 'node:crypto';

export const PREREG_FILE = 'docs/data/subh-prereg-S12.36.json';
export const VALID_RESIDUAL = 1e-9;
export interface TraceRun {
  seed: string; subH: number; control: string; kStart: number; status: string; nFailures: number;
  maxResidual: Record<string, number>; elements: Record<string, Record<string, number>>;
  origins: { t: number; cell: number; hyp: number; metabolism: number; vesicle: boolean; b0?: number; id?: number; applied?: number }[];
  lineages: { id: number; parent: number; born: number; extinct: number | null; cause: number; abundance: number; cells: number; alive: boolean }[];
  n1ById: Record<string, { count: number; mol: number }>;
  lineageSeries: Record<string, number[]>;
  series: { step: number[]; biomass: number[]; lineages: number[]; n1Kills: number[]; n1KillMol: number[]; pResid: number[]; feResid: number[] };
}
export interface TraceFile {
  format: number; gitSha: string; replaySourceHash?: string; scienceVersion: string; srcTree: string | null; lockHash: string; inputHash: string;
  settings: Record<string, string>; env: { node: string; [k: string]: unknown };
  config: { preset: string; N: number; dtYears: number; lambda: number; steps: number; seeds: string[]; subH: number[]; control: string; [k: string]: unknown };
  results: TraceRun[];
}
const sha256 = (x: string | Buffer) => createHash('sha256').update(x).digest('hex');
export const recomputeTraceInputHash = (f: TraceFile) => sha256(JSON.stringify({ config: f.config, srcTree: f.srcTree, lockHash: f.lockHash, settings: f.settings }));

/** 事前登録（S12.36）の A_trace.design の文に書いた固定の設定。文に同じ値が書かれていることを確かめてから使う */
export const EXPECTED_CONFIG = { preset: 'prebiotic', N: 8, dtYears: 250000, lambda: 1e-14 };
export const EXPECTED_DIAG: Record<string, { mutation: string; drift: string; origin: string }> = {
  normal: { mutation: 'off', drift: 'off', origin: 'normal' },
  fixedInitial: { mutation: 'off', drift: 'off', origin: 'normal→off' },
  fixedOrigin: { mutation: 'off', drift: 'off', origin: 'replay' },
};
export function expectedFromPrereg(design: string) {
  for (const w of ['preset prebiotic', 'N 8', 'dtYears 250000', 'Λ 1e-14', 'mutation=off', 'drift=off']) if (!design.includes(w)) throw new Error(`事前登録の設計の文に「${w}」が無い（固定の設定と事前登録が合わない）`);
  return EXPECTED_CONFIG;
}
export interface GitAccess { srcTreeOf: (sha: string) => string | null; fileHashOf: (sha: string, path: string) => string | null }
export const SETTINGS_FILES: Record<string, string> = { packageJson: 'package.json', tsconfig: 'tsconfig.json', prereg: PREREG_FILE };
const FULL_SHA = /^[0-9a-f]{40}$/;

export function checkFiles(files: Record<string, TraceFile>, manifest: { controls: string[]; seeds: string[]; subH: number[]; steps: number }, git: GitAccess, ctx: { preregHashNow: string; expected: typeof EXPECTED_CONFIG; rawHash?: Record<string, string> }) {
  const names = Object.keys(files);
  if (!names.length) throw new Error('A_trace：ファイルが無い');
  const f0 = files[names[0]];
  const common = (f: TraceFile) => JSON.stringify({ preset: f.config.preset, N: f.config.N, dtYears: f.config.dtYears, lambda: f.config.lambda, steps: f.config.steps, subH: f.config.subH });
  const seen = new Set<string>();
  const compat: string[] = [];
  for (const [ctl, f] of Object.entries(files)) {
    if (f.format !== 3 && f.format !== 4) throw new Error(`${ctl}：未知の形式 format=${String(f.format)}（A_trace は 3 か 4）`);
    if (typeof f.gitSha !== 'string' || /\+dirty/.test(f.gitSha)) throw new Error(`${ctl}：作業ツリーに変更のある実行（${f.gitSha}）`);
    if (!FULL_SHA.test(f.gitSha)) throw new Error(`${ctl}：gitSha が 40 桁の 16 進でない（${f.gitSha}）`);
    for (const k of ['srcTree', 'lockHash', 'inputHash'] as const) if (typeof f[k] !== 'string' || !f[k]) throw new Error(`${ctl}：${k} が無い`);
    if (!f.settings || typeof f.settings !== 'object' || !f.env || typeof f.env.node !== 'string') throw new Error(`${ctl}：settings・env の記録が無い`);
    if (recomputeTraceInputHash(f) !== f.inputHash) throw new Error(`${ctl}：inputHash の不一致`);
    const t = git.srcTreeOf(f.gitSha); if (t !== f.srcTree) throw new Error(`${ctl}：srcTree が対象 SHA ${f.gitSha} の木と一致しない（${f.srcTree} ≠ ${t}）`);
    const l = git.fileHashOf(f.gitSha, 'package-lock.json'); if (l !== f.lockHash) throw new Error(`${ctl}：lockHash が対象 SHA の package-lock.json と一致しない`);
    // 設定ファイルの SHA-256 を対象 SHA の内容から独立に照合（S12.36 項目4：自己 hash とファイルの間の一致だけでは足りない）
    for (const [k, path] of Object.entries(SETTINGS_FILES)) {
      const v = git.fileHashOf(f.gitSha, path);
      if (typeof f.settings[k] !== 'string' || f.settings[k] !== v) throw new Error(`${ctl}：settings.${k} が対象 SHA の ${path} と一致しない（${f.settings[k]} ≠ ${v}）`);
    }
    if (f.settings.prereg !== ctx.preregHashNow) throw new Error(`${ctl}：実行時の事前登録の hash と分析時の事前登録のファイルが一致しない`);
    if (f.config.control !== ctl) throw new Error(`${ctl}：設定の対照の不一致（${f.config.control}）`);
    if (!manifest.controls.includes(ctl)) throw new Error(`${ctl}：予定にない対照`);
    if (f.config.steps !== manifest.steps || JSON.stringify(f.config.subH) !== JSON.stringify(manifest.subH)) throw new Error(`${ctl}：steps・subH が事前登録と違う`);
    if (JSON.stringify(f.config.seeds) !== JSON.stringify(manifest.seeds)) throw new Error(`${ctl}：種が事前登録と違う`);
    for (const k of ['preset', 'N', 'dtYears', 'lambda'] as const) if (f.config[k] !== ctx.expected[k]) throw new Error(`${ctl}：${k} が事前登録と違う（${String(f.config[k])} ≠ ${String(ctx.expected[k])}）`);
    // S12.39：diag.originOrder（S12.4 の創始の順序。S12.36 の生データには無い＝before）は対照の定義の外として分けて照合し、ファイルの間で同じことを求める
    const { originOrder, ...dg } = (f.config.diag ?? {}) as Record<string, unknown>;
    if (JSON.stringify(dg) !== JSON.stringify(EXPECTED_DIAG[ctl])) throw new Error(`${ctl}：diag が事前登録の対照の定義と違う（${JSON.stringify(f.config.diag)}）`);
    if (originOrder !== undefined && originOrder !== 'after' && originOrder !== 'before') throw new Error(`${ctl}：diag.originOrder が不明（${String(originOrder)}）`);
    const o0 = ((f0.config.diag ?? {}) as Record<string, unknown>).originOrder;
    if (originOrder !== o0) throw new Error(`${ctl}：diag.originOrder がファイルの間で違う（${String(originOrder)} ≠ ${String(o0)}）`);
    if (ctl === 'fixedOrigin') {
      if (f.format === 4) {
        if (typeof f.replaySourceHash !== 'string') throw new Error('fixedOrigin：format 4 なのに再生元の hash が無い');
        if (!ctx.rawHash?.normal || ctx.rawHash.normal !== f.replaySourceHash) throw new Error('fixedOrigin：再生元（normal のファイル）の SHA-256 が記録と一致しない');
      } else compat.push('fixedOrigin は format 3（再生元の hash の記録が無い）：再生した発生の列と normal の h の列の内容の照合だけで確かめる');
    }
    for (const k of ['srcTree', 'lockHash', 'scienceVersion'] as const) if (f[k] !== f0[k]) throw new Error(`${ctl}：${k} がファイルの間で違う`);
    if (JSON.stringify(f.settings) !== JSON.stringify(f0.settings) || f.env.node !== f0.env.node) throw new Error(`${ctl}：設定ファイル・実行環境がファイルの間で違う`);
    if (common(f) !== common(f0)) throw new Error(`${ctl}：共通設定の不一致`);
    for (const r of f.results) {
      if (r.control !== ctl) throw new Error(`${ctl}：結果の対照の不一致`);
      if (!manifest.seeds.includes(r.seed) || !manifest.subH.includes(r.subH)) throw new Error(`${ctl}：予定にない実行 ${r.seed} ${r.subH}`);
      const key = `${ctl}|${r.seed}|${r.subH}`; if (seen.has(key)) throw new Error(`重複 ${key}`); seen.add(key);
    }
  }
  const missing: string[] = [];
  for (const c of manifest.controls) for (const s of manifest.seeds) for (const h of manifest.subH) if (!seen.has(`${c}|${s}|${h}`)) missing.push(`${c}|${s}|${h}`);
  return { missing, compat, provenance: { gitSha: [...new Set(Object.values(files).map(f => f.gitSha))], srcTree: f0.srcTree, lockHash: f0.lockHash, settings: f0.settings, env: f0.env, inputHashes: Object.fromEntries(Object.entries(files).map(([c, f]) => [c, f.inputHash])), rawHashes: ctx.rawHash ?? null, preregHashAtAnalysis: ctx.preregHashNow } };
}

/** 対照・種ごとの予定の kStart（normal・fixedOrigin は 0、fixedInitial はスナップショットの k：1 ≤ k < steps の整数） */
export function expectedKStart(f: TraceFile, seed: string): number | string {
  if (f.config.control !== 'fixedInitial') return 0;
  const sn = (f.config.snapshots as Record<string, { k: number }> | undefined)?.[seed];
  if (!sn || !Number.isInteger(sn.k) || sn.k < 1 || sn.k >= f.config.steps) return `fixedInitial の ${seed} のスナップショットの k が無いか範囲外（${String(sn?.k)}）`;
  return sn.k;
}

const isNonNegInt = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0;
const finiteNonNeg = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
/** 実行の有効性（無効なら理由） */
export function validateRun(r: TraceRun, steps: number, kExpected: number | string = 0): string | null {
  if (r.status !== 'complete') return `途中停止：${r.status}`;
  if (typeof kExpected === 'string') return kExpected;
  if (!Number.isInteger(r.kStart) || r.kStart < 0 || r.kStart >= steps) return `kStart が整数でないか範囲外：${String(r.kStart)}`;
  if (r.kStart !== kExpected) return `kStart ${r.kStart} が対照の予定 ${kExpected} と違う`;
  if (!isNonNegInt(r.nFailures)) return `nFailures が非負の整数でない：${String(r.nFailures)}`;
  if (r.nFailures > 0) return `行の検査の失敗 ${r.nFailures}`;
  const S = r.series as Record<string, unknown>, n = steps - r.kStart;
  for (const k of ['step', 'biomass', 'lineages', 'n1Kills', 'n1KillMol', 'pResid', 'feResid']) if (!Array.isArray(S?.[k]) || (S[k] as unknown[]).length !== n) return `系列 ${k} が無いか長さ ≠ ${n}`;
  const st = r.series.step; for (let i = 0; i < n; i++) if (st[i] !== r.kStart + i + 1) return `step の順序・重複・範囲の誤り（${i}: ${st[i]}）`;
  for (const k of ['biomass', 'n1KillMol', 'pResid', 'feResid'] as const) if (!r.series[k].every(finiteNonNeg)) return `${k} に非有限か負の値`;
  for (const k of ['lineages', 'n1Kills'] as const) if (!r.series[k].every(isNonNegInt)) return `${k} に非負の整数でない値`;
  const mr = r.maxResidual as unknown;
  if (!mr || typeof mr !== 'object' || Array.isArray(mr)) return 'maxResidual がオブジェクトでない';
  for (const el of ['P', 'Fe']) { const v = (mr as Record<string, unknown>)[el]; if (!finiteNonNeg(v)) return `maxResidual.${el} が無いか非有限・負`; if ((v as number) > VALID_RESIDUAL) return `maxResidual.${el} ${v} > ${VALID_RESIDUAL}（集計の有効性）`; }
  // maxResidual は毎刻みの残差の最大なので、系列の最大とビット単位で一致するはず（S12.36 項目3）
  for (const [el, k] of [['P', 'pResid'], ['Fe', 'feResid']] as const) { const m = Math.max(0, ...r.series[k]); if (m !== r.maxResidual[el]) return `maxResidual.${el} ${r.maxResidual[el]} が系列 ${k} の最大 ${m} と一致しない`; }
  return null;
}

type EP = { unit: string; absFloor: number };
const meanOf = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
export const ENDPOINT_VALUE: Record<string, (r: TraceRun, steps: number) => number> = {
  biomass: r => r.series.biomass.at(-1)!,
  C_biosphere: r => r.elements?.C?.biosphere,
  Fe_biosphere: r => r.elements?.Fe?.biosphere,
  // 刻み番号で範囲を決める（fixedInitial は k* から始まるので配列の位置ではなく step で選ぶ）
  lineages_meanLast2_3: (r, steps) => meanOf(r.series.lineages.filter((_, i) => r.series.step[i] > Math.floor(steps / 3))),
  biomass_meanLast3rd: (r, steps) => meanOf(r.series.biomass.filter((_, i) => r.series.step[i] > Math.floor(steps * 2 / 3))),
};
export function orderClass(d1: number, d2: number, tol: number) {
  if (d1 <= tol && d2 <= tol) return { p: null, cls: '絶対許容値の内' };
  if (d2 === 0) return { p: null, cls: '定義できない（d(h/8,h/16) = 0）' };
  const p = Math.log2(d1 / d2);
  return { p, cls: p >= 0.7 && p <= 1.3 ? '1 次に近い' : p > 1.3 ? '高次（またはたまたま小さい）' : '漸近域でない可能性' };
}
/**
 * 生物量の時系列の相対 L1（同じ step だけを比べる。分母は細かい方 b）。S12.37（チャッピー S12.36 項目3）：
 *  - 完全性：共通の step が n（= 予定の刻みの数）で両側の長さと一致しなければ不合格（共通 0 件も不合格）
 *  - 絶対許容値の内：両側の差 max_k |a_k − b_k| ≤ absFloor（細かい側だけ小さいときは合格にしない）
 *  - そうでなければ L1 = Σ|a − b| / Σ|b|（Σ|b| = 0 で差があれば ∞）で L1 ≤ 0.02
 */
export function seriesL1(a: TraceRun, b: TraceRun, absFloor: number, nExpected?: number) {
  const ib = new Map(b.series.step.map((s, i) => [s, i] as const));
  let num = 0, sumA = 0, sumB = 0, n = 0, maxRel = 0, at = -1, maxAbs = 0;
  a.series.step.forEach((s, i) => { const j = ib.get(s); if (j === undefined) return; const x = a.series.biomass[i], y = b.series.biomass[j]; const dd = Math.abs(x - y); num += dd; sumA += Math.abs(x); sumB += Math.abs(y); n++; if (dd > maxAbs) maxAbs = dd; const m = Math.max(Math.abs(x), Math.abs(y)); if (m > absFloor && dd / m > maxRel) { maxRel = dd / m; at = s; } });
  const nExp = nExpected ?? Math.max(a.series.step.length, b.series.step.length);
  const complete = n > 0 && n === nExp && a.series.step.length === nExp && b.series.step.length === nExp;
  const withinAbs = n > 0 && maxAbs <= absFloor;
  const L1 = sumB > 0 ? num / sumB : (num > 0 ? Infinity : 0);
  const pass = complete && (withinAbs || L1 <= 0.02);
  const state = !complete ? `共通の時刻が不完全（${n}/${nExp}）` : withinAbs ? '絶対許容値の内（両側の差）' : Number.isFinite(L1) ? 'L1' : '細かい側が 0 で差がある（L1 = ∞）';
  return { n, nExpected: nExp, complete, L1: Number.isFinite(L1) ? L1 : null, maxAbsDiff: maxAbs, sumCoarse: sumA, sumFine: sumB, withinAbs, pass, state, maxRelPerStep: maxRel, maxRelAtStep: at };
}

/** 誕生より前の絶滅の時刻の監査（記録だけ。収束の判定とは別） */
export function auditBirthOrder(r: TraceRun) {
  const bad = r.lineages.filter(x => x.extinct !== null && x.extinct < x.born).map(x => ({ id: x.id, born: x.born, extinct: x.extinct, cause: x.cause }));
  const originsAtStepEnd = r.origins.length;
  return { nExtinctBeforeBirth: bad.length, examples: bad.slice(0, 5), originsAtStepEnd };
}

export function evaluateTrace(files: Record<string, TraceFile>, prereg: { plannedManifest: { A_trace: { controls: string[]; seeds: string[]; subH: number[]; steps: number } }; A_trace: { design: string; endpoints: Record<string, EP> } }, git: GitAccess, ctx: { preregHashNow: string; rawHash?: Record<string, string> }) {
  const man = prereg.plannedManifest.A_trace, EPS = prereg.A_trace.endpoints, steps = man.steps;
  const expected = expectedFromPrereg(prereg.A_trace.design);
  const chk = checkFiles(files, man, git, { ...ctx, expected });
  const invalid: { key: string; reason: string }[] = [];
  const runs = new Map<string, TraceRun>();
  for (const [c, f] of Object.entries(files)) for (const r of f.results) { const why = validateRun(r, steps, expectedKStart(f, r.seed)); if (why) invalid.push({ key: `${c}|${r.seed}|${r.subH}`, reason: why }); else runs.set(`${c}|${r.seed}|${r.subH}`, r); }
  const H = man.subH, iA = H.length - 3, iB = H.length - 2, iC = H.length - 1; // h/4, h/8, h/16
  const results: Record<string, unknown>[] = [];
  const fails: string[] = [];
  for (const c of man.controls) for (const s of man.seeds) {
    const rs = H.map(h => runs.get(`${c}|${s}|${h}`));
    const row: Record<string, unknown> = { control: c, seed: s, endpoints: {} as Record<string, unknown> };
    if (rs.some(r => !r)) { row.state = '欠測か無効の実行がある（合格を主張しない）'; fails.push(`${c}|${s}：欠測・無効`); results.push(row); continue; }
    for (const [q, ep] of Object.entries(EPS)) {
      const v = rs.map(r => ENDPOINT_VALUE[q](r!, steps));
      if (!v.every(x => typeof x === 'number' && Number.isFinite(x))) { (row.endpoints as Record<string, unknown>)[q] = { state: '非有限か欠測' }; fails.push(`${c}|${s}|${q}：非有限`); continue; }
      const S = Math.max(...v.map(Math.abs)), tol = Math.max(ep.absFloor, 1e-9 * S);
      const d = H.slice(1).map((_, i) => Math.abs(v[i] - v[i + 1]));
      const rel = H.slice(1).map((_, i) => d[i] <= tol ? 0 : d[i] / Math.max(Math.abs(v[i]), Math.abs(v[i + 1])));
      const dLast = d[iC - 1], within = dLast <= tol, rLast = rel[iC - 1], pass = within || rLast <= 0.01;
      if (!pass) fails.push(`${c}|${s}|${q}：r(h/8,h/16) = ${rLast.toPrecision(3)}`);
      (row.endpoints as Record<string, unknown>)[q] = { unit: ep.unit, values: v, tol, absDiffs: d, relDiffs: rel, rel_h8_h16: rLast, withinAbsTol: within, pass, order: orderClass(d[iA], d[iB] ?? 0, tol) };
    }
    const nExp = steps - rs[iC]!.kStart;
    const L = seriesL1(rs[iB]!, rs[iC]!, EPS.biomass.absFloor, nExp), Lprev = seriesL1(rs[iA]!, rs[iB]!, EPS.biomass.absFloor, nExp);
    const lpass = L.pass; if (!lpass) fails.push(`${c}|${s}|biomass_series：${L.state}${L.L1 !== null ? ` L1 = ${L.L1.toPrecision(3)}` : ''}`);
    row.series = { h8_h16: L, h4_h8: Lprev, pass: lpass };
    const cons = rs.map(r => ({ subH: r!.subH, P: r!.maxResidual.P, Fe: r!.maxResidual.Fe, nFailures: r!.nFailures, pass: r!.maxResidual.P <= 1e-12 && r!.maxResidual.Fe <= 1e-12 && r!.nFailures === 0 }));
    if (cons.some(x => !x.pass)) fails.push(`${c}|${s}：保存（P/Fe ≤ 1e-12）`);
    row.conservation = cons;
    // 発生の列（時刻・セル・仮説）が h によらず同じか（S12.35 項目1：生命発生の時刻・適用の順の h 依存の照合）
    const oKey = (r: TraceRun) => JSON.stringify(r.origins.map(o => [o.t, o.cell, o.hyp, o.metabolism, o.vesicle]));
    row.originsIdenticalAcrossH = rs.every(r => oKey(r!) === oKey(rs[0]!));
    row.originCount = rs.map(r => r!.origins.length);
    if (c === 'fixedOrigin') {
      // 再生の必須判定（S12.36 項目3）：記録だけにしない
      const src = runs.get(`normal|${s}|${H[0]}`);
      const ev = (o: TraceRun['origins'][number]) => JSON.stringify([o.t, o.cell, o.hyp, o.metabolism, o.vesicle]);
      const dt = files[c].config.dtYears;
      row.originReplay = rs.map(r => {
        const errs = r!.origins.map(o => Math.abs((o.applied ?? NaN) - o.t));
        const maxTimeErr = errs.some(x => !Number.isFinite(x)) ? null : Math.max(0, ...errs);
        const sameList = !!src && r!.origins.length === src.origins.length && r!.origins.every((o, i) => ev(o) === ev(src.origins[i]));
        const b0RelDiff = src && r!.origins.length === src.origins.length ? Math.max(0, ...r!.origins.map((o, i) => { const a = o.b0 ?? NaN, b = src.origins[i].b0 ?? NaN; return a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)); })) : null;
        const failedFounds = r!.origins.filter(o => !o.id).length;
        const ok = sameList && maxTimeErr !== null && maxTimeErr <= 1e-9 * dt && failedFounds === 0 && (r!.subH !== H[0] || b0RelDiff === 0);
        if (!ok) fails.push(`${c}|${s}|${r!.subH}：再生の失敗（列の一致 ${sameList}・時刻誤差 ${maxTimeErr}・創始の失敗 ${failedFounds}・h の B0 の差 ${r!.subH === H[0] ? b0RelDiff : '対象外'}）`);
        return { subH: r!.subH, n: r!.origins.length, nScheduled: src?.origins.length ?? null, sameList, maxTimeErr, failedFounds, b0RelDiff, pass: ok };
      });
    }
    row.birthOrderAudit = rs.map(r => ({ subH: r!.subH, ...auditBirthOrder(r!) }));
    // 系統の追跡（最優先：種 b）：系統ごとの終わりの量・絶滅の時刻と原因・N < 1 の除去
    row.lineageTrace = rs.map(r => ({ subH: r!.subH, lineages: r!.lineages.map(x => ({ id: x.id, parent: x.parent, born: x.born, extinct: x.extinct, cause: x.cause, abundance: x.abundance, cells: x.cells, alive: x.alive, n1: r!.n1ById[x.id] ?? { count: 0, mol: 0 } })), n1KillsTotal: r!.series.n1Kills.reduce((a, b) => a + b, 0), n1KillMolTotal: r!.series.n1KillMol.reduce((a, b) => a + b, 0) }));
    results.push(row);
  }
  // 再生の自己照合：h の fixedOrigin（normal の h の発生列を再生）は h の normal と同じ生物量の時系列になるはず（記録だけ）
  // S12.37：必須判定（偽・判定不能なら不合格。fixedOrigin が予定にあるときだけ）
  const replaySelfCheck = man.controls.includes('fixedOrigin') ? man.seeds.map(s => { const a = runs.get(`normal|${s}|${H[0]}`), b = runs.get(`fixedOrigin|${s}|${H[0]}`); return { seed: s, identical: a && b ? JSON.stringify(a.series.biomass) === JSON.stringify(b.series.biomass) : null }; }) : [];
  for (const x of replaySelfCheck) if (x.identical !== true) fails.push(`再生の自己照合 ${x.seed}：${x.identical === null ? '判定不能' : '不一致'}`);
  for (const m of chk.missing) fails.push(`欠測 ${m}`);
  const nBirth = results.reduce((a, r) => a + ((r.birthOrderAudit as { nExtinctBeforeBirth: number }[] | undefined) ?? []).reduce((x, y) => x + y.nExtinctBeforeBirth, 0), 0);
  const decision = { converged: fails.length === 0 && invalid.length === 0, nFail: fails.length + invalid.length, fails, invalid, missing: chk.missing, compat: chk.compat };
  const audit = { extinctBeforeBirth: nBirth, note: '発生は刻みの終わりの時刻 t で記録され、同じ刻みの生物圏の積分 [t − dt, t] の前に創始される（engine.ts replicators → bio.step）。創始された系統はその刻みの全体を生きるので、誕生の時刻の記録と積分の区間が合わない。h に依らない順序で、収束の判定とは別（式の変更はチャッピーに相談）' };
  return { note: 'S12.37 版の A_trace の判定（事前登録 docs/data/subh-prereg-S12.36.json の基準に、チャッピー S12.36 項目3・4 の判定漏れの修正を加えた別版。S12.36 の判定 subh-trace-S12.36-summary.json は上書きしない）。合格は 3 対照 × 3 種 × 5 主要評価量・時系列 L1・保存・再生の必須判定の全部。次数 p は診断だけ。C/H/N/O/S の保存は未判定（独立台帳の前）', prereg: PREREG_FILE, provenance: chk.provenance, decision, audit, replaySelfCheck, results };
}
