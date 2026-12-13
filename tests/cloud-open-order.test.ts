import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
/**
 * 見出しの書き込み（使用中の印）を止めておける模擬の保存先。見出しの書き込みの順を記録する。
 * S12.25（「S12.24 中間レビュー」項目1）：以前は「状態の表示が lease になった」ことを、印の書き込みが保存先に届いた印として
 * 使い、止める仕組みも全体の旗（holdHead）だった。実装は lease の表示の後に整合性の値（SHA-256、非同期）を計算してから
 * 書き込むので、CI のように遅い環境では、旗を外した後に印の書き込みが届き、別の端末の書き込みと順序が入れ替わっていた。
 * 今は「指定した端末の印の書き込みが保存先に届いた」ことを promise（entered）で知らせ、その書き込みだけを止める。
 */
class HoldBackend extends MemoryBackend {
  headWrites: string[] = [];
  /** 見出しを書き込んだ後に応答を失わせる（応答だけが失われた自分の書き込みの再現） */
  loseHeadResponse = 0;
  private holdDevice: string | null = null;
  private gate: Promise<void> | null = null;
  private openGate: (() => void) | null = null;
  private signalEntered: (() => void) | null = null;
  /** hold で指定した端末の印の書き込みが保存先に届いたら解決する */
  entered: Promise<void> = Promise.resolve();
  /** 次に届く deviceId の印の書き込みを、release まで止める */
  hold(deviceId: string) {
    this.holdDevice = deviceId;
    this.gate = new Promise<void>(r => { this.openGate = r; });
    this.entered = new Promise<void>(r => { this.signalEntered = r; });
  }
  release() { this.holdDevice = null; this.openGate?.(); }
  private waiters: { entry: string; resolve: () => void }[] = [];
  /** 見出しの書き込み（"<世界>:<端末|none>"）が記録されたら解決する（時間の長さで待たない） */
  waitHeadWrite(entry: string): Promise<void> {
    if (this.headWrites.includes(entry)) return Promise.resolve();
    return new Promise<void>(resolve => { this.waiters.push({ entry, resolve }); });
  }
  override async upload(path: string, data: Uint8Array, mode: Parameters<MemoryBackend['upload']>[2]) {
    if (path.endsWith('/world.json') && mode.kind === 'update') {
      const h = JSON.parse(new TextDecoder().decode(data)) as WorldHead;
      if (this.holdDevice !== null && h.lease?.deviceId === this.holdDevice && this.gate) {
        const g = this.gate;
        this.holdDevice = null;          // 止めるのは 1 回だけ
        this.signalEntered?.();
        await g;
      }
      const r = await super.upload(path, data, mode);
      const entry = `${path.split('/').at(-2)}:${h.lease?.deviceId ?? 'none'}`;
      this.headWrites.push(entry);
      this.waiters = this.waiters.filter(w => (w.entry === entry ? (w.resolve(), false) : true));
      if (this.loseHeadResponse > 0) { this.loseHeadResponse--; throw new CloudError('通信できません', 'offline'); }
      return r;
    }
    return super.upload(path, data, mode);
  }
}
/** promise の結果をすぐに受け取る（後で expect するまで reject が「未処理」にならないように） */
function settle<T>(p: Promise<T>) {
  return p.then(v => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }));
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

// S12.25：同じ場面を、整合性の値（SHA-256）の計算が遅い環境（CI の負荷の再現）でも確かめる。
// 印の段階の表示から実際の書き込みまでに非同期の計算が入るので、遅い環境で順序が入れ替わらないことが要点。
const realDigest = crypto.subtle.digest.bind(crypto.subtle);
describe.each([0, 30])('整合性の値の計算の遅れ %i ms', delayMs => {
beforeAll(() => {
  if (delayMs > 0) vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (a: AlgorithmIdentifier, d: BufferSource) => { await new Promise(r => setTimeout(r, delayMs)); return realDigest(a, d); });
});
afterAll(() => { vi.restoreAllMocks(); });

describe('open の直列化（項目1）', () => {
  it('A の印の書き込み中に B・C を求めると、B は始めずに中止され、C だけが A の後に印をつける', async () => {
    const b = new HoldBackend(), [x, y, z] = await saved(b, [1, 2, 3]);
    const e = engine(b);
    b.headWrites = [];
    b.hold('dev-B');
    const pa = settle(e.open(x, { takeOver: true }));
    // A の印の書き込みが保存先に届く（止まる）まで待つ。時間の長さではなく、届いたことそのものを待つ
    await b.entered;
    expect(e.status.progress?.stage).toBe('lease');
    expect(e.cancelLoad()).toBe(false);                 // 印の段階は中止できない
    const pb = settle(e.open(y, { takeOver: true })), pc = settle(e.open(z, { takeOver: true }));
    await tick(10);
    b.release();
    const [ra, rb, rc] = await Promise.all([pa, pb, pc]);
    expect(ra).toMatchObject({ ok: true, v: { seq: 1 } });
    expect(rb).toMatchObject({ ok: false, e: { code: 'aborted' } });
    expect(rc.ok).toBe(true);
    expect(e.currentWorldId).toBe(z);
    // 見出しの書き込みの順：A の印 → C の印（＋A の印の解除）。B の印は無い
    expect(b.headWrites.filter(w => w.startsWith(y))).toEqual([]);
    expect(b.headWrites[0]).toBe(`${x}:dev-B`);
    expect(b.headWrites).toContain(`${z}:dev-B`);
    expect((await leaseOf(b, y))?.deviceId).not.toBe('dev-B');  // B は印をつけていない
    await b.waitHeadWrite(`${x}:none`);                 // 前の地球の印の解除（待たずに行う書き込み）が届くのを待つ
    expect(await leaseOf(b, x)).toBeNull();             // 前の地球の印は外れる
    expect((await leaseOf(b, z))?.deviceId).toBe('dev-B');
    expect(e.status.phase).toBe('idle');
  });
  it('印の書き込みが競合（別の端末が見出しを書き換えた）：所有権が無いので保存できない状態で開く', async () => {
    const b = new HoldBackend(), [x] = await saved(b, [4]);
    const e = engine(b);
    b.hold('dev-B');
    const p = settle(e.open(x, { takeOver: true }));
    // dev-B の印の書き込みが保存先に届いて止まった後で（見出しの rev は読み込み時のまま）、別の端末（dev-C）が開いて保存する
    await b.entered;
    const other = new CloudSaveEngine({ deviceId: 'dev-C', deviceLabel: 'dev-C' });
    other.setAutoSave(false);
    other.setBackend(b);
    await other.open(x, { takeOver: true });
    expect(other.status.phase).toBe('idle');
    const q = payload(5); other.setProvider(async () => q); other.markDirty(); await other.save('manual');
    b.release();
    const res = await p;
    if (!res.ok) throw res.e;
    const r = res.v;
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
    // open がチャンクの受信に入ったこと（止めた受信が保存先に届いたこと）を promise で知る（S12.25：時間の長さで待たない）
    let signalEntered!: () => void;
    const entered = new Promise<void>(r => { signalEntered = r; });
    b.download = async path => { if (path.includes('/chunks/') && path.includes(x)) { signalEntered(); await held; } return dl(path); };
    const po = e.open(x, { takeOver: true });
    await entered;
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
});
