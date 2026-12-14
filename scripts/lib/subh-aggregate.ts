/**
 * S12.34（チャッピー S12.33 項目1・3）：SUB_H の切り分けの実験（scripts/subh-isolate.mts）の結果の結合と集計。
 * 純粋な関数だけ（ファイル・git に触れない）にして、tests/subh-aggregate.test.ts で回帰テストをする。
 *
 * 結合（mergePart）：同じ部の複数のファイルを 1 つにまとめる。次のときは**例外で拒否**する（集計を書き出さない）：
 *  - 設定の不一致：preset・N・dtYears・lambda・steps・診断（mutation・drift・fixedRate）・科学計算の版・ソースの木（srcTree）・lockfile の違い
 *  - 作業ツリーに変更のある実行（gitSha が +dirty）・ソースの木が分からない実行
 *  - 同じキー（部・種・salt・SUB_H・設定）の重複（同じ実行を二重に数えない。追加計測は別の部名か、元のファイルを置き換える）
 *  - 部の設定にない SUB_H の実行
 * 実行の分類（classifyRun）：'ok' 以外は集計から除き、除外の数と理由を出す
 *  - 'stopped' 途中停止（status ≠ complete）／'short' 時系列の長さ ≠ steps／'failures' 行の検査の失敗（nFailures > 0）／
 *    'residual' P・Fe の最大途中残差 > 1e-9（記録があるとき）／'nonFinite' 時系列に非有限値
 * 量の状態（qtyState）：'value' 値／'notOccurred' 未発生（制限の始まりが起きなかった）／'missing' 欠測（古い記録に無い項目）／'nonFinite' 非有限
 *
 * 比較（S12.33 項目3）：
 *  - 決定論の部：種ごとに隣り合う SUB_H の差・相対差・比（1 次の収束なら比 ≈ 2）
 *  - 確率的な部：同じ salt は同じ乱数の流れ（BIO_DIAG.salt）なので **h の間で対応がある**。対応のある比較を主にする：
 *    連続量は対応のある差の平均・95% 信頼区間（t 分布）・符号検定（正確、両側）、二値（多様化・急な増殖）は対応表（両方 1・h だけ 1・h/4 だけ 1・両方 0）と
 *    正確 McNemar（不一致の組の二項検定、両側）。独立標本の Fisher の正確検定は参考（独立の仮定は成り立たない）。割合は Wilson の 95% 区間。
 *    多重比較：部の中の全部の検定（二値の McNemar、連続量の符号検定のそれぞれ）に Holm の補正をした p も出す。
 *  - **差が検出されないことは同等性の証明ではない**（信頼区間の幅を見る）。
 */

export const CLASS_REASON: Record<string, string> = {
  stopped: '途中停止（status ≠ complete）', short: '時系列の長さが steps と違う', failures: '行の検査の失敗（nFailures > 0）',
  residual: 'P・Fe の最大途中残差 > 1e-9', nonFinite: '時系列に非有限値',
};
export const RESIDUAL_TOL = 1e-9;

export interface RunRec {
  seed: string; subH: number; salt: string; status: string; nFailures: number;
  onset: Record<string, number | null>;
  elements: Record<string, Record<string, number>>;
  series: Record<string, number[]>;
  maxResidual?: Record<string, number>;
  [k: string]: unknown;
}
export interface PartFile {
  name: string;
  gitSha: string; scienceVersion: string; node?: string; srcTree?: string | null; lockHash?: string | null; inputHash?: string; command?: string;
  config: { preset: string; N: number; dtYears: number; lambda: number; steps: number; seeds: string[]; salts: string[]; subH: number[]; diag: { mutation: string; drift: string; fixedRate: number } };
  results: RunRec[];
}
export interface Merged {
  part: string; config: PartFile['config'] & { files: string[] };
  provenance: { gitSha: string[]; srcTree: string; lockHash: string | null; scienceVersion: string; node: string[]; commands: string[] };
  runs: RunRec[];
}

const cfgKey = (c: PartFile['config']) => JSON.stringify({ preset: c.preset, N: c.N, dtYears: c.dtYears, lambda: c.lambda, steps: c.steps, diag: { mutation: c.diag.mutation, drift: c.diag.drift, fixedRate: c.diag.fixedRate }, subH: c.subH });
export const runKey = (part: string, r: Pick<RunRec, 'seed' | 'salt' | 'subH'>) => `${part}|${r.seed}|${r.salt}|${r.subH}`;

