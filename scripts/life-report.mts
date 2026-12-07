/**
 * 生命エンジン（Phase 2-1）の計算結果の確認：プリセット × シードごとに、1年（10日刻み）→ 地質の速さで STEPS 刻み進め、
 * 有機物の総量・反応の量・仮説の起こりやすさ（仮定 Λ）・段階ごとの面積・元素の保存の誤差・計算時間を出す。
 * 使い方：npx vite-node scripts/life-report.mts [N=32] [STEPS=40]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { DAY, YEAR } from '../src/sim/constants';

const N = Number(process.argv[2] ?? 32), STEPS = Number(process.argv[3] ?? 40);
const g = SPEEDS.find(s => s.id === 'myr')!;
const e = (v: number) => v === 0 ? '0' : v.toExponential(1);
const presets = (process.argv[4] ?? 'molten,early-ocean,prebiotic,modern').split(',');
for (const id of presets) for (const seed of ['alpha', 'beta']) {
  const w = generateWorld(seed, { ...presetById(id)!.params, gridResolution: N });
  const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
  for (let i = 0; i < 36; i++) { sim.step(10 * DAY); life.step(10 * DAY, lifeInputs(sim)); }
  let lifeMs = 0, simMs = 0;
  for (let i = 0; i < STEPS; i++) {
    let t = performance.now(); sim.stepGeo(g.dt); simMs += performance.now() - t;
    t = performance.now(); life.step(g.dt, lifeInputs(sim)); lifeMs += performance.now() - t;
  }
  const s = life.stats(), A = w.stats.totalArea;
  console.log(`## ${id} / ${seed}  ${(w.simTime / 1e6).toFixed(2)} Myr  sim ${(simMs / STEPS).toFixed(0)} ms/刻み・生命 ${(lifeMs / STEPS).toFixed(0)} ms/刻み（N=${N}、刻み ${(g.dt / YEAR / 1e3).toFixed(0)} 千年）  保存誤差 ${e(s.error)}  還元度 ${s.reducing.toFixed(3)}  O₂ ${e(s.o2)}`);
  console.log('  総量 mol: ' + Object.entries(s.totals).map(([k, v]) => `${k} ${e(v)}`).join('・'));
  console.log('  反応 mol/年: ' + Object.entries(s.extent).map(([k, v]) => `${k} ${e(v)}`).join('・'));
  console.log('  仮説 λ/年（P）: ' + s.hypotheses.map(h => `${h.key} ${e(h.rate)}（${e(h.probability)}）`).join('・'));
  console.log('  段階の面積 %: ' + s.stageArea.map(a => (a / A * 100).toFixed(1)).join(' / '));
  console.log(`  原始細胞：できやすさの最大 ${e(s.protocellBest)}・> 0.01 の面積 ${(s.protocellArea / A * 100).toFixed(2)}%  衝突の倍率 ${lifeInputs(sim).impactFlux.toFixed(0)}  H₂ ${e((sim.chemistry.stats().composition as Record<string, number>).H2 ?? 0)}`);
  console.log('  自己複製系: ' + (s.replicators.length ? s.replicators.map(r => `${(r.time / 1e6).toFixed(2)} Myr ${r.ja}（${r.alive ? '生存' : '途絶'}）`).join('・') : 'なし') + '  しきい値まで: ' + s.hypotheses.map(h => `${h.key} ${e(h.hazard)}/${e(h.next)}`).join(' '));
}
