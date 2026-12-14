import type { WorldlineRecord } from '../sim/history';

/**
 * 圧縮・保存ファイル（書き出し／読み込み）の共通処理と、旧版のブラウザ内保存（IndexedDB）からの移行。
 * シミュレーションデータの永続保存は Dropbox（storage/cloud/）だけで行い、ブラウザ内には新しく保存しない。
 * - 物理量のバイト列は CompressionStream（gzip）で圧縮する。使えない端末では無圧縮
 * - 描画データ（メッシュ）は保存しない。読み込み時に物理状態から再生成する
 */
const DB_NAME = 'earthTerrarium.world';
const STORE = 'saves';

export type FieldBlob = { type: string; data: Uint8Array; encoding: 'gzip' | 'raw' };
export interface SaveData {
  record: WorldlineRecord;
  fields: Record<string, FieldBlob>;
  view?: unknown;
  /** 生命エンジン（Phase 2-1）の保存領域。無ければ化学進化は最初から */
  life?: Record<string, FieldBlob>;
  /** 生命の保存領域の版（S12.18 から書き出しのファイルに入れる。古いファイルには無い） */
  lifeVersion?: number;
}

let opened: Promise<IDBDatabase> | undefined;
function db() {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  return opened;
}

async function streamBytes(input: Uint8Array, transform: TransformStream<Uint8Array, Uint8Array>) {
  const out = new Response(new Blob([input as BlobPart]).stream().pipeThrough(transform));
  return new Uint8Array(await out.arrayBuffer());
}
export async function compress(data: Uint8Array): Promise<{ data: Uint8Array; encoding: 'gzip' | 'raw' }> {
  if (typeof CompressionStream === 'undefined') return { data, encoding: 'raw' };
  return { data: await streamBytes(data, new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>), encoding: 'gzip' };
}
export async function decompress(b: FieldBlob): Promise<Uint8Array> {
  if (b.encoding === 'raw') return b.data;
  if (typeof DecompressionStream === 'undefined') throw new Error('この端末は圧縮された保存データを読めません');
  return streamBytes(b.data, new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
}

export async function packFields(fields: Record<string, { type: string; data: Uint8Array }>) {
  const out: Record<string, FieldBlob> = {};
  for (const [k, v] of Object.entries(fields)) { const c = await compress(v.data); out[k] = { type: v.type, data: c.data, encoding: c.encoding }; }
  return out;
}
export async function unpackFields(fields: Record<string, FieldBlob>) {
  const out: Record<string, { type: string; data: Uint8Array }> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = { type: v.type, data: await decompress(v) };
  return out;
}

export function readable(v: unknown): v is SaveData {
  const s = v as SaveData;
  return !!s && typeof s === 'object' && !!s.record && s.record.format === 'earth-terrarium/worldline' && typeof s.record.seed === 'string' && !!s.fields;
}

/**
 * 旧版（Dropbox 保存の導入前）にブラウザ内へ保存された地球を、移行のために1回だけ読む。
 * 新しい保存は行わない。Dropbox へ保存できたら deleteLegacyDatabase で消す。
 */
export async function loadLegacy(): Promise<{ data: SaveData; fromPrevious: boolean } | null> {
  if (typeof indexedDB === 'undefined') return null;
  // データベースが無い端末で空のデータベースを作らないよう、一覧が取れる環境では先に確認する
  const list = (indexedDB as IDBFactory & { databases?: () => Promise<{ name?: string }[]> }).databases;
  if (list) { const dbs = await list.call(indexedDB).catch(() => null); if (dbs && !dbs.some(d => d.name === DB_NAME)) return null; }
  const store = (await db()).transaction(STORE).objectStore(STORE);
  return new Promise((resolve, reject) => {
    const cur = store.get('current'), prev = store.get('previous');
    prev.onsuccess = () => {
      if (readable(cur.result)) resolve({ data: cur.result, fromPrevious: false });
      else if (readable(prev.result)) resolve({ data: prev.result, fromPrevious: true });
      else resolve(null);
    };
    prev.onerror = () => reject(prev.error);
  });
}

/** 旧版のブラウザ内保存を削除する */
export async function deleteLegacyDatabase() {
  if (typeof indexedDB === 'undefined') return;
  if (opened) { (await opened.catch(() => null))?.close(); opened = undefined; }
  await new Promise<void>(resolve => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => resolve(); });
}

/** ファイルへの書き出し（他の端末へ持っていく・バックアップ用）。バイト列は base64 */
export function toFileJSON(data: SaveData) {
  const fields: Record<string, { type: string; encoding: string; base64: string }> = {};
  const enc = (m: Record<string, FieldBlob>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { type: v.type, encoding: v.encoding, base64: toBase64(v.data) }]));
  Object.assign(fields, enc(data.fields));
  return JSON.stringify({ app: 'EARTH TERRARIUM', record: data.record, fields, view: data.view, ...(data.life ? { life: enc(data.life), ...(data.lifeVersion !== undefined ? { lifeVersion: data.lifeVersion } : {}) } : {}) });
}
export function fromFileJSON(text: string): SaveData {
  const j = JSON.parse(text);
  if (j?.app !== 'EARTH TERRARIUM' || !j.record || !j.fields) throw new Error('EARTH TERRARIUM の保存ファイルではありません');
  const fields: Record<string, FieldBlob> = {};
  for (const [k, v] of Object.entries(j.fields as Record<string, { type: string; encoding: 'gzip' | 'raw'; base64: string }>)) fields[k] = { type: v.type, encoding: v.encoding, data: fromBase64(v.base64) };
  const life: Record<string, FieldBlob> | undefined = j.life ? Object.fromEntries(Object.entries(j.life as Record<string, { type: string; encoding: 'gzip' | 'raw'; base64: string }>).map(([k, v]) => [k, { type: v.type, encoding: v.encoding, data: fromBase64(v.base64) }])) : undefined;
  const data = { record: j.record, fields, view: j.view, life, ...(typeof j.lifeVersion === 'number' ? { lifeVersion: j.lifeVersion } : {}) };
  if (!readable(data)) throw new Error('保存ファイルの形式が正しくありません');
  return data;
}
function toBase64(b: Uint8Array) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(s: string) { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