/** 同じ部のファイルを結合する。srcTreeOf は gitSha（+dirty なし）からソースの木を返す（古い記録に srcTree が無いとき） */
export function mergePart(part: string, files: PartFile[], srcTreeOf: (sha: string) => string | null = () => null): Merged {
  if (!files.length) throw new Error(`${part}：ファイルが無い`);
  const k0 = cfgKey(files[0].config);
  const seen = new Map<string, string>();
  const tree = (f: PartFile) => {
    if (/\+dirty/.test(f.gitSha)) throw new Error(`${part}：作業ツリーに変更のある実行は使わない（${f.name}：${f.gitSha}）`);
    const t = f.srcTree ?? srcTreeOf(f.gitSha);
    if (!t) throw new Error(`${part}：ソースの木が分からない（${f.name}：${f.gitSha}）`);
    return t;
  };
  const t0 = tree(files[0]), lock0 = files[0].lockHash ?? null, sv0 = files[0].scienceVersion;
  const M: Merged = { part, config: { ...files[0].config, seeds: [], salts: [], files: [] }, provenance: { gitSha: [], srcTree: t0, lockHash: lock0, scienceVersion: sv0, node: [], commands: [] }, runs: [] };
  for (const f of files) {
    if (cfgKey(f.config) !== k0) throw new Error(`${part}：設定の不一致（${f.name}）：${cfgKey(f.config)} ≠ ${k0}`);
    if (f.scienceVersion !== sv0) throw new Error(`${part}：科学計算の版の不一致（${f.name}：${f.scienceVersion} ≠ ${sv0}）`);
    const t = tree(f); if (t !== t0) throw new Error(`${part}：ソースの木の不一致（${f.name}：${t} ≠ ${t0}）`);
    if ((f.lockHash ?? null) !== lock0) throw new Error(`${part}：lockfile の不一致（${f.name}）`);
    for (const r of f.results) {
      if (!f.config.subH.includes(r.subH)) throw new Error(`${part}：設定にない SUB_H ${r.subH}（${f.name}）`);
      const key = runKey(part, r);
      if (seen.has(key)) throw new Error(`${part}：同じキーの重複 ${key}（${seen.get(key)} と ${f.name}）`);
      seen.set(key, f.name); M.runs.push(r);
    }
    M.config.files.push(f.name);
    M.config.seeds = [...new Set([...M.config.seeds, ...f.config.seeds])];
    M.config.salts = [...new Set([...M.config.salts, ...f.config.salts])];
    M.provenance.gitSha = [...new Set([...M.provenance.gitSha, f.gitSha])];
    M.provenance.node = [...new Set([...M.provenance.node, f.node ?? '未記録'])];
    if (f.command) M.provenance.commands.push(f.command);
  }
  return M;
}

