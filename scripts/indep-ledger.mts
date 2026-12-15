/**
 * S12.37（チャッピー S12.36 項目2）：独立 C/H/N/O/S 台帳の第 1 段（炭素の試作）の測定。環境の元素の台帳を使わずに、
 * 在庫と境界の流れの累積から炭素の残差を刻みごとに測る（scripts/lib/indep-ledger.ts。合否は判定しない：閉じていない経路を探す道具）。
 *
 *   npx vite-node scripts/indep-ledger.mts -- [seed=subh-b] [steps=120] [preset=prebiotic]
 *     → docs/data/indep-ledger-C-S12.37-<seed>.json
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { LongRun } from '../src/runner/long-run';
import { SCIENCE_VERSION } from '../src/sim/version';
import { sample, type ElRow } from './lib/global-budget';
import { carbonResidual, M_CO2, type CStocks, type CFlows } from './lib/indep-ledger';

const [seed = 'subh-b', stepsS = '120', preset = 'prebiotic'] = process.argv.slice(2).filter(a => a !== '--');
const steps = Number(stepsS), N = 8, dtYears = 250000, lambda = 1e-14;
const git = (...a: string[]) => { try { return execFileSync('git', a).toString().trim(); } catch { return 'unknown'; } };

const run = LongRun.create({ preset: preset as 'prebiotic', seed, dtYears, N, lambda }, 'indep-ledger');
const w = run.world, chem = run.sim.chemistry, bio = run.life.bio;
function stocks(k: number): CStocks {
  const p = w.params, comp = p.atmosphereComposition as Record<string, number>;
  const nAtm = p.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass);
  const share = chem.atmosphereShare();
  const atmCO2 = w.carbon[0] / M_CO2;
  const C = sample(run, k, dtYears).C as ElRow;
  return { atmCO2, oceanC: atmCO2 / share - atmCO2, atmCH4: (comp.CH4 ?? 0) * nAtm, atmCO: (comp.CO ?? 0) * nAtm, sedOrgC: w.chemState[0], lifeEngine: C.lifeEngine, biosphere: C.biosphere, ch4InFlight: Math.max(0, chem.bioCH4Source) * dtYears };
}
const s0 = stocks(0), v0 = w.carbon[2];
const sid0 = (bio.summary(false) as unknown as { totals: { siderite: number } }).totals.siderite;
const flows: CFlows = { volcanic: 0, weathering: 0, abioticCH4: 0, siderite: 0 };
const rows: Record<string, unknown>[] = [];
const t0 = performance.now();
let prev = s0, prevRes = 0;
for (let k = 1; k <= steps; k++) {
  run.step();
  flows.volcanic = (w.carbon[2] - v0) / M_CO2;
  flows.weathering += Math.max(0, chem.weathering) * dtYears / M_CO2;
  if (chem.photo.active) flows.abioticCH4 += Math.max(0, chem.photo.ch4Source) * dtYears;
  flows.siderite = (bio.summary(false) as unknown as { totals: { siderite: number } }).totals.siderite - sid0;
  const s = stocks(k), r = carbonResidual(s0, s, flows);
  const dStock = Object.fromEntries(Object.keys(s).map(q => [q, (s as unknown as Record<string, number>)[q] - (prev as unknown as Record<string, number>)[q]]));
  rows.push({ step: k, stocks: s, flows: { ...flows }, residual: r, dResidual: r.abs - prevRes, dStock, share: chem.atmosphereShare(), photoActive: chem.photo.active, bioCH4Source: chem.bioCH4Source });
  prev = s; prevRes = r.abs;
}
const last = rows.at(-1)!.residual as ReturnType<typeof carbonResidual>;
const maxRel = Math.max(...rows.map(r => Math.abs((r.residual as { rel: number }).rel)));
const out = { note: 'S12.37 独立台帳の第 1 段（炭素の試作）の測定。合否は判定しない（閉じていない経路を探す）', gitSha: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--', 'src', 'scripts') !== '', scienceVersion: SCIENCE_VERSION,
  config: { preset, seed, N, dtYears, lambda, steps }, ms: Math.round(performance.now() - t0), initial: s0, final: { residual: last, maxAbsRel: maxRel }, rows };
const OUT = `docs/data/indep-ledger-C-S12.37-${seed}.json`;
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(JSON.stringify({ initial: s0, final: rows.at(-1), maxAbsRel: maxRel }, (k, v) => typeof v === 'number' ? Number(v.toPrecision(5)) : v, 1));
console.log('書き出し：', OUT);
