/**
 * 生態系と惑星の相互作用の確認（Phase 2-4）：代謝ごとのバイオマス、CH₄・CO₂・N₂・硫黄の流れ、気温、海の pH、元素の保存。
 * Λ を大きくするのは観察のためで、既定の値ではない。
 * 使い方：LAM=1e-14 SEED=eco npx vite-node scripts/life-eco.mts [preset=prebiotic] [steps=40] [N=16] [speed=myr] [every=4]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { METABOLISMS } from '../src/life/biosphere';
const [preset = 'prebiotic', steps = '40', N = '16', speed = 'myr', every = '4'] = process.argv.slice(2);
const g0 = SPEEDS.find(s => s.id === speed)!;
// 刻みの長さの比較用（DT=年）
const g = process.env.DT ? { ...g0, dt: Number(process.env.DT) * 31557600 } : g0;
// 比較用の上書き（既定の初期条件ではない）：CO2=モル分率（N₂ で埋める）
const base = presetById(preset)!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
if (process.env.CO2) { const x = Number(process.env.CO2); comp.N2 = (comp.N2 ?? 0) - (x - (comp.CO2 ?? 0)); comp.CO2 = x; }
const w = generateWorld(process.env.SEED ?? 'eco', { ...base, atmosphereComposition: comp as typeof base.atmosphereComposition, gridResolution: Number(N) });
const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, Number(process.env.LAM ?? 1e-14));
const t0 = performance.now(); let lifeMs = 0, aliveMs = 0, aliveSteps = 0, envMs = 0;
const meanT = () => { let s = 0, a = 0; for (let c = 0; c < w.grid.cellCount; c++) { s += w.surfaceTemperature[c] * w.area[c]; a += w.area[c]; } return s / a - 273.15; };
const fmt = (x: number) => x.toExponential(2);
for (let i = 0; i < Number(steps); i++) {
  const te = performance.now();
  if (g.geo) sim.stepGeo(g.dt); else sim.step(g.dt);
  envMs += performance.now() - te;
  const a = performance.now(); life.step(g.dt, lifeInputs(sim)); const dl = performance.now() - a; lifeMs += dl;
  if (life.bio.alive > 0) { aliveMs += dl; aliveSteps++; }
  sim.applyLifeExchange(life.drainExchange(), g.dt / 31557600);
  if (i % Number(every) === Number(every) - 1 || i === Number(steps) - 1) {
    const b = life.bio.summary(), comp = sim.chemistry.stats().composition as Record<string, number>, r = b.rates;
    const bm = b.byMode.map((x, k) => x > 0 ? `${METABOLISMS[k].short}${fmt(x)}` : '').filter(Boolean).join(' ');
    console.log(`${(w.simTime / 1e6).toFixed(2)}Myr T${meanT().toFixed(1)}C CH4 ${(1e6 * (comp.CH4 ?? 0)).toFixed(2)}ppm H2 ${fmt(comp.H2 ?? 0)} CO2 ${(1e6 * (comp.CO2 ?? 0)).toFixed(0)}ppm | bio ${fmt(b.biomass)} lin ${b.lineages} ext ${b.extinct} fix${b.fixers} [${bm}] | ch4 ${fmt(r.ch4)} nfix ${fmt(r.nfix)} bury ${fmt(r.bury)} sox ${fmt(r.sox)} sred ${fmt(r.sred)} so4 ${fmt(b.pools.so4)} | err ${b.error.toExponential(1)}/${life.conservationError().toExponential(1)} cap m${b.cap.merges} d${b.cap.drops} f${b.cap.full} | O2 ${fmt(comp.O2 ?? 0)} seaO2 ${fmt(b.pools.o2)} fe2 ${fmt(b.pools.fe2)} bif ${fmt(b.totals.bif)} oxy ${fmt(r.oxy)} aer ${(100 * b.aerobic / Math.max(1e-30, b.biomass)).toFixed(0)}% Corg ${fmt(w.chemState[0])} ace ${fmt(b.pools.ace)} pyr ${fmt(b.totals.pyrite)} | N2 ${fmt(comp.N2 ?? 0)} no3 ${fmt(b.pools.no3)} nitr ${fmt(r.nitr)} denit ${fmt(r.denit)} | lay ${b.byLayer.map(fmt).join('/')} O2lay ${b.layerO2.map(fmt).join('/')}`);
  }
}
console.log('total', ((performance.now() - t0) / 1000).toFixed(1), 's  life', (lifeMs / 1000).toFixed(1), 's', `生命がいる刻みの生命の計算 ${(aliveMs / Math.max(1, aliveSteps)).toFixed(0)} ms/刻み（${aliveSteps} 刻み）・環境 ${(envMs / Number(steps)).toFixed(0)} ms/刻み`);
const tr = life.bio.tree(); const modes = new Array(METABOLISMS.length).fill(0); for (const x of tr) modes[x.mode]++;
for (const ev of life.bio.eventRows()) console.log('出来事', (ev.time / 1e6).toFixed(2), 'Myr', ['', '新しい代謝', '大量絶滅', '酸素の急増', '酸素の減少', '全球凍結', '凍結の終わり'][ev.kind], ev.kind === 1 ? METABOLISMS[ev.value].short : ev.value.toExponential(2));
console.log('records by mode', modes.join(','), 'alive', tr.filter(x => x.alive).map(x => `m${x.mode}${x.traits[12] > 0.5 ? 'N' : ''}`).join(' '));
// 代謝の型が変わってできた系統の、生まれた場所の種類と存在量の最大
const kinds = ['乾燥地', '海', '湖・川', '氷'];
const cond = (life as unknown as { cond: { kind: Uint8Array } }).cond;
for (const x of tr.filter(r => r.mergedInto === -3)) console.log(`新しい代謝 m${x.mode} 生まれ ${(x.born / 1e6).toFixed(1)}Myr 場所 ${kinds[cond.kind[x.cell]]} 最大 ${x.peak.toExponential(1)} ${x.alive ? '生存' : '絶滅 原因' + x.cause}`);
const cap = life.bio.summary().cap;
console.log(`系統の上限：まとめた ${cap.merges}（最大の存在量 ${cap.mergeMaxPeak.toExponential(1)}）・上限で消した ${cap.drops}（平均年齢 ${(cap.dropMeanAge / 1e3).toFixed(0)} 千年・最大の存在量 ${cap.dropMaxPeak.toExponential(1)} mol C）・作れなかった ${cap.full}`);
