/**
 * Node.js（PC 計算エンジン）から Dropbox に接続する（PKCE・リダイレクトなし：表示されたコードを貼り付ける）。
 * 接続情報（更新トークン）はこのパソコンの中にだけ置く。App secret は使わない。GitHub には置かない
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type { TokenSource } from '../src/storage/cloud/dropbox-client';
import { SCOPES } from '../src/storage/cloud/dropbox-auth';

export interface StoredToken { appKey: string; refreshToken: string; accessToken?: string; expiresAt?: number }
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export class NodeDropboxAuth implements TokenSource {
  private t: StoredToken;
  constructor(t: StoredToken, private file: string) { this.t = t; }
  static load(file: string): NodeDropboxAuth | null {
    try { const t = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredToken; return t.refreshToken ? new NodeDropboxAuth(t, file) : null; } catch { return null; }
  }
  get appKey() { return this.t.appKey; }
  async token(force = false) {
    if (!force && this.t.accessToken && (this.t.expiresAt ?? 0) > Date.now() + 60_000) return this.t.accessToken;
    const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.t.refreshToken, client_id: this.t.appKey })
    });
    if (!res.ok) { const e = new Error(`Dropbox の接続が切れました（${res.status}）。もう一度「Dropbox に接続」を行ってください`) as Error & { auth: boolean }; e.auth = true; throw e; }
    const j = await res.json() as { access_token: string; expires_in: number };
    this.t.accessToken = j.access_token; this.t.expiresAt = Date.now() + j.expires_in * 1000;
    this.persist();
    return j.access_token;
  }
  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.t), { encoding: 'utf8', mode: 0o600 });
  }
  /** 接続の1段目：許可のページのアドレスと、2段目で使う検証用の値 */
  static begin(appKey: string) {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const q = new URLSearchParams({ client_id: appKey, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', token_access_type: 'offline', scope: SCOPES.join(' ') });
    return { url: `https://www.dropbox.com/oauth2/authorize?${q}`, verifier };
  }
  /** 接続の2段目：Dropbox の画面に表示されたコードを、更新トークンに換える */
  static async finish(appKey: string, code: string, verifier: string, file: string) {
    const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: code.trim(), grant_type: 'authorization_code', code_verifier: verifier, client_id: appKey })
    });
    if (!res.ok) throw new Error(`接続できませんでした（${res.status}）：${await res.text()}`);
    const j = await res.json() as { access_token: string; refresh_token: string; expires_in: number };
    const a = new NodeDropboxAuth({ appKey, refreshToken: j.refresh_token, accessToken: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 }, file);
    a.persist();
    return a;
  }
  /** コンソールで接続する（以前の PC 計算エンジン用） */
  static async connect(appKey: string, ask: (q: string) => Promise<string>, file: string) {
    const { url, verifier } = NodeDropboxAuth.begin(appKey);
    console.log('\n🔑 Dropbox に接続します。');
    console.log('  1. 次のアドレスをブラウザで開いてください（自動で開かない場合はコピーして貼り付け）：\n');
    console.log('     ' + url + '\n');
    console.log('  2. Dropbox の画面で「許可」を押すと、英数字のコードが表示されます。');
    openBrowser(url);
    const code = await ask('  3. そのコードをここに貼り付けて Enter：');
    const a = await NodeDropboxAuth.finish(appKey, code, verifier, file);
    console.log('  ✅ 接続しました（この情報はこのパソコンの中にだけ保存されます）\n');
    return a;
  }
}

export function openBrowser(url: string) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url.replace(/&/g, '^&')], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* 開けなくても、表示したアドレスを使える */ }
}
