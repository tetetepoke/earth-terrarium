import { describe, expect, it } from 'vitest';
import { MemoryBackend } from './memory-backend';
import { CloudError } from '../src/storage/cloud/backend';
import { commitPath, headPath, type WorldHead, type WorldPayload } from '../src/storage/cloud/format';
import { abortableSleep, mapLimit, withRetry } from '../src/storage/cloud/retry';
import { CloudSaveEngine, type SaveStatus } from '../src/storage/cloud/save-engine';

// S12.14（チャッピーの「S12.13／起動性能レビュー」項目1・2）：読み込みの待ち・枠の取得と 429 の競合、中止の意味の保証。
// 模擬の保存先（メモリ）と模擬の時計での決定的な検査で、本物の Dropbox の値ではない。

type Plan = (n: number, path: string) => { delayMs?: number; error?: CloudError } | undefined;
/** チャンクの取得の n 回目ごとに、遅延・失敗を決められる模擬の保存先。取得を始めた時刻（模擬の時計）と 429 の待ちの期限を記録する */
class ScriptBackend extends MemoryBackend {
  plan: Plan = () => undefined;
  clock = { t: 0 };
  chunkGets = 0; inflight = 0; maxInflight = 0;
  log: ({ kind: 'start'; t: number; n: number } | { kind: '429'; t: number; until: number })[] = [];
  commitGets: string[] = [];
  hold: Promise<void> | null = null;           // 取得を止めておく（中止の検査）
  noHeaderPauseMs = 0;                          // Retry-After の無い 429 で期待する最小の待ち
  afterAbortStarts = 0; aborted = false;
  override async download(path: string) {
    if (path.includes('/commits/')) this.commitGets.push(path);
    if (!path.includes('/chunks/')) return super.download(path);
    const n = ++this.chunkGets;
    if (this.aborted) this.afterAbortStarts++;
    this.log.push({ kind: 'start', t: this.clock.t, n });
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try {
      const p = this.plan(n, path);
      await new Promise(r => setTimeout(r, p?.delayMs ?? 1));
      if (this.hold) await this.hold;
      if (p?.error) {
        if (p.error.code === 'rate_limit') this.log.push({ kind: '429', t: this.clock.t, until: this.clock.t + (p.error.retryAfterMs ?? this.noHeaderPauseMs) });
        throw p.error;
      }
      return await super.download(path);
    } finally { this.inflight--; }
  }
  /** 429 の後に始めた取得が、その 429 の待ちの期限より前に始まっていないか */
  violations() {
    const out: string[] = [];
    let until = -Infinity;
    for (const ev of this.log) {
      if (ev.kind === '429') until = Math.max(until, ev.until);
      else if (ev.t < until) out.push(`取得 #${ev.n} が t=${ev.t} に始まった（待ちの期限 ${until}）`);
    }
    return out;
  }
}
function engine(b: ScriptBackend, deviceId: string, over: Partial<ConstructorParameters<typeof CloudSaveEngine>[0]> = {}) {
  const e = new CloudSaveEngine({
    deviceId, deviceLabel: deviceId, now: () => b.clock.t,
    retry: { attempts: 6, random: () => 0, baseMs: 800, sleep: async (ms: number) => { b.clock.t += ms; } }, ...over
  });
  e.setAutoSave(false); e.setBackend(b);
  return e;
}
function payload(seed: number, nChunks = 12): WorldPayload {
  const a = new Float32Array(nChunks * 16384);
  for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.37 + seed) * 1000 + i;
  return { name: `地球${seed}`, worldlineId: `wl-${seed}`, simTime: seed, record: { seed }, view: {}, domains: { environment: { version: 1, fields: { h: { type: 'Float32Array', data: new Uint8Array(a.buffer) } } } } };
}
async function saved(b: ScriptBackend, list: [number, number][]) {
  const e = new CloudSaveEngine({ deviceId: 'dev-A', deviceLabel: 'dev-A' });
  e.setAutoSave(false); e.setBackend(b);
  const ids: string[] = [];
  for (const [s, n] of list) { const p = payload(s, n); e.detachWorld(); e.setProvider(async () => p); await e.save('manual'); ids.push(e.currentWorldId!); }
  await e.close();
  return ids;
}
const same = (x: Uint8Array, y: Uint8Array) => x.byteLength === y.byteLength && Buffer.compare(Buffer.from(x), Buffer.from(y)) === 0;
const lease = async (b: MemoryBackend, id: string) => (JSON.parse(new TextDecoder().decode((await b.download(headPath(id))).data)) as WorldHead).lease;
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));

