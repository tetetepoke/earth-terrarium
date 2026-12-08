/** 刻み依存の切り分け（Phase 2-7）：環境の刻み ENV と生命の刻み LIFE を別々に変える。npx vite-node scripts/dt-exp.mts -- <envYears> <lifeYears> <seed> <years> */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { METABOLISMS } from '../src/life/biosphere';
const [envY = '250000', lifeY = '250000', seed = 'd1', yrs = '5e7'] = process.argv.slice(2).filter(a => a !== '--');
const base = presetById('prebiotic')!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
comp.N2 = comp.N2 - (0.3 - comp.CO2); comp.CO2 = 0.3;
const w = generateWorld(seed, { ...base, atmosphereComposition: comp as any, gridResolution: 16 });
const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, 1e-14);
const Y = 31557600, E = Number(envY), Lf = Number(lifeY);
let lifeT = 0, pending: ReturnType<LifeEngine['drainExchange']> | null = null;
let next = 1e7;
while (w.simTime < Number(yrs)) {
  sim.stepGeo(E * Y);
  // 生命は環境の時刻に追いつくまで Lf 年ずつ（Lf > E なら、環境を複数回進めてから1回）
  while (lifeT + Lf <= w.simTime + 1) { life.step(Lf * Y, lifeInputs(sim)); lifeT += Lf; sim.applyLifeExchange(life.drainExchange(), Lf); }
  if (w.simTime >= next) { next += 1e7; const b = life.bio.summary(false); console.log((w.simTime / 1e6).toFixed(0), 'bio', b.biomass.toExponential(2), b.byMode.map((x, k) => x > 0 ? METABOLISMS[k].short + x.toExponential(1) : '').filter(Boolean).join(' ')); }
}
void pending;
