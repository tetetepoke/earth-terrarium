import { describe, expect, it } from 'vitest';
import { MemoryBackend } from './memory-backend';
import { BACKUP_ROOT, ROOT, headPath, type WorldHead, type WorldPayload } from '../src/storage/cloud/format';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import { Reflector, REFLECT_FAILED } from '../src/storage/cloud/reflect';
import { SimClient } from '../src/sim-client';
import { encodeFields, newRecord, physicsHash, type WorldlineRecord } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { SPEEDS } from '../src/sim/simulation';
import { lifeInputs } from '../src/life/adapter';
import { stampRecord, stampRecordFromWorker } from '../src/storage/world-payload';
import { restoreWorkerWorld, type WorkerWorld } from '../src/workers/world-init';

// S12.17（チャッピーの「S12.16 中間レビュー」の追加の安全確認）：
// 反映の前に始まっている保存の終わりを待つ（開く・新しく作る・ファイル・別の世界線・観察・バックアップの復元）・反映の失敗後の保存の停止・
// 準備の失敗した世代の無効化と再初期化での回復・準備中の速さの遮断（画面側・Worker 側）・生命の復元の失敗・保存→復元の前後の状態の一致。
// 時刻に頼らず、手で解く Promise（gate）で順番を決める。模擬の保存先（メモリ）・模擬の Worker で、本物の Dropbox・ブラウザの値ではない。

function gate() { let open!: () => void; const p = new Promise<void>(r => { open = r; }); return { p, open }; }
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function payload(seed: number): WorldPayload {
  const a = new Float32Array(4096);
  for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.37 + seed) * 1000 + i;
  return { name: `地球${seed}`, worldlineId: `wl-${seed}`, simTime: seed, record: { seed, worldlineId: `wl-${seed}` }, view: {}, domains: { environment: { version: 1, fields: { h: { type: 'Float32Array', data: new Uint8Array(a.buffer) } } } } };
}
const retry = { attempts: 3, random: () => 0, baseMs: 1, sleep: async () => {} };

/** 次の upload を、gate が開くまで止める（始まった保存が途中にある状態を作る） */
class SlowBackend extends MemoryBackend {
  gateNext: Promise<void> | null = null;
  started: () => void = () => {};
  override async upload(path: string, data: Uint8Array, mode: Parameters<MemoryBackend['upload']>[2]) {
    const g = this.gateNext;
    if (g) { this.gateNext = null; this.started(); await g; }
    return super.upload(path, data, mode);
  }
}
const headOf = async (b: MemoryBackend, id: string) => JSON.parse(new TextDecoder().decode((await b.download(headPath(id))).data)) as WorldHead;
function engine(b: MemoryBackend, deviceId = 'dev-A') {
  const e = new CloudSaveEngine({ deviceId, deviceLabel: deviceId, retry });
  e.setAutoSave(false); e.setBackend(b);
  return e;
}
async function savedWorld(b: MemoryBackend, seed: number) {
  const e = engine(b, 'dev-X'); const p = payload(seed); e.setProvider(async () => p);
  await e.save('backup'); const id = e.currentWorldId!; await e.close(); return id;
}
/** 保存を始め、その最初の書き込みの途中で止める。戻り値の open で続ける */
async function startSlowSave(b: SlowBackend, e: CloudSaveEngine, kind: 'manual' | 'auto' = 'manual') {
  const g = gate(), began = gate();
  b.gateNext = g.p; b.started = began.open;
  const saving = e.save(kind);
  await began.p;
  return { saving, open: g.open };
}

