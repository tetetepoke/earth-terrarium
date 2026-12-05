import { compress, decompress } from '../save-store';
import { CloudError } from './backend';

/** 物理量のバイト列を区切る大きさ（圧縮前）。小さすぎると通信回数が増え、大きすぎると差分が粗くなる */
export const CHUNK_BYTES = 64 * 1024;

export type ChunkRef = {
  /** 圧縮前のバイト列の SHA-256（16進）。同じ内容なら同じファイルになる（内容アドレス） */
  hash: string;
  offset: number;
  rawSize: number;
  storedSize: number;
  encoding: 'gzip' | 'raw';
};

export type FieldManifest = { type: string; byteLength: number; chunks: ChunkRef[] };

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** キーを並べ替えた JSON（同じ内容なら同じ文字列になる）。整合性ハッシュの計算に使う */
export function canonicalJSON(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON(o[k])}`).join(',')}}`;
}

/** バイト列を CHUNK_BYTES ごとに区切り、各片のハッシュを計算する（まだ圧縮・送信はしない） */
export async function planChunks(data: Uint8Array, size = CHUNK_BYTES) {
  const parts: { hash: string; offset: number; bytes: Uint8Array }[] = [];
  let off = 0;
  do {
    const bytes = data.subarray(off, Math.min(data.byteLength, off + size));
    parts.push({ hash: await sha256Hex(bytes), offset: off, bytes });
    off += size;
  } while (off < data.byteLength);
  return parts;
}

export async function encodeChunk(bytes: Uint8Array) {
  const c = await compress(bytes);
  // 圧縮で大きくなる片（乱雑なデータ）は無圧縮で置く
  return c.data.byteLength < bytes.byteLength ? c : { data: bytes, encoding: 'raw' as const };
}

/** 片を展開し、ハッシュを照合する。一致しなければ破損として扱う */
export async function decodeChunk(stored: Uint8Array, ref: ChunkRef): Promise<Uint8Array> {
  let raw: Uint8Array;
  try { raw = await decompress({ type: '', data: stored, encoding: ref.encoding }); }
  catch { throw new CloudError(`チャンク ${ref.hash.slice(0, 12)} を展開できません（破損）`, 'corrupt'); }
  if (raw.byteLength !== ref.rawSize || (await sha256Hex(raw)) !== ref.hash) throw new CloudError(`チャンク ${ref.hash.slice(0, 12)} のハッシュが一致しません（破損）`, 'corrupt');
  return raw;
}

