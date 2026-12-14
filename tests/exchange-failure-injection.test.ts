import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeFields, newRecord, physicsHash, type WorldlineRecord } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { HYPOTHESES } from '../src/life/hypotheses';
import { LifeEngine, LIFE_DOMAIN_VERSION } from '../src/life/engine';
import { stampRecordFromWorker, worldFromPayload } from '../src/storage/world-payload';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import { Simulation } from '../src/sim/simulation';
import { runJob, errorWithin, pcLogSink, type Job, type PcConfig, type JobStatus } from '../pc/earth-pc-dropbox';
import { MemoryBackend } from './memory-backend';

// S12.26（チャッピーの「S12.25 中間レビュー」項目1）：失敗の注入。
// 生命エンジンの 1 刻み（life.step）で生命の状態が先に進んだ後に、生命 → 環境の交換を不正にして拒否させる（InvalidLifeExchange）。
// 実際の Worker（src/workers/sim.worker.ts）と実際の PC 計算（pc/earth-pc-dropbox.ts の runJob、保存先は模擬の Dropbox）で、
//  - 失敗の後の保存（Worker の snapshot：手動保存・自動保存・エクスポートは画面の captureState がこれを使う）・PC の手動保存・最後の保存が、壊れた状態を保存しない
//  - 再開（Worker の速さの再指示・PC の続きの計算）が壊れた状態を正常として扱わない
//  - 最後の正常な保存から、同じ種・同じ刻みで復元して続けると、失敗を注入しない対照とバイト単位で同じ
// を確かめる。正常な対照（注入なし）も同じ手順で走らせる。
// 注意：画面（main.ts）の DOM の保存操作そのものは実行していない（Worker の snapshot の lifeLost を captureState が例外にする 1 行に頼る）。

/** LifeEngine.drainExchange を包み、arm の後の n 回目の呼び出し（生命の 1 刻みの後）だけ、本物の交換を受け取ってから orgC を NaN にして返す */
function injectAt(n: number) {
  const orig = LifeEngine.prototype.drainExchange;
  let calls = 0, fired = 0;
  const spy = vi.spyOn(LifeEngine.prototype, 'drainExchange').mockImplementation(function (this: LifeEngine) {
    const ex = orig.call(this);           // 生命の側の溜めた交換は、ここで取り出されて 0 に戻る（生命の状態は先に進んでいる）
    if (++calls === n) { fired++; return { ...ex, orgC: NaN }; }
    return ex;
  });
  return { spy, fired: () => fired };
}
/**
 * S12.27（チャッピー S12.26 項目1）：検証を通った後の適用の途中の失敗。n 回目の applyLifeExchangeInner（入口の検証の後）で、
 * 状態へ反映した後・最後の updateTau の所で例外を投げる（環境の状態は途中まで変わる）。message は例外の理由（空文字も試す）
 */
function injectMidAt(n: number, message: string) {
  const proto = Simulation.prototype as unknown as { applyLifeExchangeInner: (...a: unknown[]) => unknown };
  const orig = proto.applyLifeExchangeInner;
  let calls = 0, fired = 0;
  const spy = vi.spyOn(proto, 'applyLifeExchangeInner').mockImplementation(function (this: Simulation, ...a: unknown[]) {
    if (++calls !== n) return orig.apply(this, a);
    fired++;
    const chem = this.chemistry as unknown as { updateTau: () => void }, keep = chem.updateTau;
    chem.updateTau = () => { throw new Error(message); };
    try { return orig.apply(this, a); } finally { chem.updateTau = keep; }
  });
  return { spy, fired: () => fired };
}
type Mode = { name: string; inject: (n: number) => { spy: { mockRestore: () => void }; fired: () => number }; msg: RegExp };
const MODES: Mode[] = [
  { name: '入口の拒否（状態を変えない）', inject: n => injectAt(n), msg: /交換が不正/ },
  { name: '適用の途中の失敗（状態は途中まで変わる・理由は空）', inject: n => injectMidAt(n, ''), msg: /適用の途中で失敗.*理由の無い例外/s },
];
afterEach(() => { vi.restoreAllMocks(); });

const b64 = (u: Uint8Array) => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');
const fieldsBytes = (f: Record<string, { data: Uint8Array }>) => Object.keys(f).sort().map(k => `${k}:${b64(f[k].data)}`).join('|');

