import { compress, decompress } from '../save-store';
import { CloudError, type CloudBackend, type EntryMeta } from './backend';
import { canonicalJSON, decodeChunk, encodeChunk, planChunks, sha256Hex, type ChunkRef, type FieldManifest } from './chunks';
import {
  BACKUP_ROOT, CLOUD_SCHEMA_VERSION, GC_EVERY_SAVES, GC_GRACE_MS, LEASE_MS, RETENTION, ROOT,
  chunkFile, chunksDir, commitPath, headPath, leaseToken, newWorldId, worldBase,
  type Commit, type CommitEntry, type CommitKind, type Lease, type WorldHead, type WorldPayload, type WorldSummary
} from './format';
import { abortableSleep, defaultSleep, mapLimit, withRetry, type RetryOptions } from './retry';

/**
 * クラウド保存エンジン。
 * - シミュレーションの状態は RAM にだけ置き、永続化は CloudBackend（Dropbox）だけに行う
 * - 物理量は 64 KB ごとのチャンクに分け、SHA-256 で内容アドレス化 → 変わったチャンクだけ送る（差分保存）
 * - world.json を rev つきで更新する楽観ロックで、複数端末からの同時保存を検出する
 * - 「保存済み」は world.json の更新が成功した後にだけ報告する
 */
export type Phase = 'idle' | 'saving' | 'loading' | 'offline' | 'error' | 'conflict' | 'locked';

/** 読み込みの段階（見出し → コミット → データ → 使用中の印）。保存のときは無し */
export type LoadStage = 'head' | 'commit' | 'chunks' | 'lease';
export interface SaveProgress { label: string; done: number; total: number; bytesDone: number; bytesTotal: number; stage?: LoadStage; /** 読み込みを中止できる段階か（使用中の印の段階は false） */ cancellable?: boolean }
/**
 * 読み込み（チャンクの取得）の同時の数の既定値。scripts/startup-bench.mts の模擬の計測（4・8・12・16 の比較、1 回の往復の遅延と
 * 同時の数の制限による 429 を仮定）から決めた。本物の Dropbox の値は未計測（docs/STARTUP_PERFORMANCE.md）。
 */
export const DEFAULT_READ_CONCURRENCY = 8;

export interface SaveStatus {
  connected: boolean;
  phase: Phase;
  /** RAM 上に、まだ Dropbox に保存されていない変更がある */
  dirty: boolean;
  worldId: string | null;
  worldName: string | null;
  lastSavedAt: string | null;
  lastSavedSeq: number | null;
  lastSavedKind: CommitKind | null;
  progress: SaveProgress | null;
  message: string | null;
  autoSave: boolean;
  autoSaveIntervalMs: number;
  nextRetryAt: number | null;
  lastUpload: { uploadedBytes: number; chunksSent: number; chunksTotal: number; rawBytes: number; storedBytes: number } | null;
  /** 競合・使用中のとき、相手の端末 */
  otherDevice: string | null;
}

export interface EngineOptions {
  deviceId: string;
  deviceLabel: string;
  now?: () => number;
  retry?: RetryOptions;
  /** 保存（アップロード）の同時の数（既定 3）。readConcurrency が無いときは読み込みにも使う（以前の動き） */
  concurrency?: number;
  /** 読み込み（チャンクの取得）の同時の数（既定 DEFAULT_READ_CONCURRENCY） */
  readConcurrency?: number;
  isOnline?: () => boolean;
  /** 自動保存：変更から最初の保存までの待ち時間 */
  debounceMs?: number;
  /** 失敗後の再試行までの待ち時間（自動保存のとき） */
  retryDelayMs?: number;
}

export interface OpenResult { payload: WorldPayload; seq: number; kind: CommitKind; createdAt: string; skipped: string[] }

type KnownChunk = { storedSize: number; encoding: 'gzip' | 'raw' };
interface Current { worldId: string; head: WorldHead; headRev: string; parentSeq: number | null; known: Map<string, KnownChunk>; commit: Commit | null }

const enc = new TextEncoder(), dec = new TextDecoder();
const json = (v: unknown) => enc.encode(JSON.stringify(v));
const parse = <T>(b: Uint8Array): T => JSON.parse(dec.decode(b)) as T;

async function withIntegrity<T extends { integrity: string }>(o: Omit<T, 'integrity'>): Promise<T> {
  return { ...o, integrity: await sha256Hex(canonicalJSON({ ...o, integrity: undefined })) } as T;
}
async function verifyIntegrity(o: { integrity?: string }) {
  if (!o || typeof o.integrity !== 'string') return false;
  return (await sha256Hex(canonicalJSON({ ...o, integrity: undefined }))) === o.integrity;
}

/** 読み込みの 1 回の操作（open・openReadOnly）。中止・置き換えはこの単位で、理由は ac.signal.reason（CloudError('aborted')） */
interface LoadOp {
  id: number; kind: 'open' | 'readOnly'; ac: AbortController;
  /** 裏の読み込み（観察の自動更新など）。利用者の読み込みがあれば、表示と中止の対象にならない */
  background: boolean;
  /** 外の signal の listener を外す（endOp で呼ぶ） */
  detach: () => void;
  /** open の終わり（成功・失敗）。settled は終わった後に true */
  settled: boolean;
  /** 使用中の印の書き込みを始めた（ここから先は中止しない） */
  uncancellable: boolean;
  why: 'user' | 'superseded' | null;
  cancel: (why: 'user' | 'superseded') => void;
  done?: Promise<unknown>;
}

export class CloudSaveEngine {
  private backend: CloudBackend | null = null;
  private cur: Current | null = null;
  private provider: (() => Promise<WorldPayload>) | null = null;
  private listeners = new Set<(s: SaveStatus) => void>();
  private changeGen = 0;
  private savedGen = 0;
  private saving: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSaveEnd = 0;
  private commitCache = new Map<number, Commit>();
  /** 読み込みの操作（世代）：進行中の操作・表示中の操作・今の open */
  private opSeq = 0;
  private displayOp = 0;
  private ops = new Map<number, LoadOp>();
  private openOp: LoadOp | null = null;
  /** open の要求の番号。印の書き込みを待っている間に新しい open が来たら、待っていた古い要求は始めずに中止する（最後の要求だけ有効） */
  private openReq = 0;
  /**
   * 保存の保留（S12.16）。1 つでもあれば自動保存の予約・実行も、手動の保存もしない（CloudError 'held'）。
   * 画面への反映（Worker の復元）が終わるまで・反映に失敗した後に、古い画面の状態を新しい保存先へ書かないために使う
   */
  private holds = new Map<symbol, { reason: string; show: boolean }>();
  /** 最後の読み込みのチャンクの数と同時の数の上限（最初と、429 で下げた後の最後）。計測・テスト用 */
  lastLoad: { chunks: number; maxLimit: number; finalLimit: number; ceiling: number } | null = null;
  private st: SaveStatus = {
    connected: false, phase: 'idle', dirty: false, worldId: null, worldName: null, lastSavedAt: null, lastSavedSeq: null, lastSavedKind: null,
    progress: null, message: null, autoSave: true, autoSaveIntervalMs: 60_000, nextRetryAt: null, lastUpload: null, otherDevice: null
  };
  private now: () => number;

  constructor(private o: EngineOptions) { this.now = o.now ?? Date.now; }

  // ───────── 状態 ─────────
  get status(): SaveStatus { return { ...this.st, dirty: this.changeGen > this.savedGen }; }
  /** 保存済みと表示してよいか（Dropbox 上の最新が RAM と一致している） */
  get isSaved() { const s = this.status; return s.connected && !!s.worldId && !s.dirty && s.phase === 'idle' && !!s.lastSavedAt; }
  get currentWorldId() { return this.cur?.worldId ?? null; }
  get currentHead() { return this.cur?.head ?? null; }

  onStatus(fn: (s: SaveStatus) => void) { this.listeners.add(fn); fn(this.status); return () => this.listeners.delete(fn); }
  private set(p: Partial<SaveStatus>) { Object.assign(this.st, p); const s = this.status; this.listeners.forEach(f => f(s)); }

