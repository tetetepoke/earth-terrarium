import { describe, expect, it } from 'vitest';
import { MemoryBackend } from './memory-backend';
import { CloudError } from '../src/storage/cloud/backend';
import { headPath, type WorldHead, type WorldPayload } from '../src/storage/cloud/format';
import { mapLimit, withRetry } from '../src/storage/cloud/retry';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import { DropboxBackend } from '../src/storage/cloud/dropbox-client';

// S12.15（チャッピーの「S12.14 中間レビュー」項目1・2）：open の直列化（最後の要求だけ有効）・印の競合・中止の後の結果の扱い・表示と中止の対象。
// 模擬の保存先（メモリ）での決定的な検査で、本物の Dropbox の値ではない。

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
function payload(seed: number, nChunks = 4): WorldPayload {
  const a = new Float32Array(nChunks * 16384);
  for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.37 + seed) * 1000 + i;
  return { name: `地球${seed}`, worldlineId: `wl-${seed}`, simTime: seed, record: { seed }, view: {}, domains: { environment: { version: 1, fields: { h: { type: 'Float32Array', data: new Uint8Array(a.buffer) } } } } };
}
/** 見出しの書き込み（使用中の印）を止めておける模擬の保存先。見出しの書き込みの順を記録する */
class HoldBackend extends MemoryBackend {
  holdHead: Promise<void> | null = null;
  headWrites: string[] = [];
  /** 見出しを書き込んだ後に応答を失わせる（応答だけが失われた自分の書き込みの再現） */
  loseHeadResponse = 0;
  override async upload(path: string, data: Uint8Array, mode: Parameters<MemoryBackend['upload']>[2]) {
    if (path.endsWith('/world.json') && mode.kind === 'update') {
      if (this.holdHead) await this.holdHead;
      const h = JSON.parse(new TextDecoder().decode(data)) as WorldHead;
      const r = await super.upload(path, data, mode);
      this.headWrites.push(`${path.split('/').at(-2)}:${h.lease?.deviceId ?? 'none'}`);
      if (this.loseHeadResponse > 0) { this.loseHeadResponse--; throw new CloudError('通信できません', 'offline'); }
      return r;
    }
    return super.upload(path, data, mode);
  }
}
async function saved(b: MemoryBackend, seeds: number[]) {
  const e = new CloudSaveEngine({ deviceId: 'dev-A', deviceLabel: 'dev-A' });
  e.setAutoSave(false); e.setBackend(b);
  const ids: string[] = [];
  for (const s of seeds) { const p = payload(s); e.detachWorld(); e.setProvider(async () => p); await e.save('manual'); ids.push(e.currentWorldId!); }
  await e.close();
  return ids;
}
function engine(b: MemoryBackend) {
  const e = new CloudSaveEngine({ deviceId: 'dev-B', deviceLabel: 'dev-B', retry: { attempts: 3, random: () => 0, baseMs: 1, sleep: async () => {} } });
  e.setAutoSave(false); e.setBackend(b);
  return e;
}
const leaseOf = async (b: MemoryBackend, id: string) => (JSON.parse(new TextDecoder().decode((await b.download(headPath(id))).data)) as WorldHead).lease;

describe('open の直列化（項目1）', () => {
  it('A の印の書き込み中に B・C を求めると、B は始めずに中止され、C だけが A の後に印をつける', async () => {
    const b = new HoldBackend(), [x, y, z] = await saved(b, [1, 2, 3]);
    const e = engine(b);
    b.headWrites = [];
    let release!: () => void;
    b.holdHead = new Promise<void>(r => { release = r; });
    const pa = e.open(x, { takeOver: true });
    // A が印の段階（中止できない）に入るまで待つ
    for (let i = 0; i < 100 && e.status.progress?.stage !== 'lease'; i++) await tick(2);
    expect(e.status.progress?.stage).toBe('lease');
    expect(e.cancelLoad()).toBe(false);                 // 印の段階は中止できない
    const pb = e.open(y, { takeOver: true }), pc = e.open(z, { takeOver: true });
    await tick(10);
    b.holdHead = null; release();
    await expect(pa).resolves.toMatchObject({ seq: 1 });
    await expect(pb).rejects.toMatchObject({ code: 'aborted' });
    await expect(pc).resolves.toBeTruthy();
    expect(e.currentWorldId).toBe(z);
    // 見出しの書き込みの順：A の印 → C の印（＋A の印の解除）。B の印は無い
    expect(b.headWrites.filter(w => w.startsWith(y))).toEqual([]);
    expect(b.headWrites[0]).toBe(`${x}:dev-B`);
    expect(b.headWrites).toContain(`${z}:dev-B`);
    expect((await leaseOf(b, y))?.deviceId).not.toBe('dev-B');  // B は印をつけていない
    await tick(10);
    expect(await leaseOf(b, x)).toBeNull();             // 前の地球の印は外れる
    expect((await leaseOf(b, z))?.deviceId).toBe('dev-B');
    expect(e.status.phase).toBe('idle');
  });
  it('印の書き込みが競合（別の端末が見出しを書き換えた）：所有権が無いので保存できない状態で開く', async () => {
    const b = new HoldBackend(), [x] = await saved(b, [4]);
    const e = engine(b);
    let release!: () => void;
    b.holdHead = new Promise<void>(r => { release = r; });
    const p = e.open(x, { takeOver: true });
    for (let i = 0; i < 100 && e.status.progress?.stage !== 'lease'; i++) await tick(2);
    // 印の書き込みの前に、別の端末（dev-C）が保存する
    const other = new CloudSaveEngine({ deviceId: 'dev-C', deviceLabel: 'dev-C' });
    other.setAutoSave(false);
    b.holdHead = null;
    other.setBackend(b);
    await other.open(x, { takeOver: true });
    const q = payload(5); other.setProvider(async () => q); other.markDirty(); await other.save('manual');
    release();
    const r = await p;
    expect(r.skipped.join()).toContain('使用中の印をつけられませんでした');
    expect(e.status.phase).toBe('conflict');
    e.setProvider(async () => payload(4));
    e.markDirty();
    await expect(e.save('manual')).rejects.toMatchObject({ code: 'conflict' });  // 保存できない
    expect((await leaseOf(b, x))?.deviceId).toBe('dev-C');                       // 相手の印のまま
  });
  it('印の書き込みの応答だけが失われた（再試行が自分の書き込みと競合）：自分の印なので成功として扱う', async () => {
    const b = new HoldBackend(), [x] = await saved(b, [6]);
    const e = engine(b);
    b.loseHeadResponse = 1;
    const r = await e.open(x, { takeOver: true });
    expect(r.skipped).toEqual([]);
    expect(e.status.phase).toBe('idle');
    expect((await leaseOf(b, x))?.deviceId).toBe('dev-B');
    // 保存できる（rev が Dropbox と一致している）
    e.setProvider(async () => payload(7)); e.markDirty();
    await e.save('manual');
    expect(e.status.lastSavedSeq).toBe(2);
  });
});

