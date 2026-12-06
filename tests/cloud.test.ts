import { describe, expect, it } from 'vitest';
import { CloudError, type CloudBackend, type EntryMeta, type WriteMode } from '../src/storage/cloud/backend';
import { CHUNK_BYTES, canonicalJSON, planChunks } from '../src/storage/cloud/chunks';
import { chunkFile, commitPath, headPath, type WorldHead, type WorldPayload } from '../src/storage/cloud/format';
import { pauseDecision } from '../src/storage/cloud/memory-guard';
import { backoffMs, withRetry } from '../src/storage/cloud/retry';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';

/** Dropbox の振る舞い（rev・strict_conflict・not_found）を再現するメモリ上の保存先 */
class MemoryBackend implements CloudBackend {
  files = new Map<string, { data: Uint8Array; rev: string; at: string }>();
  uploads: string[] = [];
  failNext = 0;
  /** 次の upload を Dropbox 側では成功させ、応答だけ失わせる（iPhone のアプリ切り替え時など） */
  loseResponseNext: ((path: string) => boolean) | null = null;
  private n = 0;
  private maybeFail() { if (this.failNext > 0) { this.failNext--; throw new CloudError('通信できません', 'offline'); } }
  async upload(path: string, data: Uint8Array, mode: WriteMode): Promise<EntryMeta> {
    this.maybeFail();
    const ex = this.files.get(path);
    if (mode.kind === 'add' && ex) throw new CloudError('conflict', 'conflict');
    if (mode.kind === 'update' && (!ex || ex.rev !== mode.rev)) throw new CloudError('conflict', 'conflict');
    const rev = `r${++this.n}`;
    this.files.set(path, { data: data.slice(), rev, at: new Date().toISOString() });
    this.uploads.push(path);
    if (this.loseResponseNext?.(path)) { this.loseResponseNext = null; throw new CloudError('通信できません', 'offline'); }
    return { path, name: path.split('/').pop()!, folder: false, rev, size: data.byteLength };
  }
  async download(path: string) {
    this.maybeFail();
    const f = this.files.get(path);
    if (!f) throw new CloudError('not found', 'not_found');
    return { data: f.data.slice(), meta: { path, name: path.split('/').pop()!, folder: false, rev: f.rev, size: f.data.byteLength } };
  }
  async list(path: string) {
    const out = new Map<string, EntryMeta>();
    for (const [p, f] of this.files) {
      if (!p.startsWith(path + '/')) continue;
      const rest = p.slice(path.length + 1), name = rest.split('/')[0];
      out.set(name, rest.includes('/') ? { path: `${path}/${name}`, name, folder: true } : { path: p, name, folder: false, rev: f.rev, size: f.data.byteLength, serverModified: f.at });
    }
    return [...out.values()];
  }
  async metadata(path: string) { const f = this.files.get(path); return f ? { path, name: path.split('/').pop()!, folder: false, rev: f.rev } : null; }
  async remove(path: string) { this.files.delete(path); }
  async spaceUsage() { let used = 0; for (const f of this.files.values()) used += f.data.byteLength; return { used, allocated: 2 * 1024 ** 3 }; }
}

const noWait = { attempts: 4, sleep: async () => {}, random: () => 0 };
function engine(b: CloudBackend, deviceId = 'dev-A') {
  const e = new CloudSaveEngine({ deviceId, deviceLabel: deviceId, retry: noWait });
  e.setAutoSave(false);
  e.setBackend(b);
  return e;
}
function payload(seed = 1, size = 200_000): WorldPayload {
  const a = new Float32Array(size / 4);
  for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.01 + seed) * 1000;
  return { name: 'テスト地球', worldlineId: 'wl-1', simTime: 0, record: { seed: 's' }, view: { x: 1 }, domains: { environment: { version: 1, fields: { surfaceHeight: { type: 'Float32Array', data: new Uint8Array(a.buffer) }, flag: { type: 'Uint8Array', data: new Uint8Array(1000).fill(seed) } } } } };
}