  setBackend(b: CloudBackend | null) {
    this.backend = b;
    if (!b) { this.cancelTimer(); this.cur = null; this.commitCache.clear(); }
    this.set({ connected: !!b, phase: 'idle', message: null, worldId: b ? this.st.worldId : null, worldName: b ? this.st.worldName : null, lastSavedAt: b ? this.st.lastSavedAt : null, otherDevice: null });
    if (b) this.schedule();
  }
  setProvider(fn: () => Promise<WorldPayload>) { this.provider = fn; }
  /** 保存を保留する。返した印を releaseSaves に渡すまで保存しない（S12.16） */
  holdSaves(reason: string, show = false): symbol { const k = Symbol(reason); this.holds.set(k, { reason, show }); this.cancelTimer(); if (show) this.set({ message: reason }); return k; }
  releaseSaves(k: symbol | null | undefined) {
    const h = k ? this.holds.get(k) : undefined;
    if (!k || !h) return;
    this.holds.delete(k);
    if (this.st.message === h.reason) this.set({ message: this.heldMessage() });
    this.schedule();
  }
  /** 画面に出す保留の理由（show をつけた保留だけ） */
  private heldMessage(): string | null { for (const h of this.holds.values()) if (h.show) return h.reason; return null; }
  /**
   * 始まっている保存が終わるのを待つ（成功・失敗を問わない。S12.17）。保留（holdSaves）は始まった保存を止めないので、
   * 保存先や画面の地球を変える前に、保留をかけてからこれを待つ（src/storage/cloud/reflect.ts）
   */
  async waitSaves(): Promise<void> { while (this.saving) await this.saving.catch(() => {}); }
  get savesHeld(): string | null { for (const h of this.holds.values()) return h.reason; return null; }
  setAutoSave(enabled: boolean, intervalMs = this.st.autoSaveIntervalMs) {
    this.set({ autoSave: enabled, autoSaveIntervalMs: intervalMs });
    this.cancelTimer();
    if (enabled) this.schedule();
  }

  /** RAM の状態が変わったことを知らせる（毎フレームではなく、意味のある変化のときに呼ぶ） */
  markDirty() { this.changeGen++; this.set({}); this.schedule(); }
  /** Dropbox に無い地球を RAM で扱い始める（未接続で生成した地球など） */
  detachWorld(name: string | null = null) {
    this.cur = null; this.commitCache.clear();
    this.changeGen++;
    this.set({ worldId: null, worldName: name, lastSavedAt: null, lastSavedSeq: null, lastSavedKind: null, phase: this.st.phase === 'saving' ? 'saving' : 'idle', message: null, otherDevice: null });
    this.schedule();
  }
  notifyOnline() { if (this.st.phase === 'offline') this.set({ phase: 'idle', message: null }); this.schedule(0); }
  notifyOffline() { if (this.status.dirty) this.set({ phase: 'offline', message: '通信が切断されました。最新の変更は未保存です' }); }

  // ───────── 自動保存 ─────────
  private cancelTimer() { if (this.timer) clearTimeout(this.timer); this.timer = null; this.set({ nextRetryAt: null }); }
  private schedule(forceDelay?: number) {
    if (!this.st.autoSave || !this.backend || !this.provider || this.timer || this.holds.size) return;
    if (!this.status.dirty || this.st.phase === 'conflict' || this.st.phase === 'locked') return;
    const delay = forceDelay ?? Math.max(this.o.debounceMs ?? 8000, this.lastSaveEnd + this.st.autoSaveIntervalMs - this.now());
    this.timer = setTimeout(() => this.fireAuto(), delay);
  }
  private fireAuto() {
    this.timer = null;
    this.set({ nextRetryAt: null });
    if (!this.status.dirty || this.st.phase === 'conflict' || this.st.phase === 'locked' || this.holds.size) return;
    if (this.o.isOnline && !this.o.isOnline()) { this.set({ phase: 'offline', message: 'オフラインです。最新の変更は未保存です' }); return; }
    this.save('auto').catch(() => { /* 状態に反映済み */ });
  }

  // ───────── 一覧・容量 ─────────
  private need() { if (!this.backend) throw new CloudError('Dropbox に接続していません', 'auth'); return this.backend; }
  private retry<T>(fn: () => Promise<T>, onRetry?: (n: number, wait: number, e: unknown) => void) {
    return withRetry(fn, {
      ...this.o.retry,
      onRetry: (n, wait, e) => { onRetry?.(n, wait, e); this.set({ message: `通信エラーのため再試行しています（${n}回目・${Math.ceil(wait / 1000)}秒後）：${(e as Error).message}` }); this.o.retry?.onRetry?.(n, wait, e); }
    });
  }
  private get readConcurrency() { return this.o.readConcurrency ?? this.o.concurrency ?? DEFAULT_READ_CONCURRENCY; }

  async listWorlds(): Promise<WorldSummary[]> {
    const b = this.need();
    const dirs = (await this.retry(() => b.list(ROOT))).filter(e => e.folder);
    const out = await mapLimit(dirs, 4, async d => {
      try {
        const { data } = await this.retry(() => b.download(headPath(d.name)));
        const h = parse<WorldHead>(data);
        const ok = await verifyIntegrity(h);
        return {
          worldId: d.name, name: h.name, updatedAt: h.updatedAt, createdAt: h.createdAt, simTime: h.simTime, writer: h.writer?.deviceLabel ?? '',
          leaseByOther: this.leaseByOther(h.lease), pinnedCount: h.pinned?.length ?? 0, broken: ok ? undefined : '見出しファイルの整合性が一致しません（読み込み時に復旧を試みます）'
        } satisfies WorldSummary;
      } catch (e) {
        return { worldId: d.name, name: d.name, updatedAt: '', createdAt: '', simTime: 0, writer: '', leaseByOther: null, pinnedCount: 0, broken: (e as Error).message } satisfies WorldSummary;
      }
    });
    return out.sort((a, b2) => (b2.updatedAt || '').localeCompare(a.updatedAt || ''));
  }

  async spaceUsage() { return this.retry(() => this.need().spaceUsage()); }

  /** 読むだけ（Phase 2-11：PC 計算エンジンの時代アーカイブを iPhone から開く）。フォルダの中身・ファイルの中身 */
  async listPath(path: string) { return this.retry(() => this.need().list(path)); }
  async readFile(path: string) { return (await this.retry(() => this.need().download(path))).data; }
  get connectedBackend() { return !!this.backend; }

  /** この地球が Dropbox で使っている容量（チャンク・コミット・バックアップ） */
  async measure(worldId = this.cur?.worldId) {
    if (!worldId) return null;
    const b = this.need();
    const sum = (es: EntryMeta[]) => es.reduce((s, e) => s + (e.size ?? 0), 0);
    const [ch, cm, bk] = await Promise.all([
      this.retry(() => b.list(chunksDir(worldId))), this.retry(() => b.list(`${worldBase(worldId)}/commits`)), this.retry(() => b.list(`${BACKUP_ROOT}/${worldId}`))
    ]);
    return { chunks: sum(ch), chunkCount: ch.length, commits: sum(cm), commitCount: cm.length, backups: sum(bk), backupCount: bk.length, total: sum(ch) + sum(cm) + sum(bk) };
  }

  listCommits(): CommitEntry[] {
    const h = this.cur?.head; if (!h) return [];
    return [...h.pinned, ...h.recent].sort((a, b) => b.seq - a.seq);
  }

  async listBackups(worldId = this.cur?.worldId) {
    if (!worldId) return [];
    return (await this.retry(() => this.need().list(`${BACKUP_ROOT}/${worldId}`))).filter(e => !e.folder).sort((a, b) => b.name.localeCompare(a.name));
  }

  private leaseByOther(l: Lease | null | undefined): Lease | null {
    return l && l.deviceId !== this.o.deviceId && Date.parse(l.until) > this.now() ? l : null;
  }

