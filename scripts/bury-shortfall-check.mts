/**
 * S12.22（チャッピーの「S12.21 中間レビュー」項目3）：実際の計算で、埋没の要求・実移動・未充足を元素ごとに集計する。
 * あわせて、大気化学の「堆積物の有機炭素」（chemState[0]：酸化的風化の O₂ の消費の元）に足された量 orgC と、
 * 元素の台帳で実際に堆積物へ動いた炭素を比べる（読むだけ。計算は変えない）。
 * 使い方：npx vite-node scripts/bury-shortfall-check.mts -- [seed] [grid] [steps]
 */
import { generateWorld } from '../src/sim/world';
import { presetById, } from '../src/sim/planet';
import { SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord } from '../src/sim/history';
import { HYPOTHESES } from '../src/life/hypotheses';
import { coupledStep } from '../src/runner/coupled-step';
import { restoreWorkerWorld } from '../src/workers/world-init';

const args = process.argv.slice(2).filter(a => a !== '--');
const seed = args[0] ?? 'cap-a', grid = Number(args[1] ?? 8), steps = Number(args[2] ?? 40);
const myr = SPEEDS.find(s => s.id === 'myr')!;
const w = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: grid });
const x = restoreWorkerWorld(newRecord(w), encodeFields(w));
for (let h = 0; h < HYPOTHESES.length; h++) x.life!.setLambda(h, 1e-14);
const sim = x.sim;
const NAMES = ['C', 'H', 'N', 'O', 'P', 'S', 'Fe'];
const req = new Float64Array(7), moved = new Float64Array(7), short = new Float64Array(7), callsShort = new Int32Array(7);
let orgC = 0, calls = 0;
const orig = sim.applyLifeExchange.bind(sim);
(sim as unknown as { applyLifeExchange: typeof orig }).applyLifeExchange = (f, dt) => {
  const a = orig(f, dt); calls++;
  orgC += f.orgC && f.orgC > 0 ? f.orgC : 0;
  for (let k = 0; k < 7; k++) { req[k] += sim.lastBury.req[k]; moved[k] += sim.lastBury.moved[k]; short[k] += sim.lastBury.short[k]; if (sim.lastBury.short[k] > 0) callsShort[k]++; }
  return a;
};
for (let k = 0; k < steps; k++) coupledStep(sim, x.life, myr.dt, true);
const rows = NAMES.map((n, k) => ({ element: n, requestedMol: req[k], movedMol: moved[k], shortMol: short[k], callsWithShort: callsShort[k] }));
console.log(JSON.stringify({ seed, grid, steps, years: steps * myr.dt / 31557600, calls, rows, orgCAddedToChemistryMol: orgC, ledgerCMovedMol: moved[0] }, null, 1));
