import { CloudError, type CloudBackend, type EntryMeta, type WriteMode } from '../src/storage/cloud/backend';

/** テスト用の Dropbox の代わり（メモリの中） */
export class MemoryBackend implements CloudBackend {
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