  // ───────── 保存 ─────────
  /**
   * 保存する。自動・手動・スナップショット・バックアップの違いは、コミットの保持方法とバックアップファイルの有無。
   * 保存中にもう一度呼ばれたら、実行中の保存の完了を待ってから必要なら続けて保存する。
   */
  async save(kind: Exclude<CommitKind, 'initial'>, label?: string): Promise<void> {
    if (this.saving) { await this.saving.catch(() => {}); if (!this.status.dirty && kind === 'auto') return; }
    const held = this.savesHeld;
    if (held) throw new CloudError(`保存を止めています：${held}`, 'held');
    const run = this.doSave(kind, label);
    this.saving = run;
    try { await run; } finally { this.saving = null; this.lastSaveEnd = this.now(); this.schedule(); }
  }

  private async doSave(kind: Exclude<CommitKind, 'initial'>, label?: string) {
    const b = this.need();
    if (!this.provider) throw new Error('保存するデータがありません');
    if (this.st.phase === 'conflict') throw new CloudError('別の端末との競合を解決してから保存してください', 'conflict');
    const gen = this.changeGen;
    this.cancelTimer();
    this.set({ phase: 'saving', message: null, progress: { label: '保存データを準備しています', done: 0, total: 1, bytesDone: 0, bytesTotal: 0 } });
    try {
      const payload = await this.provider();
      if (!this.cur) await this.createWorld(b, payload, kind, label);
      else await this.commit(b, payload, kind, label);
      // ここで初めて「保存済み」になる（world.json の更新が成功した後）
      this.savedGen = gen;
      if (kind === 'backup') await this.writeBundle(b, payload);
      this.set({ phase: 'idle', progress: null, message: null, nextRetryAt: null });
      if (this.cur && this.cur.head.saveCount % GC_EVERY_SAVES === 0) void this.collectGarbage().catch(e => console.warn('掃除に失敗', e));
    } catch (e) {
      this.handleSaveError(e);
      throw e;
    }
  }

  private handleSaveError(e: unknown) {
    const err = e as CloudError;
    if (err.code === 'conflict') { this.set({ phase: 'conflict', progress: null, message: err.message }); return; }
    const offline = err.code === 'offline' || err.code === 'rate_limit' || err.code === 'server' || e instanceof TypeError || (this.o.isOnline && !this.o.isOnline());
    const msg = err.code === 'auth' ? 'Dropbox の認証が切れました。もう一度接続してください（未保存）'
      : err.code === 'insufficient_space' ? 'Dropbox の空き容量が足りません（未保存）'
        : offline ? '通信できないため保存できませんでした（未保存）。自動で再試行します' : `保存できませんでした（未保存）：${err.message}`;
    const retryAt = offline && this.st.autoSave ? this.now() + (this.o.retryDelayMs ?? 60_000) : null;
    this.set({ phase: offline ? 'offline' : 'error', progress: null, message: msg, nextRetryAt: retryAt });
    if (retryAt) { this.cancelTimer(); this.timer = setTimeout(() => this.fireAuto(), retryAt - this.now()); this.set({ nextRetryAt: retryAt }); }
  }

  /** 各領域の物理量をチャンクにして、まだ Dropbox に無いものだけ送る */
  private async uploadDomains(b: CloudBackend, worldId: string, payload: WorldPayload, known: Map<string, KnownChunk>) {
    const domains: Commit['domains'] = {};
    const todo = new Map<string, Uint8Array>();
    let rawBytes = 0, total = 0;
    for (const [dname, d] of Object.entries(payload.domains)) {
      const fields: Record<string, FieldManifest> = {};
      for (const [fname, f] of Object.entries(d.fields)) {
        const parts = await planChunks(f.data);
        rawBytes += f.data.byteLength;
        fields[fname] = { type: f.type, byteLength: f.data.byteLength, chunks: parts.map(p => ({ hash: p.hash, offset: p.offset, rawSize: p.bytes.byteLength, storedSize: 0, encoding: 'raw' as const })) };
        for (const p of parts) { total++; if (!known.has(p.hash) && !todo.has(p.hash)) todo.set(p.hash, p.bytes); }
      }
      domains[dname] = { version: d.version, fields };
    }
    const list = [...todo.entries()];
    const bytesTotal = list.reduce((s, [, v]) => s + v.byteLength, 0);
    let done = 0, bytesDone = 0, uploaded = 0;
    const progress = () => this.set({ progress: { label: `変更されたデータを送信中（${done}/${list.length} チャンク・全 ${total}）`, done, total: list.length, bytesDone, bytesTotal } });
    progress();
    const fresh = new Map<string, KnownChunk>();
    await mapLimit(list, this.o.concurrency ?? 3, async ([hash, bytes]) => {
      const c = await encodeChunk(bytes);
      await this.retry(() => b.upload(chunkFile(worldId, hash), c.data, { kind: 'overwrite' }));
      fresh.set(hash, { storedSize: c.data.byteLength, encoding: c.encoding });
      done++; bytesDone += bytes.byteLength; uploaded += c.data.byteLength;
      progress();
    });
    let storedBytes = 0;
    const seen = new Set<string>();
    const all = new Map([...known, ...fresh]);
    for (const d of Object.values(domains)) for (const f of Object.values(d.fields)) for (const ch of f.chunks) {
      const k = all.get(ch.hash)!;
      ch.storedSize = k.storedSize; ch.encoding = k.encoding;
      if (!seen.has(ch.hash)) { seen.add(ch.hash); storedBytes += k.storedSize; }
    }
    this.set({ lastUpload: { uploadedBytes: uploaded, chunksSent: list.length, chunksTotal: total, rawBytes, storedBytes } });
    return { domains, rawBytes, storedBytes, uploaded };
  }

  private async buildCommit(worldId: string, seq: number, parentSeq: number | null, kind: CommitKind, label: string | undefined, payload: WorldPayload, up: Awaited<ReturnType<CloudSaveEngine['uploadDomains']>>) {
    return withIntegrity<Commit>({
      format: 'earth-terrarium/cloud-commit', schemaVersion: CLOUD_SCHEMA_VERSION, worldId, seq, parentSeq, worldlineId: payload.worldlineId,
      kind, label, createdAt: new Date(this.now()).toISOString(), simTime: payload.simTime, deviceId: this.o.deviceId,
      record: payload.record, view: payload.view, domains: up.domains, rawBytes: up.rawBytes, storedBytes: up.storedBytes, uploadedBytes: up.uploaded
    });
  }

  private me(): Lease { return { deviceId: this.o.deviceId, deviceLabel: this.o.deviceLabel, until: new Date(this.now() + LEASE_MS).toISOString(), token: leaseToken() }; }

  private async createWorld(b: CloudBackend, payload: WorldPayload, kind: CommitKind, label?: string) {
    const worldId = newWorldId();
    const up = await this.uploadDomains(b, worldId, payload, new Map());
    const commit = await this.buildCommit(worldId, 1, null, 'initial', label ?? (kind === 'auto' ? undefined : '最初の保存'), payload, up);
    this.set({ progress: { label: '保存を確定しています', done: 1, total: 1, bytesDone: 0, bytesTotal: 0 } });
    await this.retry(() => b.upload(commitPath(worldId, 1), json(commit), { kind: 'add' }));
    const at = commit.createdAt;
    const entry: CommitEntry = { seq: 1, kind: 'initial', label: commit.label, createdAt: at, simTime: payload.simTime, worldlineId: payload.worldlineId };
    const head = await withIntegrity<WorldHead>({
      format: 'earth-terrarium/cloud-world', schemaVersion: CLOUD_SCHEMA_VERSION, worldId, name: payload.name, createdAt: at, updatedAt: at,
      heads: { [payload.worldlineId]: 1 }, activeWorldline: payload.worldlineId, latestSeq: 1, saveCount: 1, pinned: [entry], recent: [],
      simTime: payload.simTime, writer: { deviceId: this.o.deviceId, deviceLabel: this.o.deviceLabel, at }, lease: this.me()
    });
    const meta = await this.retry(() => b.upload(headPath(worldId), json(head), { kind: 'add' }));
    this.adopt(worldId, head, meta.rev!, commit);
  }