// ───────── 実際の Worker ─────────
type Msg = { type: string; epoch: number; reqId?: number; simTime?: number; where?: string; message?: string; lifeLost?: string; fields?: Record<string, { type: string; data: Uint8Array }>; life?: Record<string, { type: string; data: Uint8Array }>; rng?: WorldlineRecord['rng']; params?: WorldlineRecord['params'] };
describe('失敗の注入：実際の Worker（S12.26）', () => {
  const posted: Msg[] = [];
  const g = globalThis as unknown as { self?: unknown };
  const savedSelf = g.self;
  const fake: { postMessage: (m: never) => void; onmessage: ((e: { data: unknown }) => void) | null } = { postMessage: m => { posted.push(structuredClone(m)); }, onmessage: null };
  beforeAll(async () => { g.self = fake; await import('../src/workers/sim.worker'); });
  afterAll(() => { g.self = savedSelf; });
  const send = (m: object) => fake.onmessage!({ data: m });
  let epoch = 10, reqId = 100;
  const LAMBDA = 1e-14;
  const start = (init: object) => {
    const e = ++epoch;
    send({ ...init, type: 'init', epoch: e });
    for (let h = 0; h < HYPOTHESES.length; h++) send({ type: 'lifeLambda', h, value: LAMBDA });
    send({ type: 'speed', epoch: e, id: 'myr' });
    return e;
  };
  /** 1 tick（250 ms＝100 万年/秒で 25 万年の 1 刻み）進めて snapshot を取る */
  const tickSnap = () => { vi.advanceTimersByTime(250); const id = ++reqId; send({ type: 'snapshot', reqId: id }); return posted.find(m => m.type === 'snapshot' && m.reqId === id)!; };
  const key = (s: Msg) => ({ env: fieldsBytes(s.fields!), life: fieldsBytes(s.life!), rng: JSON.stringify(s.rng) });

  for (const mode of MODES) it(`${mode.name}：以後の snapshot は lifeLost で生命が無い（保存させない）。速さの再指示でも同じ。最後の正常な snapshot から復元すると対照と同じ`, () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const w = generateWorld('fi-w', { ...presetById('prebiotic')!.params, gridResolution: 8 }), rec = newRecord(w);
      const init = { record: structuredClone(rec), fields: encodeFields(w) };
      // 正常な対照 A：注入なし
      start(structuredClone(init));
      const A: Msg[] = [];
      for (let t = 0; t < 8; t++) A.push(tickSnap());
      expect(A.every(s => !s.lifeLost && s.life)).toBe(true);
      // B：同じ初期条件で、4 回目の交換（4 刻み目）を不正にする
      const inj = mode.inject(4);
      const e = start(structuredClone(init));
      const errBefore = posted.length;
      const B: Msg[] = [];
      for (let t = 0; t < 6; t++) B.push(tickSnap());
      expect(inj.fired()).toBe(1);
      const k = B.findIndex(s => !!s.lifeLost);
      expect(k).toBeGreaterThanOrEqual(1);
      // 失敗の前の保存は対照と同じ（注入は失敗の刻みまで何も変えない）
      for (let t = 0; t < k; t++) { expect(B[t].simTime).toBe(A[t].simTime); expect(key(B[t])).toEqual(key(A[t])); }
      // 失敗の知らせ（生命エンジンのエラー：交換の不正）が画面へ届く
      const errs = posted.slice(errBefore).filter(m => m.type === 'error' && m.where === 'life' && m.epoch === e);
      expect(errs.length).toBe(1);
      expect(errs[0].message).toMatch(mode.msg);
      // 失敗の後の snapshot はすべて lifeLost・生命の領域なし（画面の captureState が例外にして、手動保存・自動保存・エクスポートをしない）
      for (let t = k; t < B.length; t++) { expect(B[t].lifeLost).toMatch(/保存できません/); expect(B[t].life).toBeUndefined(); }
      // 再開（同じ世代で速さを指示し直す）：生命は止まったまま、保存は拒否のまま
      send({ type: 'speed', epoch: e, id: 'myr' });
      for (let t = 0; t < 2; t++) { const s = tickSnap(); expect(s.lifeLost).toBeTruthy(); expect(s.life).toBeUndefined(); }
      inj.spy.mockRestore();
      // C：最後の正常な snapshot（B[k-1]）から、画面と同じ手順（記録に押す → 版つきで init）で復元して続ける → 対照 A と同じ
      const s0 = B[k - 1], r = structuredClone(rec);
      stampRecordFromWorker(r, { simTime: s0.simTime!, rng: s0.rng!, params: s0.params!, fields: s0.fields! });
      start({ record: r, fields: s0.fields, life: s0.life, lifeVersion: LIFE_DOMAIN_VERSION });
      let compared = 0;
      const byTime = new Map(A.map(s => [s.simTime!, s]));
      for (let t = 0; t < 8; t++) { const s = tickSnap(); expect(s.lifeLost).toBeUndefined(); const a = byTime.get(s.simTime!); if (a && s.simTime! > s0.simTime!) { expect(key(s), `復元の後 ${s.simTime}`).toEqual(key(a)); compared++; } }
      expect(compared).toBeGreaterThanOrEqual(3);
    } finally {
      // 止めた後、待っている tick を 1 回走らせて Worker の timer を空にする（偽の時計を作り直すと、前の時計の timer は永久に発火しないため。テストの都合）
      send({ type: 'halt', epoch: ++epoch }); vi.advanceTimersByTime(50); vi.useRealTimers();
    }
  }, 600000);
});

