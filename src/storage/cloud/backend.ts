/**
 * クラウド保存先の抽象。Dropbox 実装（dropbox-client.ts）とテスト用のメモリ実装が同じ形を持つ。
 * パスはアプリ専用フォルダ（Dropbox の「App folder」権限）からの相対パスで、必ず "/" から始まる。
 */
export type WriteMode =
  | { kind: 'add' }                    // 同名があれば失敗（新規作成）
  | { kind: 'overwrite' }              // 上書き（チャンクなど内容アドレスのファイル用）
  | { kind: 'update'; rev: string };   // rev が一致するときだけ上書き（競合防止）

export interface EntryMeta {
  path: string;
  name: string;
  folder: boolean;
  rev?: string;
  size?: number;
  serverModified?: string;
}

export interface SpaceUsage { used: number; allocated: number | null }

export interface CloudBackend {
  upload(path: string, data: Uint8Array, mode: WriteMode): Promise<EntryMeta>;
  download(path: string): Promise<{ data: Uint8Array; meta: EntryMeta }>;
  /** フォルダが無ければ空配列 */
  list(path: string): Promise<EntryMeta[]>;
  /** 無ければ null */
  metadata(path: string): Promise<EntryMeta | null>;
  remove(path: string): Promise<void>;
  spaceUsage(): Promise<SpaceUsage>;
}

/** 保存エンジンが区別して扱うエラー */
export class CloudError extends Error {
  constructor(
    message: string,
    readonly code: 'conflict' | 'not_found' | 'auth' | 'offline' | 'rate_limit' | 'server' | 'insufficient_space' | 'corrupt' | 'bad_request' | 'locked' | 'aborted' | 'held',
    readonly retryAfterMs?: number
  ) { super(message); this.name = 'CloudError'; }
}

export const isRetryable = (e: unknown) =>
  e instanceof CloudError ? e.code === 'offline' || e.code === 'rate_limit' || e.code === 'server' : e instanceof TypeError;