describe('429 と枠の取得の競合（項目1）', () => {
  it('遅れて届いた 429：枠を返す前に待ちの期限を更新するので、起こされた待機者が期限の前に取得を始めない', async () => {
    const b = new ScriptBackend(), [id] = await saved(b, [[1, 24]]);
    // 1 本目だけ遅く 429（ほかの取得が先に終わり、待機者が起こされる状況）、その後もときどき 429
    b.plan = n => n === 1 ? { delayMs: 8, error: new CloudError('too many', 'rate_limit', 1000) } : n === 9 ? { delayMs: 3, error: new CloudError('too many', 'rate_limit', 500) } : undefined;
    const e = engine(b, 'dev-B', { readConcurrency: 4 });
    const r = await e.open(id, { takeOver: true });
    expect(b.violations()).toEqual([]);
    expect(b.log.filter(x => x.kind === '429')).toHaveLength(2);
    expect(same(r.payload.domains.environment.fields.h.data, payload(1, 24).domains.environment.fields.h.data)).toBe(true);
  });
  it('上限を下げた後の 429：その取得の枠を返して待機者を起こすより先に期限を延ばすので、起こされた待機者は期限まで取得を始めない（release と onRetry の競合）', async () => {
    const b = new ScriptBackend(), [id] = await saved(b, [[17, 24]]);
    let second = false;
    // 1 本目の 429 で上限 4 → 2。待ちの後、最初に始めた取得が遅れて 429（このとき 2 本が枠の空きを待っている）
    b.plan = n => {
      if (n === 1) return { delayMs: 2, error: new CloudError('too many', 'rate_limit', 100) };
      if (b.clock.t >= 100 && !second) { second = true; return { delayMs: 15, error: new CloudError('too many', 'rate_limit', 1000) }; }
      return { delayMs: 1 };
    };
    const sleepers: { until: number; wake: () => void }[] = [];
    const sleep = (ms: number) => new Promise<void>(r => sleepers.push({ until: b.clock.t + ms, wake: r }));
    const advance = async (t: number) => { b.clock.t = t; for (const x of sleepers.splice(0)) { if (x.until <= t) x.wake(); else sleepers.push(x); } await tick(30); };
    const e = engine(b, 'dev-B', { readConcurrency: 4, retry: { attempts: 6, random: () => 0, baseMs: 800, sleep } });
    const p = e.open(id, { takeOver: true });
    await tick(30);
    await advance(400);                           // 再試行の待ち（バックオフの下限 400 ms ＞ Retry-After 100 ms）の終わり
    expect(second).toBe(true);
    expect(b.log.filter(x => x.kind === '429')).toHaveLength(2);
    expect(b.violations()).toEqual([]);
    for (let t = 1400; sleepers.length || b.inflight; t += 1000) await advance(t);
    const r = await p;
    expect(b.violations()).toEqual([]);
    expect(same(r.payload.domains.environment.fields.h.data, payload(17, 24).domains.environment.fields.h.data)).toBe(true);
  });
  it('Retry-After の無い 429 でも、枠を返す前に最小の待ち（baseMs/2 = 400 ms）を置き、再試行の待ちで延ばす', async () => {
    const b = new ScriptBackend(), [id] = await saved(b, [[2, 16]]);
    b.noHeaderPauseMs = 400;
    b.plan = n => n === 2 ? { delayMs: 6, error: new CloudError('too many', 'rate_limit') } : n === 7 ? { delayMs: 2, error: new CloudError('too many', 'rate_limit') } : undefined;
    const e = engine(b, 'dev-B', { readConcurrency: 4 });
    const r = await e.open(id, { takeOver: true });
    expect(b.log.filter(x => x.kind === '429')).toHaveLength(2);
    expect(b.violations()).toEqual([]);
    expect(same(r.payload.domains.environment.fields.h.data, payload(2, 16).domains.environment.fields.h.data)).toBe(true);
  });
  it('複数の Retry-After：同じ時刻に届いた 3 つの 429 では上限を 1 回だけ下げ、遅い方の期限（3000 ms）まで、どの取得も始めない', async () => {
    const b = new ScriptBackend(), [id] = await saved(b, [[3, 20]]);
    b.plan = n => n === 1 ? { delayMs: 3, error: new CloudError('too many', 'rate_limit', 1000) }
      : n === 2 ? { delayMs: 5, error: new CloudError('too many', 'rate_limit', 3000) }
      : n === 3 ? { delayMs: 7, error: new CloudError('too many', 'rate_limit', 2000) } : undefined;
    // 時計は手で進める（眠りは時計が期限に届くまで起きない）
    const sleepers: { until: number; wake: () => void }[] = [];
    const sleep = (ms: number) => new Promise<void>(r => sleepers.push({ until: b.clock.t + ms, wake: r }));
    const advance = async (t: number) => { b.clock.t = t; for (const s of sleepers.splice(0)) { if (s.until <= t) s.wake(); else sleepers.push(s); } await tick(25); };
    const e = engine(b, 'dev-B', { readConcurrency: 8, retry: { attempts: 6, random: () => 0, baseMs: 800, sleep } });
    const p = e.open(id, { takeOver: true });
    await tick(40);
    const first429 = b.log.findIndex(x => x.kind === '429');
    expect(b.log.filter(x => x.kind === '429')).toHaveLength(3);
    const startsAfter429 = () => b.log.slice(first429).filter(x => x.kind === 'start').length;
    expect(startsAfter429()).toBe(0);
    await advance(1000);
    expect(startsAfter429()).toBe(0);
    await advance(2000);
    expect(startsAfter429()).toBe(0);
    for (let t = 3000; sleepers.length || b.inflight; t += 1000) await advance(t);
    const r = await p;
    expect(startsAfter429()).toBeGreaterThan(0);
    expect(b.violations()).toEqual([]);
    expect(e.lastLoad!.ceiling).toBe(7);          // 8 → 429 の出た数より 1 小さい数（1 回だけ下げた）
    expect(same(r.payload.domains.environment.fields.h.data, payload(3, 20).domains.environment.fields.h.data)).toBe(true);
  });
  it('429 の待ちの間に中止すると、待ちの途中でもすぐ aborted で失敗し、その後に取得を始めない', async () => {
    const b = new ScriptBackend(), [a, z] = await saved(b, [[4, 8], [5, 16]]);
    const e = engine(b, 'dev-B', { readConcurrency: 4 });
    await e.open(a, { takeOver: true });
    const before = await lease(b, z);
    b.chunkGets = 0; b.log = [];
    // Retry-After の待ちが終わらない時計（実時間で待つ眠り）。中止で待ちから抜けられることを確かめる
    const e2 = engine(b, 'dev-B', { readConcurrency: 4, retry: { attempts: 6, random: () => 0, sleep: () => new Promise<void>(() => {}) } });
    await e2.open(a, { takeOver: true });
    b.plan = n => n === 1 ? { error: new CloudError('too many', 'rate_limit', 60_000) } : undefined;
    b.chunkGets = 0;
    const ac = new AbortController();
    const p = e2.open(z, { takeOver: true, signal: ac.signal });
    await tick(30);                               // 429 を受けて、全部が待ちに入る
    const startedBefore = b.chunkGets;
    b.aborted = true; ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    await tick(10);
    expect(b.afterAbortStarts).toBe(0);
    expect(b.chunkGets).toBe(startedBefore);
    expect(e2.currentWorldId).toBe(a);
    expect(e2.status.phase).toBe('idle');
    expect(e2.status.progress).toBeNull();
    expect(await lease(b, z)).toEqual(before);
    void e;
  });
  it('枠の空きを待っている間の中止：待ちの列から外れて失敗し、始めていた取得が終わるのを待ってから返る（返った後に進み具合が変わらない）', async () => {
    const b = new ScriptBackend(), [a, z] = await saved(b, [[6, 8], [7, 24]]);
    const e = engine(b, 'dev-B', { readConcurrency: 4 });
    await e.open(a, { takeOver: true });
    b.chunkGets = 0;
    let release!: () => void;
    // 1 本目の 429 で上限を 2 に下げ、待ちの後は取得を止めておく（枠の空きを待つ取得ができる）
    // 止めるのは 2 本目の取得から（時刻に頼らず、決まった取得で止める。以前は 20 ms 後に止めていたため、まれに全部の取得が先に終わっていた）
    b.plan = n => { if (n === 2) b.hold = new Promise<void>(r => { release = r; }); return n === 1 ? { error: new CloudError('too many', 'rate_limit', 100) } : undefined; };
    const seen: SaveStatus[] = [];
    e.onStatus(s => seen.push(s));
    const ac = new AbortController();
    const p = e.open(z, { takeOver: true, signal: ac.signal });
    await tick(40);
    expect(b.inflight).toBeGreaterThan(0);
    b.aborted = true; ac.abort();
    let settled = false;
    p.catch(() => {}).finally(() => { settled = true; });
    await tick(10);
    expect(settled).toBe(false);                  // 始めていた取得がまだ終わっていないので、まだ返らない
    release(); b.hold = null;
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    const n = seen.length;
    await tick(20);
    expect(seen.length).toBe(n);                  // 返った後に状態が変わらない
    expect(b.afterAbortStarts).toBe(0);
    expect(e.currentWorldId).toBe(a);
    expect(e.status.progress).toBeNull();
  });
});

