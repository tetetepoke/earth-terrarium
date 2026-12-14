import { describe, expect, it } from 'vitest';
import { MemoryBackend } from './memory-backend';
import { CloudError } from '../src/storage/cloud/backend';
import { headPath, type WorldHead, type WorldPayload } from '../src/storage/cloud/format';
import { mapLimit } from '../src/storage/cloud/retry';
import { CloudSaveEngine, DEFAULT_READ_CONCURRENCY, type LoadStage, type SaveStatus } from '../src/storage/cloud/save-engine';

// 起動の改善 (a)+(d)（チャッピーの「開発版・起動性能レビュー」）：読み込みの同時の数・429 と Retry-After・再試行の上限・中止・
// 失敗したときの状態・進み具合の段階。模擬の保存先（メモリ）での検査で、本物の Dropbox の値ではない。

/** 取得中の数を数え、上限を超えると 429 を返せる模擬の保存先 */
class LoadBackend extends MemoryBackend {
  inflight = 0; maxInflight = 0; chunkGets = 0;
  rateLimitAbove = Infinity; retryAfterMs = 1000; rateLimited = 0;
  failChunksOf: string | null = null;
  onChunk: ((n: number) => void) | null = null;
  override async download(path: string) {
    if (!path.includes('/chunks/')) return super.download(path);
    this.chunkGets++;
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try {
      await new Promise(r => setTimeout(r, 1));
      if (this.inflight > this.rateLimitAbove) { this.rateLimited++; throw new CloudError('too many requests', 'rate_limit', this.retryAfterMs); }
      if (this.failChunksOf && path.includes(this.failChunksOf)) throw new CloudError('通信できません', 'offline');
      return await super.download(path);
    } finally { this.inflight--; this.onChunk?.(this.chunkGets); }
  }
}
const sleeps: number[] = [];
const retry = { attempts: 4, sleep: async (ms: number) => { sleeps.push(ms); }, random: () => 0 };
function engine(b: MemoryBackend, deviceId: string, over: Partial<ConstructorParameters<typeof CloudSaveEngine>[0]> = {}) {
  const e = new CloudSaveEngine({ deviceId, deviceLabel: deviceId, retry, ...over });
  e.setAutoSave(false); e.setBackend(b);
  return e;
}
/** 64 KB のチャンクが約 nChunks 個になる、チャンクごとに内容の違う保存データ */
function payload(seed: number, nChunks = 12): WorldPayload {
  const a = new Float32Array(nChunks * 16384);
  for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.37 + seed) * 1000 + i;
  return { name: `地球${seed}`, worldlineId: `wl-${seed}`, simTime: 0, record: { seed }, view: {}, domains: { environment: { version: 1, fields: { h: { type: 'Float32Array', data: new Uint8Array(a.buffer) } } } } };
}
async function saved(b: MemoryBackend, ...seeds: number[]) {
  const e = engine(b, 'dev-A'), ids: string[] = [];
  for (const s of seeds) { const p = payload(s); e.detachWorld(); e.setProvider(async () => p); await e.save('manual'); ids.push(e.currentWorldId!); }
  await e.close();
  return ids;
}
/** 大きな配列の比較（失敗のときに巨大な差分を出さない） */
const same = (x: Uint8Array, y: Uint8Array) => x.byteLength === y.byteLength && Buffer.compare(Buffer.from(x), Buffer.from(y)) === 0;
const lease = async (b: MemoryBackend, id: string) => (JSON.parse(new TextDecoder().decode((await b.download(headPath(id))).data)) as WorldHead).lease;

describe('読み込みの同時の数', () => {
  it('既定は DEFAULT_READ_CONCURRENCY（8）、readConcurrency・concurrency（以前の共通の設定）で変えられる', async () => {
    expect(DEFAULT_READ_CONCURRENCY).toBe(8);
    for (const [over, want] of [[{}, 8], [{ readConcurrency: 4 }, 4], [{ readConcurrency: 12 }, 12], [{ concurrency: 2 }, 2], [{ concurrency: 2, readConcurrency: 6 }, 6]] as const) {
      const b = new LoadBackend(), [id] = await saved(b, 1);
      const r = await engine(b, 'dev-B', over).open(id, { takeOver: true });
      expect(b.maxInflight).toBe(want);
      expect(same(r.payload.domains.environment.fields.h.data, payload(1).domains.environment.fields.h.data)).toBe(true);
    }
  });
  it('mapLimit：同時の数 0・NaN でも 1 として処理する（何もせずに成功しない）。失敗の後は新しい項目を始めない', async () => {
    expect(await mapLimit([1, 2, 3], 0, async x => x * 2)).toEqual([2, 4, 6]);
    expect(await mapLimit([1, 2], NaN, async x => x)).toEqual([1, 2]);
    let started = 0;
    await expect(mapLimit(Array.from({ length: 20 }, (_, i) => i), 2, async i => { started++; await new Promise(r => setTimeout(r, 1)); if (i === 1) throw new Error('x'); })).rejects.toThrow('x');
    expect(started).toBeLessThanOrEqual(3);
  });
});

