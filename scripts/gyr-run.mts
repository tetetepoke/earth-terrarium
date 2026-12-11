/**
 * 長期計算（Phase 2-6）：生命と環境をいっしょに、10億年以上まで進めて記録する。
 * 使い方：npx vite-node scripts/gyr-run.mts -- <出力 JSON> [preset=prebiotic] [seed=s2] [years=1e9] [dtYears=250000] [N=16]
 * 環境変数：CO2（初期の CO₂ のモル分率の上書き。N₂ で埋める）・LAM（Λ、既定 1e-14）・EVERY（記録の間隔の年、既定 1e7）・
 *           CKPT（途中の状態を保存する年、カンマ区切り。保存先は <出力>.ckpt-<年>.json）・RESUME（保存した状態の JSON から続ける。Phase 2-9）
 * 記録：気温（平均・赤道・極）・海氷・CO₂・O₂・CH₄・N₂・海の O₂（表層・深層・堆積物）・硝酸・バイオマス（代謝・層ごと）・系統・絶滅・
 *       出来事・元素の保存（生命の台帳・生命エンジン全体・環境の水）・速さ・メモリ
 */
import { tectonicsGlobal } from '../src/query/tectonics-query';
import fs from 'node:fs';
import { oxygenBudget } from '../src/query/oxygen-query';
import { newRecord, encodeFields, restore } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { METABOLISMS, Biosphere } from '../src/life/biosphere';
import { SPECIES, S_COUNT } from '../src/life/species';