describe('中止の意味（項目2）', () => {
  it('別の open が始まると前の open は aborted（置き換え）で失敗し、前の読み込みの進み具合・状態が新しい読み込みに混ざらない', async () => {
    const b = new ScriptBackend(), [x, y] = await saved(b, [[8, 30], [9, 10]]);
    const e = engine(b, 'dev-B', { readConcurrency: 2 });
    const seen: SaveStatus[] = [];
    const p1 = e.open(x, { takeOver: true });
    await tick(8);
    let started = false;
    e.onStatus(s => { if (started) seen.push(s); });
    started = true;
    const p2 = e.open(y, { takeOver: true });
    await expect(p1).rejects.toMatchObject({ code: 'aborted' });
    const r2 = await p2;
    expect(r2.payload.name).toBe('地球9');
    expect(e.currentWorldId).toBe(y);
    // 新しい open の後の進み具合は、y のチャンクの総数のものだけ
    const totals = new Set(seen.map(s => s.progress).filter(pr => pr?.stage === 'chunks').map(pr => pr!.total));
    expect([...totals]).toHaveLength(1);
    expect(seen.every(s => !s.message?.includes('中止'))).toBe(true);
    expect((await lease(b, x))?.deviceId).not.toBe('dev-B'); // 置き換えられた方の地球には印を付けない
    expect((await lease(b, y))?.deviceId).toBe('dev-B');
    await tick(20);
    expect(e.status.progress).toBeNull();
    expect(e.status.phase).toBe('idle');
  });
  it('失敗の直後にもう一度開くと、前の失敗の再試行の知らせ・進み具合が混ざらずに成功する', async () => {
    const b = new ScriptBackend(), [id] = await saved(b, [[10, 16]]);
    const e = engine(b, 'dev-B', { readConcurrency: 4, retry: { attempts: 2, random: () => 0, sleep: async (ms: number) => { b.clock.t += ms; } } });
    b.plan = () => ({ error: new CloudError('通信できません', 'offline') });
    await expect(e.open(id, { takeOver: true })).rejects.toMatchObject({ code: 'offline' });
    b.plan = () => undefined;
    const seen: SaveStatus[] = [];
    e.onStatus(s => seen.push(s));
    const r = await e.open(id, { takeOver: true });
    await tick(20);
    expect(seen.every(s => !s.message?.includes('再試行'))).toBe(true);
    expect(e.status.progress).toBeNull();
    expect(e.status.message).toBeNull();
    expect(same(r.payload.domains.environment.fields.h.data, payload(10, 16).domains.environment.fields.h.data)).toBe(true);
  });
  it('読むだけの読み込みの中止は破損と扱わず、過去の保存へ切り替えずに aborted で失敗する', async () => {
    const b = new ScriptBackend();
    // 2 回保存した地球（目録が 2 つ）
    const w = new CloudSaveEngine({ deviceId: 'dev-A', deviceLabel: 'dev-A' }); w.setAutoSave(false); w.setBackend(b);
    let p = payload(11, 12); w.setProvider(async () => p); await w.save('manual');
    p = payload(12, 12); w.markDirty(); await w.save('manual');
    const id = w.currentWorldId!; await w.close();
    const e = engine(b, 'dev-C', { readConcurrency: 2 });
    const ac = new AbortController();
    b.commitGets = [];
    b.plan = n => { if (n === 3) ac.abort(); return undefined; };
    await expect(e.openReadOnly(id, { signal: ac.signal })).rejects.toMatchObject({ code: 'aborted' });
    expect(b.commitGets).toEqual([commitPath(id, 2)]); // 古い目録（#1）へ切り替えていない
    expect(e.status.progress).toBeNull();
    // 中止できる → cancelLoad でも同じ
    b.plan = n => { if (n === 2) e.cancelLoad(); return undefined; };
    b.commitGets = []; b.chunkGets = 0;
    await expect(e.openReadOnly(id)).rejects.toMatchObject({ code: 'aborted' });
    expect(b.commitGets.includes(commitPath(id, 1))).toBe(false); // 目録 #2 は記憶から使う。#1 へ切り替えていない
    b.plan = () => undefined;
    await expect(e.openReadOnly(id)).resolves.toMatchObject({ seq: 2 }); // 中止の後にもう一度読める
  });
  it('使用中の印を書き込む段階は中止できない：その段階での中止は無視され、読み込みは完了して印が付く', async () => {
    const b = new ScriptBackend(), [id] = await saved(b, [[13, 8]]);
    const e = engine(b, 'dev-B');
    const ac = new AbortController();
    const flags: boolean[] = [];
    e.onStatus(s => {
      if (s.progress?.stage === 'chunks') flags.push(e.loadCancellable);
      if (s.progress?.stage === 'lease' && !ac.signal.aborted) { expect(s.progress.cancellable).toBe(false); expect(e.cancelLoad()).toBe(false); flags.push(e.loadCancellable); ac.abort(); }
    });
    const r = await e.open(id, { takeOver: true, signal: ac.signal });
    expect(r.payload.name).toBe('地球13');
    expect(flags[0]).toBe(true);
    expect(flags[flags.length - 1]).toBe(false);
    expect((await lease(b, id))?.deviceId).toBe('dev-B');
    expect(e.currentWorldId).toBe(id);
    expect(e.loadCancellable).toBe(false);
  });
  it('印の書き込み中に次の open が始まると、前の open が終わるのを待ってから始める（前の地球の印は外す）', async () => {
    const b = new ScriptBackend(), [x, y] = await saved(b, [[14, 6], [15, 6]]);
    const e = engine(b, 'dev-B');
    let p2: Promise<unknown> | null = null;
    e.onStatus(s => { if (s.progress?.stage === 'lease' && !p2) p2 = e.open(y, { takeOver: true }); });
    const r1 = await e.open(x, { takeOver: true });
    expect(r1.payload.name).toBe('地球14');
    await p2;
    await tick(10);
    expect(e.currentWorldId).toBe(y);
    expect(await lease(b, x)).toBeNull();
    expect((await lease(b, y))?.deviceId).toBe('dev-B');
  });
});

