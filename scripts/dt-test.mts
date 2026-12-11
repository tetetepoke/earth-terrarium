// 検証用：途中保存から、時間刻みを変えて同じ期間を計算し、O₂・CH₄・気温を比べる（時間刻みによる振動かを確かめる）
// npx vite-node scripts/dt-test.mts -- <途中保存> <先に1百万年刻みで進める数> <比べる刻み[年]> <期間[年]> <出す間隔[年]>
import fs from 'node:fs';
import { LongRun } from '../src/runner/long-run';
import { checkpointFromJSON } from '../pc/earth-pc';
const [file, pre, dtS, spanS, everyS] = process.argv.slice(2).filter(a => a !== '--');
let run = LongRun.restore(checkpointFromJSON(fs.readFileSync(file, 'utf8')), 'dt');
for (let k = 0; k < Number(pre); k++) run.step();
const ck = run.checkpoint([]);
ck.meta.config = { ...ck.meta.config, dtYears: Number(dtS) };
run = LongRun.restore(ck, 'dt');
const t0 = run.world.simTime, span = Number(spanS), every = Number(everyS);
let next = t0 + every;
while (run.world.simTime < t0 + span - 1) {
  run.step();
  if (run.world.simTime >= next - 1) { next += every; const m = run.metrics(), ch = (run.sim as any).chemistry;
    console.log(`${(run.world.simTime / 1e9).toFixed(4)} dt ${dtS} O2 ${m.o2.toExponential(2)} CH4 ${(m.ch4 * 1e6).toFixed(1)}ppm T ${m.T.toFixed(1)} bioO2 ${ch.bioO2Source.toExponential(2)} bioCH4 ${ch.bioCH4Source.toExponential(2)} bio ${m.biomass.toExponential(2)}`); }
}
