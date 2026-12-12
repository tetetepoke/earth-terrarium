import type { CommitEntry, WorldSummary } from '../storage/cloud/format';
import type { CloudSaveEngine, LoadStage, SaveProgress, SaveStatus } from '../storage/cloud/save-engine';
import { escapeHtml, num } from './format';

/**
 * Dropbox 保存の画面（接続・保存・一覧・履歴・容量）。保存の処理そのものは CloudSaveEngine が行う。
 */
export interface CloudPanelActions {
  appKey(): string;
  appKeyFromBuild(): boolean;
  redirectUri(): string;
  setAppKey(k: string): void;
  connect(remember: boolean): void;
  disconnect(): void;
  save(kind: 'manual' | 'snapshot' | 'backup', label?: string): void;
  openWorld(worldId: string, opt?: { takeOver?: boolean; seq?: number }): void;
  watchWorld(worldId: string): void;
  restoreBackup(worldId: string, path: string): void;
  resolveConflict(how: 'overwrite' | 'copy' | 'reload'): void;
  newPlanet(): void;
}

const KIND_LABEL: Record<string, string> = { initial: '最初の保存', auto: '自動保存', manual: '手動保存', snapshot: 'スナップショット', backup: 'バックアップ' };
const fmtBytes = (b: number) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`;
const fmtTime = (iso: string | null) => iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

const STAGES: LoadStage[] = ['head', 'commit', 'chunks', 'lease'];
const STAGE_LABEL: Record<LoadStage, string> = { head: '見出し', commit: '目録', chunks: 'データ', lease: '使用中の印' };
/** 読み込みの進み具合の 1 行（段階 n/4・取得済み/総数・バイト）。読み込みの段階が無い（保存の）進み具合は null */
export function loadingProgressText(p: SaveProgress | null): string | null {
  if (!p?.stage) return null;
  const n = STAGES.indexOf(p.stage) + 1;
  const mb = (b: number) => (b / 1048576).toFixed(1);
  const detail = p.stage === 'chunks' ? `${p.done}/${p.total} チャンク・${mb(p.bytesDone)}/${mb(p.bytesTotal)} MB` : p.label;
  return `${STAGE_LABEL[p.stage]}（段階 ${n}/${STAGES.length}）：${detail}`;
}

export function statusText(s: SaveStatus, saved: boolean): { text: string; tone: 'ok' | 'warn' | 'busy' | 'muted' } {
  const pct = s.progress && s.progress.bytesTotal > 0 ? ` ${Math.round(s.progress.bytesDone / s.progress.bytesTotal * 100)}%` : '';
  if (s.phase === 'saving') return { text: `⏳ 保存中${pct}（未完了）`, tone: 'busy' };
  if (s.phase === 'loading') return { text: `⏳ 読み込み中${pct}`, tone: 'busy' };
  if (s.phase === 'conflict') return { text: '⚠️ 他の端末と競合・未保存', tone: 'warn' };
  if (s.phase === 'locked') return { text: '🔒 他の端末で使用中', tone: 'warn' };
  if (!s.connected) return { text: '☁️ Dropbox未接続・未保存', tone: 'warn' };
  if (s.phase === 'offline') return { text: '⚠️ 通信できません・未保存', tone: 'warn' };
  if (s.phase === 'error') return { text: s.dirty ? '⚠️ 保存エラー・未保存' : '⚠️ エラー', tone: 'warn' };
  if (saved) return { text: `✅ 保存済み ${fmtTime(s.lastSavedAt)}`, tone: 'ok' };
  if (!s.worldId && s.dirty) return { text: '● まだ一度も保存していません', tone: 'warn' };
  // 時間が進んでいる間は保存の直後から変化が始まる。最後に保存した時刻を示し、それ以降は未保存と明記する
  if (s.dirty && s.lastSavedAt && s.autoSave && s.worldId) return { text: `✅ ${fmtTime(s.lastSavedAt)} 保存・自動保存中（${s.autoSaveIntervalMs < 60000 ? Math.round(s.autoSaveIntervalMs / 1000) + '秒' : Math.round(s.autoSaveIntervalMs / 60000) + '分'}ごと）`, tone: 'ok' };
  if (s.dirty) return { text: s.lastSavedAt ? `● ${fmtTime(s.lastSavedAt)} 保存・以降は未保存` : '● 未保存の変更あり', tone: 'warn' };
  return { text: '☁️ 接続中', tone: 'muted' };
}

export class CloudPanel {
  private el: HTMLElement;
  private worlds: WorldSummary[] | null = null;
  private backups: { name: string; path: string; size?: number }[] | null = null;
  private usage: { used: number; allocated: number | null } | null = null;
  private measure: Awaited<ReturnType<CloudSaveEngine['measure']>> = null;
  private busyList = false;
  private lastError: string | null = null;

  constructor(root: HTMLElement, private engine: CloudSaveEngine, private a: CloudPanelActions) {
    this.el = document.createElement('section');
    this.el.className = 'panel cloud hidden';
    root.appendChild(this.el);
    engine.onStatus(() => { if (this.isOpen) this.render(); });
  }

  get isOpen() { return !this.el.classList.contains('hidden'); }
  toggle() { if (this.isOpen) this.close(); else this.open(); }
  close() { this.el.classList.add('hidden'); }
  open() {
    this.el.classList.remove('hidden');
    this.render();
    if (this.engine.status.connected) void this.refresh();
  }

  /** 一覧・容量を取り直す（開いたとき、保存の後） */
  async refresh() {
    if (this.busyList || !this.engine.status.connected) return;
    this.busyList = true; this.lastError = null; this.render();
    try {
      const [w, u] = await Promise.all([this.engine.listWorlds(), this.engine.spaceUsage().catch(() => null)]);
      this.worlds = w; this.usage = u;
      const id = this.engine.currentWorldId;
      [this.backups, this.measure] = id ? await Promise.all([this.engine.listBackups(id), this.engine.measure(id)]) : [null, null];
    } catch (e) { this.lastError = (e as Error).message; }
    finally { this.busyList = false; if (this.isOpen) this.render(); }
  }

  private render() {
    const s = this.engine.status, saved = this.engine.isSaved;
    const st = statusText(s, saved);
    const appKey = this.a.appKey();
    let body = '';
    if (!appKey) body = this.setupHtml();
    else if (!s.connected) body = `
      <p class="note">地球のデータは Dropbox の「アプリ / EARTH TERRARIUM」フォルダにだけ保存されます。ブラウザ内には保存しません。</p>
      <label class="check"><input type="checkbox" id="cRemember" checked> この端末で接続を記憶する</label>
      <button class="primary wide" id="cConnect">🔗 Dropbox に接続</button>
      ${this.a.appKeyFromBuild() ? '' : `<details><summary>アプリキーの変更</summary>${this.keyFormHtml(appKey)}</details>`}`;
    else body = this.connectedHtml(s, saved);
    this.el.innerHTML = `
      <div class="point-head"><h3>☁️ Dropbox 保存</h3><button class="x" id="cClose">✕</button></div>
      <div class="save-state ${st.tone}">${escapeHtml(st.text)}</div>
      ${s.progress ? `<div class="progress"><div style="width:${s.progress.bytesTotal ? Math.round(s.progress.bytesDone / s.progress.bytesTotal * 100) : s.progress.total ? Math.round(s.progress.done / s.progress.total * 100) : 0}%"></div></div><p class="note">${escapeHtml(s.progress.label)}</p>` : ''}
      ${s.message ? `<p class="note warn-text">${escapeHtml(s.message)}</p>` : ''}
      ${body}`;
    this.bind();
  }

  private keyFormHtml(v: string) {
    return `<label class="field">アプリキー（App key）<input id="cKey" value="${escapeHtml(v)}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="例：abcd1234efgh567"></label>
      <button class="wide" id="cKeySave">アプリキーを保存</button>`;
  }

  private setupHtml() {
    return `
      <p class="note">はじめに Dropbox 側で「アプリ」を1つ作り、その <b>App key</b> をここに入れます（無料・5分ほど）。</p>
      <ol class="steps">
        <li><a href="https://www.dropbox.com/developers/apps" target="_blank" rel="noopener">Dropbox App Console</a> で「Create app」</li>
        <li>「Scoped access」→「<b>App folder</b>」を選び、名前を付ける（例：EARTH TERRARIUM Tetsuya）</li>
        <li>Settings の「OAuth 2 / Redirect URIs」に次のURLを追加<br><code id="cRedirect">${escapeHtml(this.a.redirectUri())}</code> <button class="mini" id="cCopy">コピー</button></li>
        <li>Permissions で <code>files.metadata.read / write</code>・<code>files.content.read / write</code>・<code>account_info.read</code> にチェックして Submit</li>
        <li>Settings の <b>App key</b> を下に貼り付ける（App secret は使いません・入れないでください）</li>
      </ol>
      ${this.keyFormHtml('')}`;
  }

  private connectedHtml(s: SaveStatus, saved: boolean) {
    const busy = s.phase === 'saving' || s.phase === 'loading';
    const conflict = s.phase === 'conflict' ? `
      <div class="alert">
        <b>${escapeHtml(s.otherDevice ?? '別の端末')}が先にこの地球を保存しました。</b>
        <p class="note">このままでは保存できません。どれかを選んでください。</p>
        <button class="wide" id="cReload">⬇️ 相手の最新を読み込む（この端末の未保存の変更は破棄）</button>
        <button class="wide" id="cCopyWorld">🪐 この端末の状態を別の地球として保存</button>
        <button class="wide danger" id="cOverwrite">⚠️ この端末の状態で上書き保存</button>
      </div>` : '';
    const current = `
      <h4>この地球 ${s.worldName ? `<small>${escapeHtml(s.worldName)}</small>` : ''}</h4>
      <div class="row"><span>最後に保存した時刻</span><b>${saved || s.lastSavedAt ? fmtTime(s.lastSavedAt) : '—'}</b></div>
      ${s.lastUpload ? `<div class="row"><span>前回の送信（差分）</span><b>${s.lastUpload.chunksSent}/${s.lastUpload.chunksTotal} チャンク・${fmtBytes(s.lastUpload.uploadedBytes)}</b></div>` : ''}
      ${this.measure ? `<div class="row"><span>この地球の容量</span><b>${fmtBytes(this.measure.total)}</b></div>` : ''}
      <div class="btn-grid">
        <button id="cSave" ${busy ? 'disabled' : ''}>💾 手動保存</button>
        <button id="cSnap" ${busy || !s.worldId ? 'disabled' : ''}>📸 スナップショット</button>
        <button id="cBackup" ${busy ? 'disabled' : ''}>🗄 バックアップ</button>
      </div>
      <label class="check"><input type="checkbox" id="cAuto" ${s.autoSave ? 'checked' : ''}> 自動保存
        <select id="cInterval">${[30, 60, 180, 300].map(sec => `<option value="${sec * 1000}" ${s.autoSaveIntervalMs === sec * 1000 ? 'selected' : ''}>${sec < 60 ? sec + '秒' : sec / 60 + '分'}ごと</option>`).join('')}</select>
      </label>
      <p class="note">自動保存は変更があったときだけ、まとめて非同期で送ります（毎フレームは通信しません）。</p>`;
    const usage = this.usage ? `
      <h4>Dropbox の容量</h4>
      ${this.usage.allocated ? `<div class="progress"><div style="width:${Math.min(100, this.usage.used / this.usage.allocated * 100).toFixed(1)}%"></div></div>` : ''}
      <p class="note">${fmtBytes(this.usage.used)} 使用${this.usage.allocated ? ` / ${fmtBytes(this.usage.allocated)}` : ''}</p>` : '';
    const commits = this.engine.listCommits();
    const history = s.worldId ? `
      <details><summary>この地球の保存履歴（${commits.length}）</summary>
        ${commits.map((c: CommitEntry) => `<div class="row"><span>#${c.seq} ${KIND_LABEL[c.kind] ?? c.kind}${c.label ? '・' + escapeHtml(c.label) : ''}<br><small>${fmtTime(c.createdAt)}・${num(c.simTime, 3)} 年</small></span><button class="mini" data-seq="${c.seq}">開く</button></div>`).join('')}
      </details>
      <details><summary>バックアップファイル（${this.backups?.length ?? '…'}）</summary>
        ${(this.backups ?? []).map(b => `<div class="row"><span>${escapeHtml(b.name)}<br><small>${fmtBytes(b.size ?? 0)}</small></span><button class="mini" data-backup="${escapeHtml(b.path)}">復元</button></div>`).join('') || '<p class="note">まだありません</p>'}
      </details>` : '';
    const list = `
      <h4>保存済みの地球 <button class="mini" id="cRefresh">${this.busyList ? '読み込み中…' : '🔄 更新'}</button></h4>
      ${this.lastError ? `<p class="note warn-text">${escapeHtml(this.lastError)}</p>` : ''}
      ${this.worlds === null ? '<p class="note">読み込み中…</p>' : this.worlds.length === 0 ? '<p class="note">まだありません</p>' : this.worlds.map(w => `
        <div class="world ${w.worldId === s.worldId ? 'on' : ''}">
          <div><b>${escapeHtml(w.name)}</b><br><small>${fmtTime(w.updatedAt)}・${num(w.simTime, 3)} 年${w.writer ? '・' + escapeHtml(w.writer) : ''}</small>
          ${w.leaseByOther ? `<br><small class="warn-text">🔒 ${escapeHtml(w.leaseByOther.deviceLabel)}で使用中</small>` : ''}
          ${w.broken ? `<br><small class="warn-text">⚠️ ${escapeHtml(w.broken)}</small>` : ''}</div>
          <span>${w.worldId === s.worldId ? '<small>表示中</small>' : `<button class="mini" data-open="${escapeHtml(w.worldId)}" ${w.leaseByOther ? 'data-lock="1"' : ''}>開く</button>`} <button class="mini" data-watch="${escapeHtml(w.worldId)}" title="計算せずに見るだけ">👀 見る</button></span>
        </div>`).join('')}
      <button class="wide" id="cNew">🪐 新しい地球をつくる</button>`;
    const lockedTake = s.phase === 'locked' ? `<div class="alert"><b>${escapeHtml(s.otherDevice ?? '別の端末')}で使用中です。</b><p class="note">相手が保存中だと、どちらかの変更が競合になります。</p><button class="wide danger" id="cTake">それでもこの端末で開く</button></div>` : '';
    return `${conflict}${lockedTake}${current}${usage}${history}${list}
      <details><summary>接続</summary>
        <p class="note">接続先：Dropbox の「アプリ」フォルダ内（このアプリ専用）。アクセストークンはメモリだけに置きます。</p>
        <button class="wide" id="cDisconnect">🔌 Dropbox との接続を解除</button>
      </details>`;
  }

  private pendingTake: string | null = null;

  private bind() {
    const q = (id: string) => this.el.querySelector('#' + id) as HTMLElement | null;
    q('cClose')!.onclick = () => this.close();
    const keySave = q('cKeySave');
    if (keySave) keySave.onclick = () => { this.a.setAppKey((q('cKey') as HTMLInputElement).value); this.render(); };
    const copy = q('cCopy');
    if (copy) copy.onclick = () => { void navigator.clipboard?.writeText(this.a.redirectUri()); copy.textContent = 'コピーしました'; };
    const conn = q('cConnect');
    if (conn) conn.onclick = () => this.a.connect((q('cRemember') as HTMLInputElement).checked);
    const on = (id: string, f: () => void) => { const e = q(id); if (e) e.onclick = f; };
    on('cSave', () => this.a.save('manual'));
    on('cSnap', () => { const label = prompt('スナップショットの名前（空欄でも可）', '') ?? undefined; if (label !== undefined) this.a.save('snapshot', label || undefined); });
    on('cBackup', () => this.a.save('backup', 'バックアップ'));
    on('cRefresh', () => void this.refresh());
    on('cNew', () => { this.close(); this.a.newPlanet(); });
    on('cDisconnect', () => { if (confirm('Dropbox との接続を解除しますか？（Dropbox 上の保存は消えません）')) this.a.disconnect(); });
    on('cReload', () => this.a.resolveConflict('reload'));
    on('cCopyWorld', () => this.a.resolveConflict('copy'));
    on('cOverwrite', () => { if (confirm('相手の端末の保存を上書きします。よろしいですか？')) this.a.resolveConflict('overwrite'); });
    on('cTake', () => { const id = this.pendingTake; if (id) this.a.openWorld(id, { takeOver: true }); });
    const auto = q('cAuto') as HTMLInputElement | null, iv = q('cInterval') as HTMLSelectElement | null;
    if (auto && iv) { const apply = () => this.engine.setAutoSave(auto.checked, +iv.value); auto.onchange = apply; iv.onchange = apply; }
    this.el.querySelectorAll<HTMLButtonElement>('[data-open]').forEach(b => b.onclick = () => {
      const id = b.dataset.open!;
      this.pendingTake = id;
      if (b.dataset.lock && !confirm('別の端末で使用中です。この端末で開きますか？')) return;
      this.a.openWorld(id, { takeOver: !!b.dataset.lock });
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-watch]').forEach(b => b.onclick = () => { this.close(); this.a.watchWorld(b.dataset.watch!); });
    this.el.querySelectorAll<HTMLButtonElement>('[data-seq]').forEach(b => b.onclick = () => this.a.openWorld(this.engine.currentWorldId!, { seq: +b.dataset.seq!, takeOver: true }));
    this.el.querySelectorAll<HTMLButtonElement>('[data-backup]').forEach(b => b.onclick = () => this.a.restoreBackup(this.engine.currentWorldId!, b.dataset.backup!));
  }

  /** 使用中で開けなかった地球を覚えておく（「それでも開く」用） */
  rememberLocked(worldId: string) { this.pendingTake = worldId; }
}