describe('再試行・mapLimit の中止と回帰', () => {
  it('withRetry：待ちの途中の中止ですぐ失敗し、中止の後は再試行の知らせを出さない', async () => {
    const ac = new AbortController();
    const notes: number[] = [];
    let calls = 0;
    const p = withRetry(async () => { calls++; throw new CloudError('x', 'offline'); }, { attempts: 5, signal: ac.signal, abortReason: () => new CloudError('中止', 'aborted'), onRetry: n => notes.push(n), sleep: () => new Promise<void>(() => {}) });
    await tick(5);
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toBe(1);
    expect(notes).toEqual([1]);
    await expect(abortableSleep(10, undefined, ac.signal, () => 'r')).rejects.toBe('r');
  });
  it('mapLimit：失敗しても、始めていた項目が全部終わってから最初の失敗で返る（保存の送信も同じ）', async () => {
    let slowDone = false;
    const order: string[] = [];
    await expect(mapLimit([0, 1, 2, 3], 2, async i => {
      if (i === 0) { await tick(20); slowDone = true; order.push('slow'); return; }
      if (i === 1) { await tick(2); order.push('fail'); throw new Error('最初の失敗'); }
      order.push(`start${i}`);
    })).rejects.toThrow('最初の失敗');
    expect(slowDone).toBe(true);
    expect(order).toEqual(['fail', 'slow']);
  });
  it('保存の途中で送信が失敗しても、残りの送信が終わってから失敗を報告し、その後に送信しない', async () => {
    const b = new ScriptBackend();
    const e = new CloudSaveEngine({ deviceId: 'dev-A', deviceLabel: 'dev-A', concurrency: 3, retry: { attempts: 1 } });
    e.setAutoSave(false); e.setBackend(b);
    const p = payload(16, 12); e.setProvider(async () => p);
    let n = 0;
    const up = b.upload.bind(b);
    b.upload = async (path, data, mode) => { if (path.includes('/chunks/') && ++n === 2) throw new CloudError('通信できません', 'offline'); await tick(3); return up(path, data, mode); };
    await expect(e.save('manual')).rejects.toBeTruthy();
    const after = b.uploads.length;
    await tick(30);
    expect(b.uploads.length).toBe(after);
    expect(e.status.lastSavedAt).toBeNull();
    // 次の保存は成功する
    b.upload = up;
    await e.save('manual');
    expect(e.status.lastSavedAt).not.toBeNull();
  });
});
