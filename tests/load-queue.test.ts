import { describe, expect, it } from 'vitest';
import { LoadQueue, type LoadCtx } from '../src/storage/cloud/load-queue';
import { MemoryBackend } from './memory-backend';
import { CloudError } from '../src/storage/cloud/backend';
import { headPath, ROOT, type WorldHead, type WorldPayload } from '../src/storage/cloud/format';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import { SimClient } from '../src/sim-client';
import type { WorldlineRecord } from '../src/sim/history';

// S12.16（チャッピーの「S12.15 中間レビュー」の追加の安全確認）：画面の読み込みの世代（LoadQueue）・保存の保留・印の識別子・Worker の世代。
// 時刻に頼らず、手で解く Promise（gate）で順番を決める決定的な検査。模擬の保存先（メモリ）・模擬の Worker で、本物の Dropbox・ブラウザの値ではない。

function gate() { let open!: () => void; const p = new Promise<void>(r => { open = r; }); return { p, open }; }
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function ui() { const log: (string | null)[] = []; return { log, setLoading: (t: string | null) => { log.push(t); } }; }

describe('LoadQueue：画面の読み込みの世代', () => {
  it('A→B→C：B は始まらず fallback、C は A が終わってから始まる。A は中止の知らせを受け、置き換えられたと分かる', async () => {
    const u = ui(), q = new LoadQueue(u), order: string[] = [];
    const ga = gate();
    let ctxA!: LoadCtx;
    const pa = q.run('open', 'A', async c => { ctxA = c; order.push('A始'); await ga.p; order.push('A終'); return c.current() ? 'A反映' : 'A破棄'; }, 'A-');
    await flush();
    const pb = q.run('observe', 'B', async () => { order.push('B始'); return 'B'; }, 'B-');
    const pc = q.run('branch', 'C', async c => { order.push('C始'); return c.current() ? 'C' : 'C破棄'; }, 'C-');
    expect(ctxA.signal.aborted).toBe(true);
    expect(ctxA.current()).toBe(false);
    ga.open();
    expect(await pa).toBe('A破棄');
    expect(await pb).toBe('B-');
    expect(await pc).toBe('C');
    expect(order).toEqual(['A始', 'A終', 'C始']);
    expect(q.busy).toBe(false);
    expect(u.log.at(-1)).toBeNull();                 // 最後の読み込みが終わったら表示を消す
  });
  it('古い読み込みの後始末は新しい読み込みの表示を消さない（古い toast・HUD が混ざらない）', async () => {
    const u = ui(), q = new LoadQueue(u);
    const ga = gate(), gb = gate();
    const pa = q.run('open', 'A', async () => { await ga.p; }, undefined);
    await flush();
    const pb = q.run('open', 'B', async () => { await gb.p; }, undefined);
    ga.open(); await pa; await flush();
    expect(q.base).toBe('B');
    expect(u.log.at(-1)).toBe('B');                  // A の終わりで消えていない
    gb.open(); await pb;
    expect(u.log.at(-1)).toBeNull();
  });
  it('反映（applyPayload）の失敗：失敗はそのまま投げ、待ちは解かれて次の読み込みが動く', async () => {
    const q = new LoadQueue(ui());
    const ga = gate();
    const pa = q.run('open', 'A', async () => { await ga.p; throw new Error('反映に失敗'); }, 0);
    await flush();
    const pb = q.run('open', 'B', async c => (c.current() ? 2 : -2), 0);
    ga.open();
    await expect(pa).rejects.toThrow('反映に失敗');
    expect(await pb).toBe(2);
  });
  it('次の要求が失敗しても、その次の要求は動き、表示は最後に消える', async () => {
    const u = ui(), q = new LoadQueue(u);
    await expect(q.run('open', 'A', async () => { throw new Error('通信の失敗'); }, 0)).rejects.toThrow();
    expect(q.busy).toBe(false);
    expect(await q.run('open', 'B', async () => 1, 0)).toBe(1);
    expect(u.log.at(-1)).toBeNull();
  });
  it('観察の更新（base が null）は表示を変えない。更新の最中に別の読み込み（離脱・新規作成）が始まると、更新は置き換えられ結果を使わない', async () => {
    const u = ui(), q = new LoadQueue(u);
    const gp = gate();
    let applied = false;
    const pp = q.run('poll', null, async c => { await gp.p; if (c.current()) applied = true; }, undefined);
    await flush();
    expect(u.log).toEqual([]);
    const pc = q.run('create', '惑星が生まれています…', async () => 'created', '');
    gp.open();
    await pp;
    expect(applied).toBe(false);
    expect(await pc).toBe('created');
  });
  it('endFetch：取得の後は進み具合の表示をやめる。置き換えられた読み込みからは変えない', async () => {
    const q = new LoadQueue(ui());
    const ga = gate();
    let ca!: LoadCtx;
    const pa = q.run('open', 'A', async c => { ca = c; await ga.p; q.endFetch(c); }, undefined);
    await flush();
    const gb = gate();
    const pb = q.run('open', 'B', async c => { await gb.p; expect(q.base).toBe('B'); q.endFetch(c); expect(q.base).toBeNull(); }, undefined);
    expect(ca.current()).toBe(false);
    ga.open(); await pa; await flush();
    expect(q.base).toBe('B');                        // A の endFetch は B の表示を消さない
    gb.open(); await pb;
  });
});

