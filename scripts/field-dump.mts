/**
 * 表示の確認用（Phase 2-10）：保存した途中の状態から1刻み進め、セルごとの量（緯度・経度つき）を JSON に書く。
 * npx vite-node scripts/field-dump.mts -- <ckpt.json> <出力.json>
 */
import fs from 'node:fs';
import { restore } from '../src/sim/history';
import { Simulation } from '../src/sim/simulation';
import { LifeEngine, O2FLUX_CHANNEL, PHOTO_CHANNEL, O2_CHANNEL } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
const dec = (f: Record<string, { type: string; data: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, data: new Uint8Array(Buffer.from(v.data, 'base64')) }]));
const [ckf, out] = process.argv.slice(2).filter(a => a !== '--');
const ck = JSON.parse(fs.readFileSync(ckf, 'utf8'));
const w = restore(ck.record, dec(ck.fields)).world; const life = new LifeEngine(w.grid.cellCount, w.area, dec(ck.life));
for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, 1e-14);
const sim = new Simulation(w);
sim.stepGeo(1e6 * 31557600); life.step(1e6 * 31557600, lifeInputs(sim)); sim.applyLifeExchange(life.drainExchange(), 1e6);
const n = w.grid.cellCount, g = w.grid.center;
const ch = (k: number) => Array.from(life.displayField(k).filter((_, i) => i % 4 === 3));
const lat: number[] = [], lon: number[] = [];
for (let c = 0; c < n; c++) { lat.push(Math.asin(g[c * 3 + 1]) * 180 / Math.PI); lon.push(Math.atan2(g[c * 3], g[c * 3 + 2]) * 180 / Math.PI); }
fs.writeFileSync(out, JSON.stringify({ t: w.simTime, lat, lon, o2flux: ch(O2FLUX_CHANNEL), photo: ch(PHOTO_CHANNEL), o2: ch(O2_CHANNEL), cloud: Array.from(w.cloud), ice: Array.from(w.glacier).map((x, c) => x + (w.seaIce[c] > 0.5 ? 1000 : 0)), cont: Array.from(w.continentality), land: Array.from(w.waterDepth).map(d => d <= 0 ? 1 : 0) }));
console.log('ok', w.simTime / 1e6);