  private adopt(worldId: string, head: WorldHead, rev: string, commit: Commit) {
    const known = new Map<string, KnownChunk>();
    for (const d of Object.values(commit.domains)) for (const f of Object.values(d.fields)) for (const c of f.chunks) known.set(c.hash, { storedSize: c.storedSize, encoding: c.encoding });
    this.cur = { worldId, head, headRev: rev, parentSeq: commit.seq, known, commit };
    this.commitCache.set(commit.seq, commit);
    this.set({ worldId, worldName: head.name, lastSavedAt: commit.createdAt, lastSavedSeq: commit.seq, lastSavedKind: commit.kind, otherDevice: null });
  }

  private async commit(b: CloudBackend, payload: WorldPayload, kind: CommitKind, label?: string) {
    const cur = this.cur!;
    const seq = cur.head.latestSeq + 1;
    const up = await this.uploadDomains(b, cur.worldId, payload, cur.known);
    const commit = await this.buildCommit(cur.worldId, seq, cur.parentSeq, kind, label, payload, up);
    this.set({ progress: { label: '保存を確定しています', done: 1, total: 1, bytesDone: 0, bytesTotal: 0 } });
    try {
      await this.retry(() => b.upload(commitPath(cur.worldId, seq), json(commit), { kind: 'add' }));
    } catch (e) {
      if ((e as CloudError).code !== 'conflict') throw e;
      // 同じ番号のコミットが既にある。見出しが前回の保存から変わっていなければ、
      // それは誰からも参照されていない書きかけ（応答が届かなかった自分の送信や、見出しの更新に失敗した前回の保存）なので置き換えてよい
      const hm = await this.retry(() => b.metadata(headPath(cur.worldId)));
      if (!hm || hm.rev !== cur.headRev) throw await this.conflictError(b, cur.worldId);
      await this.retry(() => b.upload(commitPath(cur.worldId, seq), json(commit), { kind: 'overwrite' }));
    }
    const entry: CommitEntry = { seq, kind, label, createdAt: commit.createdAt, simTime: payload.simTime, worldlineId: payload.worldlineId };
    const pinnedKind = kind === 'snapshot' || kind === 'backup';
    let recent = pinnedKind ? cur.head.recent : [...cur.head.recent, entry];
    const dropped: CommitEntry[] = [];
    for (const k of ['auto', 'manual'] as const) {
      const ofKind = recent.filter(r => r.kind === k);
      const excess = ofKind.slice(0, Math.max(0, ofKind.length - RETENTION[k]));
      dropped.push(...excess);
      recent = recent.filter(r => !excess.includes(r));
    }
    const { integrity: _old, ...rest } = cur.head;
    void _old;
    const head = await withIntegrity<WorldHead>({
      ...rest, name: payload.name, updatedAt: commit.createdAt, heads: { ...cur.head.heads, [payload.worldlineId]: seq }, activeWorldline: payload.worldlineId,
      latestSeq: seq, saveCount: cur.head.saveCount + 1, pinned: pinnedKind ? [...cur.head.pinned, entry] : cur.head.pinned, recent,
      simTime: payload.simTime, writer: { deviceId: this.o.deviceId, deviceLabel: this.o.deviceLabel, at: commit.createdAt }, lease: this.me()
    });
    let meta: EntryMeta;
    try {
      meta = await this.retry(() => b.upload(headPath(cur.worldId), json(head), { kind: 'update', rev: cur.headRev }));
    } catch (e) {
      if ((e as CloudError).code !== 'conflict') throw e;
      meta = await this.recoverOwnHeadConflict(b, cur, head, commit);
    }
    this.adopt(cur.worldId, head, meta.rev!, commit);
    // 整理（失敗しても保存自体は完了している）
    for (const d of dropped) { this.commitCache.delete(d.seq); void b.remove(commitPath(cur.worldId, d.seq)).catch(() => {}); }
  }

  /**
   * 見出しの更新が「競合」になったとき、相手が実は自分自身かを確かめる。
   * iPhone でアプリを切り替えた瞬間などに、送信は Dropbox に届いたのに応答だけが失われると、
   * 再試行が自分の書き込みと競合してしまう。その場合は保存成功として扱う。
   */
  private async recoverOwnHeadConflict(b: CloudBackend, cur: Current, head: WorldHead, commit: Commit): Promise<EntryMeta> {
    const r = await this.retry(() => b.download(headPath(cur.worldId)));
    let remote: WorldHead | null = null;
    try { remote = parse<WorldHead>(r.data); } catch { /* 読めなければ通常の競合 */ }
    const mine = remote?.writer?.deviceId === this.o.deviceId;
    // 1) 今回の見出しがすでに書き込まれていた → 成功
    if (remote && mine && remote.latestSeq === head.latestSeq && remote.writer.at === commit.createdAt) return r.meta;
    // 2) 保存の進み具合は前回のまま、自分が使用中の印などだけを書き換えていた → 新しい rev で1回だけやり直す
    if (remote && mine && remote.latestSeq === cur.head.latestSeq && remote.saveCount === cur.head.saveCount) {
      try { return await this.retry(() => b.upload(headPath(cur.worldId), json(head), { kind: 'update', rev: r.meta.rev! })); }
      catch (e) { if ((e as CloudError).code !== 'conflict') throw e; }
    }
    throw await this.conflictError(b, cur.worldId);
  }

  private async conflictError(b: CloudBackend, worldId: string) {
    let who = '別の端末';
    try { const h = parse<WorldHead>((await b.download(headPath(worldId))).data); if (h.writer?.deviceId !== this.o.deviceId) who = h.writer?.deviceLabel || who; else who = 'この端末の別の画面（タブ）'; } catch { /* 相手不明 */ }
    this.set({ otherDevice: who });
    return new CloudError(`${who}がこの地球を先に保存しました。上書きすると相手の保存が失われます（未保存）`, 'conflict');
  }

  /** 競合の解決：上書き（相手の最新を親にして今の状態を保存）／複製（別の地球として保存） */
  async resolveConflict(how: 'overwrite' | 'copy') {
    const b = this.need();
    if (!this.cur) return;
    if (how === 'copy') {
      const name = this.st.worldName;
      this.cur = null;
      this.set({ phase: 'idle', message: null, otherDevice: null, worldId: null });
      const prov = this.provider!;
      this.provider = async () => ({ ...(await prov()), name: `${name ?? '地球'}（コピー）` });
      try { await this.save('manual', '競合から複製'); } finally { this.provider = prov; }
      return;
    }
    const { data, meta } = await this.retry(() => b.download(headPath(this.cur!.worldId)));
    const head = parse<WorldHead>(data);
    this.cur.head = head; this.cur.headRev = meta.rev!;
    this.cur.parentSeq = head.heads[head.activeWorldline] ?? head.latestSeq;
    this.set({ phase: 'idle', message: null, otherDevice: null });
    await this.save('manual', '競合を上書き');
  }

  // ───────── 読み込み ─────────
  /**
   * 地球を開く。最新のコミットが壊れていれば、保持している古いコミットを新しい順に試す。
   * 別の端末が使用中（期限内）なら takeOver を指定しない限り 'locked' で止まる。
   */
  /** 見出しだけを読む（観察モードで新しい保存があるかを確かめる）。無ければ null */
  async peekHead(worldId: string): Promise<{ latestSeq: number; simTime: number; updatedAt: string; writer: string; lease: Lease | null } | null> {
    try {
      const r = await this.retry(() => this.need().download(headPath(worldId)));
      const h = parse<WorldHead>(r.data);
      return { latestSeq: h.heads[h.activeWorldline] ?? h.latestSeq, simTime: h.simTime, updatedAt: h.updatedAt, writer: h.writer?.deviceLabel ?? '', lease: h.lease };
    } catch (e) { if ((e as CloudError).code === 'not_found') return null; throw e; }
  }

