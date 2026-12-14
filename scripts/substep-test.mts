/**
 * 検証用（Phase 2-12A）：生物圏の小刻み（SUB_H）を変えて、同じ期間の進化と生態の量が刻み方で大きく変わらないかを比べる。
 * npx vite-node scripts/substep-test.mts -- <途中保存> <SUB_H[年]> <刻みの数>
 */
import fs from 'node:fs';
import { LongRun } from '../src/runner/long-run';
import { checkpointFromJSON } from '../pc/earth-pc';
import { BIO_PARAMS, LMAX, MODE_COUNT } from '../src/life/biosphere';
const [file, subS, ks] = process.argv.slice(2).filter(a => a !== '--');
(BIO_PARAMS as { SUB_H: number }).SUB_H = Number(subS);
import { Biosphere } from '../src/life/biosphere';
for (const f of (process.env.OFF ?? '').split(',').filter(Boolean)) (Biosphere.prototype as unknown as Record<string, () => void>)[f] = () => {};
const run = LongRun.restore(checkpointFromJSON(fs.readFileSync(file, 'utf8')), 'sub');
const bio = (run.life as unknown as { bio: { ledger: Float64Array; regCount: number; reg: Float64Array; slot: Int32Array; summary(e?: boolean): { byMode: number[] } } }).bio;
const L0 = bio.ledger[74], R0 = bio.ledger[31];
const K = Number(ks); let bsum = 0, lsum = 0, o2 = 0; const modeSum = new Array(MODE_COUNT).fill(0);
const t0 = performance.now();
for (let k = 0; k < K; k++) {
  run.step();
  const m = run.metrics(); bsum += m.biomass; if (process.env.PER) console.log('step', k, m.biomass.toExponential(3)); o2 += Math.log10(Math.max(1e-12, m.o2));
  let a = 0; for (let j = 0; j < LMAX; j++) if (bio.slot[j] >= 0) a++; lsum += a;
  const d = (bio as unknown as { co2Diag: { start: number; end: number; starved: number; nsub: number }; pLeft: number; pStart: number }); if (process.env.DIAG) console.log('co2', d.co2Diag.start.toExponential(2), d.co2Diag.end.toExponential(2), 'starved', d.co2Diag.starved, '/', d.co2Diag.nsub, 'P', (d.pLeft / d.pStart).toFixed(3));
  const bm = bio.summary(false).byMode; const tot = bm.reduce((x, y) => x + y, 0) || 1; bm.forEach((v, i) => modeSum[i] += v / tot);
}
const ms = (performance.now() - t0) / K;
console.log(JSON.stringify({ file: file.split('/').pop(), subH: Number(subS), msPerStep: Math.round(ms), biomass: bsum / K, lineages: lsum / K, newLineages: bio.ledger[31] - R0, extinctions: bio.ledger[74] - L0, log10O2: o2 / K, modes: modeSum.map(v => +(v / K).toFixed(3)) }));