describe('チャンク', () => {
  it('64 KB ごとに分け、同じ内容は同じハッシュになる', async () => {
    const d = new Uint8Array(CHUNK_BYTES * 2 + 10).fill(7);
    const p = await planChunks(d);
    expect(p.map(x => x.bytes.byteLength)).toEqual([CHUNK_BYTES, CHUNK_BYTES, 10]);
    expect(p[0].hash).toBe(p[1].hash);
    expect((await planChunks(new Uint8Array(0))).length).toBe(1);
  });
  it('正規化 JSON はキーの順番に依存しない', () => {
    expect(canonicalJSON({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonicalJSON({ a: [2, { c: 2, d: 1 }], b: 1 }));
  });
});

describe('保存エンジン', () => {
  it('新規保存 → 一覧 → 読み込みで同じバイト列に戻る', async () => {
    const b = new MemoryBackend(), e = engine(b), p = payload();
    e.setProvider(async () => p);
    e.markDirty();
    expect(e.isSaved).toBe(false);
    await e.save('manual');
    expect(e.isSaved).toBe(true);
    const list = await e.listWorlds();
    expect(list).toHaveLength(1);
    const e2 = engine(b, 'dev-B');
    await expect(e2.open(list[0].worldId)).rejects.toMatchObject({ code: 'locked' });
    const r = await e2.open(list[0].worldId, { takeOver: true });
    expect(r.payload.domains.environment.fields.surfaceHeight.data).toEqual(p.domains.environment.fields.surfaceHeight.data);
    expect(r.payload.view).toEqual({ x: 1 });
  });

  it('差分保存：変わったチャンクだけ送る', async () => {
    const b = new MemoryBackend(), e = engine(b);
    let p = payload();
    e.setProvider(async () => p);
    await e.save('manual');
    const sent0 = e.status.lastUpload!.chunksSent;
    expect(sent0).toBeGreaterThan(3);
    // 1か所だけ変える
    const data = p.domains.environment.fields.surfaceHeight.data.slice();
    data[5] ^= 0xff;
    p = { ...p, domains: { environment: { version: 1, fields: { ...p.domains.environment.fields, surfaceHeight: { type: 'Float32Array', data } } } } };
    e.markDirty();
    await e.save('auto');
    expect(e.status.lastUpload!.chunksSent).toBe(1);
    // 何も変えずに保存 → チャンクは0件
    e.markDirty();
    await e.save('auto');
    expect(e.status.lastUpload!.chunksSent).toBe(0);
  });

  it('保存中の変更は「保存済み」にならない', async () => {
    const b = new MemoryBackend(), e = engine(b);
    let calls = 0;
    e.setProvider(async () => { if (calls++ === 0) e.markDirty(); return payload(); });
    e.markDirty();
    await e.save('manual');
    expect(e.status.dirty).toBe(true);
    expect(e.isSaved).toBe(false);
  });

  it('通信エラーは再試行し、続けば未保存のまま止まる', async () => {
    const b = new MemoryBackend(), e = engine(b);
    e.setProvider(async () => payload());
    b.failNext = 2;
    await e.save('manual');
    expect(e.isSaved).toBe(true);
    e.markDirty();
    b.failNext = 100;
    await expect(e.save('manual')).rejects.toBeTruthy();
    expect(e.status.phase).toBe('offline');
    expect(e.isSaved).toBe(false);
    expect(e.status.dirty).toBe(true);
  });

  it('別の端末が先に保存したら競合として止め、上書きで解決できる', async () => {
    const b = new MemoryBackend(), a = engine(b, 'dev-A');
    a.setProvider(async () => payload(1));
    await a.save('manual');
    const id = a.currentWorldId!;
    const c = engine(b, 'dev-B');
    await c.open(id, { takeOver: true });
    c.setProvider(async () => payload(2));
    c.markDirty();
    await c.save('manual');
    a.markDirty();
    await expect(a.save('manual')).rejects.toMatchObject({ code: 'conflict' });
    expect(a.status.phase).toBe('conflict');
    expect(a.status.otherDevice).toBe('dev-B');
    await a.resolveConflict('overwrite');
    expect(a.isSaved).toBe(true);
    const h = JSON.parse(new TextDecoder().decode(b.files.get(headPath(id))!.data)) as WorldHead;
    expect(h.latestSeq).toBe(3);
    expect(h.heads["wl-1"]).toBe(3);
  });

  it('見出しの送信が届いたのに応答だけ失われても、自分自身との競合にしない', async () => {
    const b = new MemoryBackend(), a = engine(b, 'dev-A');
    a.setProvider(async () => payload(1));
    await a.save('manual');
    const id = a.currentWorldId!;
    a.setProvider(async () => payload(2));
    a.markDirty();
    b.loseResponseNext = p => p === headPath(id);
    await a.save('auto');
    expect(a.status.phase).toBe('idle');
    expect(a.isSaved).toBe(true);
    a.setProvider(async () => payload(3));
    a.markDirty();
    await a.save('auto');
    const h = JSON.parse(new TextDecoder().decode(b.files.get(headPath(id))!.data)) as WorldHead;
    expect(h.latestSeq).toBe(3);
  });

  it('コミットの送信の応答が失われても、自分の書きかけを置き換えて保存できる', async () => {
    const b = new MemoryBackend(), a = engine(b, 'dev-A');
    a.setProvider(async () => payload(1));
    await a.save('manual');
    const id = a.currentWorldId!;
    a.setProvider(async () => payload(2));
    a.markDirty();
    b.loseResponseNext = p => p === commitPath(id, 2);
    await a.save('auto');
    expect(a.status.phase).toBe('idle');
    expect(a.isSaved).toBe(true);
  });

  it('前回の保存が見出しの直前で途切れても、次の保存は競合にならない', async () => {
    const b = new MemoryBackend(), a = engine(b, 'dev-A');
    a.setProvider(async () => payload(1));
    await a.save('manual');
    const id = a.currentWorldId!;
    a.setProvider(async () => payload(2));
    a.markDirty();
    const orig = b.upload.bind(b);
    b.upload = async (p, d, m) => { if (p === headPath(id)) throw new CloudError('通信できません', 'offline'); return orig(p, d, m); };
    await expect(a.save('auto')).rejects.toBeTruthy();
    b.upload = orig;
    await a.save('auto');
    expect(a.status.phase).toBe('idle');
    expect(a.isSaved).toBe(true);
  });

  it('破損したチャンクを検出し、古いコミットから読み込む', async () => {
    const b = new MemoryBackend(), e = engine(b);
    let p = payload(1);
    e.setProvider(async () => p);
    await e.save('manual');
    p = payload(9);
    e.markDirty();
    await e.save('manual');
    const id = e.currentWorldId!;
    // 2回目の保存で新しく送ったチャンクを1つ壊す
    const commit2 = JSON.parse(new TextDecoder().decode(b.files.get(commitPath(id, 2))!.data));
    const ref = commit2.domains.environment.fields.flag.chunks[0];
    const f = b.files.get(chunkFile(id, ref.hash))!;
    f.data[f.data.length - 3] ^= 0x55;
    const r = await engine(b, 'dev-A').open(id);
    expect(r.seq).toBe(1);
    expect(r.skipped.join()).toMatch(/#2/);
    expect(r.payload.domains.environment.fields.flag.data[0]).toBe(1);
  });

  it('壊れた world.json はコミットから復旧する', async () => {
    const b = new MemoryBackend(), e = engine(b);
    e.setProvider(async () => payload(3));
    await e.save('manual');
    const id = e.currentWorldId!;
    const h = b.files.get(headPath(id))!;
    h.data = new TextEncoder().encode('{"broken":');
    const r = await engine(b).open(id);
    expect(r.payload.domains.environment.fields.flag.data[0]).toBe(3);
    expect(r.skipped.length).toBeGreaterThan(0);
  });

  it('スナップショットは保持され、自動保存は古いものから整理される', async () => {
    const b = new MemoryBackend(), e = engine(b);
    let k = 0;
    e.setProvider(async () => payload(++k));
    await e.save('manual');
    await e.save('snapshot', '記念');
    for (let i = 0; i < 8; i++) { e.markDirty(); await e.save('auto'); }
    const kinds = e.listCommits().map(c => c.kind);
    expect(kinds.filter(x => x === 'auto')).toHaveLength(5);
    expect(kinds).toContain('snapshot');
    expect(kinds).toContain('initial');
  });

  it('バックアップファイルから復元できる', async () => {
    const b = new MemoryBackend(), e = engine(b);
    e.setProvider(async () => payload(4));
    await e.save('backup', 'バックアップ');
    const id = e.currentWorldId!;
    const list = await e.listBackups();
    expect(list).toHaveLength(1);
    const p = await engine(b).restoreBackup(id, list[0].path);
    expect(p.domains.environment.fields.flag.data[0]).toBe(4);
  });

  it('チャンク単位で一部だけ読み込める', async () => {
    const b = new MemoryBackend(), e = engine(b), p = payload(5);
    e.setProvider(async () => p);
    await e.save('manual');
    const full = p.domains.environment.fields.surfaceHeight.data;
    const part = await e.fetchFieldRange('environment', 'surfaceHeight', CHUNK_BYTES - 7, CHUNK_BYTES + 20);
    expect(part).toEqual(full.subarray(CHUNK_BYTES - 7, CHUNK_BYTES + 20));
  });
});

describe('再試行とメモリ', () => {
  it('バックオフは上限を超えず、Retry-After を守る', () => {
    expect(backoffMs(10, 800, 30_000, () => 1)).toBe(30_000);
    expect(backoffMs(1, 800, 30_000, () => 0, 5000)).toBe(5000);
  });
  it('再試行できないエラーはすぐ返す', async () => {
    let n = 0;
    await expect(withRetry(async () => { n++; throw new CloudError('x', 'auth'); }, noWait)).rejects.toBeTruthy();
    expect(n).toBe(1);
  });
  it('未保存でメモリが多いと一時停止を求める', () => {
    const r = (ratio: number) => ({ usedBytes: ratio * 100, limitBytes: 100, ratio, measured: true });
    expect(pauseDecision(r(0.5), true, false)).toBeNull();
    expect(pauseDecision(r(0.75), true, false)).toMatch(/一時停止/);
    expect(pauseDecision(r(0.75), false, false)).toBeNull();
    expect(pauseDecision(r(0.95), false, false)).toMatch(/一時停止/);
    expect(pauseDecision(r(0.65), true, true)).toMatch(/一時停止/);
    expect(pauseDecision(r(0.65), false, true)).toBeNull();
  });
});
