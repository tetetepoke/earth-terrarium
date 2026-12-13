/**
 * 結合の刻みの収束の切り分け（S12.20、チャッピーの「S12.19 中間レビュー」項目1）。探索的な診断で、科学計算は変えない。
 *
 * 同じ物理期間 T を m = 1, 2, 4, 8 回に分けて進め、隣り合う分け方（m と 2m）の差を比べる。条件：
 *   A 固定環境・交換なし：生命の入力を最初の環境で固定し、交換は環境へ返さない（生命の部分だけの収束）
 *   B 固定環境・交換あり：環境の時間は進めず、生命の交換だけを毎回環境へ返す（交換の扱いの収束）
 *   C 環境を先に 1 刻み（S12.19 の scripts/coupling-width.mts の細分側と同じ）：環境を dt 進めてから、生命を dt/m で m 回（毎回交換）。
 *     環境は細分しないので、完全な連成の刻みの収束試験ではない
 *   D 環境も細分（完全な連成）：環境 dt/m → 生命 dt/m → 交換、を m 回。環境の物理の刻みも変わる（Issue #14 の物理の刻みの問題も含む）
 * それぞれ、変異あり（既定）と変異なし（BIO_PARAMS.MUT_MAX = 0：新しい系統が生まれない）。種は 2 つ（cap-a・cap-b）。
 * 交換ごとの記録（--log）：dtYears、生命が返した量（要求）、環境が実際に反映した量、その差（上限のクリップ）、
 * 速さとして混ぜる量（bioH2Sink・bioCH4Source・bioO2Source）の前後、生命の刻みの中の予算（CO₂・P の始めと終わり、H₂ の上限、CO₂ が尽きた小刻みの数）。
 *
 * 使い方：npx vite-node scripts/coupling-convergence.mts [出力 JSON]
 */
import fs from 'node:fs';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { SPEEDS, type Simulation } from '../src/sim/simulation';
import { encodeFields, newRecord } from '../src/sim/history';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { BIO_PARAMS } from '../src/life/biosphere';
import { LIFE_DOMAIN_VERSION, type LifeEngine } from '../src/life/engine';
import { coupledStep, YEAR_SECONDS } from '../src/runner/coupled-step';
import { restoreWorkerWorld } from '../src/workers/world-init';
import { stampRecordFromWorker } from '../src/storage/world-payload';
import { exchangeRequest, appliedValues } from './lib/exchange-request';

const out = process.argv[2] ?? 'docs/data/coupling-convergence-S12.20.json';
const MUT0 = BIO_PARAMS.MUT_MAX;
const myr = SPEEDS.find(s => s.id === 'myr')!;

/** 種ごとの出発点：prebiotic・N = 8・Λ = 1e-14、100 万年/秒で生命が生まれて系統が増えるまで（最大 24 刻み、8 刻み以上） */
function makeStart(seed: string) {
  const w0 = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: 8 });
  const rec0 = newRecord(w0);
  const base = restoreWorkerWorld(structuredClone(rec0), encodeFields(w0));
  for (let h = 0; h < HYPOTHESES.length; h++) base.life!.setLambda(h, 1e-14);
  let k = 0;
  for (; k < 24; k++) { coupledStep(base.sim, base.life, myr.dt, true); if (k >= 7 && base.life!.bio.summary(false).lineages >= 3) break; }
  const snap = structuredClone({ fields: encodeFields(base.sim.world), life: base.life!.encode(), simTime: base.sim.world.simTime, rng: base.sim.world.rng, params: base.sim.world.params });
  const rec = structuredClone(rec0); stampRecordFromWorker(rec, snap);
  const sm = base.life!.bio.summary(false);
  return { seed, steps: k + 1, simTime: snap.simTime, biomass: sm.biomass, lineages: sm.lineages, start: () => restoreWorkerWorld(structuredClone(rec), structuredClone(snap.fields), structuredClone(snap.life), LIFE_DOMAIN_VERSION) };
}

