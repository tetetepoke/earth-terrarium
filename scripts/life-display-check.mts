/**
 * S12.21・S12.22：生命の分布の表示（生息域・系統の多様さ）を実際の計算の値で確かめる（表示の値の分布を出すだけ。計算は変えない）。
 * 使い方：npx vite-node scripts/life-display-check.mts -- [seed] [grid] [steps]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord } from '../src/sim/history';
import { HYPOTHESES } from '../src/life/hypotheses';
import { coupledStep } from '../src/runner/coupled-step';
import { HABITAT_CHANNEL, DIVERSITY_CHANNEL, BIOMASS_CHANNEL } from '../src/life/engine';
import { restoreWorkerWorld } from '../src/workers/world-init';

const args = process.argv.slice(2).filter(a => a !== '--');
const seed = args[0] ?? 'cap-a', grid = Number(args[1] ?? 8), steps = Number(args[2] ?? 8);
const myr = SPEEDS.find(s => s.id === 'myr')!;
const w = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: grid });
const x = restoreWorkerWorld(newRecord(w), encodeFields(w));
for (let h = 0; h < HYPOTHESES.length; h++) x.life!.setLambda(h, 1e-14);
const t0 = performance.now();
for (let k = 0; k < steps; k++) coupledStep(x.sim, x.life, myr.dt, true);
const tCalc = performance.now() - t0;
const l = x.life!, n = x.sim.world.grid.cellCount;
const t1 = performance.now();
const hab = l.displayField(HABITAT_CHANNEL), div = l.displayField(DIVERSITY_CHANNEL), bio = l.displayField(BIOMASS_CHANNEL);
const tDisp = performance.now() - t1;
let alive = 0; const dom = [0, 0, 0]; const ds: number[] = [];
for (let c = 0; c < n; c++) {
  const v = hab[c * 4 + 3]; if (!(v > 0)) continue;
  alive++; dom[Math.floor(v * 3)]++;
  if (!(bio[c * 4 + 3] >= 0)) throw new Error('biomass NaN');
}
// S12.22：N₁ は表示の値（32 で飽和）から逆算せず、生の値を集計する。非有限・負の値は生命なしと区別して数える
const diag = l.lifeDisplayDiagnostics();
for (let c = 0; c < n; c++) if (diag.n1[c] > 0) ds.push(diag.n1[c]);
ds.sort((a, b) => a - b);
const sm = l.bio.summary(false);
console.log(JSON.stringify({ seed, grid, steps, simTime: x.sim.world.simTime, cells: n, aliveCells: alive, dominant: { surface: dom[0], deep: dom[1], sediment: dom[2] }, N1: ds.length ? { min: +ds[0].toFixed(2), median: +ds[ds.length >> 1].toFixed(2), max: +ds[ds.length - 1].toFixed(2) } : null, lineagesAlive: sm.lineages, diag: { none: diag.none, alive: diag.alive, invalid: diag.invalid, nonFinite: diag.nonFinite, negative: diag.negative, overflow: diag.overflow }, N1over32: ds.filter(v => v >= 32).length, calcMs: Math.round(tCalc), displayMs3: +tDisp.toFixed(1) }));
