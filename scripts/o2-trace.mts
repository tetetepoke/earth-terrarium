// 検証用：途中保存から1刻みずつ、O₂ と CH₄ の出入り（生物の O₂・CH₄ の放出、光化学の分解、酸化的風化）を出す
// npx vite-node scripts/o2-trace.mts -- <途中保存> <刻みの数>
import fs from 'node:fs';
import { LongRun } from '../src/runner/long-run';
import { checkpointFromJSON } from '../pc/earth-pc';
const [file, nsteps] = process.argv.slice(2).filter(a => a !== '--');
const run = LongRun.restore(checkpointFromJSON(fs.readFileSync(file, 'utf8')), 'trace');
const sim = run.sim as any, w = run.world;
for (let k = 0; k < Number(nsteps); k++) {
  run.step();
  const m = run.metrics(), ch = sim.chemistry, ph = ch.photo, b = (run.life as any).bio.summary();
  console.log(`${(w.simTime / 1e9).toFixed(3)} O2 ${m.o2.toExponential(2)} CH4 ${(m.ch4 * 1e6).toFixed(1)}ppm T ${m.T.toFixed(1)} | bioO2 ${ch.bioO2Source.toExponential(2)} bioCH4 ${ch.bioCH4Source.toExponential(2)} mol/yr | o2Sink ${ph.o2Sink.toExponential(2)} (ch4Ox ${ph.ch4Ox.toExponential(2)} h2Ox ${ph.h2Ox.toExponential(2)} wox ${ph.weatherOx.toExponential(2)} fe ${ph.feWeather.toExponential(2)}) | bio ${m.biomass.toExponential(2)} modes ${Array.from(b.byMode as number[]).map(v => v.toExponential(1)).join('/')}`);
}
