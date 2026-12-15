/**
 * S12.37（チャッピー S12.36 項目2）：独立 C/H/N/O/S 台帳の第 1 段（炭素の試作）の測定。環境の元素の台帳を使わずに、
 * 在庫と境界の流れの累積から炭素の残差を刻みごとに測る（scripts/lib/indep-ledger.ts。合否は判定しない：閉じていない経路を探す道具）。
 *
 * S12.38（チャッピー S12.37 項目4）：
 *  - 流れは Math.max(0, …) で切らない。Chemistry.step の実際の各呼出しの前後で、その呼出しの years と風化・非生物の CH₄ の速さを
 *    記録して積分する（速さ × 定数の dtYears を在庫と仮定しない）。負の値は隠さず、件数・合計・最初の刻みを negatives に記録する。
 *    負の積分量で累積や在庫が負になったら、その刻みで測定を止めて理由を出力に残す（合否の判定はしない）。
 *  - 設定・lockfile・入力のハッシュ（srcTree・lockHash・inputHash）を記録し、作業ツリーの変更（src・scripts・package-lock.json）が
 *    あれば実行を拒否し、出力ファイルがすでにあれば上書きを拒否する。
 *
 * S12.39（チャッピー S12.38 項目3）：
 *  - 状態を分ける：complete（予定の刻みを全部・異常なし）／anomalous（全部進んだが、個別の負の流れ・刻みの長さの不一致などの異常がある。
 *    正の累積に負が隠れても complete にしない）／stopped（台帳の検査の失敗：fault = input・overflow・negative-expected・call）／
 *    error（run.step の例外。broken・stopped の印を診断に残す）／incomplete（予定の刻みに足りないまま終わった）／
 *    invalid-tree（実行の後の照合で作業ツリーか HEAD が変わっていた）。
 *  - Chemistry.step の各呼出しの years・風化・非生物の CH₄ の有限性と符号、刻みの中の years の和 = dtYears（単位：年）を検査する。
 *  - 初期の在庫の検査は最初の step の前に行う。有効な行が 0 のとき最大残差は null（0 にしない）。
 *  - 入力のハッシュに tsconfig.json・vite.config.ts・Node の版・診断の設定（BIO_DIAG）を含める。実行の後にも作業ツリーと HEAD を照合する。
 *  - JSON の非有限の数は null にせず文字列（non-finite:NaN など）で残す。
 *
 *   npx vite-node scripts/indep-ledger.mts -- [seed=subh-b] [steps=120] [preset=prebiotic]
 *     → docs/data/indep-ledger-C-S12.39-<seed>-<steps>.json
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { LongRun } from '../src/runner/long-run';
import { SCIENCE_VERSION } from '../src/sim/version';
import { BIO_DIAG } from '../src/life/biosphere';
import { sample, type ElRow } from './lib/global-budget';
import { carbonResidual, checkCalls, ledgerStatus, maxResiduals, LedgerError, finiteReplacer, M_CO2, type CStocks, type CFlows, type LedgerCall, type LedgerStatus } from './lib/indep-ledger';

const YEAR = 365.25 * 86400;
const [seed = 'subh-b', stepsS = '120', preset = 'prebiotic'] = process.argv.slice(2).filter(a => a !== '--');
const steps = Number(stepsS), N = 8, dtYears = 250000, lambda = 1e-14;
if (!Number.isInteger(steps) || steps < 1) throw new Error(`steps が正の整数でない（${stepsS}）`);
const git = (...a: string[]) => execFileSync('git', a).toString().trim();
const okSha = (h: string) => /^[0-9a-f]{40}$/.test(h);
const TRACKED = ['src', 'scripts', 'package-lock.json', 'package.json', 'tsconfig.json', 'vite.config.ts'];
function dirty() { try { return !!git('status', '--porcelain', '--', ...TRACKED); } catch { return true; } }
if (dirty()) throw new Error(`作業ツリーに変更があります（${TRACKED.join('・')}）。コミットしてから実行してください`);
const gitSha = git('rev-parse', 'HEAD');
if (!okSha(gitSha)) throw new Error(`HEAD が 40 桁の SHA でない（${gitSha}）`);
const OUT = `docs/data/indep-ledger-C-S12.39-${seed}-${steps}.json`;
if (fs.existsSync(OUT)) throw new Error(`${OUT} がすでにあります（上書きしない）`);
const config = { preset, seed, N, dtYears, lambda, steps };
const sha256 = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const lockHash = sha256('package-lock.json');
const configHash = { tsconfig: sha256('tsconfig.json'), vite: sha256('vite.config.ts') };
const srcTree = `src:${git('rev-parse', 'HEAD:src')} scripts:${git('rev-parse', 'HEAD:scripts')}`;
const diag = { ...BIO_DIAG, originLog: BIO_DIAG.originLog === null ? null : BIO_DIAG.originLog.length, originApplied: BIO_DIAG.originApplied.length };
const node = process.version;
const inputHash = createHash('sha256').update(JSON.stringify({ config, srcTree, lockHash, configHash, node, diag })).digest('hex');

const run = LongRun.create({ preset: preset as 'prebiotic', seed, dtYears, N, lambda }, 'indep-ledger');
const w = run.world, chem = run.sim.chemistry, bio = run.life.bio;

// Chemistry.step の実際の各呼出しを包んで、その呼出しの years と積分量を記録する（sim/ は変えない：計測の側だけ）
// 単位：years 年、weathering kg CO₂（Chemistry.weathering kg/年 × 年）、abioticCH4 mol（photo.ch4Source mol/年 × 年）
let calls: LedgerCall[] = [];
const origStep = chem.step.bind(chem);
chem.step = (dt: number) => {
  origStep(dt);
  const years = dt / YEAR;
  calls.push({ years, weathering: chem.weathering * years, abioticCH4: chem.photo.active ? chem.photo.ch4Source * years : 0, photoActive: chem.photo.active });
};
const negatives: Record<string, { count: number; sum: number; firstStep: number | null }> = {};
const noteNeg = (key: string, v: number, k: number) => {
  if (!(v < 0)) return;
  const n = negatives[key] ??= { count: 0, sum: 0, firstStep: null };
  n.count++; n.sum += v; n.firstStep ??= k;
};
/** 刻みの異常（全部進んでも complete にしない理由）：刻みの長さの不一致など */
const anomalies: { step: number; what: string }[] = [];