// ───────── 実際の PC 計算（runJob・模擬の Dropbox） ─────────
describe('失敗の注入：実際の PC 計算（S12.26）', () => {
  const cfg: PcConfig = { appKey: 'test', deviceId: 'pc-fi', cpuPercent: 100, memoryMB: 8192, autosaveMinutes: 1e9, snapshotEvery: 6, maxUnsavedMinutes: 60, jobs: [] };
  const T = 2e6; // 25 万年の刻みで 8 刻み
  /** 2 刻みの後に手動保存、5 刻みの後にも手動保存を指示する操作（失敗が 4 刻み目なら、2 回目の保存は壊れた後になる） */
  const saves = () => { let it = 0; const at = new Set([2, 5]); return { next: () => { if (at.has(it)) { at.delete(it); return { type: 'save' as const }; } it++; return null; } }; };
  async function latest(b: MemoryBackend, id: string) {
    const viewer = new CloudSaveEngine({ deviceId: 'phone', deviceLabel: 'iPhone' });
    viewer.setBackend(b);
    const r = await viewer.openReadOnly(id);
    const p = worldFromPayload(r.payload);
    return { simTime: p.world.simTime, hash: physicsHash(p.world), life: fieldsBytes(p.lifeFields!), seq: r.seq };
  }

  for (const mode of MODES) it(`${mode.name}：保存せずに止まり（手動保存・最後の保存もしない）、印を外す（途中の失敗では印の解除の失敗も注入し、知らせを確認）。最後の正常な保存から同じ種・刻みで続けると、注入しない対照と同じ`, async () => {
    const mid = mode !== MODES[0];
    const job = (): Job => ({ name: 'fi', worldId: null, preset: 'prebiotic', seed: 'fi-pc', targetYears: T, speed: 'myr' });
    // 正常な対照：注入なし
    const bA = new MemoryBackend(); let idA = '';
    const stA = await runJob(job(), cfg, bA, () => {}, saves(), id => { idA = id; });
    expect(stA.state).toBe('done');
    const ctrl = await latest(bA, idA);
    expect(ctrl.simTime).toBeGreaterThanOrEqual(T);
    // 注入：4 刻み目の交換を不正にする
    const bB = new MemoryBackend(); let idB = '';
    const inj = mode.inject(4);
    // 途中の失敗では、止まるときの close（印の解除）も失敗させる（S12.27：黙って捨てずに知らせる）
    const closeSpy = mid ? vi.spyOn(CloudSaveEngine.prototype, 'close').mockRejectedValueOnce(new Error('注入した印の解除の失敗')) : null;
    const statuses: JobStatus[] = [];
    const stB = await runJob(job(), cfg, bB, s => statuses.push(s), saves(), id => { idB = id; });
    expect(inj.fired()).toBe(1);
    expect(stB.state).toBe('error');
    expect(stB.message).toMatch(/保存せずに停止/);
    expect(stB.message).toMatch(mode.msg);
    if (mid) { expect(closeSpy!).toHaveBeenCalledTimes(1); expect(stB.message).toMatch(/印（ロック）を外せたか確認できませんでした：注入した印の解除の失敗/); closeSpy!.mockRestore(); }
    else expect(stB.message).not.toMatch(/確認できませんでした/);
    // 失敗の後の保存（5 刻み後の手動保存・最後の保存）はしていない：保存先の最新は 2 刻み後の正常な保存
    const last = await latest(bB, idB);
    expect(last.simTime).toBe(5e5);
    // 保存の完了の知らせ（同じ知らせが状態とともに続くので、変わり目を数える）は開始時と 2 刻み後の 2 回だけ
    expect(statuses.filter((s, i) => s.message.startsWith('保存しました') && statuses[i - 1]?.message !== s.message).length).toBe(2);
    inj.spy.mockRestore();
    // 入口の拒否：印は外れている（別の PC が取り上げ（takeOver）なしで開ける）。途中の失敗：解除に失敗したので印が残り、取り上げなしでは開けない（知らせのとおり）
    const other = new CloudSaveEngine({ deviceId: 'pc-other', deviceLabel: '別の PC', isOnline: () => true });
    other.setBackend(bB); other.setAutoSave(false);
    if (mid) await expect(other.open(idB)).rejects.toBeTruthy();
    else { await expect(other.open(idB)).resolves.toBeTruthy(); await other.close(); }
    // 再開：最後の正常な保存から、同じ種・刻みで目標まで → 対照と同じ（環境の全項目のハッシュ・生命の保存のバイト）
    const stC = await runJob({ ...job(), worldId: idB }, cfg, bB, () => {}, { next: () => null }, () => {});
    expect(stC.state).toBe('done');
    const res = await latest(bB, idB);
    expect(res.simTime).toBe(ctrl.simTime);
    expect(res.hash).toBe(ctrl.hash);
    expect(res.life).toBe(ctrl.life);
  }, 600000);
});

// ───────── S12.28（チャッピー S12.27 項目2）：PC の失敗の全経路を同じガード（broken を先に立てる）で閉じる ─────────
describe('PC 計算：健康診断の異常・保存の前の検査の異常・文字列化できない例外（S12.28）', () => {
  const cfg: PcConfig = { appKey: 'test', deviceId: 'pc-fi2', cpuPercent: 100, memoryMB: 8192, autosaveMinutes: 1e9, snapshotEvery: 6, maxUnsavedMinutes: 60, jobs: [] };
  const job = (seed: string, T: number): Job => ({ name: 'fi2', worldId: null, preset: 'prebiotic', seed, targetYears: T, speed: 'myr' });
  const saves = () => { let it = 0; const at = new Set([2, 5]); return { next: () => { if (at.has(it)) { at.delete(it); return { type: 'save' as const }; } it++; return null; } }; };
  async function latestTime(b: MemoryBackend, id: string) {
    const viewer = new CloudSaveEngine({ deviceId: 'phone', deviceLabel: 'iPhone' });
    viewer.setBackend(b);
    return worldFromPayload((await viewer.openReadOnly(id)).payload).world.simTime;
  }
  /** n 回目の交換の後に、地表温度を NaN にする（数値の異常の注入。交換そのものは成功） */
  function nanAfterExchange(n: number) {
    const orig = Simulation.prototype.applyLifeExchange;
    let calls = 0;
    return vi.spyOn(Simulation.prototype, 'applyLifeExchange').mockImplementation(function (this: Simulation, ...a: Parameters<Simulation['applyLifeExchange']>) {
      const r = orig.apply(this, a);
      if (++calls === n) this.world.surfaceTemperature[0] = NaN;
      return r;
    });
  }

  it('約 20 刻みごとの健康診断の異常：broken を先に立ててから印を外す。close の中の保留中の保存（provider の呼び出し）も拒否され、close の失敗は知らせる。異常な状態は保存しない', async () => {
    const b = new MemoryBackend(); let id = '';
    nanAfterExchange(20); // 20 刻み目（健康診断の刻み）
    const providerResults: string[] = [];
    vi.spyOn(CloudSaveEngine.prototype, 'close').mockImplementationOnce(async function (this: CloudSaveEngine) {
      // close が待つ保留中の保存が provider を呼ぶ場合の模擬（以前は broken が立っていないので異常な状態の payload が作られえた）
      try { await (this as unknown as { provider: () => Promise<unknown> }).provider(); providerResults.push('payload を作った'); }
      catch (e) { providerResults.push((e as Error).message); }
      throw new Error('注入した印の解除の失敗');
    });
    const st = await runJob(job('fi-health', 6e6), cfg, b, () => {}, saves(), x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/計算の異常のため安全に停止しました.*温度が数値でなくなりました/s);
    expect(providerResults).toEqual([expect.stringMatching(/状態が壊れているので保存しません：温度が数値でなくなりました/)]);
    expect(st.message).toMatch(/印（ロック）を外せたか確認できませんでした：注入した印の解除の失敗/);
    expect(await latestTime(b, id)).toBe(1.25e6); // 5 刻み後の手動保存が最後（異常の後は保存していない）
  }, 600000);

  it('保存の前の検査の異常（手動保存の直前に温度が NaN）：保存せず broken にして、次の刻みの前に止める（最後の保存もしない）', async () => {
    const b = new MemoryBackend(); let id = '';
    nanAfterExchange(5); // 5 刻み目の後（その直後が 2 回目の手動保存）
    const st = await runJob(job('fi-presave', 2e6), cfg, b, () => {}, saves(), x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/計算の異常のため保存せずに停止しました.*保存の前の検査の異常：温度が数値でなくなりました/s);
    expect(st.simTime).toBe(1.25e6);
    expect(await latestTime(b, id)).toBe(5e5);
  }, 600000);

  it('理由を文字列にできない例外（message の getter が例外）でも止まり、保存しない', async () => {
    const b = new MemoryBackend(); let id = '';
    const orig = Simulation.prototype.applyLifeExchange;
    let calls = 0;
    vi.spyOn(Simulation.prototype, 'applyLifeExchange').mockImplementation(function (this: Simulation, ...a: Parameters<Simulation['applyLifeExchange']>) {
      if (++calls === 4) { const e = new Error('x'); Object.defineProperty(e, 'message', { get() { throw new Error('getter の失敗'); } }); throw e; }
      return orig.apply(this, a);
    });
    const st = await runJob(job('fi-evil', 2e6), cfg, b, () => {}, saves(), x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/保存せずに停止しました.*理由を文字列にできない例外（Error）/s);
    expect(await latestTime(b, id)).toBe(5e5);
  }, 600000);
});