  /**
   * 観察モード：使用中の印をつけずに読み込む（読むだけ。保存はできない）。
   * 他の端末（PC 計算など）が計算中でも読める。中止（opt.signal・cancelLoad）は aborted で失敗し、壊れた保存とは扱わない
   * （過去の保存へ切り替えずにそのまま失敗する）。開いている地球・保存の状態は変えない
   */
  async openReadOnly(worldId: string, opt: { seq?: number; signal?: AbortSignal; background?: boolean } = {}): Promise<OpenResult> {
    const b = this.need();
    const op = this.startOp('readOnly', opt.signal, !!opt.background);
    try { return await this.openReadOnlyInner(b, worldId, opt, op); }
    finally { this.endOp(op); } // 読み込みの進み具合を残さない（以前は終わった後も表示に残っていた）
  }
  private async openReadOnlyInner(b: CloudBackend, worldId: string, opt: { seq?: number }, op: LoadOp): Promise<OpenResult> {
    this.opSet(op, { progress: { label: '地球の見出しを読み込んでいます', done: 0, total: 1, bytesDone: 0, bytesTotal: 0, stage: 'head', cancellable: true } });
    const r = await this.opRetry(op, () => b.download(headPath(worldId)));
    let head = parse<WorldHead>(r.data);
    if (!(await verifyIntegrity(head))) head = await this.reconstructHead(b, worldId, head, op);
    const order = opt.seq !== undefined ? [opt.seq] : [head.heads[head.activeWorldline], ...[...head.recent, ...head.pinned].map(e => e.seq).sort((a, z) => z - a)];
    const skipped: string[] = [];
    for (const seq of [...new Set(order.filter(s => Number.isFinite(s)))]) {
      try {
        const commit = await this.loadCommit(b, worldId, seq, op);
        const payload = await this.loadPayload(b, worldId, commit, undefined, op);
        this.throwIfAborted(op);
        payload.name = head.name;
        return { payload, seq, kind: commit.kind, createdAt: commit.createdAt, skipped };
      } catch (e) {
        const c = (e as CloudError).code;
        if (c !== 'corrupt' && c !== 'not_found' && !(e instanceof SyntaxError)) throw e; // aborted もここで投げ直す（破損と扱わない）
        skipped.push(`コミット #${seq} を読めません：${(e as Error).message}`);
      }
    }
    throw new CloudError(`読み込める保存がありません（${skipped.join(' / ')}）`, 'corrupt');
  }

  /**
   * 読み込みを中止する（画面の「読み込みを中止」）。表示中の読み込みが中止できる段階（見出し・目録・データ）なら中止して true。
   * 使用中の印を書き込む段階（lease）は中止できない（書き込みを途中で止めると、印が付いたか分からなくなるため）。
   */
  cancelLoad(): boolean {
    const op = this.cancelTarget();
    if (!op || op.uncancellable || op.ac.signal.aborted) return false;
    op.cancel('user');
    return true;
  }
  /** 中止できる読み込みが進行中か（画面のボタンの表示に使う） */
  get loadCancellable() { const op = this.cancelTarget(); return !!op && !op.uncancellable && !op.ac.signal.aborted; }
  /** 中止の対象は表示中の読み込みと同じ（画面の進み具合と中止ボタンの対象を一致させる。裏の読み込みは利用者の読み込みの表示を奪わない） */
  private cancelTarget() { return this.ops.get(this.displayOp) ?? null; }

  /**
   * opt.signal：中止すると、まだ始めていない取得を始めず、待ち・再試行も止め、始めていた取得が終わるのを待ってから
   * CloudError('aborted') で失敗する。失敗・中止のとき、開いていた地球（cur）・保存の状態は変えない（使用中の印も付けない。
   * 印はデータを全部読めた後に付け、印の書き込みを始めた後は中止できない）。
   * 読み込み中に別の open が始まると、前の open は中止される（印の書き込み中なら、それが終わるのを待ってから次を始める）。
   */
  async open(worldId: string, opt: { takeOver?: boolean; seq?: number; domains?: string[]; signal?: AbortSignal } = {}): Promise<OpenResult> {
    const b = this.need();
    const req = ++this.openReq;
    // 前の open が印の書き込み中（中止できない）なら終わるのを待つ。待っている間に新しい open が来たら、この要求は始めない。
    // 待った後は所有者をもう一度確かめる（同じ前の open を待っていた複数の要求が、互いを中止せずに印へ進まないように。S12.15）
    for (;;) {
      if (opt.signal?.aborted) throw new CloudError('読み込みを中止しました', 'aborted');
      const prev = this.openOp;
      if (!prev || prev.settled) break;
      if (!prev.uncancellable) { prev.cancel('superseded'); break; }
      await prev.done?.catch(() => {});
      if (req !== this.openReq) throw new CloudError('別の読み込みが始まったため中止しました', 'aborted');
    }
    const op = this.startOp('open', opt.signal);
    this.openOp = op;
    const done = this.openInner(b, worldId, opt, op);
    op.done = done.then(() => { op.settled = true; }, () => { op.settled = true; });
    try { return await done; }
    finally { if (this.openOp === op) this.openOp = null; this.endOp(op); }
  }
  private async openInner(b: CloudBackend, worldId: string, opt: { takeOver?: boolean; seq?: number; domains?: string[] }, op: LoadOp): Promise<OpenResult> {
    if (this.saving) await this.saving.catch(() => {});
    this.cancelTimer();
    this.opSet(op, { phase: 'loading', message: null, progress: { label: '地球の見出しを読み込んでいます', done: 0, total: 1, bytesDone: 0, bytesTotal: 0, stage: 'head', cancellable: true } });
    try {
      this.throwIfAborted(op);
      const skipped: string[] = [];
      let head: WorldHead, rev: string;
      try {
        const r = await this.opRetry(op, () => b.download(headPath(worldId)));
        head = parse<WorldHead>(r.data); rev = r.meta.rev!;
        if (head.schemaVersion > CLOUD_SCHEMA_VERSION) throw new CloudError('新しい版のアプリで保存された地球です。アプリを更新してください', 'bad_request');
        if (!(await verifyIntegrity(head))) { skipped.push('見出し（world.json）の整合性が一致しないため、コミットから復旧しました'); head = await this.reconstructHead(b, worldId, head, op); }
      } catch (e) {
        const c = (e as CloudError).code;
        if (c !== 'corrupt' && !(e instanceof SyntaxError)) throw e;
        const r = await this.opRetry(op, () => b.metadata(headPath(worldId)));
        if (!r) throw e;
        skipped.push('見出し（world.json）が壊れているため、コミットから復旧しました');
        head = await this.reconstructHead(b, worldId, null, op); rev = r.rev!;
      }
      this.throwIfAborted(op);
      const other = this.leaseByOther(head.lease);
      if (other && !opt.takeOver) {
        const msg = `${other.deviceLabel}で使用中です（${new Date(other.until).toLocaleTimeString()}まで）`;
        // 別の地球を表示中なら、その地球の保存は止めない
        this.opSet(op, this.cur && this.cur.worldId !== worldId ? { phase: 'idle', progress: null, message: msg } : { phase: 'locked', progress: null, otherDevice: other.deviceLabel, message: msg });
        throw new CloudError(`${other.deviceLabel}で使用中です`, 'locked');
      }
      const order = opt.seq !== undefined ? [opt.seq] : [head.heads[head.activeWorldline], ...[...head.recent, ...head.pinned].map(e => e.seq).sort((a, z) => z - a)];
      const candidates = [...new Set(order.filter(s => Number.isFinite(s)))];
      for (const seq of candidates) {
        try {
          const commit = await this.loadCommit(b, worldId, seq, op);
          const payload = await this.loadPayload(b, worldId, commit, opt.domains, op);
          payload.name = head.name;
          // ここから先（使用中の印の書き込み）は中止できない段階。確かめてから、間に await を挟まずに印の段階へ移る
          this.throwIfAborted(op);
          op.uncancellable = true;
          this.opSet(op, { progress: { label: '使用中の印をつけています（この段階は中止できません）', done: 0, total: 1, bytesDone: 0, bytesTotal: 0, stage: 'lease', cancellable: false } });
          // 使用中の印をつける（同時に、見出しが他の端末に変えられていないかを確かめる）
          const { integrity: _i, ...rest } = head; void _i;
          const leased = await withIntegrity<WorldHead>({ ...rest, lease: this.me() });
          let newRev = rev, owned = true;
          try { newRev = (await this.opRetry(op, () => b.upload(headPath(worldId), json(leased), { kind: 'update', rev }))).rev!; head = leased; }
          catch (e) {
            if ((e as CloudError).code !== 'conflict') throw e;
            // 競合：応答だけが失われた自分の印の書き込みなら成功として扱う。そうでなければ使用中の印（所有権）は無いので、保存できない状態で開く（S12.15）
            const own = await this.ownLeaseAfterConflict(b, worldId, leased, op);
            if (own) { head = own.head; newRev = own.rev; }
            else { owned = false; skipped.push('読み込み中に別の端末がこの地球の見出しを書き換えたため、使用中の印をつけられませんでした（このままでは保存できません）。もう一度開くと最新になります'); }
          }
          const prevCur = this.cur;
          this.adopt(worldId, head, newRev, commit);
          if (prevCur && prevCur.worldId !== worldId) void this.releaseLease(prevCur);
          this.savedGen = this.changeGen;
          this.opSet(op, owned
            ? { phase: 'idle', progress: null, message: skipped.length ? skipped.join(' / ') : null }
            : { phase: 'conflict', progress: null, otherDevice: '別の端末', message: skipped.join(' / ') });
          return { payload, seq, kind: commit.kind, createdAt: commit.createdAt, skipped };
        } catch (e) {
          const c = (e as CloudError).code;
          if (c !== 'corrupt' && c !== 'not_found' && !(e instanceof SyntaxError)) throw e;
          skipped.push(`コミット #${seq} を読めません：${(e as Error).message}`);
        }
      }
      throw new CloudError(`読み込める保存がありません（${skipped.join(' / ')}）`, 'corrupt');
    } catch (e) {
      const code = (e as CloudError).code;
      // 別の open に置き換えられたときは、状態の表示は新しい open に任せる（古い open の失敗を新しい読み込みに混ぜない）
      if (op.why !== 'superseded') {
        if (code === 'aborted') this.opSet(op, { phase: 'idle', progress: null, message: '読み込みを中止しました' });
        else if (code !== 'locked') this.opSet(op, { phase: this.cur && this.cur.worldId !== worldId ? 'idle' : 'error', progress: null, message: `読み込めませんでした：${(e as Error).message}` });
        this.schedule();
      }
      throw e;
    }
  }