describe('反映の前に、始まっている保存の終わりを待つ（Reflector と保存エンジン）', () => {
  it('反映（apply）は始まっている保存が終わってから始まる。待っている間に新しい保存は始めない', async () => {
    const b = new SlowBackend(), id = await savedWorld(b, 1);
    const e = engine(b); await e.open(id);
    const p = payload(2); e.setProvider(async () => p); e.markDirty();
    const order: string[] = [];
    const s = await startSlowSave(b, e);
    void s.saving.then(() => order.push('保存の終わり'));
    const r = new Reflector(e);
    const run = r.run(async () => { order.push('反映'); });
    await flush();
    expect(order).toEqual([]);                                         // 保存の途中では反映しない
    s.open(); await s.saving; await run;
    expect(order).toEqual(['保存の終わり', '反映']);
    expect((await headOf(b, id)).latestSeq).toBe(2);                   // 始まっていた保存は、もとの保存先へ書けた
    expect(e.savesHeld).toBeNull();
  });

  // 新しく作る・ファイルから読む・別の世界線：閉じて（close）保存先を外す（detachWorld）。観察：閉じるだけ
  for (const kind of ['create', 'file', 'branch', 'observe'] as const) {
    it(`${kind}：最初の保存（新しい保存先を作る）の途中でも、保存は前の地球として終わり、その後の保存先は新しい地球に混ざらない`, async () => {
      const b = new SlowBackend();
      const e = engine(b);
      const old = payload(10); e.setProvider(async () => old);
      const s = await startSlowSave(b, e);                             // 前の地球の最初の保存（createWorld）の途中
      const r = new Reflector(e);
      let applied = false;
      const run = r.run(async () => {
        await e.close();
        if (kind !== 'observe') e.detachWorld('新しい地球');
        applied = true;
      });
      await flush();
      expect(applied).toBe(false);
      s.open(); await s.saving; await run;
      expect(applied).toBe(true);
      expect(e.currentWorldId).toBeNull();                             // 前の地球の保存先を採用したまま（新しい地球をそこへ書く状態）になっていない
      const worlds = (await b.list(ROOT)).filter(x => x.folder);
      expect(worlds.length).toBe(1);                                   // 前の地球の保存先は 1 つだけ（前の地球として保存された）
      const oldId = worlds[0].name;
      expect((await headOf(b, oldId)).latestSeq).toBe(1);
      if (kind !== 'observe') {
        const fresh = payload(11); e.setProvider(async () => fresh);
        await e.save('manual');                                        // 新しい地球は、新しい保存先へ
        expect(e.currentWorldId).not.toBe(oldId);
        expect((await headOf(b, oldId)).latestSeq).toBe(1);
      }
    });
  }

  it('open：別の地球への保存の途中に開くと、保存はもとの地球に書かれ、開いた地球の見出しは変わらない', async () => {
    const b = new SlowBackend(), a = await savedWorld(b, 20), c = await savedWorld(b, 21);
    const e = engine(b); await e.open(a);
    const p = payload(22); e.setProvider(async () => p); e.markDirty();
    const s = await startSlowSave(b, e);
    const pre = e.holdSaves('地球を開いています');
    const opening = e.open(c);
    await flush();
    s.open(); await s.saving;
    await opening; e.releaseSaves(pre);
    expect((await headOf(b, a)).latestSeq).toBe(2);
    expect((await headOf(b, c)).latestSeq).toBe(1);
    expect(e.currentWorldId).toBe(c);
  });

  it('バックアップの復元：始まっている保存の終わりを待ってから保存先を替える（前の地球の保存を、復元した地球へ書かない）', async () => {
    const b = new SlowBackend(), a = await savedWorld(b, 30), c = await savedWorld(b, 31);
    const backups = (await b.list(`${BACKUP_ROOT}/${c}`)).filter(x => !x.folder);
    expect(backups.length).toBe(1);
    const e = engine(b); await e.open(a);
    const p = payload(32); e.setProvider(async () => p); e.markDirty();
    const s = await startSlowSave(b, e);
    const restoring = e.restoreBackup(c, backups[0].path);
    await flush();
    s.open(); await s.saving;
    const got = await restoring;
    expect(got.worldlineId).toBe('wl-31');
    expect((await headOf(b, a)).latestSeq).toBe(2);                    // 保存はもとの地球へ
    expect((await headOf(b, c)).latestSeq).toBe(1);                    // 復元した地球には書いていない
    expect(e.currentWorldId).toBe(c);
  });

  it('反映に失敗（同じ保存先の開き直しで途中まで復元した場合も）：保存を止めたまま。次の反映が成功すると保存できる', async () => {
    const b = new MemoryBackend(), id = await savedWorld(b, 40);
    const e = engine(b); await e.open(id);
    const p = payload(41); e.setProvider(async () => p);
    const r = new Reflector(e);
    await expect(r.run(async () => { throw new Error('生命のデータを復元できません'); })).rejects.toThrow('生命');
    expect(r.failed).toBe(true);
    expect(e.savesHeld).toBe(REFLECT_FAILED);
    e.markDirty();
    await expect(e.save('manual')).rejects.toMatchObject({ code: 'held' });
    await expect(r.run(async () => {}, () => '表示中の地球の世界線が、読み込んだ保存と一致しません')).rejects.toThrow('世界線');
    expect(e.savesHeld).toBe(REFLECT_FAILED);                          // 確かめの失敗も同じ
    await r.run(async () => {}, () => null);
    expect(r.failed).toBe(false);
    expect(e.savesHeld).toBeNull();
    await e.save('manual');
    expect((await headOf(b, id)).latestSeq).toBe(2);
  });
});

