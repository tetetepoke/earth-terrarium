/**
 * 短期間の詳細計算と長期間の近似計算の比べ（Node.js）。npx vite-node scripts/compare-timescales.mts
 * 同じ地球を、1万年/秒の刻み（2000年）と100万年/秒の刻み（25万年）でそれぞれ100万年進め、主な量の差を出す。
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { DAY } from '../src/sim/constants';

const target = 1e6;
const run = (tier: string) => {
  const w = generateWorld('cmp', { ...presetById('modern')!.params, gridResolution: 32 });
  const sim = new Simulation(w);
  while (w.simTime < 2) sim.step(10 * DAY);
  const t = SPEEDS.find(s => s.id === tier)!;
  const t0 = performance.now();
  let steps = 0;
  while (w.simTime < target) { sim.stepGeo(t.dt); steps++; }
  let T = 0, A = 0, ice = 0;
  for (let c = 0; c < w.grid.cellCount; c++) { T += w.surfaceTemperature[c] * w.area[c]; A += w.area[c]; ice += w.glacier[c] * w.area[c]; }
  return { tier, steps, sec: (performance.now() - t0) / 1000, meanC: T / A - 273.15, co2: sim.chemistry.stats().co2Ppm, ocean: w.stats.oceanFraction, ice1e18: ice / 1e18,
    crust: w.plates!.totalVolume(), sea: w.waterOffset[0] / 1025 / w.stats.oceanArea, precip: sim.atmosphere.stats().precipitation, deposits: sim.minerals.stats().deposits };
};
const a = run('kyr'), b = run('myr');
console.log(JSON.stringify({ detailed: a, approximate: b, diff: { meanC: b.meanC - a.meanC, co2: b.co2 - a.co2, ocean: b.ocean - a.ocean, ice1e18: b.ice1e18 - a.ice1e18, crustRel: (b.crust - a.crust) / a.crust, sea: b.sea - a.sea, precip: b.precip - a.precip } }, null, 1));