export function classifyRun(r: RunRec, steps: number): { cls: 'ok' | keyof typeof CLASS_REASON; detail?: string } {
  if (r.status !== 'complete') return { cls: 'stopped', detail: r.status };
  const len = r.series?.biomass?.length ?? 0;
  if (len !== steps) return { cls: 'short', detail: `${len}/${steps}` };
  if (r.nFailures > 0) return { cls: 'failures', detail: String(r.nFailures) };
  if (r.maxResidual) for (const [el, v] of Object.entries(r.maxResidual)) if (!(Number.isFinite(v) && v <= RESIDUAL_TOL)) return { cls: 'residual', detail: `${el} ${v}` };
  for (const [k, xs] of Object.entries(r.series)) if (xs.some(x => !Number.isFinite(x))) return { cls: 'nonFinite', detail: k };
  return { cls: 'ok' };
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const meanOf = (a: number[]) => a.length ? sum(a) / a.length : NaN;
const last3 = (a: number[]) => a.slice(Math.floor(a.length * 2 / 3));
type QState = { state: 'value' | 'notOccurred' | 'missing' | 'nonFinite'; v: number };
const val = (v: number | undefined | null, missing = false): QState => missing || v === undefined ? { state: 'missing', v: NaN } : v === null ? { state: 'notOccurred', v: NaN } : Number.isFinite(v) ? { state: 'value', v } : { state: 'nonFinite', v };
const ser = (r: RunRec, k: string) => r.series[k] as number[] | undefined;

/** 量の定義（終わりの瞬間・累計・後半 1/3 の平均・二値・制限の始まり・元素の在庫・最大途中残差） */
export const QTY: Record<string, (r: RunRec) => QState> = {
  biomass: r => val(ser(r, 'biomass')?.at(-1)), lineages: r => val(ser(r, 'lineages')?.at(-1)),
  biomass_meanLast3rd: r => { const s = ser(r, 'biomass'); return val(s ? meanOf(last3(s)) : undefined); },
  lineages_meanLast2_3: r => { const s = ser(r, 'lineages'); return val(s ? meanOf(s.slice(Math.floor(s.length / 3))) : undefined); },
  h2ConsMol_cum: r => { const s = ser(r, 'h2ConsMol'); return val(s ? sum(s) : undefined); },
  h2AllocMol_cum: r => { const s = ser(r, 'h2AllocMol'); return val(s ? sum(s) : undefined); },
  h2ConsMol_meanLast3rd: r => { const s = ser(r, 'h2ConsMol'); return val(s ? meanOf(last3(s)) : undefined); },
  mutants_cum: r => { const s = ser(r, 'mutants'); return val(s ? sum(s) : undefined); },
  driftKills_cum: r => { const s = ser(r, 'driftKills'); return val(s ? sum(s) : undefined); },
  birthsMol_cum: r => { const s = ser(r, 'birthsMol'); return val(s ? sum(s) : undefined); },
  birthsMol_meanLast3rd: r => { const s = ser(r, 'birthsMol'); return val(s ? meanOf(last3(s)) : undefined); },
  diversified: r => { const s = ser(r, 'lineages'); return val(s ? (s.some(x => x >= 16) ? 1 : 0) : undefined); },
  boomEnd: r => { const s = ser(r, 'biomass'); return val(s ? (s.at(-1)! > 1e12 ? 1 : 0) : undefined); },
  C_biosphere: r => val(r.elements?.C?.biosphere), H_envTotal: r => val(r.elements?.H?.envTotal), C_envTotal: r => val(r.elements?.C?.envTotal),
  P_biosphere: r => val(r.elements?.P?.biosphere), Fe_biosphere: r => val(r.elements?.Fe?.biosphere), N_biosphere: r => val(r.elements?.N?.biosphere), S_biosphere: r => val(r.elements?.S?.biosphere),
  onset_life: r => val(r.onset?.life, !r.onset || !('life' in r.onset)), onset_co2Starved: r => val(r.onset?.co2Starved, !r.onset || !('co2Starved' in r.onset)),
  onset_pBelow1pct: r => val(r.onset?.pBelow1pct, !r.onset || !('pBelow1pct' in r.onset)), onset_h2Limited95: r => val(r.onset?.h2Limited95, !r.onset || !('h2Limited95' in r.onset)),
  maxResidual_P: r => val(r.maxResidual?.P), maxResidual_Fe: r => val(r.maxResidual?.Fe),
};
export const BINARY = new Set(['diversified', 'boomEnd']);

// ───────── 統計の部品 ─────────
function lnGamma(x: number): number { const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5]; let y = x; const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5); let s = 1.000000000190015; for (const ci of c) s += ci / ++y; return -t + Math.log(2.5066282746310005 * s / x); }
const lnC = (n: number, k: number) => lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1);
/** 二項 B(n, 1/2) の両側の正確な p（小さい側の確率の 2 倍、1 で打ち切り） */
export function binomTwoSided(k: number, n: number): number {
  if (n === 0) return 1;
  const m = Math.min(k, n - k); let p = 0;
  for (let i = 0; i <= m; i++) p += Math.exp(lnC(n, i) - n * Math.LN2);
  return Math.min(1, 2 * p);
}
/** 正確 McNemar：不一致の組 b（前だけ 1）・c（後だけ 1）の二項検定 */
export const mcnemarExact = (b: number, c: number) => binomTwoSided(Math.min(b, c), b + c);
/** Fisher の正確検定（両側、2×2：a b / c d）。独立標本の仮定（参考） */
export function fisherExact(a: number, b: number, c: number, d: number): number {
  const r1 = a + b, r2 = c + d, c1 = a + c, n = r1 + r2;
  const pOf = (x: number) => Math.exp(lnC(r1, x) + lnC(r2, c1 - x) - lnC(n, c1));
  const p0 = pOf(a); let p = 0;
  for (let x = Math.max(0, c1 - r2); x <= Math.min(r1, c1); x++) { const px = pOf(x); if (px <= p0 * (1 + 1e-9)) p += px; }
  return Math.min(1, p);
}
/** Wilson の 95% 区間 */
export function wilson(k: number, n: number): [number, number] | null {
  if (n === 0) return null; const z = 1.959963984540054, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
/** t 分布の 97.5% 点（両側 95%）。df ≤ 30 は表、それより大きいと正規 */
const T975 = [NaN, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];
export const t975 = (df: number) => df < 1 ? NaN : df <= 30 ? T975[df] : 1.959963984540054;
/** Holm の補正（入力の順の補正後の p） */
export function holm(ps: number[]): number[] {
  const idx = ps.map((p, i) => [p, i] as const).filter(([p]) => Number.isFinite(p)).sort((a, b) => a[0] - b[0]);
  const out = ps.map(() => NaN), m = idx.length; let run = 0;
  idx.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (m - r) * p)); out[i] = run; });
  return out;
}

