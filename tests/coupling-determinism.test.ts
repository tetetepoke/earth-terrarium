import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeFields, newRecord, physicsHash, type WorldlineRecord } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { SPEEDS } from '../src/sim/simulation';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { oxygenBudget } from '../src/query/oxygen-query';
import { advanceCoupled, coupledStep } from '../src/runner/coupled-step';
import { LongRun } from '../src/runner/long-run';
import { stampRecordFromWorker } from '../src/storage/world-payload';
import { LIFE_DOMAIN_VERSION } from '../src/life/engine';
import { restoreWorkerWorld, type WorkerWorld } from '../src/workers/world-init';

// S12.19（チャッピーの「S12.18 中間レビュー」項目1・2）：環境と生命の結合の区切りを計算の時刻にそろえた。
// 同じ種・同じ計算の刻み・同じ操作で、保存の頻度（なし・毎刻み・不規則）・一時停止と再開・実時間の区切り（Worker の処理の予算）・
// Worker と PC（LongRun）・実際の snapshot の経路の復元が、環境・生命・乱数・台帳・時刻をバイト単位で変えないことを確かめる。
// 生命誕生前だけでなく、繁殖・変異・水平伝播・環境との物質の交換が実際に起きた計算で比べる（Λ = 1e-14、種 cap-a、100 万年/秒）。

const LAMBDA = 1e-14;
const SEED = 'cap-a';
const myr = SPEEDS.find(s => s.id === 'myr')!;
const world = () => generateWorld(SEED, { ...presetById('prebiotic')!.params, gridResolution: 8 });
const b64 = (u: Uint8Array) => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');
const fieldsBytes = (f: Record<string, { data: Uint8Array }>) => Object.keys(f).sort().map(k => `${k}:${b64(f[k].data)}`).join('|');
/** 比べる状態の全部：時刻・環境の量（保存の全項目のバイト）・世界の乱数・生命の保存のバイト（台帳・記録・系統・乱数を含む）・生物圏の乱数 */
function state(x: WorkerWorld) {
  const w = x.sim.world;
  return { simTime: w.simTime, hash: physicsHash(w), env: fieldsBytes(encodeFields(w)), rng: JSON.stringify(w.rng), life: fieldsBytes(x.life!.encode()), lifeRng: JSON.stringify(x.life!.bio.rngState()) };
}
function fresh() {
  const w = world(), rec = newRecord(w);
  const x = restoreWorkerWorld(structuredClone(rec), encodeFields(w));
  for (let h = 0; h < HYPOTHESES.length; h++) x.life!.setLambda(h, LAMBDA); // 画面の lifeLambda と同じ操作（計算の前に 1 回）
  return { x, rec };
}
/** 画面の保存と同じ：Worker の snapshot を構造化複製で受け取り、記録に押して、Worker の復元と同じ手順（版つき）で戻す */
function saveAndRestore(x: WorkerWorld, rec: WorldlineRecord) {
  const snap = structuredClone({ fields: encodeFields(x.sim.world), life: x.life!.encode(), simTime: x.sim.world.simTime, rng: x.sim.world.rng, params: x.sim.world.params });
  const r = structuredClone(rec);
  stampRecordFromWorker(r, snap);
  return restoreWorkerWorld(structuredClone(r), snap.fields, snap.life, LIFE_DOMAIN_VERSION);
}
/** 画面が状態を送る・地点や系統樹を見る・酸素の収支を出すときに呼ぶ読み取りの処理（計算の中身を変えてはいけない） */
function readOnly(x: WorkerWorld) {
  const l = x.life!;
  for (let s = 0; s < 8; s++) l.displayField(s);
  for (let s = 100; s <= 112; s++) l.displayField(s); // 生命の表示の全チャンネル（S12.21 の生息域・系統の多様さを含む）
  l.lifeDisplayDiagnostics(); // S12.22：生命の表示の診断（読むだけ）
  l.stats(); l.pointInfo(3); l.bio.tree(); l.historyRows(); l.bio.historyRows(); l.encode();
  oxygenBudget(x.sim, l);
  x.sim.chemistry.stats(); x.sim.minerals.stats(); x.sim.thermal.stats(); x.sim.atmosphere.stats();
}

const STEPS = 8;
let ref: ReturnType<typeof state>[] = [];
const seen = { born: 0, lineages: 0, maxLineages: 0, exchange: 0 };