// ───────── 画面側の Worker の世代 ─────────
class FakeWorker {
  static last: FakeWorker;
  sent: { type: string; epoch?: number; reqId?: number; id?: string | null }[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  constructor() { FakeWorker.last = this; }
  postMessage(m: { type: string; epoch?: number; reqId?: number }) { this.sent.push(m); }
  reply(m: object) { this.onmessage?.({ data: m }); }
}
function withFakeWorker(f: () => Promise<void>) {
  const g = globalThis as unknown as { Worker?: unknown };
  return async () => { const saved = g.Worker; g.Worker = FakeWorker; try { await f(); } finally { g.Worker = saved; } };
}
describe('SimClient：準備の失敗した世代の無効化・準備中の速さ', () => {
  const rec = {} as WorldlineRecord;
  it('期限切れ：世代を無効にして Worker に計算をやめさせ（halt）、遅れて届いた同じ世代の状態は画面に出さない。再初期化で回復する', withFakeWorker(async () => {
    const c = new SimClient(), w = FakeWorker.last, states: number[] = [];
    c.onState = s => { states.push(s.simTime); };
    const r1 = c.start(rec, {}, undefined, 5);
    const e1 = w.sent.at(-1)!.epoch!;
    await expect(r1).rejects.toThrow('以内に終わりませんでした');
    const halt = w.sent.at(-1)!;
    expect(halt.type).toBe('halt');
    expect(halt.epoch).not.toBe(e1);
    expect(c.readyNow).toBe(false);
    w.reply({ type: 'state', epoch: e1, simTime: 111 });              // 遅れて届いた、失敗した世代の最初の状態
    w.reply({ type: 'terrain', epoch: e1 });
    expect(states).toEqual([]);
    expect(c.last).toBeNull();
    const snap = c.snapshot(50); const id = w.sent.at(-1)!.reqId!;
    w.reply({ type: 'snapshot', epoch: e1, reqId: id, simTime: 111 }); // 失敗した世代の保存用の状態：使わない
    expect(await snap).toBeNull();
    const r2 = c.start(rec, {});                                       // 再初期化
    const e2 = w.sent.at(-1)!.epoch!;
    expect(e2).toBeGreaterThan(halt.epoch!);
    w.reply({ type: 'state', epoch: e2, simTime: 222 });
    await r2;
    expect(states).toEqual([222]);
    expect(c.readyNow).toBe(true);
  }));
  it('復元の失敗（生命の復元の失敗を含む）も同じく無効にする', withFakeWorker(async () => {
    const c = new SimClient(), w = FakeWorker.last, states: number[] = [];
    c.onState = s => { states.push(s.simTime); };
    const r = c.start(rec, {}); const e = w.sent.at(-1)!.epoch!;
    w.reply({ type: 'error', epoch: e, where: 'init', message: '保存された生命のデータを復元できません：生命の在庫の大きさが格子と合いません\n詳細' });
    await expect(r).rejects.toThrow('生命');
    expect(w.sent.at(-1)!.type).toBe('halt');
    w.reply({ type: 'state', epoch: e, simTime: 5 });
    expect(states).toEqual([]);
  }));
  it('準備中は速さ（止める以外）を送らない。準備完了の後は世代の番号つきで送る', withFakeWorker(async () => {
    const c = new SimClient(), w = FakeWorker.last;
    const r = c.start(rec, {}); const e = w.sent.at(-1)!.epoch!;
    expect(c.preparing).toBe(true);
    expect(c.setSpeed('myr')).toBe(false);
    expect(w.sent.filter(m => m.type === 'speed' && m.id !== null)).toEqual([]);
    expect(c.setSpeed(null)).toBe(true);                               // 止めるのはいつでもよい
    w.reply({ type: 'state', epoch: e, simTime: 0 });
    await r;
    expect(c.setSpeed('myr')).toBe(true);
    expect(w.sent.at(-1)).toMatchObject({ type: 'speed', id: 'myr', epoch: e });
  }));
  it('準備完了の後の Worker の失敗（onerror）も世代を無効にする：readyNow・last を捨て、待っている保存用の状態・非 null の速さ・保存を拒否し、再初期化で回復する（S12.18）', withFakeWorker(async () => {
    const c = new SimClient(), w = FakeWorker.last, states: number[] = [], errors: string[] = [];
    c.onState = s => { states.push(s.simTime); };
    c.onError = (where, msg) => { errors.push(`${where}:${msg}`); };
    const r = c.start(rec, {}); const e = w.sent.at(-1)!.epoch!;
    w.reply({ type: 'state', epoch: e, simTime: 1 });
    await r;
    expect(c.readyNow).toBe(true);
    expect(c.last).not.toBeNull();
    const pending = c.snapshot(10_000); const id = w.sent.at(-1)!.reqId!;  // 保存用の状態を待っている最中に失敗する
    w.onerror!({ message: 'RangeError: 模擬の失敗' });
    expect(errors).toEqual(['worker:RangeError: 模擬の失敗']);
    expect(await pending).toBeNull();                                  // 期限（10 秒）を待たずに「無し」
    const halt = w.sent.at(-1)!;
    expect(halt.type).toBe('halt');
    expect(halt.epoch).toBeGreaterThan(e);
    expect(c.readyNow).toBe(false);
    expect(c.last).toBeNull();
    w.reply({ type: 'snapshot', epoch: e, reqId: id, simTime: 1 });   // 遅れて届いた失敗した世代の応答：使わない
    w.reply({ type: 'state', epoch: e, simTime: 2 });
    expect(states).toEqual([1]);
    const sentBefore = w.sent.length;
    expect(c.setSpeed('myr')).toBe(false);                             // 非 null の速さは拒否
    expect(await c.snapshot(10_000)).toBeNull();                       // 保存（状態の取り出し）も拒否：Worker に頼まない
    expect(w.sent.length).toBe(sentBefore);
    expect(c.setSpeed(null)).toBe(true);                               // 止めるのはいつでもよい
    const r2 = c.start(rec, {}); const e2 = w.sent.at(-1)!.epoch!;   // 再初期化で回復
    expect(e2).toBeGreaterThan(halt.epoch!);
    w.reply({ type: 'state', epoch: e2, simTime: 3 });
    await r2;
    expect(c.readyNow).toBe(true);
    expect(c.setSpeed('myr')).toBe(true);
    const snap = c.snapshot(1000); const id2 = w.sent.at(-1)!.reqId!;
    w.reply({ type: 'snapshot', epoch: e2, reqId: id2, simTime: 3 });
    expect((await snap)?.simTime).toBe(3);
  }));
  it('準備の最中の Worker の失敗は準備の待ちを失敗にする（S12.18）', withFakeWorker(async () => {
    const c = new SimClient(), w = FakeWorker.last;
    const r = c.start(rec, {});
    w.onerror!({ message: '' });
    await expect(r).rejects.toThrow('ワーカーが止まりました');
    expect(w.sent.at(-1)!.type).toBe('halt');
    expect(c.readyNow).toBe(false);
    expect(c.preparing).toBe(false);
  }));
});

// ───────── Worker の側（本物の sim.worker.ts を模擬の self で動かす） ─────────
const small = (seed: string) => generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: 8 });

