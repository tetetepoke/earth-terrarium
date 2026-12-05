/**
 * Dropbox の OAuth 2.0（PKCE）認証。アプリシークレットは使わない（ブラウザに置けないため）。
 *
 * 置き場所：
 * - アクセストークン：RAM のみ（約4時間で失効。必要になったら更新トークンで取り直す）
 * - 更新トークン：「この端末で接続を記憶する」なら localStorage、しないなら sessionStorage（タブを閉じると消える）
 *   ※ シミュレーションデータではなく、接続のための鍵。GitHub には一切含まれない
 * - PKCE の検証子：リダイレクトの往復の間だけ sessionStorage
 * - アプリキー（公開してよい識別子）：ビルド時の VITE_DROPBOX_APP_KEY、または画面から入力した値
 */
const AUTH_KEY = 'earthTerrarium.dropbox.auth';
const PKCE_KEY = 'earthTerrarium.dropbox.pkce';
const APPKEY_KEY = 'earthTerrarium.dropbox.appKey';
const AUTHORIZE = 'https://www.dropbox.com/oauth2/authorize';
const TOKEN = 'https://api.dropboxapi.com/oauth2/token';
/** アプリ専用フォルダの読み書きと、容量表示に必要な最小限の権限 */
export const SCOPES = ['files.metadata.read', 'files.metadata.write', 'files.content.read', 'files.content.write', 'account_info.read'];

interface StoredAuth { refreshToken: string; accountId?: string; appKey: string }

function safe<T>(f: () => T, fallback: T): T { try { return f(); } catch { return fallback; } }
const ls = () => safe(() => window.localStorage, null);
const ss = () => safe(() => window.sessionStorage, null);

export function buildAppKey(): string { return (import.meta.env.VITE_DROPBOX_APP_KEY as string | undefined)?.trim() ?? ''; }
export function getAppKey(): string { return buildAppKey() || safe(() => ls()?.getItem(APPKEY_KEY) ?? '', '') || ''; }
export function setAppKey(key: string) { const k = key.trim(); if (k) ls()?.setItem(APPKEY_KEY, k); else ls()?.removeItem(APPKEY_KEY); }

/** Dropbox のアプリ設定に登録するリダイレクトURI（このページ自身のURL） */
export function redirectUri(): string {
  const u = new URL(window.location.href);
  return `${u.origin}${u.pathname.replace(/index\.html$/, '')}`;
}

function b64url(bytes: Uint8Array) { let s = ''; bytes.forEach(b => s += String.fromCharCode(b)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function randomString(n: number) { return b64url(crypto.getRandomValues(new Uint8Array(n))); }
async function challenge(verifier: string) { return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))); }

/** Dropbox の許可画面へ移動する（戻ってきたら handleRedirect が続きを行う） */
export async function beginLogin(remember: boolean) {
  const appKey = getAppKey();
  if (!appKey) throw new Error('Dropbox のアプリキーが設定されていません');
  const verifier = randomString(64), state = randomString(16);
  ss()?.setItem(PKCE_KEY, JSON.stringify({ verifier, state, remember, redirect: redirectUri(), appKey }));
  const q = new URLSearchParams({
    client_id: appKey, response_type: 'code', code_challenge: await challenge(verifier), code_challenge_method: 'S256',
    redirect_uri: redirectUri(), token_access_type: 'offline', state, scope: SCOPES.join(' ')
  });
  window.location.assign(`${AUTHORIZE}?${q}`);
}

export class DropboxAuth {
  private access: { token: string; expiresAt: number } | null = null;
  private refreshing: Promise<string> | null = null;
  private stored: StoredAuth | null;

  constructor() {
    this.stored = safe(() => JSON.parse(ls()?.getItem(AUTH_KEY) ?? ss()?.getItem(AUTH_KEY) ?? 'null') as StoredAuth | null, null);
  }
  get connected() { return !!this.stored?.refreshToken; }
  get remembered() { return !!safe(() => ls()?.getItem(AUTH_KEY), null); }

  /**
   * 許可画面から戻ってきたURL（?code=…&state=…）を処理する。
   * 該当しなければ 'none'、成功で 'connected'、失敗はエラー文を返す。URL からは必ず code を消す。
   */
  async handleRedirect(): Promise<'none' | 'connected' | { error: string }> {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code'), state = url.searchParams.get('state'), err = url.searchParams.get('error');
    if (!code && !err) return 'none';
    for (const k of ['code', 'state', 'error', 'error_description']) url.searchParams.delete(k);
    window.history.replaceState(null, '', url.toString());
    const pkce = safe(() => JSON.parse(ss()?.getItem(PKCE_KEY) ?? 'null') as { verifier: string; state: string; remember: boolean; redirect: string; appKey: string } | null, null);
    ss()?.removeItem(PKCE_KEY);
    if (err) return { error: err === 'access_denied' ? 'Dropbox への接続がキャンセルされました' : `Dropbox の認証エラー：${err}` };
    if (!pkce || pkce.state !== state) return { error: '認証の照合に失敗しました（別のタブで始めた接続かもしれません）。もう一度接続してください' };
    const res = await fetch(TOKEN, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: code!, grant_type: 'authorization_code', code_verifier: pkce.verifier, client_id: pkce.appKey, redirect_uri: pkce.redirect })
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.refresh_token) return { error: `トークンを取得できませんでした：${j.error_description ?? j.error ?? res.status}` };
    this.stored = { refreshToken: j.refresh_token, accountId: j.account_id, appKey: pkce.appKey };
    (pkce.remember ? ls() : ss())?.setItem(AUTH_KEY, JSON.stringify(this.stored));
    this.access = { token: j.access_token, expiresAt: Date.now() + (j.expires_in ?? 14400) * 1000 };
    return 'connected';
  }

  /** 有効なアクセストークンを返す。期限が近ければ更新トークンで取り直す */
  async token(force = false): Promise<string> {
    if (!force && this.access && this.access.expiresAt - 60_000 > Date.now()) return this.access.token;
    if (!this.stored) throw Object.assign(new Error('Dropbox に接続していません'), { auth: true });
    this.refreshing ??= (async () => {
      try {
        const res = await fetch(TOKEN, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.stored!.refreshToken, client_id: this.stored!.appKey })
        });
        const j = await res.json().catch(() => ({}));
        if (res.status === 400 || res.status === 401) { this.forget(); throw Object.assign(new Error('Dropbox の接続が無効になりました。もう一度接続してください'), { auth: true }); }
        if (!res.ok) throw Object.assign(new Error(`トークンの更新に失敗しました（${res.status}）`), { status: res.status });
        this.access = { token: j.access_token, expiresAt: Date.now() + (j.expires_in ?? 14400) * 1000 };
        return j.access_token as string;
      } finally { this.refreshing = null; }
    })();
    return this.refreshing;
  }

  /** 接続を解除する：Dropbox 側のトークンを無効にしてから、端末の記録を消す */
  async disconnect() {
    try {
      if (this.stored) {
        const t = await this.token();
        await fetch('https://api.dropboxapi.com/2/auth/token/revoke', { method: 'POST', headers: { Authorization: `Bearer ${t}` } });
      }
    } catch { /* 失効に失敗しても端末側の記録は消す */ }
    this.forget();
  }

  private forget() { this.stored = null; this.access = null; ls()?.removeItem(AUTH_KEY); ss()?.removeItem(AUTH_KEY); }
}
