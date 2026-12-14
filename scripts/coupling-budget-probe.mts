/**
 * 生命の部分だけの刻みの非収束の原因の切り分け（S12.20、探索的な診断。科学計算は変えない：この実行の中だけで生命エンジンへの入力を差し替える）。
 * 条件 A（固定環境・交換なし・変異なし）、100 万年/秒、同じ 100 万年を m = 1, 2, 4, 8 回の life.step に分ける（生命の中の小刻み h = 31,250 年は全部で同じ 32 回）。
 * 生命の刻みごとに作り直される「1 刻みの予算」を 1 つずつ外して、隣り合う分け方の差が消えるかを見る：
 *   co2：1 刻みに取れる CO₂ を交換できる炭素の半分まで（co2Left = 0.5·co2Mol）
 *   p：1 刻みに取れる P を海の P の在庫まで（pLeft = pMol と、pCap の pLeft/pStart の倍率）
 *   h2：H₂ の上限の在庫の部分（大気の H₂ ÷ max(刻みの年数, 3 万年)）。外すと上限は各セルの供給の速さだけ
 *   h2tau（試し・外すのではなく置き換え）：在庫の部分を大気の H₂ ÷ 3 万年（刻みの長さによらない速さ）にする
 * 使い方：npx vite-node scripts/coupling-budget-probe.mts [種]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord } from '../src/sim/history';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { BIO_PARAMS } from '../src/life/biosphere';
import { LifeEngine, LIFE_DOMAIN_VERSION } from '../src/life/engine';
import { coupledStep } from '../src/runner/coupled-step';
import { restoreWorkerWorld } from '../src/workers/world-init';
import { stampRecordFromWorker } from '../src/storage/world-payload';

const seed = process.argv[2] ?? 'cap-a';
const myr = SPEEDS.find(s => s.id === 'myr')!;
const w0 = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: 8 });
const rec0 = newRecord(w0);
const base = restoreWorkerWorld(structuredClone(rec0), encodeFields(w0));
for (let h = 0; h < HYPOTHESES.length; h++) base.life!.setLambda(h, 1e-14);
for (let k = 0; k < 24; k++) { coupledStep(base.sim, base.life, myr.dt, true); if (k >= 7 && base.life!.bio.summary(false).lineages >= 3) break; }
const snap = structuredClone({ fields: encodeFields(base.sim.world), life: base.life!.encode(), simTime: base.sim.world.simTime, rng: base.sim.world.rng, params: base.sim.world.params });
const rec = structuredClone(rec0); stampRecordFromWorker(rec, snap);

const proto = LifeEngine.prototype as unknown as { bioEnv: (...a: unknown[]) => Record<string, unknown> };
const orig = proto.bioEnv;
const MUT0 = BIO_PARAMS.MUT_MAX;
function run(m: number, off: Set<string>) {
  proto.bioEnv = function (this: unknown, ...a: unknown[]) {
    const e = orig.apply(this, a);
    if (off.has('co2')) e.co2Mol = undefined;
    if (off.has('p')) e.pMol = undefined;
    if (off.has('h2')) e.h2Cap = Number.MAX_VALUE;
    if (off.has('h2tau')) { // 試し：在庫の部分を刻みの長さによらない速さ（大気の H₂ ÷ 3 万年）にする
      const inp = a[0] as { h2Outgas: number; atmH2Mol: number }, sup = e.h2Supply as Float64Array, area = e.area as Float64Array;
      let pot = 0; for (let c = 0; c < sup.length; c++) pot += sup[c] * area[c];
      e.h2Cap = Math.min(pot, inp.h2Outgas + inp.atmH2Mol / 3e4);
    }
    return e;
  };
  BIO_PARAMS.MUT_MAX = 0;
  const x = restoreWorkerWorld(structuredClone(rec), structuredClone(snap.fields), structuredClone(snap.life), LIFE_DOMAIN_VERSION);
  const inp = lifeInputs(x.sim);
  for (let k = 0; k < 4 * m; k++) { x.life!.step(myr.dt / m, inp); x.life!.drainExchange(); }
  proto.bioEnv = orig; BIO_PARAMS.MUT_MAX = MUT0;
  return x.life!.bio.summary(false).biomass;
}
const sets: string[][] = (process.argv[3] ?? '|co2|p|h2|co2+p|co2+p+h2|h2tau|h2tau+co2+p').split('|').map(s => (s ? s.split('+') : []));
for (const s of sets) {
  const b = [1, 2, 4, 8].map(m => run(m, new Set(s)));
  const r = b.slice(1).map((v, i) => (v / b[i]).toPrecision(3));
  console.log(JSON.stringify({ seed, off: s.join('+') || 'なし', biomass: b.map(v => Number(v.toPrecision(4))), ratio_1to2_2to4_4to8: r }));
}
