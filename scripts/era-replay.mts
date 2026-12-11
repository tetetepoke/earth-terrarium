/**
 * 時代アーカイブ（PC 計算エンジンの保存）から、同じ科学計算の版で続きを計算し、詳しい診断を出す（Phase 2-11：検証用。正式な長期計算ではない）。
 * 同じ版・同じ条件なら PC の計算と同じ道筋になる（経過の記録.csv と比べて確かめる）。
 * npx vite-node scripts/era-replay.mts -- <era.json> <preset> <seed> <終わりの年> <出力の接頭辞> [途中保存の年,...]
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { LongRun, CHECKPOINT_FORMAT, type Checkpoint } from '../src/runner/long-run';
import { SCIENCE_VERSION } from '../src/sim/version';
import { checkpointToJSON, checkpointFromJSON } from '../pc/earth-pc';
import { interiorAt } from '../src/sim/interior';
import { ELEMENTS, RES_COUNT, RES } from '../src/sim/elements';
const unpack = (f: Record<string, { type: string; encoding?: string; base64?: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => { const raw = Buffer.from(v.base64 ?? '', 'base64'); return [k, { type: v.type, data: new Uint8Array(v.encoding === 'gzip' ? zlib.gunzipSync(raw) : raw) }]; }));
const [file, preset, seed, endY, out, ck = ''] = process.argv.slice(2).filter(a => a !== '--');
const text = fs.readFileSync(file, 'utf8'), j = JSON.parse(text);
let ckp: Checkpoint;
if (j.format === CHECKPOINT_FORMAT) ckp = checkpointFromJSON(text); // 途中保存（この版の検証用の続き）
else {
  const e = j.eras[0];
  const config = { preset, seed, dtYears: j.source.dtYears ?? 1e6, N: 16, lambda: 1e-14 };
  ckp = { format: CHECKPOINT_FORMAT, version: 1, meta: { engineVersion: j.source.engineVersion, scienceVersion: SCIENCE_VERSION, commit: j.source.commit, config, simTime: e.time, steps: Math.round(e.time / config.dtYears), rng: { world: null, plates: null, life: null }, hash: '', savedAt: '' }, record: e.file.record, fields: unpack(e.file.fields), life: unpack(e.file.life) };
}
const run = LongRun.restore(ckp, 'replay');
const ckTimes = ck.split(',').filter(Boolean).map(Number);
const N = ELEMENTS.findIndex(x => x.symbol === 'N'), P = ELEMENTS.findIndex(x => x.symbol === 'P'), COLS = RES_COUNT + 1;
const log = fs.createWriteStream(out + '.log');
const t0 = Date.now();
const every = Number(process.env.EVERY ?? 1e7);
let next = Math.ceil((run.world.simTime + 1) / every) * every;
while (run.world.simTime < Number(endY) - 1) {
  run.step();
  const w = run.world;
  if (w.simTime >= next) {
    next += every;
    const m = run.metrics(), b = run.life.bio as unknown as { rates: Record<string, number>; summary(f: boolean): { byMode: number[] } };
    const r = b.rates, s = b.summary(false);
    let sst = 0, A = 0; for (let c = 0; c < w.grid.cellCount; c++) if (w.waterDepth[c] > 0) { sst += w.surfaceTemperature[c] * w.area[c]; A += w.area[c]; }
    const it = interiorAt(w.params, w.derived, w.simTime) as unknown as Record<string, number>;
    const line = `${(w.simTime / 1e9).toFixed(3)}Gyr T ${m.T.toFixed(1)} SST ${(sst / A - 273.15).toFixed(1)} ice ${m.ice.toFixed(2)} P ${(m.pressure / 1e5).toFixed(3)}bar pCO2 ${(m.co2 * m.pressure / 1e5).toExponential(2)}bar CH4 ${(m.ch4 * 1e6).toFixed(1)}ppm O2 ${m.o2.toExponential(1)} N2 ${(m.n2 * m.pressure / 1e5).toFixed(3)}bar | S ${((w.derived as unknown as { meanInsolation: number }).meanInsolation ?? 0).toFixed(0)} tect ${it.tectonicSpeed?.toFixed(2)} | N: atm ${w.elements[N * COLS + RES.ATMOSPHERE].toExponential(2)} ocean ${w.elements[N * COLS + RES.OCEAN].toExponential(2)} sed ${w.elements[N * COLS + RES.SEDIMENT].toExponential(2)} mantle ${w.elements[N * COLS + RES.MANTLE].toExponential(2)} | Pocean ${w.elements[P * COLS + RES.OCEAN].toExponential(2)} | bio ${m.biomass.toExponential(2)} modes ${s.byMode.map(x => x.toExponential(1)).join('/')} | growth ${r.growth.toExponential(2)} death ${r.death.toExponential(2)} nfix ${r.nfix.toExponential(2)} denit ${r.denit.toExponential(2)} bury ${r.bury.toExponential(2)} | land ${m.landFraction.toFixed(3)} | ${((Date.now() - t0) / 1000).toFixed(0)}s`;
    console.log(line); log.write(line + '\n');
  }
  while (ckTimes.length && w.simTime >= ckTimes[0] - 1) { const t = ckTimes.shift()!; fs.writeFileSync(`${out}.ckpt-${(t / 1e6).toFixed(0)}.json`, checkpointToJSON(run.checkpoint())); }
}