describe('Worker：準備完了まで計算しない・前の世代の速さを使わない・生命の復元の失敗', () => {
  it('init の後は速さが null。違う世代の速さの指示は使わない。halt の後は何も計算しない。生命の復元の失敗は init の失敗', async () => {
    const posted: { type: string; epoch: number; speed?: string | null; where?: string; reqId?: number; lifeLost?: string; simTime?: number }[] = [];
    const g = globalThis as unknown as { self?: unknown };
    const savedSelf = g.self;
    const fake: { postMessage: (m: never) => void; onmessage: ((e: { data: unknown }) => void) | null } = { postMessage: m => { posted.push(m); }, onmessage: null };
    g.self = fake;
    try {
      await import('../src/workers/sim.worker');
      const send = (m: object) => fake.onmessage!({ data: m });
      const w = small('wk'), rec = newRecord(w);
      send({ type: 'init', epoch: 1, record: rec, fields: encodeFields(w) });
      const first = posted.find(m => m.type === 'state' && m.epoch === 1)!;
      expect(first).toBeTruthy();
      expect(first.speed).toBeNull();                                  // 前の地球の速さのまま始めない
      const n = posted.length;
      send({ type: 'speed', epoch: 0, id: 'myr' });                    // 前の世代への速さの指示
      expect(posted.length).toBe(n);                                   // 使わない（状態も送らない）
      send({ type: 'speed', epoch: 1, id: null });
      expect(posted.at(-1)).toMatchObject({ type: 'state', epoch: 1, speed: null });
      send({ type: 'snapshot', reqId: 7 });
      const snap = posted.find(m => m.type === 'snapshot' && m.reqId === 7)!;
      expect(snap.lifeLost).toBeUndefined();
      // 保存された生命のデータの形が合わない：init の失敗（生命の無い地球として成功にしない）
      send({ type: 'init', epoch: 2, record: rec, fields: encodeFields(w), life: { amounts: { type: 'Float64Array', data: new Uint8Array(16) } } });
      expect(posted.filter(m => m.epoch === 2).map(m => m.type + (m.where ? ':' + m.where : ''))).toEqual(['error:init']);
      send({ type: 'snapshot', reqId: 8 });
      expect(posted.find(m => m.reqId === 8)).toBeUndefined();         // 前の地球の計算も止まっている
      // 正しい地球で再初期化 → halt：以後は計算しない
      send({ type: 'init', epoch: 3, record: rec, fields: encodeFields(w) });
      expect(posted.some(m => m.type === 'state' && m.epoch === 3)).toBe(true);
      send({ type: 'halt', epoch: 4 });
      const m = posted.length;
      send({ type: 'speed', epoch: 4, id: 'myr' });
      send({ type: 'snapshot', reqId: 9 });
      await new Promise(r => setTimeout(r, 40));
      expect(posted.slice(m).filter(x => x.type === 'state' || x.type === 'snapshot')).toEqual([]);
    } finally { g.self = savedSelf; }
  }, 60000);
});

