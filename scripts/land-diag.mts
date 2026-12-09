/**
 * 陸の面積と高さの診断（Phase 2-10）：保存した途中の状態（または生成直後）から、大陸地殻の厚さ・密度・アイソスタシー・海の量・
 * 大陸の体積の収支を出す。npx vite-node scripts/land-diag.mts -- <ckpt.json | preset> [seed]
 */
import fs from 'node:fs';
import { restore } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
const dec = (f: Record<string, { type: string; data: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, data: new Uint8Array(Buffer.from(v.data, 'base64')) }]));
const [src = 'modern', seed = 's2'] = process.argv.slice(2).filter(a => a !== '--');
const w = src.endsWith('.json') ? restore(JSON.parse(fs.readFileSync(src, 'utf8')).record, dec(JSON.parse(fs.readFileSync(src, 'utf8')).fields)).world : generateWorld(seed, { ...presetById(src)!.params, gridResolution: 16 });
const sim = new Simulation(w);
const n = w.grid.cellCount, sea = w.seaLevel ?? 0;
let A = 0, land = 0, hl = 0, contA = 0, contT = 0, contRho = 0, contH = 0, oceT = 0, oceA = 0, shelf = 0, sedOnOcean = 0, contSed = 0;
const hist = new Array(12).fill(0);
for (let c = 0; c < n; c++) {
  const a = w.area[c]; A += a;
  const h = w.surfaceHeight[c] - sea;
  if (w.waterDepth[c] <= 0) { land += a; hl += h * a; }
  const k = w.continentality[c];
  if (k >= 0.5) { contA += a; contT += w.crustThickness[c] * a; contRho += w.crustDensity[c] * a; contH += h * a; contSed += w.sediment[c] * a; if (w.waterDepth[c] > 0) shelf += a; hist[Math.min(11, Math.floor(w.crustThickness[c] / 6000))] += a; }
  else { oceA += a; oceT += w.crustThickness[c] * a; sedOnOcean += w.sediment[c] * a; }
}
const pl = sim.plates as unknown as { budget: Record<string, number>; continentalVolume(): number };
console.log(`t ${(w.simTime / 1e6).toFixed(0)} Myr | land ${(land / A * 100).toFixed(1)}% mean land h ${(hl / Math.max(1, land)).toFixed(0)} m | continental (k≥0.5) area ${(contA / A * 100).toFixed(1)}% (submerged ${(shelf / Math.max(1, contA) * 100).toFixed(0)}%) thickness ${(contT / Math.max(1, contA) / 1e3).toFixed(1)} km rho ${(contRho / Math.max(1, contA)).toFixed(0)} mean h ${(contH / Math.max(1, contA)).toFixed(0)} m sed ${(contSed / Math.max(1, contA)).toFixed(0)} m`);
console.log(`ocean crust ${(oceT / Math.max(1, oceA) / 1e3).toFixed(1)} km sediment ${(sedOnOcean / Math.max(1, oceA)).toFixed(0)} m | ocean volume ${(w.stats.oceanVolume / 1.335e18).toFixed(2)} × modern | sea level ${sea.toFixed(0)} | mantle rho ${w.params.mantleDensity} cont rho ${w.params.continentalCrustDensity} oc rho ${w.params.oceanicCrustDensity}`);
console.log('continental thickness histogram (6 km bins, % of continental area):', hist.map(x => (x / Math.max(1, contA) * 100).toFixed(0)).join(' '));
console.log('contVol', (pl.continentalVolume() / 1e18).toFixed(2), 'e18 m3 budget', JSON.stringify(Object.fromEntries(Object.entries(pl.budget).map(([k, v]) => [k, +(v / 1e18).toFixed(2)]))));