describe('429・Retry-After・再試行の上限', () => {
  it('同時の数の上限を超えると 429 になる保存先でも、Retry-After を待って全部を正しく読み込む', async () => {
    const b = new LoadBackend(), [id] = await saved(b, 2);
    b.rateLimitAbove = 3; sleeps.length = 0;
    // 時計を模擬する：待つと時計が進む（Retry-After の待ちの間の 429 を 1 回と数えるため）
    let clock = 0;
    const e = engine(b, 'dev-B', { readConcurrency: 8, now: () => clock, retry: { attempts: 5, random: () => 0, sleep: async (ms: number) => { sleeps.push(ms); clock += ms; } } });
    const r = await e.open(id, { takeOver: true });
    expect(e.lastLoad!.maxLimit).toBe(8);
    expect(e.lastLoad!.ceiling).toBeLessThanOrEqual(3);
    expect(b.rateLimited).toBeGreaterThan(0);
    expect(sleeps.some(ms => ms >= 1000)).toBe(true);
    expect(same(r.payload.domains.environment.fields.h.data, payload(2).domains.environment.fields.h.data)).toBe(true);
  });
  it('再試行の上限を超えて失敗したら、それ以降の取得を始めず、開いていた地球・保存の状態・相手の地球の使用中の印を変えない', async () => {
    const b = new LoadBackend(), [a, z] = await saved(b, 3, 4);
    const e = engine(b, 'dev-B', { readConcurrency: 4 });
    await e.open(a, { takeOver: true });
    const before = await lease(b, z);
    b.failChunksOf = z; b.chunkGets = 0;
    await expect(e.open(z, { takeOver: true })).rejects.toMatchObject({ code: 'offline' });
    // 4 回の試行 × 同時 4 本 を大きく超えない（失敗の後に残りを取りに行かない）
    expect(b.chunkGets).toBeLessThanOrEqual(4 * 4 + 4);
    expect(e.currentWorldId).toBe(a);
    expect(e.status.phase).toBe('idle');
    expect(e.status.progress).toBeNull();
    expect(await lease(b, z)).toEqual(before);
  });
});

describe('読み込みの中止', () => {
  it('中止すると残りの取得を始めず aborted で失敗し、開いていた地球・使用中の印を変えない', async () => {
    const b = new LoadBackend(), [a, z] = await saved(b, 5, 6);
    const e = engine(b, 'dev-B', { readConcurrency: 2 });
    await e.open(a, { takeOver: true });
    const before = await lease(b, z);
    const ac = new AbortController();
    b.chunkGets = 0; b.onChunk = n => { if (n >= 3) ac.abort(); };
    await expect(e.open(z, { takeOver: true, signal: ac.signal })).rejects.toMatchObject({ code: 'aborted' });
    expect(b.chunkGets).toBeLessThan(8);
    expect(e.currentWorldId).toBe(a);
    expect(e.status.phase).toBe('idle');
    expect(e.status.message).toBe('読み込みを中止しました');
    expect(await lease(b, z)).toEqual(before);
    // 中止の後にもう一度開ける
    b.onChunk = null;
    const r = await e.open(z, { takeOver: true });
    expect(same(r.payload.domains.environment.fields.h.data, payload(6).domains.environment.fields.h.data)).toBe(true);
  });
});

describe('読み込みの進み具合', () => {
  it('段階（見出し → 目録 → データ → 使用中の印）と取得済み/総数を出し、終わったら消す（読むだけの読み込みも）', async () => {
    const b = new LoadBackend(), [id] = await saved(b, 7);
    const e = engine(b, 'dev-B');
    const seen: SaveStatus[] = [];
    e.onStatus(s => seen.push(s));
    await e.open(id, { takeOver: true });
    const stages = seen.map(s => s.progress?.stage).filter((x): x is LoadStage => !!x);
    expect([...new Set(stages)]).toEqual(['head', 'commit', 'chunks', 'lease']);
    const chunks = seen.map(s => s.progress).filter(p => p?.stage === 'chunks');
    const last = chunks[chunks.length - 1]!;
    expect(last.done).toBe(last.total);
    expect(last.total).toBeGreaterThan(10);
    expect(last.bytesDone).toBe(last.bytesTotal);
    expect(chunks.every((p, i) => i === 0 || p!.done >= chunks[i - 1]!.done)).toBe(true);
    expect(e.status.progress).toBeNull();
    const ro = engine(b, 'dev-C');
    await ro.openReadOnly(id);
    expect(ro.status.progress).toBeNull();
  });
});

describe('読み込みの表示の文', () => {
  it('段階 n/4 と取得済み/総数・MB を出し、保存の進み具合（段階なし）は null', async () => {
    const { loadingProgressText } = await import('../src/ui/cloud-panel');
    expect(loadingProgressText(null)).toBeNull();
    expect(loadingProgressText({ label: '保存中', done: 1, total: 3, bytesDone: 0, bytesTotal: 0 })).toBeNull();
    expect(loadingProgressText({ label: '地球の見出しを読み込んでいます', done: 0, total: 1, bytesDone: 0, bytesTotal: 0, stage: 'head' })).toBe('見出し（段階 1/4）：地球の見出しを読み込んでいます');
    expect(loadingProgressText({ label: 'x', done: 12, total: 337, bytesDone: 1048576 * 1.25, bytesTotal: 1048576 * 6.2, stage: 'chunks' })).toBe('データ（段階 3/4）：12/337 チャンク・1.3/6.2 MB');
  });
});