// ───────── S12.29（チャッピー S12.28 項目2）：保存の前の検査の例外・NaN・provider の経路・知らせの例外・正常終了の close の失敗 ─────────
describe('PC 計算：保存の前の検査の fail-closed・知らせの例外・close の失敗（S12.29）', () => {
  const cfg: PcConfig = { appKey: 'test', deviceId: 'pc-fi3', cpuPercent: 100, memoryMB: 8192, autosaveMinutes: 1e9, snapshotEvery: 6, maxUnsavedMinutes: 60, jobs: [] };
  const job = (seed: string, T: number): Job => ({ name: 'fi3', worldId: null, preset: 'prebiotic', seed, targetYears: T, speed: 'myr' });
  /** it 回目の刻みの前に手動保存を 1 回指示する */
  const saveAt = (...at: number[]) => { let it = 0; const s = new Set(at); return { next: () => { if (s.has(it)) { s.delete(it); return { type: 'save' as const }; } it++; return null; } }; };
  async function latestTime(b: MemoryBackend, id: string) {
    const viewer = new CloudSaveEngine({ deviceId: 'phone', deviceLabel: 'iPhone' });
    viewer.setBackend(b);
    return worldFromPayload((await viewer.openReadOnly(id)).payload).world.simTime;
  }
  /** n 回目の交換の後から、LifeEngine.conservationError を bad（例外 or 値）にする */
  function badLifeCheckAfter(n: number, bad: () => number) {
    const orig = Simulation.prototype.applyLifeExchange, origC = LifeEngine.prototype.conservationError;
    let calls = 0, on = false;
    vi.spyOn(Simulation.prototype, 'applyLifeExchange').mockImplementation(function (this: Simulation, ...a: Parameters<Simulation['applyLifeExchange']>) {
      const r = orig.apply(this, a); if (++calls === n) on = true; return r;
    });
    vi.spyOn(LifeEngine.prototype, 'conservationError').mockImplementation(function (this: LifeEngine) { return on ? bad() : origC.call(this); });
  }
  const unlocked = async (b: MemoryBackend, id: string) => {
    const other = new CloudSaveEngine({ deviceId: 'pc-other3', deviceLabel: '別の PC', isOnline: () => true });
    other.setBackend(b); other.setAutoSave(false);
    await other.open(id); await other.close();
  };

  it('検査そのものの例外（conservationError が例外）：broken にして止まり、保存しない（既存の正常な保存は上書きしない）', async () => {
    const b = new MemoryBackend(); let id = '';
    badLifeCheckAfter(2, () => { throw new Error('注入した検査の例外'); });
    const st = await runJob(job('fi3-throw', 1e6), cfg, b, () => {}, saveAt(2), x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/保存せずに停止しました.*保存の前の検査の異常：検査の例外：注入した検査の例外/s);
    expect(await latestTime(b, id)).toBe(0); // 開始時の保存のまま
    await unlocked(b, id);
  }, 600000);

  it('検査の値が NaN（生命の保存の誤差）：拒否して止まる（以前は lifeErr > 1e-6 が NaN を通した）', async () => {
    const b = new MemoryBackend(); let id = '';
    badLifeCheckAfter(2, () => NaN);
    const st = await runJob(job('fi3-nan', 1e6), cfg, b, () => {}, saveAt(2), x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/保存の前の検査の異常：生命エンジンの元素の保存の誤差 NaN/);
    expect(await latestTime(b, id)).toBe(0);
  }, 600000);

  it('provider の経路：save の検査を通った後に状態が壊れても、provider の中の検査で拒否し、broken にして止まる', async () => {
    const b = new MemoryBackend(); let id = '';
    // 2 回目の markDirty（手動保存の save の検査の後・engine.save の直前）で生命の検査を NaN にする
    const origC = LifeEngine.prototype.conservationError, origM = CloudSaveEngine.prototype.markDirty;
    let marks = 0, on = false;
    vi.spyOn(CloudSaveEngine.prototype, 'markDirty').mockImplementation(function (this: CloudSaveEngine) { if (++marks === 2) on = true; return origM.call(this); });
    vi.spyOn(LifeEngine.prototype, 'conservationError').mockImplementation(function (this: LifeEngine) { return on ? NaN : origC.call(this); });
    const statuses: JobStatus[] = [];
    const st = await runJob(job('fi3-prov', 1e6), cfg, b, s => statuses.push(s), saveAt(2), x => { id = x; });
    expect(statuses.some(s => /保存の前の検査で異常が見つかったため手動保存をしませんでした：.*異常な状態なので保存しません/.test(s.message))).toBe(true);
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/保存せずに停止しました.*保存の前の検査の異常：生命エンジンの元素の保存の誤差 NaN/s);
    expect(await latestTime(b, id)).toBe(0);
  }, 600000);

  it('停止の知らせ（onStatus）が例外を投げても close を試し、close の失敗は状態に残す（runJob は例外を出さない）', async () => {
    const b = new MemoryBackend(); let id = '';
    badLifeCheckAfter(2, () => NaN);
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close').mockRejectedValueOnce(new Error('注入した印の解除の失敗'));
    const st = await runJob(job('fi3-emit', 1e6), cfg, b, s => { if (s.state === 'error') throw new Error('注入した知らせの例外'); }, saveAt(2), x => { id = x; });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/保存の前の検査の異常.*\n⚠️ 保存先の印（ロック）を外せたか確認できませんでした：注入した印の解除の失敗/s);
    expect(await latestTime(b, id)).toBe(0);
  }, 600000);

  it('知らせが例外でも close 自体は成功すれば印は外れる', async () => {
    const b = new MemoryBackend(); let id = '';
    badLifeCheckAfter(2, () => NaN);
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close');
    const st = await runJob(job('fi3-emit2', 1e6), cfg, b, s => { if (s.state === 'error') throw new Error('注入した知らせの例外'); }, saveAt(2), x => { id = x; });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(st.state).toBe('error');
    closeSpy.mockRestore();
    await unlocked(b, id);
  }, 600000);

  it('正常な終了の close の失敗を黙殺しない（state は done、message に警告）', async () => {
    const b = new MemoryBackend(); let id = '';
    vi.spyOn(CloudSaveEngine.prototype, 'close').mockRejectedValueOnce(new Error('注入した正常終了の解除の失敗'));
    const st = await runJob(job('fi3-done', 5e5), cfg, b, () => {}, { next: () => null }, x => { id = x; });
    expect(st.state).toBe('done');
    expect(st.message).toMatch(/目標の年代まで計算しました\n⚠️ 保存先の印（ロック）を外せたか確認できませんでした：注入した正常終了の解除の失敗/);
    expect(await latestTime(b, id)).toBe(5e5);
  }, 600000);
});