// ───────── 集計 ─────────
export function summarize(M: Merged, stochastic: boolean) {
  const steps = M.config.steps, SUBS = M.config.subH;
  const excluded: { key: string; cls: string; reason: string; detail?: string }[] = [];
  const ok = M.runs.filter(r => { const c = classifyRun(r, steps); if (c.cls !== 'ok') excluded.push({ key: runKey(M.part, r), cls: c.cls, reason: CLASS_REASON[c.cls], detail: c.detail }); return c.cls === 'ok'; });
  const exclusion = { total: M.runs.length, used: ok.length, excluded: excluded.length, byClass: Object.fromEntries(Object.keys(CLASS_REASON).map(k => [k, excluded.filter(e => e.cls === k).length])), list: excluded };
  const find = (seed: string, salt: string, h: number) => ok.find(r => r.seed === seed && r.salt === salt && r.subH === h);
  const rows: Record<string, unknown>[] = [];
  if (!stochastic) {
    for (const seed of M.config.seeds) {
      const rs = SUBS.map(h => find(seed, '', h));
      for (const [k, f] of Object.entries(QTY)) {
        const q = rs.map(r => r ? f(r) : { state: 'missing' as const, v: NaN });
        const scale = Math.max(0, ...q.filter(x => x.state === 'value').map(x => Math.abs(x.v)));
        const pairs = SUBS.slice(1).map((h, i) => {
          const a = q[i], b = q[i + 1];
          if (a.state === 'notOccurred' && b.state === 'notOccurred') return { from: SUBS[i], to: h, state: 'bothNotOccurred', absD: 0, relD: 0 };
          if (a.state !== 'value' || b.state !== 'value') return { from: SUBS[i], to: h, state: `${a.state}/${b.state}`, absD: null, relD: null };
          const d = Math.abs(a.v - b.v), fl = scale * 1e-9;
          return { from: SUBS[i], to: h, state: 'value', absD: d, relD: Math.abs(a.v) <= fl && Math.abs(b.v) <= fl ? null : d / Math.max(Math.abs(a.v), Math.abs(b.v)) };
        });
        const ratios = pairs.slice(1).map((p, i) => (typeof pairs[i].absD === 'number' && typeof p.absD === 'number') ? (p.absD! > 0 ? pairs[i].absD! / p.absD! : (pairs[i].absD === 0 ? null : 'inf')) : null);
        rows.push({ seed, qty: k, values: q.map((x, i) => ({ subH: SUBS[i], state: x.state, v: x.state === 'value' ? x.v : null })), pairs, ratios });
      }
      // 時系列の生物量の刻みごとの最大の相対差（隣り合う SUB_H）
      const maxRel = (a: number[], b: number[]) => { let m = 0, at = -1; const fl = Math.max(...a, ...b) * 1e-9; for (let i = 0; i < Math.min(a.length, b.length); i++) { if (a[i] <= fl && b[i] <= fl) continue; const x = Math.abs(a[i] - b[i]) / Math.max(a[i], b[i]); if (x > m) { m = x; at = i + 1; } } return { max: m, atStep: at }; };
      rows.push({ seed, qty: 'biomass_series_maxRel', pairs: SUBS.slice(1).map((h, i) => rs[i] && rs[i + 1] ? { from: SUBS[i], to: h, ...maxRel(rs[i]!.series.biomass, rs[i + 1]!.series.biomass) } : { from: SUBS[i], to: h, state: 'missing' }) });
    }
    return { kind: 'deterministic', exclusion, rows };
  }
  // 確率的：基準は最も短い SUB_H（最後）。h_i と基準の対応のある比較
  const ref = SUBS.length - 1;
  const mcP: number[] = [], signP: number[] = [], mcAt: Record<string, unknown>[] = [], signAt: Record<string, unknown>[] = [];
  for (const seed of M.config.seeds) for (const [k, f] of Object.entries(QTY)) {
    const perH = SUBS.map(h => {
      const qs = M.config.salts.map(s => { const r = find(seed, s, h); return r ? f(r) : null; }).filter((x): x is QState => x !== null);
      const xs = qs.filter(x => x.state === 'value').map(x => x.v), n = xs.length, m = meanOf(xs);
      const sd = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : NaN;
      const so = [...xs].sort((a, b) => a - b), med = n ? (n % 2 ? so[(n - 1) / 2] : (so[n / 2 - 1] + so[n / 2]) / 2) : NaN;
      const counts = { value: n, notOccurred: qs.filter(x => x.state === 'notOccurred').length, missing: qs.filter(x => x.state === 'missing').length, nonFinite: qs.filter(x => x.state === 'nonFinite').length };
      const base: Record<string, unknown> = { subH: h, counts, mean: n ? m : null, sd: Number.isFinite(sd) ? sd : null, median: n ? med : null, min: n ? so[0] : null, max: n ? so[n - 1] : null };
      if (BINARY.has(k)) { const kk = xs.filter(x => x === 1).length; base.k = kk; base.wilson95 = wilson(kk, n); }
      return base;
    });
    const comps = SUBS.slice(0, ref).map((h, i) => {
      // 同じ salt の組（両方に値があるもの）
      const pr: [number, number][] = [];
      for (const s of M.config.salts) { const a = find(seed, s, h), b = find(seed, s, SUBS[ref]); if (!a || !b) continue; const qa = f(a), qb = f(b); if (qa.state === 'value' && qb.state === 'value') pr.push([qa.v, qb.v]); }
      const c: Record<string, unknown> = { from: h, to: SUBS[ref], nPairs: pr.length };
      if (BINARY.has(k)) {
        const t = { both1: 0, fromOnly: 0, toOnly: 0, both0: 0 };
        for (const [a, b] of pr) { if (a && b) t.both1++; else if (a) t.fromOnly++; else if (b) t.toOnly++; else t.both0++; }
        c.table = t; c.mcnemarExactP = mcnemarExact(t.fromOnly, t.toOnly);
        const k1 = t.both1 + t.fromOnly, k2 = t.both1 + t.toOnly, n = pr.length;
        c.fisherIndepP_reference = fisherExact(k1, n - k1, k2, n - k2);
        mcP.push(c.mcnemarExactP as number); mcAt.push(c);
      } else {
        const d = pr.map(([a, b]) => a - b), n = d.length, m = meanOf(d);
        const sd = n > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : NaN, half = t975(n - 1) * sd / Math.sqrt(n);
        const pos = d.filter(x => x > 0).length, neg = d.filter(x => x < 0).length;
        c.meanDiff = n ? m : null; c.ci95 = Number.isFinite(half) ? [m - half, m + half] : null;
        c.relMeanDiff = n && Math.abs(meanOf(pr.map(p => p[1]))) > 0 ? m / Math.abs(meanOf(pr.map(p => p[1]))) : null;
        c.signTest = { pos, neg, ties: n - pos - neg, p: binomTwoSided(Math.min(pos, neg), pos + neg) };
        signP.push((c.signTest as { p: number }).p); signAt.push(c);
      }
      return c;
    });
    rows.push({ seed, qty: k, perH, paired: comps });
  }
  holm(mcP).forEach((p, i) => { mcAt[i].mcnemarHolmP = p; });
  holm(signP).forEach((p, i) => { (signAt[i].signTest as Record<string, unknown>).holmP = p; });
  return { kind: 'stochastic', reps: M.config.salts.length, nTests: { mcnemar: mcP.length, sign: signP.length }, exclusion, rows };
}
