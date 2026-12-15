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
 *
 * S12.35（チャッピー S12.34 項目1）：検査の厳密化。
 *  - 新形式（S12.34 以降の記録：format = 2 か inputHash を持つ）と旧形式（S12.33 以前）を区別する。結合は同じ形式だけ（混在は拒否）。
 *  - 新形式の結合：node・srcTree・lockHash・inputHash が**必須**で、node・srcTree・lockHash・科学計算の版は全ファイルで一致。
 *    inputHash は記録の config・srcTree・lockHash から再計算して一致を確かめる（入力・設定の記録の改ざん・取り違えの検出）。
 *    分割実験は seed・salt だけが違ってよい：共通条件（seeds・salts を除く設定・srcTree・lockHash・node・版）を commonHash として別に計算し、全ファイルで一致を要求する。
 *    各ファイルの結果の seed・salt はそのファイルの config.seeds・config.salts に属すること。
 *  - 新形式の実行の分類：必須系列（REQUIRED_SERIES）が全部あって全長が steps、maxResidual の P・Fe が両方あって有限・非負・≤ 1e-9、
 *    nFailures が非負の整数。欠けていれば 'seriesMissing'・'residualMissing'、値が不正なら 'residualInvalid'・'failuresInvalid'。
 *    旧形式は、ある系列だけの全長・あれば残差の有限・非負・nFailures の非負整数を検査する（欠けている項目は量の状態 missing）。
 *  - 予定の実行（各ファイルの seeds × salts × subH）の完全性：無いキーは**欠測**（exclusion.missingPlanned）として、除外とは別に出す。
 *  - 対応のある比較で組が 0（nPairs = 0）は **検定不能**（testable = false、p = null）とし、Holm の族に入れない。
 *    組はあるが全部が同点（不一致 0）のときは p = 1 と allTies を出す。
 *
 * S12.36（チャッピー S12.35 項目3・4）：
 *  - 形式：format が明示されていて 2 でなければ拒否（未知の形式）。format が無く inputHash だけの記録（S12.34）は**互換経路**で、
 *    MergeOptions.allowCompat を明示したときだけ結合する（provenance.compat = true）
 *  - 予定の実行は、入力されたファイルの config の和ではなく、事前登録から作った**独立の予定 manifest**（MergeOptions.planned）と照合できる
 *    （分割ファイルが丸ごと無い欠落を検出する）。manifest にないキーの実行は拒否
 *  - 対象 SHA からの独立照合：MergeOptions.lockOf を渡すと、記録の lockHash が gitSha の package-lock.json の SHA-256 と一致するか、
 *    srcTree が gitSha の git の木と一致するか（srcTreeOf）を確かめる（記録の中の hash の再計算だけでは実際の木との一致を保証しない）
 *  - 実行の検査（新形式）：step が 1..steps の昇順で重複なし、非負の物理量（生物量・H₂・総生産・P の残りの割合 0〜1）、
 *    整数のカウント（系統数・変異・浮動の除去・CO₂ 不足の小刻み・固定イベント）、maxResidual がオブジェクトでない場合も 'residualInvalid'
 *  - Holm の族（SummarizeOptions.family）：事前登録の主要な検定（二値と連続量を合わせた 1 族）だけを族にし、族の大きさ m を固定する。
 *    検定不能（組が 0）の検定は補正の上で p = 1 として数え、表示は null。族に入れない検定は holmP を出さない（探索的）
 */
import { createHash } from 'node:crypto';

