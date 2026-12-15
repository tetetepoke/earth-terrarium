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
 *   npx vite-node scripts/indep-ledger.mts -- [seed=subh-b] [steps=120] [preset=prebiotic]
 *     → docs/data/indep-ledger-C-S12.38-<seed>-<steps>.json
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { LongRun } from '../src/runner/long-run';
import { SCIENCE_VERSION } from '../src/sim/version';
import { sample, type ElRow } from './lib/global-budget';
import { carbonResidual, M_CO2, type CStocks, type CFlows } from './lib/indep-ledger';

const YEAR = 365.25 * 86400;
const [seed = 'subh-b', stepsS = '120', preset = 'prebiotic'] = process.argv.slice(2).filter(a => a !== '--');
const steps = Number(stepsS), N = 8, dtYears = 250000, lambda = 1e-14;
if (!Number.isInteger(steps) || steps < 1) throw new Error(`steps が正の整数でない（${stepsS}）`);
const git = (...a: string[]) => execFileSync('git', a).toString().trim();
const okSha = (h: string) => /^[0-9a-f]{40}$/.test(h);
function dirty() { try { return !!git('status', '--porcelain', '--', 'src', 'scripts', 'package-lock.json', 'package.json'); } catch { return true; } }
if (dirty()) throw new Error('作業ツリーに変更があります（src・scripts・package-lock.json・package.json）。コミットしてから実行してください');
const gitSha = git('rev-parse', 'HEAD');
if (!okSha(gitSha)) throw new Error(`HEAD が 40 桁の SHA でない（${gitSha}）`);
const OUT = `docs/data/indep-ledger-C-S12.38-${seed}-${steps}.json`;
if (fs.existsSync(OUT)) throw new Error(`${OUT} がすでにあります（上書きしない）`);
const config = { preset, seed, N, dtYears, lambda, steps };
const lockHash = createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex');
const srcTree = `src:${git('rev-parse', 'HEAD:src')} scripts:${git('rev-parse', 'HEAD:scripts')}`;
const inputHash = createHash('sha256').update(JSON.stringify({ config, srcTree, lockHash })).digest('hex');

const run = LongRun.create({ preset: preset as 'prebiotic', seed, dtYears, N, lambda }, 'indep-ledger');
const w = run.world, chem = run.sim.chemistry, bio = run.life.bio;

// Chemistry.step の実際の各呼出しを包んで、その呼出しの years と積分量を記録する（sim/ は変えない：計測の側だけ）
type Call = { years: number; weathering: number; abioticCH4: number; photoActive: boolean };
let calls: Call[] = [];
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
const s0 = stocks(0), v0 = w.carbon[2];
const sid = () => (bio.summary(false) as unknown as { totals: { siderite: number } }).totals.siderite;
const sid0 = sid();
const flows: CFlows = { volcanic: 0, weathering: 0, abioticCH4: 0, siderite: 0 };
const rows: Record<string, unknown>[] = [];
const t0 = performance.now();
let prev = s0, prevRes = 0, status = 'complete', stopReason: string | null = null, totalCalls = 0;
for (let k = 1; k <= steps; k++) {
  calls = [];
  run.step();
  totalCalls += calls.length;
  for (const c of calls) { noteNeg('weathering', c.weathering, k); noteNeg('abioticCH4', c.abioticCH4, k); flows.weathering += c.weathering / M_CO2; flows.abioticCH4 += c.abioticCH4; }
  const dVol = (w.carbon[2] - v0) / M_CO2 - flows.volcanic; noteNeg('volcanic', dVol, k);
  flows.volcanic += dVol;
  const dSid = sid() - sid0 - flows.siderite; noteNeg('siderite', dSid, k);
  flows.siderite += dSid;
  const s = stocks(k);
  let r: ReturnType<typeof carbonResidual>;
  try { r = carbonResidual(s0, s, flows); } catch (e) {
    status = 'stopped'; stopReason = `刻み ${k}：${(e as Error).message}`;
    rows.push({ step: k, stocks: s, flows: { ...flows }, calls, error: stopReason });
    break;
  }
  const dStock = Object.fromEntries(Object.keys(s).map(q => [q, (s as unknown as Record<string, number>)[q] - (prev as unknown as Record<string, number>)[q]]));
  rows.push({ step: k, stocks: s, flows: { ...flows }, calls, residual: r, dResidual: r.abs - prevRes, dStock, share: chem.atmosphereShare(), bioCH4Source: chem.bioCH4Source });
  prev = s; prevRes = r.abs;
}
const ok = rows.filter(r => r.residual) as { residual: ReturnType<typeof carbonResidual> }[];
const maxAbsRel = ok.every(r => r.residual.relDefined) ? Math.max(0, ...ok.map(r => Math.abs(r.residual.rel!))) : null;
const maxAbs = Math.max(0, ...ok.map(r => Math.abs(r.residual.abs)));
const out = { note: 'S12.38 独立台帳の第 1 段（炭素の試作）の測定。合否は判定しない（閉じていない経路を探す）。流れは Chemistry.step の実際の呼出しごとの積分量（負も切らない）',
  gitSha, scienceVersion: SCIENCE_VERSION, config, srcTree, lockHash, inputHash, status, stopReason, chemistryCalls: totalCalls,
  ms: Math.round(performance.now() - t0), initial: s0, negatives, final: { residual: ok.at(-1)?.residual ?? null, maxAbsRel, maxAbs }, rows };
fs.writeFileSync(OUT, JSON.stringify(out), { flag: 'wx' });
console.log(JSON.stringify({ status, stopReason, negatives, chemistryCalls: totalCalls, final: out.final }, (k, v) => typeof v === 'number' ? Number(v.toPrecision(5)) : v, 1));
console.log('書き出し：', OUT);
