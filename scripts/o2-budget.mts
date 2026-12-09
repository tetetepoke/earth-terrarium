/**
 * 酸素の収支の診断（Phase 2-10）：保存した途中の状態から数刻み進め、O₂ の生成・消費の内訳（mol O₂/年）を出す。
 * npx vite-node scripts/o2-budget.mts -- <ckpt.json> [刻み数=3] [刻み年=1e6]
 */
import fs from 'node:fs';
import { restore } from '../src/sim/history';
import { Simulation } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
const dec = (f: Record<string, { type: string; data: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, data: new Uint8Array(Buffer.from(v.data, 'base64')) }]));
const [ckf, nArg = '3', dtArg = '1e6'] = process.argv.slice(2).filter(a => a !== '--');
const ck = JSON.parse(fs.readFileSync(ckf, 'utf8'));
const w = restore(ck.record, dec(ck.fields)).world;
const life = new LifeEngine(w.grid.cellCount, w.area, dec(ck.life));
for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, 1e-14);
const sim = new Simulation(w);
const dtY = Number(dtArg), dt = dtY * 31557600;
for (let s = 0; s < Number(nArg); s++) {
  const t0 = { ...life.bio.summary().totals } as Record<string, number>;
  sim.stepGeo(dt); life.step(dt, lifeInputs(sim)); const ex = life.drainExchange(); sim.applyLifeExchange(ex, dtY);
  const t1 = life.bio.summary().totals as Record<string, number>;
  const d = (k: string) => ((t1[k] - t0[k]) / dtY);
  const ph = sim.chemistry.photo, comp = sim.chemistry.stats().composition as Record<string, number>;
  console.log(`${(w.simTime / 1e6).toFixed(0)}Myr O2 ${(comp.O2 ?? 0).toExponential(2)} | 生成 光合成 ${d('oxygen').toExponential(2)} | 水の中の消費 呼吸 ${d('resp').toExponential(2)} 鉄の酸化 ${(d('feox') / 4).toExponential(2)} 硫化物 ${(2 * d('sox')).toExponential(2)} 硝化 ${(2 * d('nitr')).toExponential(2)} | 大気へ ${d('o2ToAir').toExponential(2)} | 大気の消費 計 ${ph.o2Sink.toExponential(2)}（有機物の風化 ${ph.weatherOx.toExponential(2)}・黄鉄鉱 ${(3.75 * ph.pyrWeather).toExponential(2)}） H₂ 放出 ${ph.h2Source.toExponential(2)} 散逸 ${ph.h2Escape.toExponential(2)} CH₄ ${ph.ch4Sink.toExponential(2)} | 埋没 C ${(ex.bury?.[0] ?? 0).toExponential(2)}`);
}