export const CLASS_REASON: Record<string, string> = {
  stopped: '途中停止（status ≠ complete）', short: '時系列の長さが steps と違う', failures: '行の検査の失敗（nFailures > 0）',
  residual: 'P・Fe の最大途中残差 > 1e-9', nonFinite: '時系列に非有限値',
  seriesMissing: '必須系列が無い（新形式）', residualMissing: 'P・Fe の最大途中残差の記録が無い（新形式）', residualInvalid: '最大途中残差が非有限か負',
  failuresInvalid: 'nFailures が非負の整数でない',
  stepInvalid: 'step が 1..steps の昇順・重複なしでない（新形式）', negative: '非負のはずの物理量が負（新形式）', notInteger: '整数のはずのカウントが非負の整数でない（新形式）',
};
/** 新形式：非負の物理量・整数のカウントの系列 */
export const NONNEG_SERIES = ['biomass', 'birthsMol', 'h2SupplyMol', 'h2AllocMol', 'h2ConsMol', 'pLeftFrac'] as const;
export const INT_SERIES = ['step', 'lineages', 'driftKills', 'co2StarvedSub', 'mutants', 'fixedEvents'] as const;
export interface MergeOptions {
  /** 事前登録から作った独立の予定のキー（runKey）。渡すと、ファイルの config の和の代わりにこれと照合する */
  planned?: string[];
  /** 対象 SHA の package-lock.json の SHA-256（独立照合） */
  lockOf?: (sha: string) => string | null;
  /** format の無い inputHash だけの記録（S12.34）を互換経路で結合する */
  allowCompat?: boolean;
}
/** 新形式で必須の時系列（scripts/subh-isolate.mts の Series の全項目） */
export const REQUIRED_SERIES = ['step', 'biomass', 'lineages', 'driftKills', 'birthsMol', 'h2SupplyMol', 'h2AllocMol', 'h2ConsMol', 'co2StarvedSub', 'pLeftFrac', 'mutants', 'fixedEvents'] as const;
export const REQUIRED_RESIDUAL = ['P', 'Fe'] as const;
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
  name: string; format?: number;
  gitSha: string; scienceVersion: string; node?: string; srcTree?: string | null; lockHash?: string | null; inputHash?: string; command?: string;
  config: { preset: string; N: number; dtYears: number; lambda: number; steps: number; seeds: string[]; salts: string[]; subH: number[]; diag: { mutation: string; drift: string; fixedRate: number } };
  results: RunRec[];
}
export interface Merged {
  part: string; config: PartFile['config'] & { files: string[] };
  provenance: { gitSha: string[]; srcTree: string; lockHash: string | null; scienceVersion: string; node: string[]; commands: string[]; commonHash?: string; inputHashes?: string[]; compat?: boolean; plannedSource?: 'manifest' | 'files'; verifiedAgainstSha?: boolean };
  /** 新形式（S12.34 以降）か */
  v2: boolean;
  /** 予定の実行のキー（各ファイルの seeds × salts × subH） */
  planned: string[];
  runs: RunRec[];
}
export const isV2 = (f: Pick<PartFile, 'format' | 'inputHash'>) => f.format === 2 || typeof f.inputHash === 'string';
const sha256 = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
/** 記録の inputHash の再計算（scripts/subh-isolate.mts の provenance と同じ：sha256(JSON{config, srcTree, lockHash})） */
export const recomputeInputHash = (f: PartFile) => sha256({ config: f.config, srcTree: f.srcTree ?? null, lockHash: f.lockHash ?? null });
/** 分割実験の共通条件の指紋（seeds・salts を除く設定・srcTree・lockHash・node・科学計算の版） */
export function commonHash(f: PartFile): string {
  const { seeds: _s, salts: _t, ...rest } = f.config as PartFile['config'] & Record<string, unknown>;
  void _s; void _t;
  const keys = Object.keys(rest).sort(), c: Record<string, unknown> = {};
  for (const k of keys) c[k] = (rest as Record<string, unknown>)[k];
  return sha256({ config: c, srcTree: f.srcTree ?? null, lockHash: f.lockHash ?? null, node: f.node ?? null, scienceVersion: f.scienceVersion });
}

const cfgKey = (c: PartFile['config']) => JSON.stringify({ preset: c.preset, N: c.N, dtYears: c.dtYears, lambda: c.lambda, steps: c.steps, diag: { mutation: c.diag.mutation, drift: c.diag.drift, fixedRate: c.diag.fixedRate }, subH: c.subH });
export const runKey = (part: string, r: Pick<RunRec, 'seed' | 'salt' | 'subH'>) => `${part}|${r.seed}|${r.salt}|${r.subH}`;

