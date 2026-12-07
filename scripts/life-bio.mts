/**
 * 生物圏の確認（Phase 2-3）：Λ を大きくして自己複製系を早く生まれさせ、増殖・移動・変異・絶滅・物質の交換・計算時間を見る。
 * Λ を大きくするのは観察のためで、既定の値ではない（既定の Λ では多くの惑星で長い時間生まれない）。
 * 使い方：LAM=1e-14 npx vite-node scripts/life-bio.mts [preset=prebiotic] [steps=80] [N=16] [speed=myr]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
const [preset = 'prebiotic', steps = '40', N = '16', speed = 'myr'] = process.argv.slice(2);
const g = SPEEDS.find(s => s.id === speed)!;
const w = generateWorld('bio', { ...presetById(preset)!.params, gridResolution: Number(N) });
const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, Number(process.env.LAM ?? 1e-14));
const t0 = performance.now();
for (let i = 0; i < Number(steps); i++) {
  if (g.geo) sim.stepGeo(g.dt); else sim.step(g.dt);
  const a = performance.now(); life.step(g.dt, lifeInputs(sim)); const lt = performance.now() - a;
  sim.applyLifeExchange(life.drainExchange(), g.dt / 31557600);
  if (i % 8 === 0 || i === Number(steps) - 1) {
    const b = life.bio.summary();
    console.log(`${(w.simTime / 1e6).toFixed(2)} Myr bio ${b.biomass.toExponential(2)} molC lineages ${b.lineages} (auto ${b.autotrophs}, mem ${b.protocells}) rec ${b.recorded} ext ${b.extinct} cells ${b.cells} err ${b.error.toExponential(1)} chemErr ${life.conservationError().toExponential(1)} life ${lt.toFixed(0)}ms H2 ${(((sim.chemistry.stats().composition as Record<string, number>).H2) ?? 0).toExponential(2)} growth ${b.rates.growth.toExponential(1)}/yr NH3 ${life.stats().totals.nh3.toExponential(1)} 借りたN ${b.exchange.fallbackN.toExponential(1)} co2 ${b.rates.co2.toExponential(1)} h2 ${b.rates.h2.toExponential(1)}`);
  }
}
console.log('total', ((performance.now() - t0) / 1000).toFixed(1), 's');
const tr = life.bio.tree(); console.log('tree', tr.slice(0, 12).map(x => `#${x.id}<${x.parent} m${x.mode} ${x.alive ? 'A' : 'X' + x.cause} heat${x.traits[2].toFixed(2)} salt${x.traits[6].toFixed(2)} eff${x.traits[8].toFixed(2)}`).join(' | '));
import { Biosphere } from '../src/life/biosphere';
console.log('prof', JSON.stringify(Biosphere.prof));
