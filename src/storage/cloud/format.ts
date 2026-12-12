import type { ChunkRef, FieldManifest } from './chunks';

/**
 * Dropbox 上の保存形式（クラウド版1）。詳しくは docs/CLOUD_STORAGE_SPEC.md。
 *
 * /earths/{worldId}/world.json          … 地球の見出し（HEAD）。rev による楽観ロックで更新する
 * /earths/{worldId}/commits/{seq}.json  … 1回の保存（コミット）。どのチャンクで構成されるかの目録
 * /earths/{worldId}/chunks/{sha256}.bin … 物理量のバイト列の片（gzip）。内容アドレスなので重複しない
 * /backups/{worldId}/{日時}-{seq}.etbak  … 単体で復元できるバックアップ（チャンクに依存しない）
 */
export const CLOUD_SCHEMA_VERSION = 1;
export const ROOT = '/earths';
export const BACKUP_ROOT = '/backups';

export type CommitKind = 'initial' | 'auto' | 'manual' | 'snapshot' | 'backup';

/**
 * 保存する領域（ドメイン）。今は environment（地球環境）だけ。
 * 将来の life / humans / genealogy / civilization / cities / history / timeline なども同じ仕組みで追加する。
 */
export interface DomainPayload {
  /** その領域のデータ形式の版。読めない版は安全に拒否する */
  version: number;
  fields: Record<string, { type: string; data: Uint8Array }>;
}

/** アプリと保存エンジンの間で受け渡す「地球1つ分」のデータ（RAM 上） */
export interface WorldPayload {
  name: string;
  worldlineId: string;
  simTime: number;
  /** 世界線の記録（WorldlineRecord）。保存エンジンは中身を解釈しない */
  record: unknown;
  view?: unknown;
  domains: Record<string, DomainPayload>;
}

export interface CommitEntry { seq: number; kind: CommitKind; label?: string; createdAt: string; simTime: number; worldlineId: string }

/** token：印を書き込むたびに新しく作る識別子（S12.16）。競合の後に「Dropbox の印が今回の自分の書き込みそのものか」を確かめる。古い保存には無い */
export interface Lease { deviceId: string; deviceLabel: string; until: string; token?: string }

export interface WorldHead {
  format: 'earth-terrarium/cloud-world';
  schemaVersion: number;
  worldId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** 世界線ごとの最新コミット番号（タイムトラベル・世界線分岐用） */
  heads: Record<string, number>;
  activeWorldline: string;
  latestSeq: number;
  saveCount: number;
  /** 自動で消さないコミット（初期・スナップショット・バックアップ） */
  pinned: CommitEntry[];
  /** 最近のコミット（自動保存・手動保存）。古いものから整理する */
  recent: CommitEntry[];
  simTime: number;
  writer: { deviceId: string; deviceLabel: string; at: string };
  /** 使用中の端末（期限つき）。別の端末が開くときに警告する */
  lease: Lease | null;
  integrity: string;
}

export interface Commit {
  format: 'earth-terrarium/cloud-commit';
  schemaVersion: number;
  worldId: string;
  seq: number;
  parentSeq: number | null;
  worldlineId: string;
  kind: CommitKind;
  label?: string;
  createdAt: string;
  simTime: number;
  deviceId: string;
  record: unknown;
  view?: unknown;
  domains: Record<string, { version: number; fields: Record<string, FieldManifest> }>;
  rawBytes: number;
  storedBytes: number;
  /** 今回の保存で実際に送ったチャンク（差分）の大きさ */
  uploadedBytes: number;
  integrity: string;
}

export interface WorldSummary {
  worldId: string;
  name: string;
  updatedAt: string;
  createdAt: string;
  simTime: number;
  writer: string;
  leaseByOther: Lease | null;
  pinnedCount: number;
  broken?: string;
}

export const worldBase = (worldId: string) => `${ROOT}/${worldId}`;
export const headPath = (worldId: string) => `${worldBase(worldId)}/world.json`;
export const commitPath = (worldId: string, seq: number) => `${worldBase(worldId)}/commits/${String(seq).padStart(8, '0')}.json`;
export const chunksDir = (worldId: string) => `${worldBase(worldId)}/chunks`;
export const chunkFile = (worldId: string, hash: string) => `${chunksDir(worldId)}/${hash}.bin`;

export const RETENTION = { auto: 5, manual: 10 } as const;
export const LEASE_MS = 10 * 60_000;
/** これより新しいチャンクは掃除しない（別の端末が送信中かもしれないため） */
export const GC_GRACE_MS = 60 * 60_000;
export const GC_EVERY_SAVES = 10;

export function newWorldId() {
  const t = Date.now().toString(36);
  const r = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
  return `earth-${t}-${r}`;
}

export type { ChunkRef, FieldManifest };

/** 使用中の印の書き込みごとの識別子（S12.16） */
export function leaseToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
}