function stocks(k: number): CStocks {
  const p = w.params, comp = p.atmosphereComposition as Record<string, number>;
  const nAtm = p.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass);
  const share = chem.atmosphereShare();
  const atmCO2 = w.carbon[0] / M_CO2;
  const C = sample(run, k, dtYears).C as ElRow;
  // 生物の CH₄ の流れの途中：次の刻みの大気化学で bioCH4Source × years が足される（仮定：次の刻みも dtYears）。負は切らない
  const inFlight = chem.bioCH4Source * dtYears;
  noteNeg('ch4InFlight', inFlight, k);
  return { atmCO2, oceanC: atmCO2 / share - atmCO2, atmCH4: (comp.CH4 ?? 0) * nAtm, atmCO: (comp.CO ?? 0) * nAtm, sedOrgC: w.chemState[0], lifeEngine: C.lifeEngine, biosphere: C.biosphere, ch4InFlight: inFlight };
}
let halted: 'stopped' | 'error' | null = null, status: LedgerStatus, stopReason: string | null = null, fault: string | null = null, stepsDone = 0, totalCalls = 0;
const rows: Record<string, unknown>[] = [];
const F0: CFlows = { volcanic: 0, weathering: 0, abioticCH4: 0, siderite: 0 };
const flows: CFlows = { ...F0 };
const s0 = stocks(0), v0 = w.carbon[2];
const sid = () => (bio.summary(false) as unknown as { totals: { siderite: number } }).totals.siderite;
const sid0 = sid();
// 初期の在庫の検査（最初の step の前）
try { carbonResidual(s0, s0, F0); if (!Number.isFinite(v0) || !Number.isFinite(sid0)) throw new LedgerError('input', `初期の累計が非有限（火山 ${v0}・菱鉄鉱 ${sid0}）`); }
catch (e) { halted = 'stopped'; fault = e instanceof LedgerError ? e.fault : 'input'; stopReason = `刻み 0（step の前）：${(e as Error).message}`; }
const t0 = performance.now();
let prev = s0, prevRes = 0;
for (let k = 1; k <= steps && halted === null; k++) {
  calls = [];
  try { run.step(); }
  catch (e) {
    halted = 'error'; fault = 'step';
    stopReason = `刻み ${k}：run.step の例外：${(e as Error)?.message ?? String(e)}`;
    rows.push({ step: k, error: stopReason, broken: run.broken, stopped: run.stopped, calls });
    break;
  }
  stepsDone = k;
  totalCalls += calls.length;
  // 各呼出しの有限性・符号・単位（刻みの中の years の和 = dtYears）
  for (const c of calls) { noteNeg('weathering', c.weathering, k); noteNeg('abioticCH4', c.abioticCH4, k); }
  const cc = checkCalls(calls, dtYears);
  if (cc.error) { halted = 'stopped'; fault = 'call'; stopReason = `刻み ${k}：${cc.error}`; rows.push({ step: k, calls, error: stopReason }); break; }
  if (cc.mismatch) anomalies.push({ step: k, what: `Chemistry.step の years の和 ${cc.yearsSum} ≠ dtYears ${dtYears}（呼出し ${calls.length} 回）` });
  for (const c of calls) { flows.weathering += c.weathering / M_CO2; flows.abioticCH4 += c.abioticCH4; }
  const dVol = (w.carbon[2] - v0) / M_CO2 - flows.volcanic; noteNeg('volcanic', dVol, k);
  flows.volcanic += dVol;
  const dSid = sid() - sid0 - flows.siderite; noteNeg('siderite', dSid, k);
  flows.siderite += dSid;
  const s = stocks(k);
  let r: ReturnType<typeof carbonResidual>;
  try { r = carbonResidual(s0, s, flows); } catch (e) {
    halted = 'stopped'; fault = e instanceof LedgerError ? e.fault : 'input'; stopReason = `刻み ${k}：${(e as Error).message}`;
    rows.push({ step: k, stocks: s, flows: { ...flows }, calls, error: stopReason });
    break;
  }
  const dStock = Object.fromEntries(Object.keys(s).map(q => [q, (s as unknown as Record<string, number>)[q] - (prev as unknown as Record<string, number>)[q]]));
  rows.push({ step: k, stocks: s, flows: { ...flows }, calls, residual: r, dResidual: r.abs - prevRes, dStock, share: chem.atmosphereShare(), bioCH4Source: chem.bioCH4Source });
  prev = s; prevRes = r.abs;
}
if (halted === null && stepsDone < steps) stopReason = `予定 ${steps} 刻みのうち ${stepsDone} 刻みで終わった`;
// 実行の後の照合：作業ツリーと HEAD が実行の前と同じか
const after = { dirty: dirty(), head: git('rev-parse', 'HEAD') };
const treeOk = !after.dirty && after.head === gitSha;
const negativeCount = Object.values(negatives).reduce((a, n) => a + n.count, 0);
status = ledgerStatus({ halted, stepsDone, stepsPlanned: steps, negativeCount, anomalyCount: anomalies.length, treeOk });
if (!treeOk) stopReason = `実行の途中で作業ツリーか HEAD が変わった${stopReason ? `（${stopReason}）` : ''}`;
const ok = rows.filter(r => r.residual) as { residual: ReturnType<typeof carbonResidual> }[];
const mx = maxResiduals(ok.map(r => r.residual));
const out = { note: 'S12.39 独立台帳の第 1 段（炭素の試作）の測定。合否は判定しない（閉じていない経路を探す）。流れは Chemistry.step の実際の呼出しごとの積分量（負も切らない）',
  gitSha, scienceVersion: SCIENCE_VERSION, config, srcTree, lockHash, configHash, node, diag, inputHash, status, fault, stopReason, stepsPlanned: steps, stepsDone,
  treeAfter: { ...after, ok: treeOk }, chemistryCalls: totalCalls, units: { stocks: 'mol C', flows: 'mol C（累積、系へ入る向きを +）', callYears: '年', callWeathering: 'kg CO₂', callAbioticCH4: 'mol CH₄' },
  ms: Math.round(performance.now() - t0), initial: s0, negatives, anomalies, final: { residual: ok.at(-1)?.residual ?? null, ...mx }, rows };
fs.writeFileSync(OUT, JSON.stringify(out, finiteReplacer), { flag: 'wx' });
console.log(JSON.stringify({ status, fault, stopReason, stepsDone, treeAfter: out.treeAfter, negatives, anomalies: anomalies.length, chemistryCalls: totalCalls, final: out.final }, (k, v) => typeof v === 'number' ? Number(v.toPrecision(5)) : finiteReplacer(k, v), 1));
console.log('書き出し：', OUT);
if (!treeOk) { console.error('実行の途中で作業ツリーか HEAD が変わりました。この結果は使わないでください'); process.exitCode = 1; }
