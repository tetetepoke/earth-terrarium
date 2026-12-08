/** 窒素の収支の追跡（Phase 2-7）：大気 N₂・生命（生物圏と化学の量）・堆積物（埋没）・地殻・マントルの N を刻みごとに数える。
 *  npx vite-node scripts/n-budget.mts -- <years> <dtYears> <seed> [CO2] */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { EL, RES, RES_COUNT } from '../src/sim/elements';
import { SPECIES, S_COUNT } from '../src/life/species';
const [yrs = '3e8', dtA = '1000000', seed = 's2', co2 = '0.3'] = process.argv.slice(2).filter(a => a !== '--');
const base = presetById('prebiotic')!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
if (Number(co2) > 0) { comp.N2 = comp.N2 - (Number(co2) - comp.CO2); comp.CO2 = Number(co2); }
const w = generateWorld(seed, { ...base, atmosphereComposition: comp as any, gridResolution: 16 });
const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, 1e-14);
const dt = Number(dtA);
const n2mol = () => ((w.params.atmosphereComposition as any).N2 ?? 0) * w.params.dryAtmosphereMass / w.derived.meanMolarMass;
const chemN = () => { let s = 0; for (let c = 0; c < life.n; c++) for (let k = 0; k < S_COUNT; k++) s += life.amounts[c * S_COUNT + k] * (SPECIES[k].atoms.N ?? 0) * life.area[c]; return s; };
const minN = () => Array.from({ length: RES_COUNT }, (_, r) => sim.minerals.initialized ? sim.minerals.mass(EL.N, r) / 0.014007 : 0);
const n0 = n2mol(), m0 = minN();
let buryN = 0, nfix = 0, denit = 0, filler = 0;
const chem: any = sim.chemistry; const origAdd = chem.addN2.bind(chem);
let n2ByLife = 0; chem.addN2 = (m: number) => { n2ByLife += m; return origAdd(m); };
let next = 0;
while (w.simTime < Number(yrs)) {
  const before = n2mol();
  sim.stepGeo(dt * 31557600);
  filler += n2mol() - before; // 環境の1刻みで N₂ が変わった量（生命の交換は下で別に足す）
  life.step(dt * 31557600, lifeInputs(sim));
  const ex = life.drainExchange();
  buryN += ex.bury[2];
  const b2 = n2mol();
  sim.applyLifeExchange(ex, dt);
  const dN2 = n2mol() - b2;
  if (dN2 < 0) nfix -= dN2; else denit += dN2;
  if (w.simTime >= next) {
    next += Number(yrs) / 6;
    const inv = life.bio.inventory()[2], m = minN();
    console.log(`${(w.simTime / 1e6).toFixed(0)}Myr N2 ${(n2mol() / n0).toFixed(4)}×（Δ ${(n2mol() - n0).toExponential(3)} mol N2）| 生命との交換 −固定 ${(-nfix).toExponential(3)} +脱窒 ${denit.toExponential(3)} | 環境の刻みでの N₂ の変化 ${filler.toExponential(3)} | 埋没 N ${(buryN / 2).toExponential(3)} mol N2 相当 | 生物圏 N ${(inv / 2).toExponential(3)}・化学 N ${(chemN() / 2).toExponential(3)} | 鉱物の N の増減 ${m.map((x, r) => ((x - m0[r]) / 2).toExponential(2)).join(' / ')}`);
  }
}
console.log('n2ByLife', (n2ByLife).toExponential(3));