// ───────── 保存の保留と印の識別子 ─────────
function payload(seed: number): WorldPayload {
  const a = new Float32Array(16384);
  for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.37 + seed) * 1000 + i;
  return { name: `地球${seed}`, worldlineId: `wl-${seed}`, simTime: seed, record: { seed }, view: {}, domains: { environment: { version: 1, fields: { h: { type: 'Float32Array', data: new Uint8Array(a.buffer) } } } } };
}
const retry = { attempts: 3, random: () => 0, baseMs: 1, sleep: async () => {} };
async function savedWorld(b: MemoryBackend, seed: number, deviceId = 'dev-A') {
  const e = new CloudSaveEngine({ deviceId, deviceLabel: deviceId, retry });
  e.setAutoSave(false); e.setBackend(b);
  const p = payload(seed); e.setProvider(async () => p); await e.save('manual');
  const id = e.currentWorldId!;
  await e.close();
  return id;
}
const headOf = async (b: MemoryBackend, id: string) => JSON.parse(new TextDecoder().decode((await b.download(headPath(id))).data)) as WorldHead;

describe('保存の保留（反映の間・反映の失敗の後）', () => {
  it('保留の間は自動保存を予約・実行せず、手動の保存も held で断る。解くと自動保存が動く', async () => {
    const b = new MemoryBackend(), id = await savedWorld(b, 1);
    const e = new CloudSaveEngine({ deviceId: 'dev-B', deviceLabel: 'dev-B', retry, debounceMs: 0 });
    e.setAutoSave(false); e.setBackend(b);
    await e.open(id);
    const p = payload(2); e.setProvider(async () => p);
    const k = e.holdSaves('地球を画面に反映しています');
    e.setAutoSave(true, 0);
    e.markDirty();
    await new Promise(r => setTimeout(r, 10));
    expect(e.status.lastSavedSeq).toBe(1);                            // 自動保存していない
    await expect(e.save('manual')).rejects.toMatchObject({ code: 'held' });
    expect((await headOf(b, id)).latestSeq).toBe(1);
    e.releaseSaves(k);
    for (let i = 0; i < 50 && e.status.lastSavedSeq !== 2; i++) await new Promise(r => setTimeout(r, 5));
    expect(e.status.lastSavedSeq).toBe(2);
  });
  it('反映に失敗した後（保留したまま閉じる）、画面に残った前の地球の状態は、開いた地球にも新しい地球にも書かない', async () => {
    const b = new MemoryBackend(), oldId = await savedWorld(b, 3), newId = await savedWorld(b, 4);
    const e = new CloudSaveEngine({ deviceId: 'dev-B', deviceLabel: 'dev-B', retry, debounceMs: 0 });
    e.setAutoSave(true, 0); e.setBackend(b);
    const old = payload(3); e.setProvider(async () => old);           // 画面は前の地球のまま
    await e.open(oldId);
    const pre = e.holdSaves('地球を開いています');
    await e.open(newId);                                              // 使用中の印をつけた＝保存先は新しい地球
    e.markDirty();                                                    // 前の地球の計算が進んだ
    const fail = e.holdSaves('反映できなかったため保存を止めています', true);  // reflect の失敗
    await e.close();
    e.releaseSaves(pre);
    e.markDirty();
    await new Promise(r => setTimeout(r, 10));
    await expect(e.save('manual')).rejects.toMatchObject({ code: 'held' });
    expect((await headOf(b, newId)).latestSeq).toBe(1);
    expect((await headOf(b, newId)).lease).toBeNull();                // 新しい地球の印は外した
    expect((await b.list(ROOT)).filter(x => x.folder).length).toBe(2);       // 新しい地球も作っていない
    expect(e.savesHeld).toContain('反映できなかった');
    expect(e.status.message).toContain('反映できなかった');
    e.releaseSaves(fail);
    expect(e.savesHeld).toBeNull();
  });
});