  /**
   * 印の書き込みが競合したとき、Dropbox の見出しが今回の自分の印の書き込みそのもの（応答だけが失われた）かを確かめる。
   * 比べるのは書こうとした見出しの全体（整合性の値＝内容のハッシュ。印の token は書き込みごとに新しいので、同じ端末の別のタブ・
   * 以前の自分の印・同じ保存位置の別の書き込みを、今回の書き込みと取り違えない。S12.16）
   */
  private async ownLeaseAfterConflict(b: CloudBackend, worldId: string, leased: WorldHead, op: LoadOp): Promise<{ head: WorldHead; rev: string } | null> {
    try {
      const r = await this.opRetry(op, () => b.download(headPath(worldId)));
      const remote = parse<WorldHead>(r.data);
      const same = !!leased.lease?.token && remote.lease?.token === leased.lease.token && remote.integrity === leased.integrity && (await verifyIntegrity(remote));
      return same && r.meta.rev ? { head: remote, rev: r.meta.rev } : null;
    } catch { return null; }
  }

  // ───────── 読み込みの操作（世代）─────────
  /** 読み込みの操作を始める。表示（進み具合・知らせ）は最後に始めた操作のもの。外の signal はこの操作の中止に結びつける */
  private startOp(kind: LoadOp['kind'], ext?: AbortSignal, background = false): LoadOp {
    const ac = new AbortController();
    const op: LoadOp = {
      id: ++this.opSeq, kind, ac, background, detach: () => {}, settled: false, uncancellable: false, why: null,
      cancel: why => {
        if (op.uncancellable || ac.signal.aborted) return;
        op.why = why;
        ac.abort(new CloudError(why === 'superseded' ? '別の読み込みが始まったため中止しました' : '読み込みを中止しました', 'aborted'));
        // 中止を受け付けたことを表示する（始めていた通信は、終わるか時間切れになるまで待つ。S12.15）
        if (why === 'user' && this.displayOp === op.id && this.ops.has(op.id)) {
          const stage = this.st.progress?.stage;
          this.set({ progress: { label: '中止しています（始めていた通信が終わるのを待っています）', done: 0, total: 1, bytesDone: 0, bytesTotal: 0, stage, cancellable: false } });
        }
      }
    };
    if (ext) {
      if (ext.aborted) op.cancel('user');
      else { const on = () => op.cancel('user'); ext.addEventListener('abort', on, { once: true }); op.detach = () => ext.removeEventListener('abort', on); }
    }
    this.ops.set(op.id, op);
    // 表示は最後に始めた利用者の読み込み。裏の読み込みは、利用者の読み込みが無いときだけ表示する
    const shownOp = this.ops.get(this.displayOp);
    if (!background || !shownOp || shownOp.background) {
      this.displayOp = op.id;
      this.set({ progress: null }); // 前の操作の進み具合を、新しい操作の表示に残さない
    }
    return op;
  }
  private endOp(op: LoadOp) {
    op.detach();
    this.ops.delete(op.id);
    if (this.displayOp !== op.id) return;
    this.set({ progress: null });
    // まだ続いている読み込みがあれば、その表示に戻す（利用者の読み込みを先に）
    const rest = [...this.ops.values()];
    const fg = rest.filter(o => !o.background);
    const next = (fg.length ? fg : rest).at(-1);
    this.displayOp = next ? next.id : 0;
  }
  /** 操作の状態の更新：進み具合・知らせは表示中の操作だけ、phase などは今の open だけが変える。中止・置き換えの後は何も変えない */
  private opSet(op: LoadOp, p: Partial<SaveStatus>) {
    if (op.why === 'superseded' || !this.ops.has(op.id)) return;
    const shown = op.id === this.displayOp;
    const owner = op.kind === 'open' && this.openOp === op;
    const { progress, message, ...rest } = p;
    const out: Partial<SaveStatus> = {};
    // 中止の後は進み具合を進めない（「中止しています」の表示を残す。消すのは終わりの null だけ）
    if ('progress' in p && shown && !(progress && op.ac.signal.aborted)) out.progress = progress ?? null;
    if ('message' in p && (shown || owner)) out.message = message ?? null;
    if (op.kind === 'open' && owner) Object.assign(out, rest);
    if (Object.keys(out).length) this.set(out);
  }
  private throwIfAborted(op: LoadOp) { if (op.ac.signal.aborted) throw op.ac.signal.reason; }
  /** 操作の中の再試行：中止で待ち・再試行を止め、再試行の知らせは表示中の操作のときだけ出す */
  private opRetry<T>(op: LoadOp, fn: () => Promise<T>, onRetry?: (n: number, wait: number, e: unknown) => void) {
    const signal = op.uncancellable ? undefined : op.ac.signal;
    return withRetry(fn, {
      ...this.o.retry, signal, abortReason: () => op.ac.signal.reason,
      onRetry: (n, wait, e) => { onRetry?.(n, wait, e); this.opSet(op, { message: `通信エラーのため再試行しています（${n}回目・${Math.ceil(wait / 1000)}秒後）：${(e as Error).message}` }); this.o.retry?.onRetry?.(n, wait, e); }
    });
  }

  private async loadCommit(b: CloudBackend, worldId: string, seq: number, op?: LoadOp): Promise<Commit> {
    const cached = this.commitCache.get(seq);
    if (cached && cached.worldId === worldId) return cached;
    if (op) this.opSet(op, { progress: { label: `保存 #${seq} の目録を読み込んでいます`, done: 0, total: 1, bytesDone: 0, bytesTotal: 0, stage: 'commit', cancellable: true } });
    const { data } = await (op ? this.opRetry(op, () => b.download(commitPath(worldId, seq))) : this.retry(() => b.download(commitPath(worldId, seq))));
    const c = parse<Commit>(data);
    if (c.schemaVersion > CLOUD_SCHEMA_VERSION) throw new CloudError('新しい版のアプリで保存されたコミットです', 'bad_request');
    if (!(await verifyIntegrity(c)) || c.seq !== seq || c.worldId !== worldId) throw new CloudError(`コミット #${seq} の整合性が一致しません（破損）`, 'corrupt');
    this.commitCache.set(seq, c);
    return c;
  }

