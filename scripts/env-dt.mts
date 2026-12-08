import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { lifeInputs } from '../src/life/adapter';
const [envY = '250000', seed = 'd1', yrs = '2e7'] = process.argv.slice(2).filter(a => a !== '--');
const base = presetById('prebiotic')!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
comp.N2 = comp.N2 - (0.3 - comp.CO2); comp.CO2 = 0.3;
const w = generateWorld(seed, { ...base, atmosphereComposition: comp as any, gridResolution: 16 });
const sim = new Simulation(w); let next = 2.5e6;
while (w.simTime < Number(yrs)) {
  sim.stepGeo(Number(envY) * 31557600);
  if (w.simTime >= next) { next += 2.5e6; const i = lifeInputs(sim) as any; let par = 0; for (const q of i.insolation) par += q; console.log((w.simTime/1e6).toFixed(1), 'P', i.oceanP.toExponential(2), 'Fe', i.oceanFe.toExponential(2), 'H2', (i.composition.H2 ?? 0).toExponential(2), 'h2out', i.h2Outgas.toExponential(2), 'S', i.sulfurOutgas.toExponential(2), 'ins', (par / i.insolation.length).toFixed(1), 'ocean', w.stats.oceanFraction.toFixed(3)); }
}
