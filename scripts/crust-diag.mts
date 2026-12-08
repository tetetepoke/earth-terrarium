/**
 * 地殻の厚さの長期変化の診断（環境だけ、生命なし）。
 * npx vite-node scripts/crust-diag.mts -- <preset> <seed> <年> <刻み年> <N>
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
const [preset = 'prebiotic', seed = 's2', yearsArg = '3e8', dtArg = '1e6', nArg = '16'] = process.argv.slice(2).filter(a => a !== '--');
const base = presetById(preset)!.params;
const w = generateWorld(seed, { ...base, gridResolution: Number(nArg) });
const sim = new Simulation(w), geo = SPEEDS.find(s => s.id === 'myr')!;
const dt = Number(dtArg) * 31557600, steps = Math.round(Number(yearsArg) / Number(dtArg));
const pl = sim.plates as unknown as { thick: Float64Array; cont: Float64Array; owned: Uint8Array; budget: Record<string, number>; count: number; continentalVolume(): number };
const contVol = () => pl.continentalVolume();
const rep = (t: number) => {
  const n = w.grid.cellCount; let A = 0, cr = 0, contA = 0, oc = 0, sea = w.seaLevel ?? 0;
  for (let c = 0; c < n; c++) { const a = w.area[c]; A += a; cr += w.crustThickness[c] * a; if (w.continentality[c] >= 0.5) contA += a; if (w.surfaceHeight[c] < sea) oc += a; }
  let own = 0, hi = 0; for (let i = 0; i < pl.owned.length; i++) if (pl.owned[i]) { own++; if (pl.cont[i] >= 0.5) hi++; }
  const b = pl.budget;
  console.log(`${(t / 1e6).toFixed(0)}Myr crust ${(cr / A / 1e3).toFixed(1)}km contArea ${(contA / A).toFixed(2)} ocean ${(oc / A).toFixed(2)} plateCont≥0.5 ${(hi / own).toFixed(2)} created ${(b.created / 1e18).toFixed(2)} subd ${(b.subducted / 1e18).toFixed(2)} arc ${(b.arc / 1e18).toFixed(2)} hot ${(b.hotspot / 1e18).toFixed(2)} ero ${((b.eroded ?? 0) / 1e18).toFixed(2)} delam ${((b.delaminated ?? 0) / 1e18).toFixed(2)} coll ${((b.collisionLoss ?? 0) / 1e18).toFixed(2)} (1e18 m3) sedSub ${((b.subductedContinental - (b.erodedContinental ?? 0) - (b.delaminatedContinental ?? 0) - (b.collisionLossContinental ?? 0)) / 1e18).toFixed(2)} erodedC ${((b.erodedContinental ?? 0) / 1e18).toFixed(2)} landEro ${(sim.erosion.budget.eroded / 1e18).toFixed(2)} subHc ${Array.from((sim.plates as unknown as {subHc: Float64Array}).subHc, v => (v / 1e18).toFixed(2)).join('/')} plates ${pl.count ?? 0} reorg ${JSON.stringify((sim.plates as unknown as {reorg: object}).reorg)} contVol ${(contVol() / 1e18).toFixed(2)} hidden ${(() => { const h = (sim.plates as unknown as {hiddenVolume(): Record<string, number>}).hiddenVolume(), T = (sim.plates as unknown as {totalVolume(): number}).totalVolume(); return ['gap', 'under', 'dead'].map(k => k + ':' + (h[k] / T).toFixed(3)).join(' '); })()}`);
};
rep(0);
for (let s = 1; s <= steps; s++) { sim.stepGeo(dt); if (s % Math.max(1, Math.round(Number(process.env.EVERY ?? 1e8) / Number(dtArg))) === 0) rep(s * Number(dtArg)); }