type Ex = Record<string, number>;
const KEYS = ['co2', 'h2', 'p', 'ch4', 'o2', 'n2', 'buryC'] as const;
type LogRow = { call: number; dtYears: number; req: Ex; applied: Ex; clip: Ex; blendBefore: Ex; blendAfter: Ex; budget: Ex };

function blend(sim: Simulation): Ex { const c = sim.chemistry; return { h2Sink: c.bioH2Sink, ch4Src: c.bioCH4Source, o2Src: c.bioO2Source }; }

/** 生命を dt 進めて交換を返す（mode：'apply' 環境へ返す、'drop' 捨てる）。log があれば交換ごとに記録 */
const missing: Record<string, number> = {};

function lifeStep(sim: Simulation, life: LifeEngine, dt: number, inp: ReturnType<typeof lifeInputs>, mode: 'apply' | 'drop', acc: Ex, log?: LogRow[]) {
  const years = dt / YEAR_SECONDS;
  life.step(dt, inp);
  const b = life.bio as unknown as { co2Start: number; co2Left: number; pStart: number; pLeft: number; co2Diag: { starved: number; nsub: number } };
  const budget: Ex = { co2Start: b.co2Start, co2End: b.co2Left, pStart: b.pStart, pEnd: b.pLeft, h2Cap: inp.h2Outgas + inp.atmH2Mol / Math.max(years, 3e4), h2CapStockPart: inp.atmH2Mol / Math.max(years, 3e4), co2Starved: b.co2Diag.starved, nsub: b.co2Diag.nsub, atmO2Avail: 0.5 * (inp.atmMol ?? 0) * (inp.composition.O2 ?? 0) };
  const ex = life.drainExchange() as unknown as Record<string, unknown>;
  const req = exchangeRequest(ex, missing);
  if (mode === 'drop') { for (const k of KEYS) acc[k] += req[k]; return; }
  const bb = blend(sim);
  const a = sim.applyLifeExchange(ex as Parameters<Simulation['applyLifeExchange']>[0], years) as Ex;
  const applied: Ex = {}, clip: Ex = {};
  Object.assign(applied, appliedValues(a, KEYS));
  for (const k of KEYS) { clip[k] = req[k] - applied[k]; acc[k] += applied[k]; acc['clip_' + k] = (acc['clip_' + k] ?? 0) + Math.abs(clip[k]); }
  log?.push({ call: log.length, dtYears: years, req, applied, clip, blendBefore: bb, blendAfter: blend(sim), budget });
}

function runCase(S: ReturnType<typeof makeStart>, tierId: string, n: number, cond: 'A' | 'B' | 'C' | 'D', m: number, mut: boolean, wantLog = false) {
  BIO_PARAMS.MUT_MAX = mut ? MUT0 : 0;
  const tier = SPEEDS.find(s => s.id === tierId)!, x = S.start(), sim = x.sim, life = x.life!;
  const acc: Ex = Object.fromEntries(KEYS.map(k => [k, 0]));
  const log: LogRow[] | undefined = wantLog ? [] : undefined;
  const env = (dt: number) => { sim.bioBurial = life.alive; if (tier.geo) sim.stepGeo(dt); else sim.step(dt); };
  const t0 = performance.now();
  const fixed = cond === 'A' ? lifeInputs(sim) : null;
  for (let k = 0; k < n; k++) {
    if (cond === 'A') for (let i = 0; i < m; i++) lifeStep(sim, life, tier.dt / m, fixed!, 'drop', acc);
    else if (cond === 'B') for (let i = 0; i < m; i++) lifeStep(sim, life, tier.dt / m, lifeInputs(sim), 'apply', acc, log);
    else if (cond === 'C') { env(tier.dt); for (let i = 0; i < m; i++) lifeStep(sim, life, tier.dt / m, lifeInputs(sim), 'apply', acc, log); }
    else for (let i = 0; i < m; i++) { env(tier.dt / m); lifeStep(sim, life, tier.dt / m, lifeInputs(sim), 'apply', acc, log); }
  }
  BIO_PARAMS.MUT_MAX = MUT0;
  const sm = life.bio.summary(false), comp = sim.chemistry.stats().composition as Record<string, number>;
  return {
    seed: S.seed, tier: tierId, n, cond, m, mut, ms: Math.round(performance.now() - t0),
    biomass: sm.biomass, lineages: sm.lineages, born: sm.born, ch4: comp.CH4 ?? 0, co2: comp.CO2 ?? 0, h2: comp.H2 ?? 0, o2: comp.O2 ?? 0, acc,
    residual: Math.max(life.conservationError(), life.bio.conservationError(), sim.minerals.initialized ? sim.minerals.conservationError() : 0),
    log
  };
}

