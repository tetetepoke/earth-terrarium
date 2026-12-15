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
  format: number; gitSha: string; scienceVersion: string; srcTree: string | null; lockHash: string; inputHash: string;
  settings: Record<string, string>; env: { node: string; [k: string]: unknown };
  config: { preset: string; N: number; dtYears: number; lambda: number; steps: number; seeds: string[]; subH: number[]; control: string; [k: string]: unknown };
  results: TraceRun[];
}
const sha256 = (x: string) => createHash('sha256').update(x).digest('hex');
export const recomputeTraceInputHash = (f: TraceFile) => sha256(JSON.stringify({ config: f.config, srcTree: f.srcTree, lockHash: f.lockHash, settings: f.settings }));

export function checkFiles(files: Record<string, TraceFile>, manifest: { controls: string[]; seeds: string[]; subH: number[]; steps: number }, git: { srcTreeOf: (sha: string) => string | null; lockOf: (sha: string) => string | null }) {
  const names = Object.keys(files);
  if (!names.length) throw new Error('A_trace：ファイルが無い');
  const f0 = files[names[0]];
  const common = (f: TraceFile) => JSON.stringify({ preset: f.config.preset, N: f.config.N, dtYears: f.config.dtYears, lambda: f.config.lambda, steps: f.config.steps, subH: f.config.subH });
  const seen = new Set<string>();
  for (const [ctl, f] of Object.entries(files)) {
    if (f.format !== 3) throw new Error(`${ctl}：未知の形式 format=${String(f.format)}（A_trace は 3）`);
    if (typeof f.gitSha !== 'string' || /\+dirty/.test(f.gitSha) || f.gitSha === 'unknown') throw new Error(`${ctl}：作業ツリーに変更のある実行か SHA が不明（${f.gitSha}）`);
    for (const k of ['srcTree', 'lockHash', 'inputHash'] as const) if (typeof f[k] !== 'string' || !f[k]) throw new Error(`${ctl}：${k} が無い`);
    if (!f.settings || typeof f.settings !== 'object' || !f.env || typeof f.env.node !== 'string') throw new Error(`${ctl}：settings・env の記録が無い`);
    if (recomputeTraceInputHash(f) !== f.inputHash) throw new Error(`${ctl}：inputHash の不一致`);
    const t = git.srcTreeOf(f.gitSha); if (t !== f.srcTree) throw new Error(`${ctl}：srcTree が対象 SHA ${f.gitSha} の木と一致しない（${f.srcTree} ≠ ${t}）`);
    const l = git.lockOf(f.gitSha); if (l !== f.lockHash) throw new Error(`${ctl}：lockHash が対象 SHA の package-lock.json と一致しない`);
    if (f.config.control !== ctl) throw new Error(`${ctl}：設定の対照の不一致（${f.config.control}）`);
    if (!manifest.controls.includes(ctl)) throw new Error(`${ctl}：予定にない対照`);
    if (f.config.steps !== manifest.steps || JSON.stringify(f.config.subH) !== JSON.stringify(manifest.subH)) throw new Error(`${ctl}：steps・subH が事前登録と違う`);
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
  return { missing, provenance: { gitSha: [...new Set(Object.values(files).map(f => f.gitSha))], srcTree: f0.srcTree, lockHash: f0.lockHash, settings: f0.settings, env: f0.env, inputHashes: Object.fromEntries(Object.entries(files).map(([c, f]) => [c, f.inputHash])) } };
}

const isNonNegInt = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0;
const finiteNonNeg = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
/** 実行の有効性（無効なら理由） */
export function validateRun(r: TraceRun, steps: number): string | null {
  if (r.status !== 'complete') return `途中停止：${r.status}`;
  if (!isNonNegInt(r.nFailures)) return `nFailures が非負の整数でない：${String(r.nFailures)}`;
  if (r.nFailures > 0) return `行の検査の失敗 ${r.nFailures}`;
  const S = r.series as Record<string, unknown>, n = steps - (r.kStart ?? 0);
  for (const k of ['step', 'biomass', 'lineages', 'n1Kills', 'n1KillMol', 'pResid', 'feResid']) if (!Array.isArray(S?.[k]) || (S[k] as unknown[]).length !== n) return `系列 ${k} が無いか長さ ≠ ${n}`;
  const st = r.series.step; for (let i = 0; i < n; i++) if (st[i] !== (r.kStart ?? 0) + i + 1) return `step の順序・重複・範囲の誤り（${i}: ${st[i]}）`;
  for (const k of ['biomass', 'n1KillMol', 'pResid', 'feResid'] as const) if (!r.series[k].every(finiteNonNeg)) return `${k} に非有限か負の値`;
  for (const k of ['lineages', 'n1Kills'] as const) if (!r.series[k].every(isNonNegInt)) return `${k} に非負の整数でない値`;
  const mr = r.maxResidual as unknown;
  if (!mr || typeof mr !== 'object' || Array.isArray(mr)) return 'maxResidual がオブジェクトでない';
  for (const el of ['P', 'Fe']) { const v = (mr as Record<string, unknown>)[el]; if (!finiteNonNeg(v)) return `maxResidual.${el} が無いか非有限・負`; if ((v as number) > VALID_RESIDUAL) return `maxResidual.${el} ${v} > ${VALID_RESIDUAL}（集計の有効性）`; }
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
/** 生物量の時系列の相対 L1（同じ step だけを比べる。分母は細かい方 b） */
export function seriesL1(a: TraceRun, b: TraceRun, absFloor: number) {
  const ib = new Map(b.series.step.map((s, i) => [s, i] as const));
  let num = 0, den = 0, n = 0, maxRel = 0, at = -1;
  a.series.step.forEach((s, i) => { const j = ib.get(s); if (j === undefined) return; const x = a.series.biomass[i], y = b.series.biomass[j]; num += Math.abs(x - y); den += Math.abs(y); n++; const m = Math.max(Math.abs(x), Math.abs(y)); if (m > absFloor && Math.abs(x - y) / m > maxRel) { maxRel = Math.abs(x - y) / m; at = s; } });
  const nearZero = den <= n * absFloor;
  return { n, L1: nearZero ? 0 : num / den, nearZero, maxRelPerStep: maxRel, maxRelAtStep: at };
}

export function evaluateTrace(files: Record<string, TraceFile>, prereg: { plannedManifest: { A_trace: { controls: string[]; seeds: string[]; subH: number[]; steps: number } }; A_trace: { endpoints: Record<string, EP> } }, git: { srcTreeOf: (sha: string) => string | null; lockOf: (sha: string) => string | null }) {
  const man = prereg.plannedManifest.A_trace, EPS = prereg.A_trace.endpoints, steps = man.steps;
  const chk = checkFiles(files, man, git);
  const invalid: { key: string; reason: string }[] = [];
  const runs = new Map<string, TraceRun>();
  for (const [c, f] of Object.entries(files)) for (const r of f.results) { const why = validateRun(r, steps); if (why) invalid.push({ key: `${c}|${r.seed}|${r.subH}`, reason: why }); else runs.set(`${c}|${r.seed}|${r.subH}`, r); }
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
    const L = seriesL1(rs[iB]!, rs[iC]!, EPS.biomass.absFloor), Lprev = seriesL1(rs[iA]!, rs[iB]!, EPS.biomass.absFloor);
    const lpass = L.nearZero || L.L1 <= 0.02; if (!lpass) fails.push(`${c}|${s}|biomass_series：L1 = ${L.L1.toPrecision(3)}`);
    row.series = { h8_h16: L, h4_h8: Lprev, pass: lpass };
    const cons = rs.map(r => ({ subH: r!.subH, P: r!.maxResidual.P, Fe: r!.maxResidual.Fe, nFailures: r!.nFailures, pass: r!.maxResidual.P <= 1e-12 && r!.maxResidual.Fe <= 1e-12 && r!.nFailures === 0 }));
    if (cons.some(x => !x.pass)) fails.push(`${c}|${s}：保存（P/Fe ≤ 1e-12）`);
    row.conservation = cons;
    // 発生の列（時刻・セル・仮説）が h によらず同じか（S12.35 項目1：生命発生の時刻・適用の順の h 依存の照合）
    const oKey = (r: TraceRun) => JSON.stringify(r.origins.map(o => [o.t, o.cell, o.hyp, o.metabolism, o.vesicle]));
    row.originsIdenticalAcrossH = rs.every(r => oKey(r!) === oKey(rs[0]!));
    row.originCount = rs.map(r => r!.origins.length);
    if (c === 'fixedOrigin') {
      row.originReplay = rs.map(r => ({ subH: r!.subH, n: r!.origins.length, maxTimeErr: Math.max(0, ...r!.origins.map(o => Math.abs((o.applied ?? NaN) - o.t))), failedFounds: r!.origins.filter(o => !o.id).length }));
    }
    // 系統の追跡（最優先：種 b）：系統ごとの終わりの量・絶滅の時刻と原因・N < 1 の除去
    row.lineageTrace = rs.map(r => ({ subH: r!.subH, lineages: r!.lineages.map(x => ({ id: x.id, parent: x.parent, born: x.born, extinct: x.extinct, cause: x.cause, abundance: x.abundance, cells: x.cells, alive: x.alive, n1: r!.n1ById[x.id] ?? { count: 0, mol: 0 } })), n1KillsTotal: r!.series.n1Kills.reduce((a, b) => a + b, 0), n1KillMolTotal: r!.series.n1KillMol.reduce((a, b) => a + b, 0) }));
    results.push(row);
  }
  // 再生の自己照合：h の fixedOrigin（normal の h の発生列を再生）は h の normal と同じ生物量の時系列になるはず（記録だけ）
  const replaySelfCheck = man.seeds.map(s => { const a = runs.get(`normal|${s}|${H[0]}`), b = runs.get(`fixedOrigin|${s}|${H[0]}`); return { seed: s, identical: a && b ? JSON.stringify(a.series.biomass) === JSON.stringify(b.series.biomass) : null }; });
  for (const m of chk.missing) fails.push(`欠測 ${m}`);
  const decision = { converged: fails.length === 0 && invalid.length === 0, nFail: fails.length + invalid.length, fails, invalid, missing: chk.missing };
  return { note: 'S12.36 A_trace の判定（事前登録 docs/data/subh-prereg-S12.36.json）。合格は 3 対照 × 3 種 × 5 主要評価量・時系列 L1・保存の全部。次数 p は診断だけ。C/H/N/O/S の保存は未判定（独立台帳の前）', prereg: PREREG_FILE, provenance: chk.provenance, decision, replaySelfCheck, results };
}