describe('中止の後の結果・表示と中止の対象（項目2）', () => {
  it('withRetry：成功しても、中止の後に届いた結果は使わない', async () => {
    const ac = new AbortController();
    const p = withRetry(async () => { await tick(5); return 1; }, { signal: ac.signal, abortReason: () => new CloudError('中止', 'aborted') });
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
  });
  it('mapLimit：最後の項目の完了の間に中止されたら成功で返さない', async () => {
    const ac = new AbortController();
    const p = mapLimit([0, 1], 2, async i => { await tick(i ? 10 : 1); if (i) ac.abort(new Error('中止')); return i; }, { signal: ac.signal });
    await expect(p).rejects.toThrow('中止');
  });
  it('外の signal の listener は、読み込みが終わったら外す', async () => {
    const b = new MemoryBackend(), [x] = await saved(b, [8]);
    const e = engine(b);
    let added = 0, removed = 0;
    const ac = new AbortController();
    const sig = ac.signal;
    const add = sig.addEventListener.bind(sig), rem = sig.removeEventListener.bind(sig);
    sig.addEventListener = ((t: string, l: EventListener, o?: AddEventListenerOptions) => { added++; add(t, l, o); }) as typeof sig.addEventListener;
    sig.removeEventListener = ((t: string, l: EventListener) => { removed++; rem(t, l); }) as typeof sig.removeEventListener;
    await e.openReadOnly(x, { signal: sig });
    expect(added).toBeGreaterThan(0);
    expect(removed).toBe(added);
    ac.abort();                                          // 終わった後の中止は何も変えない
    expect(e.status.message).toBeNull();
  });
  it('裏の読み込み（観察の更新）は、利用者の open の表示と中止の対象を奪わない。中止を受け付けたら「中止しています」を出す', async () => {
    const b = new HoldBackend(), [x, y] = await saved(b, [9, 10]);
    const e = engine(b);
    const dl = b.download.bind(b);
    let gate!: () => void;
    const held = new Promise<void>(r => { gate = r; });
    b.download = async path => { if (path.includes('/chunks/') && path.includes(x)) await held; return dl(path); };
    const po = e.open(x, { takeOver: true });
    await tick(10);
    expect(e.status.progress?.stage).toBe('chunks');
    const pr = e.openReadOnly(y, { background: true });
    await tick(1);
    expect(e.status.progress?.label).toContain('データを受信中');   // open の表示のまま
    expect(e.loadCancellable).toBe(true);
    expect(e.cancelLoad()).toBe(true);                             // 中止するのは open（表示中）
    expect(e.status.progress?.label).toContain('中止しています');
    expect(e.status.progress?.cancellable).toBe(false);
    await expect(pr).resolves.toBeTruthy();                        // 裏の読み込みは止まらない
    gate();
    await expect(po).rejects.toMatchObject({ code: 'aborted' });
    expect(e.status.progress).toBeNull();
    expect(e.status.message).toBe('読み込みを中止しました');
    expect(e.currentWorldId).toBeNull();
  });
  it('Dropbox の読み込みの 1 回の通信には時間の上限がある（打ち切りは再試行できる失敗）', async () => {
    const never: typeof fetch = (_u, init) => new Promise((_r, rej) => { init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))); });
    const d = new DropboxBackend({ token: async () => 't' }, never, 20);
    await expect(d.download('/x')).rejects.toMatchObject({ code: 'offline', message: expect.stringContaining('秒以内に終わりませんでした') });
  });
});