class LoseHead extends MemoryBackend {
  lose = 0;
  /** 印の書き込みの前に、同じ端末の別のタブが（同じ保存位置のまま）印を書き込む */
  rivalTab: (() => Promise<void>) | null = null;
  override async upload(path: string, data: Uint8Array, mode: Parameters<MemoryBackend['upload']>[2]) {
    if (path.endsWith('/world.json') && mode.kind === 'update') {
      if (this.rivalTab) { const f = this.rivalTab; this.rivalTab = null; await f(); }
      const r = await super.upload(path, data, mode);
      if (this.lose > 0) { this.lose--; throw new CloudError('通信できません', 'offline'); }
      return r;
    }
    return super.upload(path, data, mode);
  }
}
describe('印の競合の確認（ownLeaseAfterConflict）：今回の書き込みそのものか', () => {
  it('印には書き込みごとの識別子がある', async () => {
    const b = new MemoryBackend(), id = await savedWorld(b, 5);
    const e = new CloudSaveEngine({ deviceId: 'dev-B', deviceLabel: 'dev-B', retry });
    e.setAutoSave(false); e.setBackend(b);
    await e.open(id);
    const t1 = (await headOf(b, id)).lease?.token;
    expect(t1).toMatch(/^[0-9a-f]{24}$/);
    await e.close();
    await e.open(id);
    expect((await headOf(b, id)).lease?.token).not.toBe(t1);
  });
  it('同じ端末の別のタブが同じ保存位置で印を書いた競合は、自分の印と取り違えない（保存できない状態で開く）', async () => {
    const b = new LoseHead(), id = await savedWorld(b, 6);
    const tabA = new CloudSaveEngine({ deviceId: 'dev-B', deviceLabel: 'dev-B', retry });
    const tabB = new CloudSaveEngine({ deviceId: 'dev-B', deviceLabel: 'dev-B', retry });
    for (const t of [tabA, tabB]) { t.setAutoSave(false); t.setBackend(b); }
    b.rivalTab = async () => { await tabB.open(id); };                // A の印の書き込みの直前に、B（同じ端末）が印をつける
    const r = await tabA.open(id);
    expect(r.skipped.join()).toContain('使用中の印をつけられませんでした');
    expect(tabA.status.phase).toBe('conflict');
    tabA.setProvider(async () => payload(7)); tabA.markDirty();
    await expect(tabA.save('manual')).rejects.toMatchObject({ code: 'conflict' });
  });
  it('応答だけが失われた今回の書き込みは、識別子と見出し全体が一致するので成功として扱う', async () => {
    const b = new LoseHead(), id = await savedWorld(b, 8);
    const e = new CloudSaveEngine({ deviceId: 'dev-B', deviceLabel: 'dev-B', retry });
    e.setAutoSave(false); e.setBackend(b);
    b.lose = 1;
    const r = await e.open(id);
    expect(r.skipped).toEqual([]);
    expect(e.status.phase).toBe('idle');
  });
});

// ───────── Worker の世代 ─────────
class FakeWorker {
  static last: FakeWorker;
  sent: { type: string; epoch?: number; reqId?: number }[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  constructor() { FakeWorker.last = this; }
  postMessage(m: { type: string; epoch?: number; reqId?: number }) { this.sent.push(m); }
  reply(m: object) { this.onmessage?.({ data: m }); }
}
describe('SimClient：Worker の世代', () => {
  const g = globalThis as unknown as { Worker?: unknown };
  const rec = {} as WorldlineRecord;
  it('前の地球の状態・応答は捨てる。新しい地球の最初の状態で準備完了。復元の失敗は失敗として返る', async () => {
    const saved = g.Worker; g.Worker = FakeWorker;
    try {
      const c = new SimClient();
      const w = FakeWorker.last;
      const states: number[] = [];
      c.onState = s => { states.push(s.simTime); };
      const r1 = c.start(rec, {});
      const e1 = w.sent.at(-1)!.epoch!;
      const snap = c.snapshot();
      const reqId = w.sent.at(-1)!.reqId!;
      const r2 = c.start(rec, {});                                     // 別の地球へ（1 つ目の待ちは失敗）
      await expect(r1).rejects.toThrow('別の地球');
      const e2 = w.sent.at(-1)!.epoch!;
      expect(e2).not.toBe(e1);
      w.reply({ type: 'state', epoch: e1, simTime: 111 });              // 前の地球の状態：捨てる
      w.reply({ type: 'snapshot', epoch: e1, reqId, simTime: 111 });    // 前の地球の応答：無し
      expect(await snap).toBeNull();
      expect(states).toEqual([]);
      w.reply({ type: 'state', epoch: e2, simTime: 222 });
      await r2;
      expect(states).toEqual([222]);
      const r3 = c.start(rec, {});
      w.reply({ type: 'error', epoch: w.sent.at(-1)!.epoch, where: 'init', message: '復元できません\n詳細' });
      await expect(r3).rejects.toThrow('復元できません');
      const r4 = c.start(rec, {}, undefined, 5);
      await expect(r4).rejects.toThrow('以内に終わりませんでした');
    } finally { g.Worker = saved; }
  });
});