// ───────── 保存→復元の前後の状態の一致（再現性） ─────────
/** Worker の 1 回の計算と同じ順：環境を進め、生命を同じ時間だけ進めて、生命の交換を環境へ返す（flushLife） */
function advance(x: WorkerWorld, tierId: string, chunks: number) {
  const tier = SPEEDS.find(s => s.id === tierId)!;
  for (let k = 0; k < chunks; k++) {
    const dt = x.sim.advance(tier.dt, tier.dt, Infinity, tier.geo);
    if (x.life) { x.life.step(dt, lifeInputs(x.sim)); x.sim.bioBurial = x.life.alive; x.sim.applyLifeExchange(x.life.drainExchange(), dt / 31557600); }
  }
}
const lifeBytes = (x: WorkerWorld) => Object.entries(x.life!.encode()).map(([k, v]) => `${k}:${Buffer.from(v.data).toString('base64')}`).join('|');
/**
 * 画面の保存と同じ：Worker の snapshot（量・生命・時刻・乱数・params）を構造化複製で受け取り、画面側の記録（作った時の params のまま）に
 * stampRecordFromWorker で押して、Worker の復元と同じ手順で戻す。old = true は以前の保存（params を Worker の値で置き換えない）
 */
function saveAndRestore(x: WorkerWorld, rec: WorldlineRecord, old = false) {
  const snap = structuredClone({ fields: encodeFields(x.sim.world), life: x.life!.encode(), simTime: x.sim.world.simTime, rng: x.sim.world.rng, params: x.sim.world.params });
  const r = structuredClone(rec);
  if (old) stampRecord(r, snap.simTime, snap.rng, snap.fields); else stampRecordFromWorker(r, snap);
  return restoreWorkerWorld(structuredClone(r), snap.fields, snap.life);
}