// ───────── S12.30（チャッピー S12.29 項目3）：runJob の全経路の try/finally・close 1 回・知らせの例外・開始時/最後の保存の失敗・有限かつ非負 ─────────
describe('PC 計算：全経路の try/finally・close 1 回・開始時/最後の保存の失敗・誤差の有限かつ非負（S12.30）', () => {
  const cfg: PcConfig = { appKey: 'test', deviceId: 'pc-fi4', cpuPercent: 100, memoryMB: 8192, autosaveMinutes: 1e9, snapshotEvery: 6, maxUnsavedMinutes: 60, jobs: [] };
  const job = (seed: string, T: number): Job => ({ name: 'fi4', worldId: null, preset: 'prebiotic', seed, targetYears: T, speed: 'myr' });
  const saveAt = (...at: number[]) => { let it = 0; const s = new Set(at); return { next: () => { if (s.has(it)) { s.delete(it); return { type: 'save' as const }; } it++; return null; } }; };
  async function latestTime(b: MemoryBackend, id: string) {
    const viewer = new CloudSaveEngine({ deviceId: 'phone', deviceLabel: 'iPhone' });
    viewer.setBackend(b);
    return worldFromPayload((await viewer.openReadOnly(id)).payload).world.simTime;
  }
  const unlocked = async (b: MemoryBackend, id: string) => {
    const other = new CloudSaveEngine({ deviceId: 'pc-other4', deviceLabel: '別の PC', isOnline: () => true });
    other.setBackend(b); other.setAutoSave(false);
    await other.open(id); await other.close();
  };

  it('errorWithin：有限かつ非負かつ許容以下だけ合格（−∞・負・NaN・+∞ は不合格）', () => {
    for (const x of [-Infinity, -1e-12, NaN, Infinity, 2e-6]) expect(errorWithin(x, 1e-6)).toBe(false);
    for (const x of [0, 1e-9, 1e-6]) expect(errorWithin(x, 1e-6)).toBe(true);
  });

  it('生命の保存の誤差が −∞：以前は !(x <= 1e-6) を通したが、拒否して止まる', async () => {
    const b = new MemoryBackend(); let id = '';
    const origA = Simulation.prototype.applyLifeExchange, origC = LifeEngine.prototype.conservationError;
    let calls = 0;
    vi.spyOn(Simulation.prototype, 'applyLifeExchange').mockImplementation(function (this: Simulation, ...a: Parameters<Simulation['applyLifeExchange']>) { calls++; return origA.apply(this, a); });
    vi.spyOn(LifeEngine.prototype, 'conservationError').mockImplementation(function (this: LifeEngine) { return calls >= 2 ? -Infinity : origC.call(this); });
    const st = await runJob(job('fi4-neg', 1e6), cfg, b, () => {}, saveAt(2), x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/保存の前の検査の異常：生命エンジンの元素の保存の誤差 -Infinity/);
    expect(await latestTime(b, id)).toBe(0);
    await unlocked(b, id);
  }, 600000);

  it('正常な経路の知らせ（onStatus）の例外：runJob は例外を出さず error を返し、close は 1 回、印は外れる', async () => {
    const b = new MemoryBackend(); let id = '';
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close');
    const st = await runJob(job('fi4-emit', 1e6), cfg, b, s => { if (s.state === 'running' && s.simTime > 0) throw new Error('注入した正常時の知らせの例外'); }, { next: () => null }, x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/エラーで停止しました.*予期しない例外：状態の知らせの失敗：注入した正常時の知らせの例外/s);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    closeSpy.mockRestore();
    expect(await latestTime(b, id)).toBe(0);
    await unlocked(b, id);
  }, 600000);

  it('保存の成功の後の知らせの例外を「保存できませんでした」と扱わない（保存は残り、停止・close 1 回）', async () => {
    const b = new MemoryBackend(); let id = '';
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close');
    const statuses: JobStatus[] = [];
    const st = await runJob(job('fi4-emit2', 1e6), cfg, b, s => { statuses.push(s); if (s.message === '保存しました（手動）' && s.simTime > 0) throw new Error('注入した保存後の知らせの例外'); }, saveAt(2), x => { id = x; });
    expect(st.state).toBe('error');
    expect(statuses.some(s => /保存できませんでした/.test(s.message))).toBe(false);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    closeSpy.mockRestore();
    expect(await latestTime(b, id)).toBeGreaterThan(0); // 手動保存は成功している
    await unlocked(b, id);
  }, 600000);

  it('開始時の保存の検査の異常：stopBroken で止まり（runJob の外へ例外を出さない）、何も保存しない', async () => {
    const b = new MemoryBackend(); let id = '';
    vi.spyOn(LifeEngine.prototype, 'conservationError').mockReturnValue(NaN);
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close');
    const st = await runJob(job('fi4-init', 1e6), cfg, b, () => {}, { next: () => null }, x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/開始時の保存の前の検査で異常.*Dropbox にはまだ保存していません.*生命エンジンの元素の保存の誤差 NaN/s);
    expect(id).toBe('');
    expect(closeSpy).toHaveBeenCalledTimes(1);
  }, 600000);

  it('開始時の保存の通信の失敗：error で止まり、まだ保存が無いことを知らせる', async () => {
    const b = new MemoryBackend(); let id = '';
    vi.spyOn(CloudSaveEngine.prototype, 'save').mockRejectedValueOnce(new Error('注入した開始時の通信の失敗'));
    const st = await runJob(job('fi4-init2', 1e6), cfg, b, () => {}, { next: () => null }, x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/最初の保存を確認できなかったため停止しました（Dropbox に保存されたかどうかは確認できていません.*）：注入した開始時の通信の失敗/);
    expect(id).toBe('');
  }, 600000);

  it('最後の保存の通信の失敗：done で上書きせず error、Dropbox に残るのは前回の保存まで、close 1 回・印は外れる', async () => {
    const b = new MemoryBackend(); let id = '';
    const origS = CloudSaveEngine.prototype.save;
    let n = 0;
    vi.spyOn(CloudSaveEngine.prototype, 'save').mockImplementation(function (this: CloudSaveEngine, ...a: Parameters<CloudSaveEngine['save']>) {
      if (++n === 2) return Promise.reject(new Error('注入した最後の保存の通信の失敗'));
      return origS.apply(this, a);
    });
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close');
    const st = await runJob(job('fi4-final', 5e5), cfg, b, () => {}, { next: () => null }, x => { id = x; });
    expect(n).toBe(2);
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/最後の保存を確認できませんでした（Dropbox に残っているのは.*の保存か、今回の保存です。.*）：注入した最後の保存の通信の失敗/);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    closeSpy.mockRestore(); vi.restoreAllMocks();
    expect(await latestTime(b, id)).toBe(0);
    await unlocked(b, id);
  }, 600000);
});