describe('環境と生命の結合の区切り（S12.19）', () => {
  beforeAll(() => {
    // 参照：保存なし・1 刻みずつ（毎刻みの状態を記録）
    const { x } = fresh();
    ref = [];
    for (let k = 0; k < STEPS; k++) {
      const before = x.sim.world.elements.slice();
      coupledStep(x.sim, x.life, myr.dt, true);
      ref.push(state(x));
      const sm = x.life!.bio.summary(false);
      seen.born = sm.born; seen.lineages = sm.lineages; seen.maxLineages = Math.max(seen.maxLineages, sm.lineages);
      let d = 0; for (let i = 0; i < before.length; i++) d += Math.abs(x.sim.world.elements[i] - before[i]);
      seen.exchange += d;
    }
  }, 300000);

  it('検査の前提：比べる計算で繁殖（系統の誕生）・複数の系統・環境との物質の交換が実際に起きている', () => {
    expect(seen.born).toBeGreaterThan(5);
    expect(seen.maxLineages).toBeGreaterThan(2);
    expect(seen.exchange).toBeGreaterThan(0);
  });

  it('処理の予算の区切り（1 回で全部・1 刻みずつ・3+5 刻み）と読み取りの処理を挟んでも、毎刻みの状態がバイト単位で同じ', () => {
    const a = fresh().x;
    advanceCoupled(a.sim, a.life, STEPS * myr.dt, myr.dt, Infinity, true);
    expect(state(a)).toEqual(ref[STEPS - 1]);
    const b = fresh().x;
    advanceCoupled(b.sim, b.life, 3 * myr.dt, myr.dt, Infinity, true); readOnly(b);
    expect(state(b)).toEqual(ref[2]);
    advanceCoupled(b.sim, b.life, 5.5 * myr.dt, myr.dt, Infinity, true); // 端数（0.5 刻み）は進めない
    expect(state(b)).toEqual(ref[STEPS - 1]);
    const c = fresh().x;
    for (let k = 0; k < STEPS; k++) { readOnly(c); advanceCoupled(c.sim, c.life, myr.dt, myr.dt, 0, true); readOnly(c); expect(state(c), `刻み ${k + 1}`).toEqual(ref[k]); }
  }, 300000);

  it('保存→復元を毎刻み・不規則（1・2・5 刻みの後）に挟んでも、毎刻みの状態がバイト単位で同じ', () => {
    let { x: e, rec } = fresh();
    for (let k = 0; k < STEPS; k++) { coupledStep(e.sim, e.life, myr.dt, true); e = saveAndRestore(e, rec); expect(state(e), `毎刻み ${k + 1}`).toEqual(ref[k]); }
    let { x: f, rec: rf } = fresh();
    for (let k = 0; k < STEPS; k++) {
      coupledStep(f.sim, f.life, myr.dt, true);
      if (k === 0 || k === 1 || k === 4) f = saveAndRestore(f, rf);
      expect(state(f), `不規則 ${k + 1}`).toEqual(ref[k]);
    }
  }, 300000);

  it('PC の長期計算（LongRun）と Worker の経路で、同じ刻みの状態が同じ（環境の量・生命のバイト）', () => {
    const r = LongRun.create({ preset: 'prebiotic', seed: SEED, dtYears: myr.dt / 31557600, N: 8, lambda: LAMBDA }, 'test');
    for (let k = 0; k < 3; k++) r.step();
    const ck = r.checkpoint();
    expect(physicsHash(r.world)).toBe(ref[2].hash);
    expect(fieldsBytes(ck.life)).toBe(ref[2].life);
  }, 300000);

  it('検査の感度：以前の Worker（生命を 2 刻みまとめて進める）だと、同じ刻みの状態が一致しない', () => {
    const o = fresh().x;
    for (let k = 0; k < 2; k++) {
      o.sim.stepGeo(myr.dt); o.sim.stepGeo(myr.dt);
      o.life!.step(2 * myr.dt, lifeInputs(o.sim)); o.sim.bioBurial = o.life!.alive; o.sim.applyLifeExchange(o.life!.drainExchange(), 2 * myr.dt / 31557600);
    }
    const s = state(o);
    expect(s.simTime).toBe(ref[3].simTime);
    expect(s.life).not.toBe(ref[3].life);
  }, 300000);
});