describe('保存→復元の前後で、同じ種・同じ刻みの続きが同じ（Worker の復元の手順）', () => {
  it('地質の速さ：保存→復元を挟んだ計算と挟まない計算で、環境の状態の指紋と生命の状態のバイト列が一致する', () => {
    const w = small('repro'), rec = newRecord(w), f0 = encodeFields(w);
    const a = restoreWorkerWorld(structuredClone(rec), structuredClone(f0));
    const b = restoreWorkerWorld(structuredClone(rec), structuredClone(f0));
    advance(a, 'myr', 3); advance(b, 'myr', 3);
    expect(physicsHash(b.sim.world)).toBe(physicsHash(a.sim.world));
    const c = saveAndRestore(b, rec);
    expect(physicsHash(c.sim.world)).toBe(physicsHash(b.sim.world));   // 復元の直後（生命を進めていない）
    expect(lifeBytes(c)).toBe(lifeBytes(b));
    advance(a, 'myr', 3); advance(c, 'myr', 3);
    expect(physicsHash(c.sim.world)).toBe(physicsHash(a.sim.world));
    expect(lifeBytes(c)).toBe(lifeBytes(a));
    // 検査の感度：以前の復元（復元の直後に生命を 1 秒進める）を再現すると、生命の状態は挟まない計算とずれる
    const d = saveAndRestore(a, rec);
    const before = lifeBytes(d);
    d.life!.step(1, lifeInputs(d.sim));
    expect(lifeBytes(d)).not.toBe(before);
    // 以前の保存（記録の params が作った時のまま）：大気の組成が戻り、続きの環境の状態がずれる
    const e = saveAndRestore(a, rec, true), f = saveAndRestore(a, rec);
    expect(e.sim.world.params.atmosphereComposition).not.toEqual(a.sim.world.params.atmosphereComposition);
    expect(f.sim.world.params.atmosphereComposition).toEqual(a.sim.world.params.atmosphereComposition);
    advance(e, 'myr', 1); advance(f, 'myr', 1);
    expect(physicsHash(e.sim.world)).not.toBe(physicsHash(f.sim.world));
  }, 120000);
  it('複数の種・連続した保存→復元（3 回）でも、挟まない計算と環境の指紋・生命のバイト列・元素の残差が一致する（S12.18。生命の刻みの区切りは同じにそろえる）', () => {
    for (const seed of ['multi-a', 'multi-b', 'multi-c']) {
      const w = small(seed), rec = newRecord(w), f0 = encodeFields(w);
      const a = restoreWorkerWorld(structuredClone(rec), structuredClone(f0));
      let c = restoreWorkerWorld(structuredClone(rec), structuredClone(f0));
      for (let k = 0; k < 3; k++) {
        advance(a, 'myr', 1); advance(c, 'myr', 1);
        c = saveAndRestore(c, rec);
        expect(physicsHash(c.sim.world), `${seed} ${k}`).toBe(physicsHash(a.sim.world));
        expect(lifeBytes(c), `${seed} ${k}`).toBe(lifeBytes(a));
      }
      advance(a, 'kyr', 2); advance(c, 'kyr', 2);
      expect(physicsHash(c.sim.world), seed).toBe(physicsHash(a.sim.world));
      expect(lifeBytes(c), seed).toBe(lifeBytes(a));
      expect(c.life!.conservationError()).toEqual(a.life!.conservationError());
    }
  }, 300000);
  it('ふつうの速さ（1年/秒）でも同じ', () => {
    const w = small('repro2'), rec = newRecord(w), f0 = encodeFields(w);
    const a = restoreWorkerWorld(structuredClone(rec), structuredClone(f0));
    advance(a, 'year', 4);
    const c = saveAndRestore(a, rec);
    advance(a, 'year', 4); advance(c, 'year', 4);
    expect(physicsHash(c.sim.world)).toBe(physicsHash(a.sim.world));
    expect(lifeBytes(c)).toBe(lifeBytes(a));
  }, 120000);
});