// ───────── S12.31（チャッピー S12.30 項目1）：保存の確定と通知・記録の分離・応答の喪失 ─────────
describe('PC 計算：保存の確定と通知・記録の分離・リモート確定後の応答の喪失（S12.31）', () => {
  const cfg: PcConfig = { appKey: 'test', deviceId: 'pc-fi5', cpuPercent: 100, memoryMB: 8192, autosaveMinutes: 1e9, snapshotEvery: 6, maxUnsavedMinutes: 60, jobs: [] };
  const job = (seed: string, T: number): Job => ({ name: 'fi5', worldId: null, preset: 'prebiotic', seed, targetYears: T, speed: 'myr' });
  const viewer = (b: MemoryBackend) => { const v = new CloudSaveEngine({ deviceId: 'phone', deviceLabel: 'iPhone' }); v.setBackend(b); return v; };
  // 保存の有無は runJob の報告から断定せず、別の端末で読み直して確かめる
  async function reread(b: MemoryBackend) {
    const v = viewer(b);
    const ws = await v.listWorlds();
    if (ws.length === 0) return { worlds: 0, simTime: null as number | null, id: null as string | null };
    const id = ws[0].worldId;
    return { worlds: ws.length, simTime: worldFromPayload((await v.openReadOnly(id)).payload).world.simTime, id };
  }
  const unlocked = async (b: MemoryBackend, id: string) => {
    const other = new CloudSaveEngine({ deviceId: 'pc-other5', deviceLabel: '別の PC', isOnline: () => true });
    other.setBackend(b); other.setAutoSave(false);
    await other.open(id); await other.close();
  };
  // Dropbox 側では保存を確定させ、応答だけ失わせる（engine.save は確定の後に例外を出す）
  const loseAfterCommit = (which: number) => {
    const origS = CloudSaveEngine.prototype.save; let n = 0;
    vi.spyOn(CloudSaveEngine.prototype, 'save').mockImplementation(async function (this: CloudSaveEngine, ...a: Parameters<CloudSaveEngine['save']>) {
      await origS.apply(this, a);
      if (++n === which) throw new Error('注入した応答の喪失（Dropbox では確定済み）');
    });
    return () => n;
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('初回保存の後の onWorldId の例外：保存失敗として扱わず、確定済みの地球は残り、worldId は状態に残る・close 1 回', async () => {
    const b = new MemoryBackend();
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close');
    const statuses: JobStatus[] = [];
    const st = await runJob(job('fi5-wid', 5e5), cfg, b, s => { statuses.push(s); }, { next: () => null }, () => { throw new Error('注入した onWorldId の例外'); });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/予期しない例外：状態の知らせの失敗：注入した onWorldId の例外/);
    expect(statuses.some(s => /保存できませんでした|最初の保存を確認できなかった/.test(s.message))).toBe(false);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    const r = await reread(b);
    expect(r.worlds).toBe(1);
    expect(r.simTime).toBe(0);
    expect(st.worldId).toBe(r.id); // 確定した worldId は通知の失敗でも状態に残る
    expect(st.lastSavedAt).not.toBeNull();
    // S12.32（チャッピー S12.31 項目1）：停止の知らせに「保存は確定、通知に失敗」と ID・確定の時刻を明示する
    expect(st.message).toContain(`手動の保存は確定しました（地球の ID：${r.id}、確定：${new Date(st.lastSavedAt!).toLocaleString()}）`);
    expect(st.message).not.toMatch(/Dropbox には最後の正常な保存が残ります/);
    await unlocked(b, r.id!);
  }, 600000);

  it('記録（log）の失敗：保存・計算の成否に影響しない（初回・最後の保存とも確定、done）', async () => {
    const b = new MemoryBackend(); let id = '';
    const orig = pcLogSink.write;
    pcLogSink.write = () => { throw new Error('注入した記録の失敗'); };
    try {
      const st = await runJob(job('fi5-log', 5e5), cfg, b, () => {}, { next: () => null }, x => { id = x; });
      expect(st.state).toBe('done');
    } finally { pcLogSink.write = orig; }
    const r = await reread(b);
    expect(r.id).toBe(id);
    expect(r.simTime).toBeGreaterThanOrEqual(5e5);
    await unlocked(b, id);
  }, 600000);

  it('初回保存の応答の喪失：保存の有無を断定せず error、読み直すと地球は Dropbox に確定している', async () => {
    const b = new MemoryBackend(); let id = '';
    const n = loseAfterCommit(1);
    const st = await runJob(job('fi5-lose1', 5e5), cfg, b, () => {}, { next: () => null }, x => { id = x; });
    expect(n()).toBe(1);
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/最初の保存を確認できなかった.*保存されたかどうかは確認できていません/);
    expect(st.message).not.toMatch(/まだ保存していません/);
    expect(st.message).toMatch(/もう一度始める前に地球の一覧で「fi5」が作られていないか確かめてください/); // S12.32：重複の作成を避ける照合の案内
    expect(id).toBe('');
    vi.restoreAllMocks();
    const r = await reread(b);
    expect(r.worlds).toBe(1); // 実際には確定していた（報告は断定していないので矛盾しない）
    expect(r.simTime).toBe(0);
    await unlocked(b, r.id!);
  }, 600000);

  it('最後の保存の応答の喪失：done にせず error、「前回の保存まで」と断定しない。読み直すと最後の保存は確定している', async () => {
    const b = new MemoryBackend(); let id = '';
    const n = loseAfterCommit(2);
    const st = await runJob(job('fi5-lose2', 5e5), cfg, b, () => {}, { next: () => null }, x => { id = x; });
    expect(n()).toBe(2);
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/最後の保存を確認できませんでした（Dropbox に残っているのは.*か、今回の保存です/);
    vi.restoreAllMocks();
    const r = await reread(b);
    expect(r.id).toBe(id);
    expect(r.simTime).toBeGreaterThanOrEqual(5e5);
    await unlocked(b, id);
  }, 600000);

  it('最後の保存の後の知らせの例外：保存は確定（読み直しで確認）、「確認できませんでした」と言わない、close 1 回', async () => {
    const b = new MemoryBackend(); let id = '';
    const closeSpy = vi.spyOn(CloudSaveEngine.prototype, 'close');
    const statuses: JobStatus[] = [];
    let saved = 0;
    const st = await runJob(job('fi5-emit3', 5e5), cfg, b, s => { statuses.push(s); if (/^保存しました/.test(s.message) && ++saved === 2) throw new Error('注入した最後の保存後の知らせの例外'); }, { next: () => null }, x => { id = x; });
    expect(st.state).toBe('error');
    expect(st.message).toMatch(/予期しない例外：状態の知らせの失敗：注入した最後の保存後の知らせの例外/);
    expect(st.message).toMatch(new RegExp(`^手動の保存は確定しました（地球の ID：${id}、確定：`)); // S12.32
    expect(statuses.some(s => /確認できませんでした|保存できませんでした/.test(s.message))).toBe(false);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    const r = await reread(b);
    expect(r.id).toBe(id);
    expect(r.simTime).toBeGreaterThanOrEqual(5e5);
    await unlocked(b, id);
  }, 600000);
});