  /**
   * コミットの全部のチャンクを取得して組み立てる。
   * - 同じ内容のチャンクは 1 回だけ取得し、届いたらすぐ出力の配列に書き込む（全部のチャンクを別に持たないので、メモリの山は出力＋取得中の分）
   * - 同時の数は readConcurrency。1 つが 429（rate_limit）で待つと、ほかの取得も次の通信をその時刻まで待つ（同時に待ちを使い切らない）
   * - 1 つが（再試行の上限の後に）失敗したら、まだ始めていない取得は始めない。中止も同じで、待ち（Retry-After・枠の空き待ち）も止める。
   *   どちらも、始めていた取得が終わるのを待ってから失敗で返す（返った後に進み具合が書き換わらない）
   */
  private async loadPayload(b: CloudBackend, worldId: string, commit: Commit, onlyDomains: string[] | undefined, op: LoadOp): Promise<WorldPayload> {
    const signal = op.ac.signal;
    const reason = () => signal.reason;
    const byHash = new Map<string, { ref: ChunkRef; outs: { out: Uint8Array; offset: number }[] }>();
    const domains: WorldPayload['domains'] = {};
    for (const [dname, d] of Object.entries(commit.domains)) {
      if (onlyDomains && !onlyDomains.includes(dname)) continue;
      domains[dname] = { version: d.version, fields: {} };
      for (const [fname, f] of Object.entries(d.fields)) {
        const out = new Uint8Array(f.byteLength);
        domains[dname].fields[fname] = { type: f.type, data: out };
        for (const ref of f.chunks) {
          const u = byHash.get(ref.hash);
          if (u) u.outs.push({ out, offset: ref.offset }); else byHash.set(ref.hash, { ref, outs: [{ out, offset: ref.offset }] });
        }
      }
    }
    const unique = [...byHash.values()];
    const bytesTotal = unique.reduce((s, u) => s + u.ref.storedSize, 0);
    let done = 0, bytesDone = 0, pauseUntil = 0;
    const sleep = this.o.retry?.sleep ?? defaultSleep;
    const progress = () => this.opSet(op, { progress: { label: `データを受信中（${done}/${unique.length} チャンク）`, done, total: unique.length, bytesDone, bytesTotal, stage: 'chunks', cancellable: true } });
    progress();
    // 429 への対応：同時の数の上限を半分にし（最低 1）、成功が上限の数だけ続くと 1 つ戻す（ただし 429 の出た数より 1 小さい数まで）。待っている間は枠を返すので、
    // 再試行がそろって同じ時刻に飛び出しても、上限を超えて通信しない。Retry-After の時刻まではほかの取得も始めない。
    const maxLimit = Math.max(1, Math.floor(this.readConcurrency) || 1);
    let limit = maxLimit, ceiling = maxLimit, inflight = 0, okRun = 0;
    const waiters: (() => void)[] = [];
    /** 枠を取る。空くまで待ち、待っている間の中止では待ちの列から外れて失敗する */
    const acquire = () => new Promise<void>((resolve, reject) => {
      const take = () => { if (inflight < limit) { inflight++; return true; } return false; };
      if (take()) { resolve(); return; }
      const onAbort = () => { const i = waiters.indexOf(waiter); if (i >= 0) waiters.splice(i, 1); reject(reason()); };
      const waiter = () => { if (take()) { signal.removeEventListener('abort', onAbort); resolve(); } else waiters.push(waiter); };
      waiters.push(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const release = () => { inflight--; if (inflight < limit) waiters.shift()?.(); };
    /** 429 を受けたら、枠を返す前に（release で起こされた待機者が古い期限で通信を始めないように）期限と上限を更新する */
    const noteRateLimit = (e: unknown) => {
      if ((e as CloudError)?.code !== 'rate_limit') return;
      const t = this.now();
      // 同じ待ちの間に届いた 429（同時に出ていた取得の分）では 1 回だけ下げる。上げるのは 429 の出た数より 1 小さい数まで（この読み込みの間）
      if (t >= pauseUntil) { ceiling = Math.max(1, Math.min(ceiling, limit - 1)); limit = Math.max(1, Math.floor(limit / 2)); okRun = 0; }
      // Retry-After が無いときは、再試行の待ちの最小（指数バックオフの 1 回目の下限 = baseMs/2）まで止める。実際の待ちは onRetry で延ばす
      const minWait = (e as CloudError).retryAfterMs ?? (this.o.retry?.baseMs ?? 800) / 2;
      pauseUntil = Math.max(pauseUntil, t + minWait);
    };
    const onRetry = (_n: number, wait: number, e: unknown) => {
      if ((e as CloudError).code === 'rate_limit') pauseUntil = Math.max(pauseUntil, this.now() + wait); // 複数の Retry-After は遅い方まで
    };
    const fetchOne = async (hash: string) => {
      for (;;) {
        let w: number;
        while ((w = pauseUntil - this.now()) > 0) await abortableSleep(w, sleep, signal, reason);
        if (signal.aborted) throw reason();
        await acquire();
        // 枠を取った後に、中止と待ちの期限をもう一度確かめる（枠を待っている間に 429 で期限が延びた・中止された場合は、枠を返して待ち直す）
        if (signal.aborted) { release(); throw reason(); }
        if (pauseUntil > this.now()) { release(); continue; }
        try { return await b.download(chunkFile(worldId, hash)); }
        catch (e) { noteRateLimit(e); throw e; }   // catch は finally より先に動く
        finally { release(); }
      }
    };
    await mapLimit(unique, maxLimit, async u => {
      const { data } = await this.opRetry(op, () => fetchOne(u.ref.hash), onRetry);
      if (signal.aborted) throw reason(); // 中止の後に届いたデータは使わない（進み具合も変えない）
      if (limit < ceiling && ++okRun >= limit) { limit++; okRun = 0; waiters.shift()?.(); }
      const bytes = await decodeChunk(data, u.ref);
      if (signal.aborted) throw reason(); // 展開の間に中止された場合も、書き込み・進み具合を変えない（S12.15）
      for (const o of u.outs) o.out.set(bytes, o.offset);
      done++; bytesDone += u.ref.storedSize;
      progress();
    }, { signal });
    this.lastLoad = { chunks: unique.length, maxLimit, finalLimit: limit, ceiling };
    return { name: '', worldlineId: commit.worldlineId, simTime: commit.simTime, record: commit.record, view: commit.view, domains };
  }

  /**
   * チャンク単位の部分読み込み：開いている地球の、ある量のバイト範囲だけを取得する。
   * 将来の大きな領域（生命・文明・歴史）で、必要な部分だけを読むために使う。
   */
  async fetchFieldRange(domain: string, field: string, start: number, end: number): Promise<Uint8Array> {
    const b = this.need();
    const c = this.cur?.commit;
    const f = c?.domains[domain]?.fields[field];
    if (!c || !f) throw new CloudError(`${domain}/${field} は保存されていません`, 'not_found');
    const s = Math.max(0, start), e = Math.min(f.byteLength, end);
    const out = new Uint8Array(Math.max(0, e - s));
    const refs = f.chunks.filter(r => r.offset < e && r.offset + r.rawSize > s);
    await mapLimit(refs, 4, async ref => {
      const raw = await decodeChunk((await this.retry(() => b.download(chunkFile(c.worldId, ref.hash)))).data, ref);
      const from = Math.max(s, ref.offset), to = Math.min(e, ref.offset + ref.rawSize);
      out.set(raw.subarray(from - ref.offset, to - ref.offset), from - s);
    });
    return out;
  }

  /** 見出しが壊れているとき、残っているコミットから作り直す */
  private async reconstructHead(b: CloudBackend, worldId: string, broken: WorldHead | null, op?: LoadOp): Promise<WorldHead> {
    const list = () => b.list(`${worldBase(worldId)}/commits`);
    const files = (await (op ? this.opRetry(op, list) : this.retry(list))).filter(e => !e.folder && /^\d+\.json$/.test(e.name));
    const seqs = files.map(f => parseInt(f.name, 10)).sort((a, z) => z - a).slice(0, 20);
    const entries: CommitEntry[] = [];
    let latest: Commit | null = null;
    for (const s of seqs) {
      try { const c = await this.loadCommit(b, worldId, s, op); latest ??= c; entries.push({ seq: s, kind: c.kind, label: c.label, createdAt: c.createdAt, simTime: c.simTime, worldlineId: c.worldlineId }); }
      catch (e) { if ((e as CloudError).code === 'aborted') throw e; /* 壊れたコミットは飛ばす（中止は飛ばさずに失敗する） */ }
    }
    if (!latest) throw new CloudError('復旧に使えるコミットがありません', 'corrupt');
    const pinned = entries.filter(e => e.kind === 'initial' || e.kind === 'snapshot' || e.kind === 'backup');
    return withIntegrity<WorldHead>({
      format: 'earth-terrarium/cloud-world', schemaVersion: CLOUD_SCHEMA_VERSION, worldId, name: broken?.name ?? worldId,
      createdAt: broken?.createdAt ?? latest.createdAt, updatedAt: latest.createdAt, heads: { [latest.worldlineId]: latest.seq }, activeWorldline: latest.worldlineId,
      latestSeq: Math.max(...seqs), saveCount: broken?.saveCount ?? entries.length, pinned, recent: entries.filter(e => !pinned.includes(e)).reverse(),
      simTime: latest.simTime, writer: { deviceId: latest.deviceId, deviceLabel: '（復旧）', at: latest.createdAt }, lease: null
    });
  }

  /** 地球を閉じる（使用中の印を外す）。失敗しても期限で自然に外れる */
  async close() {
    await this.waitSaves();   // 始まっている保存が、閉じた後の状態へ書き込まない・新しい保存先として採用されないように（S12.17）
    const cur = this.cur;
    this.cancelTimer();
    this.cur = null; this.commitCache.clear();
    this.set({ worldId: null, worldName: null, lastSavedAt: null, lastSavedSeq: null, lastSavedKind: null, phase: 'idle', message: this.heldMessage(), otherDevice: null });
    if (cur) await this.releaseLease(cur);
  }

  private async releaseLease(cur: Current) {
    const b = this.backend;
    if (!b || cur.head.lease?.deviceId !== this.o.deviceId) return;
    try {
      const { integrity: _i, ...rest } = cur.head; void _i;
      await b.upload(headPath(cur.worldId), json(await withIntegrity<WorldHead>({ ...rest, lease: null })), { kind: 'update', rev: cur.headRev });
    } catch { /* 期限切れに任せる */ }
  }

  // ───────── バックアップ ─────────
  private async writeBundle(b: CloudBackend, payload: WorldPayload) {
    const cur = this.cur!;
    this.set({ phase: 'saving', progress: { label: 'バックアップファイルを書き込んでいます', done: 0, total: 1, bytesDone: 0, bytesTotal: 0 } });
    const domains: Record<string, { version: number; fields: Record<string, { type: string; sha256: string; base64: string }> }> = {};
    for (const [dn, d] of Object.entries(payload.domains)) {
      domains[dn] = { version: d.version, fields: {} };
      for (const [fn, f] of Object.entries(d.fields)) domains[dn].fields[fn] = { type: f.type, sha256: await sha256Hex(f.data), base64: toBase64(f.data) };
    }
    const bundle = { format: 'earth-terrarium/cloud-bundle', schemaVersion: CLOUD_SCHEMA_VERSION, worldId: cur.worldId, name: payload.name, seq: cur.parentSeq, createdAt: new Date(this.now()).toISOString(), worldlineId: payload.worldlineId, simTime: payload.simTime, record: payload.record, view: payload.view, domains };
    const c = await compress(json(bundle));
    const stamp = bundle.createdAt.replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    try {
      await this.retry(() => b.upload(`${BACKUP_ROOT}/${cur.worldId}/${stamp}-${String(cur.parentSeq).padStart(8, '0')}.etbak${c.encoding === 'gzip' ? '' : '.raw'}`, c.data, { kind: 'add' }));
    } catch (e) {
      throw new CloudError(`スナップショットは保存しましたが、バックアップファイルを書き込めませんでした：${(e as Error).message}`, (e as CloudError).code ?? 'server');
    }
  }

  /** バックアップファイルから RAM に復元する（復元後は未保存の状態になる） */
  async restoreBackup(worldId: string, path: string): Promise<WorldPayload> {
    const b = this.need();
    await this.waitSaves();   // 始まっている保存を、復元した地球の保存先へ書かない（S12.17）
    this.set({ phase: 'loading', progress: { label: 'バックアップを読み込んでいます', done: 0, total: 1, bytesDone: 0, bytesTotal: 0 }, message: null });
    try {
      const { data } = await this.retry(() => b.download(path));
      let raw: Uint8Array;
      try { raw = await decompress({ type: '', data, encoding: path.endsWith('.raw') ? 'raw' : 'gzip' }); }
      catch { throw new CloudError('バックアップファイルを展開できません（破損）', 'corrupt'); }
      const j = parse<{ format: string; schemaVersion: number; worldId: string; name: string; worldlineId: string; simTime: number; record: unknown; view?: unknown; domains: Record<string, { version: number; fields: Record<string, { type: string; sha256: string; base64: string }> }> }>(raw);
      if (j.format !== 'earth-terrarium/cloud-bundle') throw new CloudError('EARTH TERRARIUM のバックアップではありません', 'corrupt');
      if (j.schemaVersion > CLOUD_SCHEMA_VERSION) throw new CloudError('新しい版のアプリで作られたバックアップです', 'bad_request');
      const domains: WorldPayload['domains'] = {};
      for (const [dn, d] of Object.entries(j.domains)) {
        domains[dn] = { version: d.version, fields: {} };
        for (const [fn, f] of Object.entries(d.fields)) {
          const bytes = fromBase64(f.base64);
          if ((await sha256Hex(bytes)) !== f.sha256) throw new CloudError(`バックアップの ${fn} が破損しています`, 'corrupt');
          domains[dn].fields[fn] = { type: f.type, data: bytes };
        }
      }
      // 地球の見出しを読み、続きの保存がこの地球へのコミットになるようにする
      const r = await this.retry(() => b.download(headPath(worldId)));
      const head = parse<WorldHead>(r.data);
      this.cur = { worldId, head, headRev: r.meta.rev!, parentSeq: head.heads[head.activeWorldline] ?? head.latestSeq, known: new Map(), commit: null };
      this.changeGen++;
      this.set({ phase: 'idle', progress: null, worldId, worldName: head.name, lastSavedAt: null, lastSavedSeq: null, lastSavedKind: null, message: 'バックアップから復元しました（まだ保存されていません）' });
      this.schedule();
      return { name: head.name, worldlineId: j.worldlineId, simTime: j.simTime, record: j.record, view: j.view, domains };
    } catch (e) {
      this.set({ phase: 'error', progress: null, message: `復元できませんでした：${(e as Error).message}` });
      throw e;
    }
  }

  // ───────── 掃除 ─────────
  /** どの保持コミットからも参照されず、十分古いチャンクを削除する */
  async collectGarbage() {
    const b = this.need(), cur = this.cur;
    if (!cur) return 0;
    const keep = new Set<string>();
    for (const e of [...cur.head.pinned, ...cur.head.recent]) {
      const c = await this.loadCommit(b, cur.worldId, e.seq).catch(() => null);
      if (!c) return 0; // 目録を確認できないときは消さない
      for (const d of Object.values(c.domains)) for (const f of Object.values(d.fields)) for (const ch of f.chunks) keep.add(ch.hash);
    }
    for (const h of cur.known.keys()) keep.add(h);
    const files = await this.retry(() => b.list(chunksDir(cur.worldId)));
    let removed = 0;
    for (const f of files) {
      const hash = f.name.replace(/\.bin$/, '');
      const age = this.now() - Date.parse(f.serverModified ?? '');
      if (keep.has(hash) || !(age > GC_GRACE_MS)) continue;
      await b.remove(f.path).catch(() => {});
      removed++;
    }
    return removed;
  }
}

function toBase64(b: Uint8Array) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(s: string) { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
