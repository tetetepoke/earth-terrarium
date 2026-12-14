import { CloudError, type CloudBackend, type EntryMeta, type SpaceUsage, type WriteMode } from './backend';
/** アクセストークンを返すもの（ブラウザの DropboxAuth・PC 計算エンジンの NodeDropboxAuth） */
export interface TokenSource { token(forceRefresh?: boolean): Promise<string> }

/**
 * Dropbox API v2 を fetch で直接呼ぶ実装（SDK は使わない）。
 * アプリ専用フォルダ権限なので、パス "/" は「アプリ/EARTH TERRARIUM」フォルダを指す。
 * 再試行は保存エンジン側（retry.ts）で行い、ここではエラーを種類ごとに CloudError に変換する。
 */
const RPC = 'https://api.dropboxapi.com/2/';
const CONTENT = 'https://content.dropboxapi.com/2/';

/** Dropbox-API-Arg ヘッダーは ASCII しか送れないので、それ以外は \uXXXX にする */
function headerJSON(v: unknown) { return JSON.stringify(v).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); }

type DbxMeta = { '.tag': 'file' | 'folder' | 'deleted'; name: string; path_display?: string; path_lower?: string; rev?: string; size?: number; server_modified?: string };
const toMeta = (m: DbxMeta): EntryMeta => ({ path: m.path_display ?? m.path_lower ?? '', name: m.name, folder: m['.tag'] === 'folder', rev: m.rev, size: m.size, serverModified: m.server_modified });

/** 読み込み（download）の 1 回の通信の時間の上限。超えたら通信を打ち切り、再試行できる失敗（offline）にする。
 *  中止を求めた後に、始めていた通信を待つ時間が無制限にならないようにするため（S12.15）。書き込み（upload）には付けない
 *  （打ち切った書き込みは届いたかどうかが分からないため） */
export const DEFAULT_READ_TIMEOUT_MS = 120_000;
const timeoutError = (ms: number) => new CloudError(`通信が ${Math.round(ms / 1000)} 秒以内に終わりませんでした`, 'offline');

export class DropboxBackend implements CloudBackend {
  constructor(private auth: TokenSource, private fetchFn: typeof fetch = (...a) => fetch(...a), private readTimeoutMs = DEFAULT_READ_TIMEOUT_MS) {}

  private async call(url: string, init: (token: string) => RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(url, init(await this.auth.token(attempt > 0)));
      } catch (e) {
        if ((e as { auth?: boolean }).auth) throw new CloudError((e as Error).message, 'auth');
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        throw new CloudError(offline ? 'オフラインです' : `通信できません：${(e as Error).message}`, 'offline');
      }
      if (res.ok) return res;
      if (res.status === 401 && attempt === 0) continue; // アクセストークンの期限切れ → 取り直して1回だけやり直す
      const text = await res.text().catch(() => '');
      let summary = text;
      try { summary = JSON.parse(text).error_summary ?? text; } catch { /* 文字列のまま */ }
      if (res.status === 401) throw new CloudError('Dropbox の認証が無効です', 'auth');
      if (res.status === 409) {
        if (/conflict/.test(summary)) throw new CloudError('同じ名前のファイルが先に更新されています（競合）', 'conflict');
        if (/not_found/.test(summary)) throw new CloudError('見つかりません', 'not_found');
        if (/insufficient_space/.test(summary)) throw new CloudError('Dropbox の空き容量が足りません', 'insufficient_space');
        throw new CloudError(`Dropbox エラー：${summary}`, 'bad_request');
      }
      if (res.status === 429 || (res.status === 503 && res.headers.get('Retry-After'))) {
        const sec = Number(res.headers.get('Retry-After') ?? '5');
        throw new CloudError('Dropbox が混み合っています', 'rate_limit', (Number.isFinite(sec) ? sec : 5) * 1000);
      }
      if (res.status === 507) throw new CloudError('Dropbox の空き容量が足りません', 'insufficient_space');
      if (res.status >= 500) throw new CloudError(`Dropbox のサーバーエラー（${res.status}）`, 'server');
      throw new CloudError(`Dropbox の要求エラー（${res.status}）：${summary}`, 'bad_request');
    }
  }

  private async rpc<T>(endpoint: string, args: unknown): Promise<T> {
    const res = await this.call(RPC + endpoint, t => ({ method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args) }));
    return res.json() as Promise<T>;
  }

  async upload(path: string, data: Uint8Array, mode: WriteMode): Promise<EntryMeta> {
    const m = mode.kind === 'update' ? { '.tag': 'update', update: mode.rev } : { '.tag': mode.kind };
    const arg = headerJSON({ path, mode: m, autorename: false, mute: true, strict_conflict: true });
    const res = await this.call(CONTENT + 'files/upload', t => ({
      method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Dropbox-API-Arg': arg, 'Content-Type': 'application/octet-stream' }, body: data as BodyInit
    }));
    return toMeta({ '.tag': 'file', ...(await res.json()) });
  }

  async download(path: string) {
    const arg = headerJSON({ path });
    const ms = this.readTimeoutMs;
    const ac = ms > 0 && typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timedOut = false;
    const timer = ac ? setTimeout(() => { timedOut = true; ac.abort(); }, ms) : null;
    let res: Response, data: Uint8Array;
    try {
      res = await this.call(CONTENT + 'files/download', t => ({ method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Dropbox-API-Arg': arg }, signal: ac?.signal }));
      data = new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (timedOut) throw timeoutError(ms);
      throw e instanceof CloudError ? e : new CloudError(`通信できません：${(e as Error).message}`, 'offline');
    } finally { if (timer) clearTimeout(timer); }
    const h = res.headers.get('Dropbox-API-Result');
    let meta: EntryMeta = { path, name: path.split('/').pop() ?? '', folder: false };
    if (h) meta = toMeta({ '.tag': 'file', ...JSON.parse(h) });
    else { const m = await this.metadata(path); if (m) meta = m; } // ヘッダーが読めない環境の保険
    return { data, meta };
  }

  async list(path: string): Promise<EntryMeta[]> {
    try {
      let r = await this.rpc<{ entries: DbxMeta[]; cursor: string; has_more: boolean }>('files/list_folder', { path, recursive: false, include_deleted: false, limit: 2000 });
      const out = r.entries.map(toMeta);
      while (r.has_more) { r = await this.rpc('files/list_folder/continue', { cursor: r.cursor }); out.push(...r.entries.map(toMeta)); }
      return out;
    } catch (e) { if ((e as CloudError).code === 'not_found') return []; throw e; }
  }

  async metadata(path: string): Promise<EntryMeta | null> {
    try { return toMeta(await this.rpc<DbxMeta>('files/get_metadata', { path })); }
    catch (e) { if ((e as CloudError).code === 'not_found') return null; throw e; }
  }

  async remove(path: string) {
    try { await this.rpc('files/delete_v2', { path }); }
    catch (e) { if ((e as CloudError).code !== 'not_found') throw e; }
  }

  async spaceUsage(): Promise<SpaceUsage> {
    const r = await this.rpc<{ used: number; allocation: { '.tag': string; allocated?: number } }>('users/get_space_usage', null);
    return { used: r.used, allocated: r.allocation?.allocated ?? null };
  }
}
