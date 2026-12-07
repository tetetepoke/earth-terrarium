/**
 * 生命エンジンの長期の確認（Phase 2-2）：N=16、地質の速さで YEARS 年、Λ を変えて最初の自己複製系が生まれるか。
 * 使い方：npx vite-node scripts/life-long.mts [preset=prebiotic] [years=5e8] [log10Λ=-18]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
const [preset = 'prebiotic', yrs = '5e8', lam = '-18'] = process.argv.slice(2);
const g = SPEEDS.find(s => s.id === 'myr')!;
for (const seed of ['alpha', 'beta', 'gamma']) {
  const w = generateWorld(seed, { ...presetById(preset)!.params, gridResolution: 16 });
  const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
  for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, Math.pow(10, Number(lam)));
  const t0 = performance.now();
  while (w.simTime < Number(yrs)) { sim.stepGeo(g.dt); life.step(g.dt, lifeInputs(sim)); }
  const s = life.stats();
  console.log(`${preset}/${seed} ${(w.simTime / 1e6).toFixed(0)} Myr Λ=1e${lam}（${((performance.now() - t0) / 1000).toFixed(0)} 秒）T ${(sim.thermal.stats().mean - 273.15).toFixed(1)}℃ 衝突×${lifeInputs(sim).impactFlux.toFixed(1)} 原始細胞の最大 ${s.protocellBest.toExponential(1)}`);
  console.log('  ' + (s.replicators.length ? s.replicators.map(r => `${(r.time / 1e6).toFixed(1)} Myr ${r.ja}（${r.alive ? '生存' : '途絶 ' + ((r.extinctAt ?? 0) / 1e6).toFixed(1) + ' Myr'}）`).join('・') : '自己複製系なし') + '  P: ' + s.hypotheses.filter(h => h.probability > 1e-6).map(h => `${h.key} ${h.probability.toExponential(1)}`).join(' '));
}