/** 同じ部のファイルを結合する。srcTreeOf は gitSha（+dirty なし）からソースの木を返す（古い記録に srcTree が無いとき） */
export function mergePart(part: string, files: PartFile[], srcTreeOf: (sha: string) => string | null = () => null, opt: MergeOptions = {}): Merged {
  if (!files.length) throw new Error(`${part}：ファイルが無い`);
  for (const f of files) {
    if (f.format !== undefined && f.format !== 2) throw new Error(`${part}：未知の形式 format=${String(f.format)}（${f.name}）`);
    if (f.format === undefined && typeof f.inputHash === 'string' && !opt.allowCompat) throw new Error(`${part}：format の無い inputHash だけの記録（S12.34）は互換経路（allowCompat）だけで結合する（${f.name}）`);
  }
  const k0 = cfgKey(files[0].config);
  const seen = new Map<string, string>();
  const tree = (f: PartFile) => {
    if (/\+dirty/.test(f.gitSha)) throw new Error(`${part}：作業ツリーに変更のある実行は使わない（${f.name}：${f.gitSha}）`);
    const t = f.srcTree ?? srcTreeOf(f.gitSha);
    if (!t) throw new Error(`${part}：ソースの木が分からない（${f.name}：${f.gitSha}）`);
    return t;
  };
  const v2 = isV2(files[0]);
  const t0 = tree(files[0]), lock0 = files[0].lockHash ?? null, sv0 = files[0].scienceVersion;
  const ch0 = v2 ? commonHash(files[0]) : undefined;
  const M: Merged = { part, v2, planned: [], config: { ...files[0].config, seeds: [], salts: [], files: [] }, provenance: { gitSha: [], srcTree: t0, lockHash: lock0, scienceVersion: sv0, node: [], commands: [], ...(v2 ? { commonHash: ch0, inputHashes: [] } : {}) }, runs: [] };
  const plannedSet = new Set<string>();
  for (const f of files) {
    if (isV2(f) !== v2) throw new Error(`${part}：新形式と旧形式の混在（${f.name}）。旧形式は別に扱う`);
    if (v2) {
      for (const k of ['node', 'srcTree', 'lockHash', 'inputHash'] as const) if (typeof f[k] !== 'string' || !f[k]) throw new Error(`${part}：新形式に必須の ${k} が無い（${f.name}）`);
      if (recomputeInputHash(f) !== f.inputHash) throw new Error(`${part}：inputHash の不一致（${f.name}）：記録の設定・ソースの木・lockfile から再計算した値と違う`);
      if (opt.lockOf) {
        const t = srcTreeOf(f.gitSha); if (t !== f.srcTree) throw new Error(`${part}：srcTree が対象 SHA ${f.gitSha} の木と一致しない（${f.name}）`);
        const l = opt.lockOf(f.gitSha); if (l !== f.lockHash) throw new Error(`${part}：lockHash が対象 SHA の package-lock.json と一致しない（${f.name}）`);
      }
      if (f.node !== files[0].node) throw new Error(`${part}：実行環境（node）の不一致（${f.name}：${f.node} ≠ ${files[0].node}）`);
      if (commonHash(f) !== ch0) throw new Error(`${part}：共通条件の指紋（commonHash）の不一致（${f.name}）`);
      M.provenance.inputHashes!.push(f.inputHash!);
    }
    if (cfgKey(f.config) !== k0) throw new Error(`${part}：設定の不一致（${f.name}）：${cfgKey(f.config)} ≠ ${k0}`);
    if (f.scienceVersion !== sv0) throw new Error(`${part}：科学計算の版の不一致（${f.name}：${f.scienceVersion} ≠ ${sv0}）`);
    const t = tree(f); if (t !== t0) throw new Error(`${part}：ソースの木の不一致（${f.name}：${t} ≠ ${t0}）`);
    if ((f.lockHash ?? null) !== lock0) throw new Error(`${part}：lockfile の不一致（${f.name}）`);
    for (const seed of f.config.seeds) for (const salt of f.config.salts) for (const h of f.config.subH) {
      const k = runKey(part, { seed, salt, subH: h });
      if (plannedSet.has(k)) throw new Error(`${part}：予定のキーの重複 ${k}（${f.name}）`);
      plannedSet.add(k);
    }
    for (const r of f.results) {
      if (!f.config.subH.includes(r.subH)) throw new Error(`${part}：設定にない SUB_H ${r.subH}（${f.name}）`);
      if (v2 && !f.config.seeds.includes(r.seed)) throw new Error(`${part}：設定にない種 ${r.seed}（${f.name}）`);
      if (v2 && !f.config.salts.includes(r.salt)) throw new Error(`${part}：設定にない salt ${JSON.stringify(r.salt)}（${f.name}）`);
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
  if (opt.planned) {
    const P = new Set(opt.planned);
    for (const k of seen.keys()) if (!P.has(k)) throw new Error(`${part}：予定 manifest にない実行 ${k}`);
    M.planned = [...P]; M.provenance.plannedSource = 'manifest';
  } else { M.planned = [...plannedSet]; M.provenance.plannedSource = 'files'; }
  if (v2 && files.some(f => f.format === undefined)) M.provenance.compat = true;
  if (v2 && opt.lockOf) M.provenance.verifiedAgainstSha = true;
  return M;
}

export function classifyRun(r: RunRec, steps: number, v2 = false): { cls: 'ok' | keyof typeof CLASS_REASON; detail?: string } {
  if (r.status !== 'complete') return { cls: 'stopped', detail: r.status };
  const series = (r.series ?? {}) as Record<string, unknown>;
  if (v2) for (const k of REQUIRED_SERIES) if (!Array.isArray(series[k])) return { cls: 'seriesMissing', detail: k };
  for (const [k, xs] of Object.entries(series)) if (!Array.isArray(xs) || xs.length !== steps) return { cls: 'short', detail: `${k} ${Array.isArray(xs) ? xs.length : '配列でない'}/${steps}` };
  if (!Array.isArray(series.biomass)) return { cls: v2 ? 'seriesMissing' : 'short', detail: 'biomass' };
  if (typeof r.nFailures !== 'number' || !Number.isInteger(r.nFailures) || r.nFailures < 0) return { cls: 'failuresInvalid', detail: String(r.nFailures) };
  if (r.nFailures > 0) return { cls: 'failures', detail: String(r.nFailures) };
  if (v2) {
    const st = series.step as unknown[];
    for (let i = 0; i < steps; i++) if (st[i] !== i + 1) return { cls: 'stepInvalid', detail: `${i}: ${String(st[i])}` };
    for (const k of NONNEG_SERIES) if ((series[k] as unknown[]).some(x => typeof x === 'number' && Number.isFinite(x) && (x < 0 || (k === 'pLeftFrac' && x > 1)))) return { cls: 'negative', detail: k };
    for (const k of INT_SERIES) if ((series[k] as unknown[]).some(x => typeof x === 'number' && Number.isFinite(x) && !(Number.isInteger(x) && x >= 0))) return { cls: 'notInteger', detail: k };
  }
  const res0 = r.maxResidual as unknown;
  if (res0 !== undefined && (res0 === null || typeof res0 !== 'object' || Array.isArray(res0))) return { cls: 'residualInvalid', detail: `maxResidual がオブジェクトでない（${typeof res0}）` };
  const res = res0 as Record<string, unknown> | undefined;
  if (v2) { if (!res) return { cls: 'residualMissing', detail: 'maxResidual' }; for (const el of REQUIRED_RESIDUAL) if (!(el in res)) return { cls: 'residualMissing', detail: el }; }
  if (res) for (const [el, v] of Object.entries(res)) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return { cls: 'residualInvalid', detail: `${el} ${v}` };
    if (v > RESIDUAL_TOL) return { cls: 'residual', detail: `${el} ${v}` };
  }
  for (const [k, xs] of Object.entries(series)) if ((xs as unknown[]).some(x => typeof x !== 'number' || !Number.isFinite(x))) return { cls: 'nonFinite', detail: k };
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
/** Holm（族の大きさを固定）：ps の null（検定不能）は補正の上で p = 1 として数え、結果は null。m は事前に固定した族の大きさ（ps.length 以上） */
export function holmFixed(ps: (number | null)[], m: number): (number | null)[] {
  if (m < ps.length) throw new Error(`族の大きさ m=${m} が検定の数 ${ps.length} より小さい`);
  const full = [...ps.map(p => p ?? 1), ...Array(m - ps.length).fill(1)];
  const adj = holm(full);
  return ps.map((p, i) => p === null ? null : adj[i]);
}
export interface SummarizeOptions {
  /** 事前登録の Holm の族：含める検定（種・量・比較の元の SUB_H）と固定の族の大きさ */
  family?: { size: number; include: (seed: string, qty: string, from: number) => boolean };
}
export function summarize(M: Merged, stochastic: boolean, opt: SummarizeOptions = {}) {
  const steps = M.config.steps, SUBS = M.config.subH;
  const excluded: { key: string; cls: string; reason: string; detail?: string }[] = [];
  const ok = M.runs.filter(r => { const c = classifyRun(r, steps, M.v2); if (c.cls !== 'ok') excluded.push({ key: runKey(M.part, r), cls: c.cls, reason: CLASS_REASON[c.cls], detail: c.detail }); return c.cls === 'ok'; });
  const have = new Set(M.runs.map(r => runKey(M.part, r)));
  const missingPlanned = M.planned.filter(k => !have.has(k));
  const exclusion = { planned: M.planned.length, missing: missingPlanned.length, missingPlanned, total: M.runs.length, used: ok.length, excluded: excluded.length, byClass: Object.fromEntries(Object.keys(CLASS_REASON).map(k => [k, excluded.filter(e => e.cls === k).length])), list: excluded };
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
      const c: Record<string, unknown> = { from: h, to: SUBS[ref], nPairs: pr.length, testable: pr.length > 0 };
      if (!pr.length) { c.untestableReason = '対応のある組が無い（検定不能）'; if (BINARY.has(k)) { c.table = null; c.mcnemarExactP = null; } else { c.meanDiff = null; c.ci95 = null; c.signTest = null; } return c; }
      if (BINARY.has(k)) {
        const t = { both1: 0, fromOnly: 0, toOnly: 0, both0: 0 };
        for (const [a, b] of pr) { if (a && b) t.both1++; else if (a) t.fromOnly++; else if (b) t.toOnly++; else t.both0++; }
        c.table = t; c.mcnemarExactP = mcnemarExact(t.fromOnly, t.toOnly); if (t.fromOnly + t.toOnly === 0) c.allTies = true;
        const k1 = t.both1 + t.fromOnly, k2 = t.both1 + t.toOnly, n = pr.length;
        c.fisherIndepP_reference = fisherExact(k1, n - k1, k2, n - k2);
        mcP.push(c.mcnemarExactP as number); mcAt.push(c);
      } else {
        const d = pr.map(([a, b]) => a - b), n = d.length, m = meanOf(d);
        const sd = n > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : NaN, half = t975(n - 1) * sd / Math.sqrt(n);
        const pos = d.filter(x => x > 0).length, neg = d.filter(x => x < 0).length;
        c.meanDiff = n ? m : null; c.ci95 = Number.isFinite(half) ? [m - half, m + half] : null;
        c.relMeanDiff = n && Math.abs(meanOf(pr.map(p => p[1]))) > 0 ? m / Math.abs(meanOf(pr.map(p => p[1]))) : null;
        c.signTest = { pos, neg, ties: n - pos - neg, p: binomTwoSided(Math.min(pos, neg), pos + neg), ...(pos + neg === 0 ? { allTies: true } : {}) };
        signP.push((c.signTest as { p: number }).p); signAt.push(c);
      }
      return c;
    });
    rows.push({ seed, qty: k, perH, paired: comps });
  }
  let family: Record<string, unknown> | null = null;
  if (opt.family) {
    // 事前登録の 1 族（二値と連続量を合わせる）。検定不能は p = 1 として数え、表示は null
    const fam: { c: Record<string, unknown>; p: number | null; binary: boolean }[] = [];
    for (const row of rows) for (const c of (row.paired as Record<string, unknown>[])) {
      if (!opt.family.include(row.seed as string, row.qty as string, c.from as number)) continue;
      const bin = BINARY.has(row.qty as string);
      const p = !c.testable ? null : bin ? c.mcnemarExactP as number : (c.signTest as { p: number }).p;
      fam.push({ c, p, binary: bin });
    }
    if (fam.length > opt.family.size) throw new Error(`族の検定の数 ${fam.length} が事前登録の大きさ ${opt.family.size} を超える`);
    const adj = holmFixed(fam.map(x => x.p), opt.family.size);
    fam.forEach((x, i) => { x.c.familyHolmP = adj[i]; });
    family = { size: opt.family.size, present: fam.length, untestable: fam.filter(x => x.p === null).length, absent: opt.family.size - fam.length, note: '検定不能・欠けた検定は補正の上で p = 1。欠測のある比較は合格（差なし・差あり）を主張しない' };
  } else {
    holm(mcP).forEach((p, i) => { mcAt[i].mcnemarHolmP = p; });
    holm(signP).forEach((p, i) => { (signAt[i].signTest as Record<string, unknown>).holmP = p; });
  }
  return { kind: 'stochastic', reps: M.config.salts.length, nTests: { mcnemar: mcP.length, sign: signP.length }, family, exclusion, rows };
}