const rel = (a: number, b: number) => (a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300)); // 対称の相対差（大きい方で割る）
const ratio = (a: number, b: number) => (b !== 0 ? a / b : NaN);

const starts = ['cap-a', 'cap-b'].map(makeStart);
for (const S of starts) console.log('出発点', S.seed, { steps: S.steps, simTime: S.simTime, biomass: S.biomass, lineages: S.lineages });
const plan: [string, number][] = [['myr', 4], ['year', 18]];
const conds = ['A', 'B', 'C', 'D'] as const, ms = [1, 2, 4, 8];
const rows: ReturnType<typeof runCase>[] = [];
for (const S of starts) for (const [tier, n] of plan) for (const cond of conds) for (const mut of [true, false]) for (const m of ms) {
  const r = runCase(S, tier, n, cond, m, mut);
  delete (r as { log?: unknown }).log;
  rows.push(r);
  console.log(JSON.stringify({ seed: S.seed, tier, cond, mut, m, ms: r.ms, biomass: r.biomass, born: r.born, ch4: r.ch4 }));
}
// 隣り合う分け方の差（m → 2m）
const adj = [] as Record<string, unknown>[];
for (const r of rows) {
  if (r.m === 8) continue;
  const q = rows.find(z => z.seed === r.seed && z.tier === r.tier && z.cond === r.cond && z.mut === r.mut && z.m === r.m * 2)!;
  adj.push({ seed: r.seed, tier: r.tier, cond: r.cond, mut: r.mut, pair: `${r.m}→${q.m}`,
    biomassRatio: ratio(q.biomass, r.biomass), dBiomass: rel(q.biomass, r.biomass), dBorn: q.born - r.born, dCH4: rel(q.ch4, r.ch4), dCO2: rel(q.co2, r.co2), dH2: rel(q.h2, r.h2),
    dExCO2: rel(q.acc.co2, r.acc.co2), dExCH4: rel(q.acc.ch4, r.acc.ch4), dExP: rel(q.acc.p, r.acc.p), dExBury: rel(q.acc.buryC, r.acc.buryC), dExH2: rel(q.acc.h2, r.acc.h2) });
}
const short = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(3)) : v]));
console.table(adj.map(short));
// 交換ごとの記録：cap-a・100 万年/秒・条件 C・変異あり、m = 1 と m = 4
const logs = [1, 4].map(m => { const r = runCase(starts[0], 'myr', 2, 'C', m, true, true); return { m, log: r.log }; });
fs.mkdirSync('docs/data', { recursive: true });
fs.writeFileSync(out, JSON.stringify({
  note: 'S12.20 結合の刻みの収束の切り分け（探索的。N=8・prebiotic・Λ=1e-14。A 固定環境・交換なし／B 固定環境・交換あり／C 環境を先に1刻み／D 環境も細分。biomassRatio = 細かい方 / 粗い方、dX = 対称の相対差 |a−b|/max(|a|,|b|)）',
  missingKeys: missing, // 交換に無かったキーの回数（0 として数えた。S12.21）
  starts: starts.map(S => ({ seed: S.seed, steps: S.steps, simTime: S.simTime, biomass: S.biomass, lineages: S.lineages })), rows, adjacent: adj, exchangeLog: logs
}, null, 1));
console.log('書き出し：', out);