// ───────── 実際の Worker（src/workers/sim.worker.ts）：実時間の区切り・保存の時期・snapshot の経路の復元 ─────────
type Msg = { type: string; epoch: number; reqId?: number; simTime?: number; fields?: Record<string, { type: string; data: Uint8Array }>; life?: Record<string, { type: string; data: Uint8Array }>; rng?: WorldlineRecord['rng']; params?: WorldlineRecord['params'] };
describe('実際の Worker：実時間の区切りと保存の時期が結果を変えない（S12.19）', () => {
  const posted: Msg[] = [];
  const g = globalThis as unknown as { self?: unknown };
  const savedSelf = g.self;
  const fake: { postMessage: (m: never) => void; onmessage: ((e: { data: unknown }) => void) | null } = { postMessage: m => { posted.push(structuredClone(m)); }, onmessage: null }; // 本物の postMessage と同じく写しを渡す（rng・params は参照のままだと後の計算で変わる）
  beforeAll(async () => { g.self = fake; await import('../src/workers/sim.worker'); });
  afterAll(() => { g.self = savedSelf; });
  const send = (m: object) => fake.onmessage!({ data: m });
  let epoch = 10, reqId = 100;
  /** 1 つの地球を Worker で、決まった実時間の区切り（ms）で進め、saveAt が真の tick の後に snapshot を取って集める（計算の時刻 → snapshot） */
  function run(init: object, sliceMs: number[], saveAt: (tick: number) => boolean, ticks: number) {
    const e = ++epoch;
    send({ ...init, type: 'init', epoch: e });
    for (let h = 0; h < HYPOTHESES.length; h++) send({ type: 'lifeLambda', h, value: LAMBDA });
    send({ type: 'speed', epoch: e, id: 'myr' });
    const snaps = new Map<number, Msg>();
    for (let t = 0; t < ticks; t++) {
      vi.advanceTimersByTime(sliceMs[t % sliceMs.length]);
      if (saveAt(t)) { const id = ++reqId; send({ type: 'snapshot', reqId: id }); const s = posted.find(m => m.type === 'snapshot' && m.reqId === id)!; snaps.set(s.simTime!, s); }
    }
    return snaps;
  }
  const key = (s: Msg) => ({ env: fieldsBytes(s.fields!), life: fieldsBytes(s.life!), rng: JSON.stringify(s.rng) });

  it('実時間の区切り（1 刻みずつ・不規則に数刻みずつ）と保存の頻度（毎回・不規則）が違っても、同じ計算の時刻の保存が同じ。snapshot の経路で復元して続けても同じ', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); // 実時間を決める（Worker の tick と処理の予算）
    try {
    const w = world(), rec = newRecord(w);
    const init = { record: structuredClone(rec), fields: encodeFields(w) };
    // A：1 回の tick に 1 刻み（100 万年/秒・25 万年の刻み → 250 ms）、毎回保存
    const A = run(structuredClone(init), [250], () => true, STEPS + 1);
    // B：不規則な実時間（16 ms〜900 ms。1 回に 0〜3 刻み）、不規則に保存
    const B = run(structuredClone(init), [16, 900, 130, 610, 16, 16, 470], t => t % 3 === 1, 14);
    const common = [...B.keys()].filter(t => A.has(t) && t > 0);
    expect(common.length).toBeGreaterThanOrEqual(2);
    for (const t of common) expect(key(B.get(t)!), `時刻 ${t}`).toEqual(key(A.get(t)!));
    // 参照（保存なし・関数を直接呼ぶ）とも同じ
    let withRef = 0;
    for (const t of common) { const r0 = ref.find(s => s.simTime === t); if (r0) { withRef++; expect(fieldsBytes(B.get(t)!.life!)).toBe(r0.life); expect(fieldsBytes(B.get(t)!.fields!)).toBe(r0.env); } }
    expect(withRef).toBeGreaterThanOrEqual(1);
    // C：A の途中の snapshot から、画面と同じ手順（記録に押す → 版つきで init）で復元して続ける
    const t0 = [...A.keys()].sort((p, q) => p - q)[2];
    const s0 = A.get(t0)!;
    const r = structuredClone(rec);
    stampRecordFromWorker(r, { simTime: s0.simTime!, rng: s0.rng!, params: s0.params!, fields: s0.fields! });
    const C = run({ record: r, fields: s0.fields, life: s0.life, lifeVersion: LIFE_DOMAIN_VERSION }, [250], () => true, 4);
    const later = [...C.keys()].filter(t => A.has(t) && t > t0);
    expect(later.length).toBeGreaterThanOrEqual(2);
    for (const t of later) expect(key(C.get(t)!), `復元の後 ${t}`).toEqual(key(A.get(t)!));
    } finally { send({ type: 'halt', epoch: ++epoch }); vi.useRealTimers(); }
  }, 600000);
});
