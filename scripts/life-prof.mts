/**
 * 生命エンジンの速さを計る（Phase 2-12A）。途中保存から K 刻み進め、1刻みの時間・生命エンジンの割合と、結果の指紋（バイオマス・台帳）を出す。
 * 速くする改善の前後で指紋が同じなら、計算の結果を変えていない。
 * npx vite-node scripts/life-prof.mts -- <途中保存> [刻みの数]
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { LongRun } from '../src/runner/long-run';
import { checkpointFromJSON } from '../pc/earth-pc';
const [file, ks] = process.argv.slice(2).filter(a => a !== '--');
const run = LongRun.restore(checkpointFromJSON(fs.readFileSync(file, 'utf8')), 'prof');
const life = run.life as unknown as { step: (...a: unknown[]) => unknown; bio: { ledger: Float64Array; layers: { bio: Float64Array }[] } };
let tLife = 0; const f = life.step.bind(life);
life.step = (...a: unknown[]) => { const t = performance.now(); const r = f(...a); tLife += performance.now() - t; return r; };
const K = Number(ks ?? 6), t0 = performance.now();
for (let k = 0; k < K; k++) run.step();
const tot = performance.now() - t0;
const h = crypto.createHash('sha256');
for (const L of life.bio.layers) h.update(Buffer.from(L.bio.buffer));
h.update(Buffer.from(life.bio.ledger.buffer)); h.update(Buffer.from(run.world.elements.buffer));
console.log(`1刻み ${(tot / K).toFixed(0)} ms、生命エンジン ${(tLife / K).toFixed(0)} ms（${(100 * tLife / tot).toFixed(0)}%）、指紋 ${h.digest('hex').slice(0, 16)}`);
import { Biosphere } from '../src/life/biosphere';
const pr = (Biosphere as unknown as { prof: Record<string, number> }).prof;
console.log('生物圏の内訳（ms/刻み）', Object.entries(pr).map(([k, v]) => `${k} ${(v / K).toFixed(0)}`).join('・'));
