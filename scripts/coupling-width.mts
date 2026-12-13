/**
 * 環境と生命の結合の幅の比較（S12.19、チャッピーの「S12.18 中間レビュー」項目1）。
 * 参照：環境の 1 刻み（dt）ごとに結合（src/runner/coupled-step.ts、アプリ・PC・LongRun の既定）。
 * 比べる幅 W：dt/4・dt/2（環境の 1 刻みの中で生命を m 回に分け、毎回交換を返す）、2dt・4dt（環境を K 刻み進めてから生命を K·dt まとめて進める：以前の Worker に近い）。
 * 環境の刻み dt 自体は変えない（物理の刻みの収束は別の問題）。
 *
 * 使い方：npx vite-node scripts/coupling-width.mts [出力 JSON]
 * 固定の条件：prebiotic・N = 8・種 cap-a・Λ = 1e-14。まず 100 万年/秒で 8 刻み（生命が生まれ、繁殖・変異が起きた状態）を作り、そこから各速さ・各幅で進める。
 */
import fs from 'node:fs';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { SPEEDS, type Simulation } from '../src/sim/simulation';
import { encodeFields, newRecord } from '../src/sim/history';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { LIFE_DOMAIN_VERSION, type LifeEngine } from '../src/life/engine';
import { coupledStep, YEAR_SECONDS } from '../src/runner/coupled-step';
import { restoreWorkerWorld } from '../src/workers/world-init';
import { stampRecordFromWorker } from '../src/storage/world-payload';

const out = process.argv[2] ?? 'docs/data/coupling-width-S12.19.json';
const w0 = generateWorld('cap-a', { ...presetById('prebiotic')!.params, gridResolution: 8 });
const rec0 = newRecord(w0);
const base = restoreWorkerWorld(structuredClone(rec0), encodeFields(w0));
for (let h = 0; h < HYPOTHESES.length; h++) base.life!.setLambda(h, 1e-14);
const myr = SPEEDS.find(s => s.id === 'myr')!;
for (let k = 0; k < 8; k++) coupledStep(base.sim, base.life, myr.dt, true);
const snap = structuredClone({ fields: encodeFields(base.sim.world), life: base.life!.encode(), simTime: base.sim.world.simTime, rng: base.sim.world.rng, params: base.sim.world.params });
const rec = structuredClone(rec0); stampRecordFromWorker(rec, snap);
const start = () => restoreWorkerWorld(structuredClone(rec), structuredClone(snap.fields), structuredClone(snap.life), LIFE_DOMAIN_VERSION);

type Acc = { co2: number; h2: number; ch4: number; o2: number; n2: number; buryC: number; p: number };
function lifeStep(sim: Simulation, life: LifeEngine, dt: number, acc: Acc) {
  life.step(dt, lifeInputs(sim));
  const a = sim.applyLifeExchange(life.drainExchange(), dt / YEAR_SECONDS) as Partial<Acc> | undefined;
  if (a) for (const k of Object.keys(acc) as (keyof Acc)[]) acc[k] += a[k] ?? 0;
}
/** 幅 W = dt × f（f = 1/4, 1/2, 1, 2, 4）で n 刻み進めて、指標を返す */
function run(tierId: string, n: number, f: number) {
  const tier = SPEEDS.find(s => s.id === tierId)!, x = start(), sim = x.sim, life = x.life!;
  const acc: Acc = { co2: 0, h2: 0, ch4: 0, o2: 0, n2: 0, buryC: 0, p: 0 };
  const t0 = performance.now();
  if (f >= 1) {
    for (let k = 0; k < n; k += f) {
      for (let i = 0; i < f; i++) { sim.bioBurial = life.alive; if (tier.geo) sim.stepGeo(tier.dt); else sim.step(tier.dt); }
      lifeStep(sim, life, f * tier.dt, acc);
    }
  } else {
    const m = Math.round(1 / f);
    for (let k = 0; k < n; k++) {
      sim.bioBurial = life.alive; if (tier.geo) sim.stepGeo(tier.dt); else sim.step(tier.dt);
      for (let i = 0; i < m; i++) lifeStep(sim, life, tier.dt / m, acc);
    }
  }
  const ms = performance.now() - t0;
  const sm = life.bio.summary(false), comp = sim.chemistry.stats().composition as Record<string, number>;
  let ox = 0, red = 0; // 生物圏の層の酸化還元の在庫（O₂・NO₃・SO₄・Fe³⁺ と Fe²⁺）
  for (const L of life.bio.layers) for (let c = 0; c < life.bio.n; c++) { ox += L.o2[c] + L.no3[c] + L.so4[c] + L.fe3[c]; red += L.fe2[c]; }
  return {
    tier: tierId, n, f, simYears: n * tier.dt / YEAR_SECONDS, ms: Math.round(ms),
    biomass: sm.biomass, lineages: sm.lineages, born: sm.born, extinct: sm.extinct,
    o2: comp.O2 ?? 0, ch4: comp.CH4 ?? 0, co2: comp.CO2 ?? 0, h2: comp.H2 ?? 0, oxPools: ox, fe2: red,
    exch: acc,
    residual: { life: life.conservationError(), bio: life.bio.conservationError(), minerals: sim.minerals.initialized ? sim.minerals.conservationError() : 0 }
  };
}

const plan: [string, number][] = [['myr', 8], ['kyr', 16], ['year', 36]];
const fs_ = [0.25, 0.5, 1, 2, 4];
const rows: ReturnType<typeof run>[] = [];
for (const [tier, n] of plan) for (const f of fs_) { const r = run(tier, n, f); rows.push(r); console.log(JSON.stringify({ tier, f, ms: r.ms, biomass: r.biomass, lineages: r.lineages, born: r.born, o2: r.o2, ch4: r.ch4 })); }
const rel = (a: number, b: number) => (a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300));
const cmp = rows.map(r => {
  const ref = rows.find(q => q.tier === r.tier && q.f === 1)!;
  return {
    tier: r.tier, f: r.f, ms: r.ms,
    dBiomass: rel(r.biomass, ref.biomass), dLineages: r.lineages - ref.lineages, dBorn: r.born - ref.born,
    dO2: rel(r.o2, ref.o2), dCH4: rel(r.ch4, ref.ch4), dCO2: rel(r.co2, ref.co2), dOx: rel(r.oxPools, ref.oxPools), dFe2: rel(r.fe2, ref.fe2),
    dExchCO2: rel(r.exch.co2, ref.exch.co2), dExchCH4: rel(r.exch.ch4, ref.exch.ch4), dExchBuryC: rel(r.exch.buryC, ref.exch.buryC), dExchP: rel(r.exch.p, ref.exch.p),
    residual: Math.max(r.residual.life, r.residual.bio, r.residual.minerals)
  };
});
console.table(cmp.map(c => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(3)) : v]))));
fs.mkdirSync('docs/data', { recursive: true });
fs.writeFileSync(out, JSON.stringify({ note: 'S12.19 結合の幅の比較（探索的。N=8・prebiotic・cap-a・Λ=1e-14、100万年/秒 8 刻みの後から）。f = 幅 / 環境の刻み', base: { simTime: snap.simTime, biomass: base.life!.bio.summary(false).biomass, lineages: base.life!.bio.summary(false).lineages }, rows, cmp }, null, 1));
console.log('書き出し：', out);