const a = process.argv.slice(2).filter(x => x !== '--');
const [out = '/tmp/gyr.json', preset = 'prebiotic', seed = 's2', yearsArg = '1e9', dtArg = '250000', nArg = '16'] = a;
const years = Number(yearsArg), dtY = Number(dtArg), N = Number(nArg), every = Number(process.env.EVERY ?? 1e7);
const geo = SPEEDS.find(s => s.id === 'myr')!;
const dt = dtY * 31557600;
const base = presetById(preset)!.params, comp = { ...base.atmosphereComposition } as Record<string, number>;
if (process.env.CO2) { const x = Number(process.env.CO2); comp.N2 = (comp.N2 ?? 0) - (x - (comp.CO2 ?? 0)); comp.CO2 = x; }
type Fields = Record<string, { type: string; data: Uint8Array }>;
const enc = (f: Fields) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, data: Buffer.from(v.data).toString('base64') }]));
const dec = (f: Record<string, { type: string; data: string }>): Fields => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, data: new Uint8Array(Buffer.from(v.data, 'base64')) }]));
let w: ReturnType<typeof generateWorld>, life: LifeEngine;
let resumed: { counters?: Record<string, number> } | null = null;
if (process.env.RESUME) {
  const ck = JSON.parse(fs.readFileSync(process.env.RESUME, 'utf8'));
  w = restore(ck.record, dec(ck.fields)).world;
  life = new LifeEngine(w.grid.cellCount, w.area, dec(ck.life));
  resumed = ck;
  console.log(`resume ${(w.simTime / 1e6).toFixed(0)} Myr from ${process.env.RESUME}`);
} else {
  w = generateWorld(seed, { ...base, atmosphereComposition: comp as typeof base.atmosphereComposition, gridResolution: N });
  life = new LifeEngine(w.grid.cellCount, w.area);
}
const sim = new Simulation(w);
for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, Number(process.env.LAM ?? 1e-14));
const ckpts = (process.env.CKPT ?? '').split(',').filter(Boolean).map(Number).sort((x, y) => x - y);
// 一定の間隔で途中の状態を保存する（CKPT_EVERY 年。保存先は <出力>.ckpt-last.json を上書き）
const ckEvery = Number(process.env.CKPT_EVERY ?? 0);
let nextCk = ckEvery > 0 ? Math.ceil((w.simTime + 1) / ckEvery) * ckEvery : Infinity;
const saveCkpt = (t: number, name?: string) => {
  const f = name ?? `${out}.ckpt-${(t / 1e6).toFixed(0)}.json`;
  const rec = newRecord(w); rec.simTime = w.simTime;
  fs.writeFileSync(f + '.tmp', JSON.stringify({ record: rec, fields: enc(encodeFields(w)), life: enc(life.encode()), counters: { nFix, nDen, nBur } })); fs.renameSync(f + '.tmp', f);
  console.log(`checkpoint ${f}`);
};
const n = w.grid.cellCount;
const water = () => { let s = 0; for (let c = 0; c < n; c++) s += (w.vapor[c] + w.soilWater[c] + w.snow[c] + w.glacier[c] + w.groundwater[c] + w.lake[c]) * w.area[c]; return s + w.stats.oceanVolume * 1025 + (w.waterOffset[0] - w.waterOffset[1]); }; // 海面の計算し直しを待っている海の水（waterOffset[0] − [1]）も数える
const water0 = water();
// 水の置き場所と地形の内訳（診断のみ。海の面積の変化の原因を調べる）
const watParts = () => {
  const r = { ocean: w.stats.oceanVolume * 1025, glacier: 0, snow: 0, ground: 0, lake: 0, soil: 0, vapor: 0, sea: w.seaLevel ?? 0, hMean: 0, hLand: 0, sed: 0, crust: 0 };
  let A = 0, AL = 0;
  for (let c = 0; c < n; c++) {
    const a = w.area[c]; A += a;
    r.glacier += w.glacier[c] * a; r.snow += w.snow[c] * a; r.ground += w.groundwater[c] * a; r.lake += w.lake[c] * a; r.soil += w.soilWater[c] * a; r.vapor += w.vapor[c] * a;
    r.hMean += w.surfaceHeight[c] * a; r.sed += w.sediment[c] * a; r.crust += w.crustThickness[c] * a;
    if (w.surfaceHeight[c] > r.sea) { r.hLand += w.surfaceHeight[c] * a; AL += a; }
  }
  r.hMean /= A; r.hLand /= Math.max(1, AL); r.sed /= A; r.crust /= A; return r;
};
// 陸と大陸の指標（Phase 2-10）：陸の面積・陸の平均の高さ（海面から）・大陸性の地殻（基盤の大陸らしさ 0.5 以上）の面積と厚さ・大陸の体積の収支（大陸性の成分）
const landStats = () => {
  const sea = w.seaLevel ?? 0; let A = 0, L = 0, hl = 0, cA = 0, cT = 0;
  for (let c = 0; c < n; c++) { const a = w.area[c]; A += a; if (w.waterDepth[c] <= 0) { L += a; hl += (w.surfaceHeight[c] - sea) * a; } if (w.continentality[c] >= 0.5) { cA += a; cT += w.crustThickness[c] * a; } }
  const b = (sim.plates as unknown as { budget: Record<string, number> }).budget;
  return { land: L / A, landH: hl / Math.max(1, L), contA2: cA / A, contT: cT / Math.max(1, cA), subC: b.subductedContinental, eroC: b.erodedContinental, delamC: b.delaminatedContinental, collC: b.collisionLossContinental };
};
const zone = () => {
  let s = 0, A = 0, eq = 0, ea = 0, po = 0, pa = 0;
  for (let c = 0; c < n; c++) {
    const t = w.surfaceTemperature[c] - 273.15, ar = w.area[c], lat = Math.abs(Math.asin(Math.max(-1, Math.min(1, w.grid.center[c * 3 + 1])))) * 180 / Math.PI;
    s += t * ar; A += ar; if (lat < 20) { eq += t * ar; ea += ar; } if (lat > 60) { po += t * ar; pa += ar; }
  }
  return { mean: s / A, eq: eq / ea, pole: po / pa };
};
const rows: Record<string, unknown>[] = [];
// 続きから計算するときは、前の出力の記録のうち、続きの時刻より前の行を引き継ぐ（Phase 2-9：環境の再起動に備える）
if (resumed && fs.existsSync(out)) { try { const prev = JSON.parse(fs.readFileSync(out, 'utf8')); for (const r of prev.rows ?? []) if ((r as { t: number }).t < w.simTime - 1) rows.push(r); } catch { /* 読めなければ新しく */ } }
const t0 = performance.now();
let envMs = 0, lifeMs = 0, steps = 0, next = Math.ceil((resumed ? w.simTime : 0) / every) * every, worstLife = 0, worstChem = 0, nan = false, nFix = 0, nDen = 0, nBur = 0;
if (resumed?.counters) { nFix = resumed.counters.nFix ?? 0; nDen = resumed.counters.nDen ?? 0; nBur = resumed.counters.nBur ?? 0; }
const chemN = () => { let s = 0; for (let c = 0; c < life.n; c++) for (let k = 0; k < S_COUNT; k++) s += life.amounts[c * S_COUNT + k] * (SPECIES[k].atoms.N ?? 0) * life.area[c]; return s; };
const record = () => {
  const b = life.bio.summary(), st = sim.chemistry.stats(), c = st.composition as Record<string, number>, z = zone(), th = sim.thermal.stats();
  const mem = process.memoryUsage();
  const row = {
    t: w.simTime, T: z.mean, Teq: z.eq, Tpole: z.pole, ice: th.iceFraction,
    co2: c.CO2 ?? 0, o2: c.O2 ?? 0, ch4: c.CH4 ?? 0, n2: c.N2 ?? 0, h2: c.H2 ?? 0, P: w.derived.surfacePressure,
    o2Layers: b.layerO2, no3Layers: b.layerNO3, orgLayers: b.layerOrg, bioLayers: b.byLayer,
    biomass: b.biomass, byMode: b.byMode, lineages: b.lineages, extinct: b.extinct, extinctTotal: b.extinctTotal, born: b.born, recorded: b.recorded,
    rates: { nfix: b.rates.nfix, nitr: b.rates.nitr, denit: b.rates.denit, amm: b.rates.amm, oxy: b.rates.oxy, resp: b.rates.resp, bury: b.rates.bury, ch4: b.rates.ch4 },
    lifeErr: b.error, chemErr: life.conservationError(), waterErr: (water() - water0) / water0, worstLife, worstChem,
    msPerStep: (envMs + lifeMs) / Math.max(1, steps), envMs: envMs / Math.max(1, steps), lifeMs: lifeMs / Math.max(1, steps), heapMB: mem.heapUsed / 2 ** 20, rssMB: mem.rss / 2 ** 20,
    corg: w.chemState[0], freeH2: w.chemState[2], n2mol: (c.N2 ?? 0) * w.params.dryAtmosphereMass / w.derived.meanMolarMass, nBudget: { fixed: nFix, denit: nDen, buried: nBur, bio: life.bio.inventory()[2], chem: chemN() }, oceanP: lifeInputs(sim).oceanP, oceanFrac: w.stats.oceanFraction, wat: watParts(), tect: (() => { const g = tectonicsGlobal(w, sim.plates); return { crust: g.meanCrustThickness, contArea: g.continentalArea, contVol: g.continentalVolume, plates: g.plates.length, splits: g.splits, merges: g.merges, created: g.budget.created, arc: g.budget.arc, toMantle: g.budget.toMantle, ero: g.budget.subductionErosion, delam: g.budget.delamination, coll: g.budget.collisionLoss, ...landStats() }; })(), o2b: (() => { try { return oxygenBudget(sim, life); } catch { return null; } })(), ero: { river: sim.erosion.last.riverVolumeRate, glacier: sim.erosion.last.glacierVolumeRate }, cloud: (() => { let s = 0, A = 0; for (let c = 0; c < n; c++) { s += w.cloud[c] * w.area[c]; A += w.area[c]; } return s / A; })(), o2mol: (c.O2 ?? 0) * w.params.dryAtmosphereMass / w.derived.meanMolarMass, totals: b.totals, cap: b.cap, co2Diag: { ...life.bio.co2Diag }
  };
  rows.push(row);
  const mod = b.byMode.map((x, k) => x > 0 ? `${METABOLISMS[k].short}${x.toExponential(1)}` : '').filter(Boolean).join(' ');
  console.log(`${(w.simTime / 1e6).toFixed(0)}Myr T${z.mean.toFixed(1)}(${z.eq.toFixed(0)}/${z.pole.toFixed(0)}) ice${th.iceFraction.toFixed(2)} CO2 ${(c.CO2 ?? 0).toExponential(2)} O2 ${(c.O2 ?? 0).toExponential(2)} CH4 ${((c.CH4 ?? 0) * 1e6).toFixed(1)}ppm N2 ${(c.N2 ?? 0).toFixed(3)} | O2sea ${b.layerO2.map(x => x.toExponential(1)).join('/')} NO3 ${b.pools.no3.toExponential(1)} | bio ${b.biomass.toExponential(2)} lin ${b.lineages} ext ${b.extinctTotal}/${b.born} [${mod}] | co2L ${life.bio.co2Diag.start.toExponential(1)}→${life.bio.co2Diag.end.toExponential(1)} starved ${life.bio.co2Diag.starved}/${life.bio.co2Diag.nsub} | err ${b.error.toExponential(0)}/${life.conservationError().toExponential(0)} | ${row.msPerStep.toFixed(0)}ms ${row.heapMB.toFixed(0)}MB`);
  fs.writeFileSync(out, JSON.stringify({ preset, seed, years, dtY, N, co2: process.env.CO2 ?? null, rows, events: life.bio.eventRows(), elapsedMin: (performance.now() - t0) / 60000, tree: life.bio.tree().length }));
};
while (w.simTime < years) {
  const te = performance.now();
  sim.bioBurial = life.alive;
  sim.stepGeo(dt);
  envMs += performance.now() - te;
  const tl = performance.now();
  life.step(dt, lifeInputs(sim));
  const ex = life.drainExchange(); nBur += ex.bury[2]; if ((ex.n2 ?? 0) < 0) nFix -= 2 * ex.n2; else nDen += 2 * (ex.n2 ?? 0);
  sim.applyLifeExchange(ex, dtY);
  lifeMs += performance.now() - tl; steps++;
  if (steps % 20 === 0) { worstLife = Math.max(worstLife, life.bio.conservationError()); worstChem = Math.max(worstChem, life.conservationError()); }
  if (!Number.isFinite(zone().mean)) { nan = true; console.log('NaN'); break; }
  if (w.simTime >= next) { record(); next += every; }
  while (ckpts.length && w.simTime >= ckpts[0]) saveCkpt(ckpts.shift()!);
  if (w.simTime >= nextCk) { saveCkpt(w.simTime, `${out}.ckpt-last.json`); nextCk += ckEvery; }
}
record();
console.log('prof', JSON.stringify(Biosphere.prof));
console.log(`done ${((performance.now() - t0) / 60000).toFixed(1)} min nan=${nan}`);
void geo;