// ───────── S12.32（チャッピー S12.31 項目1）：手動・自動・メモリ上限の経路で保存の有無を誤って断定しない ─────────
describe('PC 計算：手動・自動・メモリ上限の保存の応答の喪失で「保存できなかった」と断定しない（S12.32）', () => {
  const base: PcConfig = { appKey: 'test', deviceId: 'pc-fi6', cpuPercent: 100, memoryMB: 8192, autosaveMinutes: 1e9, snapshotEvery: 6, maxUnsavedMinutes: 60, jobs: [] };
  const job = (seed: string, T: number): Job => ({ name: 'fi6', worldId: null, preset: 'prebiotic', seed, targetYears: T, speed: 'myr' });
  const saveAt = (...at: number[]) => { let it = 0; const s = new Set(at); return { next: () => { if (s.has(it)) { s.delete(it); return { type: 'save' as const }; } it++; return null; } }; };
  const loseAfterCommit = (which: number) => {
    const origS = CloudSaveEngine.prototype.save; let n = 0; const times: number[] = [];
    vi.spyOn(CloudSaveEngine.prototype, 'save').mockImplementation(async function (this: CloudSaveEngine, ...a: Parameters<CloudSaveEngine['save']>) {
      await origS.apply(this, a);
      if (++n === which) throw new Error('注入した応答の喪失（Dropbox では確定済み）');
    });
    return { n: () => n, times };
  };
  async function seqOf(b: MemoryBackend, id: string) {
    const v = new CloudSaveEngine({ deviceId: 'phone', deviceLabel: 'iPhone' }); v.setBackend(b);
    return (await v.openReadOnly(id)).seq;
  }
  const NOT_SAVED = /保存できませんでした|保存できていない|保存して一時停止しました/;
  afterEach(() => { vi.restoreAllMocks(); });

  it('手動保存の応答の喪失：「確認できませんでした（保存されたかどうかは不明）」、状態は running に戻り、Dropbox では確定している', async () => {
    const b = new MemoryBackend(); let id = '';
    const L = loseAfterCommit(2);
    const statuses: JobStatus[] = [];
    const st = await runJob(job('fi6-man', 1e6), base, b, s => statuses.push(s), saveAt(2), x => { id = x; });
    expect(L.n()).toBe(3); // 初回・手動（応答の喪失）・最後
    expect(st.state).toBe('done');
    const i = statuses.findIndex(s => /手動保存を確認できませんでした（保存されたかどうかは不明です。次の保存で同じ地球に上書きされます）：注入した応答の喪失/.test(s.message));
    expect(i).toBeGreaterThan(0);
    expect(statuses[i].state).toBe('running'); // 以前は saving のまま残った
    expect(statuses.some(s => NOT_SAVED.test(s.message))).toBe(false);
    vi.restoreAllMocks();
    expect(await seqOf(b, id)).toBe(3); // 3 回とも Dropbox では確定していた（報告は断定していないので矛盾しない）
  }, 600000);

  it('手動保存の成功の後は state が saving のまま残らない', async () => {
    const b = new MemoryBackend();
    const statuses: JobStatus[] = [];
    await runJob(job('fi6-man2', 1e6), base, b, s => statuses.push(s), saveAt(2), () => {});
    const i = statuses.findIndex(s => s.simTime > 0 && s.message === '保存しました（手動）');
    expect(i).toBeGreaterThan(0);
    expect(statuses[i + 1].state).toBe('running');
  }, 600000);

  it('自動保存の応答の喪失：「自動保存を確認できませんでした（保存されたかどうかは不明）」', async () => {
    const b = new MemoryBackend(); let id = '';
    const L = loseAfterCommit(2);
    const statuses: JobStatus[] = [];
    const cfg = { ...base, autosaveMinutes: 1e-9 }; // 毎刻み自動保存（失敗の後は 1 分後まで再試行しない）
    const st = await runJob(job('fi6-auto', 3e5), cfg, b, s => statuses.push(s), { next: () => null }, x => { id = x; });
    expect(st.state).toBe('done');
    expect(statuses.some(s => /^自動保存を確認できませんでした（保存されたかどうかは不明です。1分後に再試行します）：注入した応答の喪失/.test(s.message))).toBe(true);
    expect(statuses.some(s => NOT_SAVED.test(s.message))).toBe(false);
    vi.restoreAllMocks();
    expect(await seqOf(b, id)).toBe(L.n());
  }, 600000);

  it('メモリ上限の保存の応答の喪失：保存の前に「保存して一時停止しました」と言わず、結果を「確認できませんでした」と知らせる', async () => {
    const b = new MemoryBackend(); let id = '';
    loseAfterCommit(2);
    const statuses: JobStatus[] = [];
    let quit = false;
    const cfg = { ...base, memoryMB: 1 }; // 最初の刻みで上限を超える
    const st = await runJob(job('fi6-mem', 1e6), cfg, b, s => { statuses.push(s); if (/メモリが上限/.test(s.message)) quit = true; },
      { next: () => (quit ? (quit = false, { type: 'quit' as const }) : null) }, x => { id = x; });
    expect(st.state).toBe('done');
    expect(statuses.some(s => /^メモリが上限（1 MB）を超えたため一時停止しました（保存しています）$/.test(s.message))).toBe(true);
    const m = statuses.find(s => /^メモリが上限（1 MB）を超えたため一時停止しました。保存を確認できませんでした（保存されたかどうかは不明です。再開すると次の自動保存で再び保存します）：注入した応答の喪失/.test(s.message));
    expect(m?.state).toBe('paused');
    expect(statuses.some(s => NOT_SAVED.test(s.message))).toBe(false);
    vi.restoreAllMocks();
    expect(await seqOf(b, id)).toBe(3); // 初回・メモリ上限（応答の喪失、実際は確定）・最後
  }, 600000);

  it('メモリ上限の保存の成功：保存の後で「保存しました」と知らせる', async () => {
    const b = new MemoryBackend();
    const statuses: JobStatus[] = [];
    let quit = false;
    const cfg = { ...base, memoryMB: 1 };
    await runJob(job('fi6-mem2', 1e6), cfg, b, s => { statuses.push(s); if (/メモリが上限/.test(s.message)) quit = true; },
      { next: () => (quit ? (quit = false, { type: 'quit' as const }) : null) }, () => {});
    expect(statuses.some(s => s.state === 'paused' && /^メモリが上限（1 MB）を超えたため一時停止しました（保存しました）$/.test(s.message))).toBe(true);
  }, 600000);

  it('確定前の知らせの例外：「保存は確定」と言わず、最後に確定を確認した保存の時刻を示す', async () => {
    const b = new MemoryBackend();
    const st = await runJob(job('fi6-pre', 1e6), base, b, s => { if (s.state === 'running' && s.simTime > 0) throw new Error('注入した確定前の知らせの例外'); }, { next: () => null }, () => {});
    expect(st.state).toBe('error');
    expect(st.message).not.toMatch(/保存は確定しました/);
    expect(st.message).toContain(`Dropbox には ${new Date(st.lastSavedAt!).toLocaleString()} に確定した保存か、それより後の確認できなかった保存が残ります`);
  }, 600000);
});
