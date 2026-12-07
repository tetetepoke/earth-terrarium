/**
 * EARTH TERRARIUM ― PC 計算エンジン（Node.js。3D 描画をせず、地球環境の計算だけを行う）
 *
 * ブラウザ版と同じ環境エンジン（src/sim/）と Dropbox 保存エンジン（src/storage/cloud/）をそのまま使う。
 * - ブラウザを閉じても・モニターを消しても計算が続く（Windows では起動用ファイルがスリープを止める）
 * - CPU の使用率の上限（計算と休みの時間の割合）と、プロセスの優先度を下げて CAD/CAM などの作業を邪魔しない
 * - メモリの上限（超えそうなら保存して一時停止）
 * - 複数の地球を同時に計算するときは、地球ごとに別の CPU コア（スレッド）を使う
 * - 指定した年代まで自動で計算し、一定時間ごとに Dropbox に保存（差分のみ・定期的にスナップショット）
 * - 通信が切れたら再試行し、未保存の時間が長くなりすぎたら計算を一時停止
 * - 数値の異常（温度の NaN・極端な値、元素の総量のずれ）を見つけたら、最後に正常だった状態を保存して安全に止まる
 * - 再起動後は、設定ファイルの地球の ID から Dropbox の最新の保存を開いて続きを計算する
 *
 * 設定と Dropbox の接続情報は、このパソコンの中（Windows：%APPDATA%\EARTH TERRARIUM、他：~/.earth-terrarium）にだけ置く。GitHub には置かない。
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { generateWorld, type WorldState } from '../src/sim/world';
import { PRESETS, presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { newRecord, type HistoryEvent, type WorldlineRecord } from '../src/sim/history';
import { YEAR } from '../src/sim/constants';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import type { CloudBackend } from '../src/storage/cloud/backend';
import { DropboxBackend, type TokenSource } from '../src/storage/cloud/dropbox-client';
import { SCOPES } from '../src/storage/cloud/dropbox-auth';
import { payloadFromWorld, recordTimeline, worldFromPayload } from '../src/storage/world-payload';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { ENGINE_VERSION } from '../src/sim/version';

declare const __DROPBOX_APP_KEY__: string;
const BUILT_APP_KEY = typeof __DROPBOX_APP_KEY__ === 'string' ? __DROPBOX_APP_KEY__ : '';

// ───────── 設定 ─────────
export interface Job {
  name: string;
  worldId: string | null;   // Dropbox の地球（null = 新しく作る）
  preset: string;           // 新しく作るときのプリセット
  seed: string;
  targetYears: number;      // ここまで計算したら止まる（地球の誕生からではなく、シミュレーションの時刻 年）
  speed: string;            // 'kyr'（1万年/秒の刻み）・'myr'（25万年の刻み）・'year'（10日の刻み）
}
export interface PcConfig {
  appKey: string;
  deviceId: string;
  cpuPercent: number;       // 1〜100（このプログラムが使う CPU の割合。複数の地球ではそれぞれに）
  memoryMB: number;         // メモリの上限
  autosaveMinutes: number;
  snapshotEvery: number;    // 何回の自動保存ごとにスナップショット（ピン留め）を作るか
  maxUnsavedMinutes: number;// Dropbox に保存できないまま計算を続けてよい時間
  jobs: Job[];
}
const DEFAULTS: Omit<PcConfig, 'appKey' | 'deviceId' | 'jobs'> = { cpuPercent: 50, memoryMB: 2048, autosaveMinutes: 10, snapshotEvery: 6, maxUnsavedMinutes: 60 };

export function configDir() {
  return process.env.EARTH_PC_HOME ?? (process.env.APPDATA ? path.join(process.env.APPDATA, 'EARTH TERRARIUM') : path.join(os.homedir(), '.earth-terrarium'));
}
const cfgPath = () => path.join(configDir(), 'pc-config.json');
const tokenPath = () => path.join(configDir(), 'dropbox-token.json');
const logPath = () => path.join(configDir(), 'pc-log.txt');

export function loadConfig(): PcConfig | null {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgPath(), 'utf8')) } as PcConfig; } catch { return null; }
}
export function saveConfig(c: PcConfig) {
  fs.mkdirSync(configDir(), { recursive: true });
  fs.writeFileSync(cfgPath(), JSON.stringify(c, null, 2), 'utf8');
}
function log(line: string) {
  try { fs.mkdirSync(configDir(), { recursive: true }); fs.appendFileSync(logPath(), `${new Date().toISOString()} ${line}\n`, 'utf8'); } catch { /* 記録できなくても計算は続ける */ }
}

// ───────── Dropbox の接続（PKCE・リダイレクトなし：表示されたコードを貼り付ける） ─────────
interface StoredToken { appKey: string; refreshToken: string; accessToken?: string; expiresAt?: number }
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export class NodeDropboxAuth implements TokenSource {
  private t: StoredToken;
  constructor(t: StoredToken, private file = tokenPath()) { this.t = t; }
  static load(file = tokenPath()): NodeDropboxAuth | null {
    try { const t = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredToken; return t.refreshToken ? new NodeDropboxAuth(t, file) : null; } catch { return null; }
  }
  async token(force = false) {
    if (!force && this.t.accessToken && (this.t.expiresAt ?? 0) > Date.now() + 60_000) return this.t.accessToken;
    const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.t.refreshToken, client_id: this.t.appKey })
    });
    if (!res.ok) { const e = new Error(`Dropbox の接続が切れました（${res.status}）。もう一度「接続し直す」を行ってください`) as Error & { auth: boolean }; e.auth = true; throw e; }
    const j = await res.json() as { access_token: string; expires_in: number };
    this.t.accessToken = j.access_token; this.t.expiresAt = Date.now() + j.expires_in * 1000;
    this.persist();
    return j.access_token;
  }
  private persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.t), { encoding: 'utf8', mode: 0o600 });
  }
  static async connect(appKey: string, ask: (q: string) => Promise<string>, file = tokenPath()) {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const q = new URLSearchParams({ client_id: appKey, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', token_access_type: 'offline', scope: SCOPES.join(' ') });
    const url = `https://www.dropbox.com/oauth2/authorize?${q}`;
    console.log('\n🔑 Dropbox に接続します。');
    console.log('  1. 次のアドレスをブラウザで開いてください（自動で開かない場合はコピーして貼り付け）：\n');
    console.log('     ' + url + '\n');
    console.log('  2. Dropbox の画面で「許可」を押すと、英数字のコードが表示されます。');
    openBrowser(url);
    const code = (await ask('  3. そのコードをここに貼り付けて Enter：')).trim();
    const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, grant_type: 'authorization_code', code_verifier: verifier, client_id: appKey })
    });
    if (!res.ok) throw new Error(`接続できませんでした（${res.status}）：${await res.text()}`);
    const j = await res.json() as { access_token: string; refresh_token: string; expires_in: number };
    const a = new NodeDropboxAuth({ appKey, refreshToken: j.refresh_token, accessToken: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 }, file);
    a.persist();
    console.log('  ✅ 接続しました（この情報はこのパソコンの中にだけ保存されます）\n');
    return a;
  }
}

function openBrowser(url: string) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url.replace(/&/g, '^&')], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* 開けなくても、表示したアドレスを使える */ }
}

// ───────── 計算（1つの地球） ─────────
export interface JobStatus {
  name: string; worldId: string | null; simTime: number; target: number; rate: number; etaSec: number | null;
  state: 'starting' | 'running' | 'paused' | 'saving' | 'done' | 'error' | 'waiting-save';
  message: string; lastSavedAt: number | null; rssMB: number; checks: string;
}
type Control = { type: 'pause' } | { type: 'resume' } | { type: 'save' } | { type: 'quit' };

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** 数値の健康診断：温度・水・元素・エネルギー。問題があれば説明を返す */
export function healthCheck(sim: Simulation): string | null {
  const w = sim.world;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const t = w.surfaceTemperature[c];
    if (!Number.isFinite(t)) return `温度が数値でなくなりました（セル ${c}）`;
    if (t < 20 || t > 5000) return `温度が極端な値になりました（${Math.round(t)} K、セル ${c}）`;
  }
  const el = sim.minerals.initialized ? sim.minerals.conservationError() : 0;
  if (!(el < 1e-6)) return `元素の総量がずれました（相対誤差 ${el.toExponential(2)}）`;
  const audit = sim.thermal.audit;
  if (audit && Number.isFinite(audit.relativeError) && audit.relativeError > 1e-2) return `エネルギー収支がずれました（${audit.relativeError.toExponential(2)}）`;
  return null;
}

export async function runJob(job: Job, cfg: PcConfig, auth: TokenSource | CloudBackend, onStatus: (s: JobStatus) => void, control: { next: () => Control | null }, onWorldId: (id: string) => void) {
  const tier = SPEEDS.find(s => s.id === job.speed) ?? SPEEDS.find(s => s.id === 'myr')!;
  const engine = new CloudSaveEngine({ deviceId: cfg.deviceId, deviceLabel: `PC計算（${os.hostname()}）`, isOnline: () => true });
  engine.setBackend('upload' in auth ? auth : new DropboxBackend(auth));
  engine.setAutoSave(false);
  const st: JobStatus = { name: job.name, worldId: job.worldId, simTime: 0, target: job.targetYears, rate: 0, etaSec: null, state: 'starting', message: '準備しています', lastSavedAt: null, rssMB: 0, checks: '' };
  const emit = (p: Partial<JobStatus>) => { Object.assign(st, p); st.rssMB = Math.round(process.memoryUsage().rss / 1048576); onStatus({ ...st }); };

  let world: WorldState, record: WorldlineRecord, lifeFields: Record<string, { type: string; data: Uint8Array }> | undefined;
  if (job.worldId) {
    emit({ message: 'Dropbox から地球を読み込んでいます' });
    const r = await engine.open(job.worldId, { takeOver: true });
    ({ world, record, lifeFields } = worldFromPayload(r.payload));
    log(`開いた：${job.name} ${job.worldId} #${r.seq} ${world.simTime} 年`);
  } else {
    const preset = presetById(job.preset) ?? PRESETS[0];
    world = generateWorld(job.seed, preset.params);
    record = newRecord(world);
  }
  const sim = new Simulation(world);
  // 生命エンジン（Phase 2-1）：環境を読むだけの独立した計算。保存も別の領域（domains.life）
  const life = new LifeEngine(world.grid.cellCount, world.area, lifeFields);
  let lifeAcc = 0, lifeCost = 0, envSince = 0;
  const events: HistoryEvent[] = [];
  engine.setProvider(async () => {
    recordTimeline(record, sim, events.splice(0));
    return payloadFromWorld(job.name, record, world, { presetId: job.preset, speed: null, pc: { engine: ENGINE_VERSION, host: os.hostname() } }, life.encode());
  });
  let saves = 0;
  const save = async (kind: 'auto' | 'manual' | 'snapshot', label?: string) => {
    if (lifeAcc > 0) { life.step(lifeAcc, lifeInputs(sim)); sim.applyLifeExchange(life.drainExchange(), lifeAcc / 31557600); lifeAcc = 0; envSince = 0; }
    const lifeErr = Math.max(life.conservationError(), life.bio.conservationError());
    const bad = healthCheck(sim) ?? (lifeErr > 1e-6 ? `生命エンジンの元素の保存の誤差 ${lifeErr.toExponential(1)}` : null);
    if (bad) throw new Error(`異常な状態なので保存しません：${bad}`);
    emit({ state: 'saving', message: 'Dropbox に保存しています' });
    engine.markDirty();
    await engine.save(kind, label);
    saves++;
    if (!job.worldId && engine.currentWorldId) { job.worldId = engine.currentWorldId; onWorldId(job.worldId); emit({ worldId: job.worldId }); }
    emit({ lastSavedAt: Date.now(), message: `保存しました（${kind === 'snapshot' ? 'スナップショット' : kind === 'manual' ? '手動' : '自動'}）` });
    log(`保存：${job.name} ${world.simTime} 年 ${kind}`);
  };
  if (!job.worldId) await save('manual', 'PC 計算の開始');

  const stepYears = tier.dt / YEAR;
  let paused = false, quit = false, lastSave = Date.now(), unsavedSince: number | null = null;
  let window0 = { t: Date.now(), sim: world.simTime };
  const memLimit = cfg.memoryMB * 1048576;
  const duty = Math.min(1, Math.max(0.01, cfg.cpuPercent / 100));
  emit({ state: 'running', message: '計算しています', simTime: world.simTime });
  while (!quit && world.simTime < job.targetYears) {
    for (let c = control.next(); c; c = control.next()) {
      if (c.type === 'pause') { paused = true; emit({ state: 'paused', message: '一時停止中（p で再開）' }); }
      else if (c.type === 'resume') { paused = false; emit({ state: 'running', message: '計算しています' }); }
      else if (c.type === 'save') { try { await save('manual', 'PC から手動で保存'); lastSave = Date.now(); } catch (e) { emit({ message: '保存できませんでした：' + (e as Error).message }); } }
      else if (c.type === 'quit') quit = true;
    }
    if (quit) break;
    if (paused) { await sleep(400); continue; }
    // 計算（1刻み）と休み（CPU の上限）
    const t0 = performance.now();
    if (tier.geo) sim.stepGeo(tier.dt); else sim.step(tier.dt);
    // 生命エンジン：環境の刻みをためて、生命の計算が全体の約2割になる間隔で進める（式は刻みの長さによらない）
    lifeAcc += tier.dt; envSince += performance.now() - t0;
    if (envSince >= 4 * lifeCost || world.simTime >= job.targetYears) {
      const tl = performance.now();
      life.step(lifeAcc, lifeInputs(sim));
      sim.applyLifeExchange(life.drainExchange(), lifeAcc / 31557600);
      lifeCost = performance.now() - tl; lifeAcc = 0; envSince = 0;
    }
    if (tier.geo) events.push(...sim.plates.events);
    events.push(...sim.disasters.drainEvents());
    if (events.length > 20000) events.splice(0, events.length - 20000);
    const work = performance.now() - t0;
    if (duty < 1) await sleep(work * (1 / duty - 1));
    else if (Math.random() < 0.05) await sleep(0); // 操作のキーを受け付ける隙間
    // 速さ・残り時間（直近の1分ほどで計る）
    const now = Date.now();
    if (now - window0.t > 5000) {
      const rate = (world.simTime - window0.sim) / ((now - window0.t) / 1000);
      st.rate = rate; st.etaSec = rate > 0 ? (job.targetYears - world.simTime) / rate : null;
      if (now - window0.t > 60000) window0 = { t: now, sim: world.simTime };
    }
    // 健康診断（約20刻みごと）
    if (Math.round(world.simTime / stepYears) % 20 === 0) {
      const bad = healthCheck(sim);
      if (bad) {
        log(`異常：${job.name} ${world.simTime} 年 ${bad}`);
        // 異常な状態は保存しない（Dropbox には最後に正常だった保存が残る）
        emit({ state: 'error', message: `計算の異常のため安全に停止しました（Dropbox の最後の保存は正常な状態です）：${bad}` });
        await engine.close().catch(() => {});
        return st;
      }
      st.checks = `正常（${new Date().toLocaleTimeString()}）`;
    }
    // メモリ
    const rss = process.memoryUsage().rss;
    if (rss > memLimit) {
      emit({ state: 'paused', message: `メモリが上限（${cfg.memoryMB} MB）を超えたため、保存して一時停止しました` });
      log(`メモリ：${Math.round(rss / 1048576)} MB`);
      try { await save('manual', 'メモリの上限による一時停止'); lastSave = Date.now(); } catch { /* 次の保存で */ }
      paused = true;
      continue;
    }
    // 自動保存
    if (now - lastSave > cfg.autosaveMinutes * 60000) {
      try {
        await save(saves % Math.max(1, cfg.snapshotEvery) === 0 ? 'snapshot' : 'auto');
        lastSave = Date.now(); unsavedSince = null;
        emit({ state: 'running' });
      } catch (e) {
        unsavedSince ??= lastSave;
        lastSave = Date.now() - cfg.autosaveMinutes * 60000 + 60000; // 1分後にもう一度
        const unsavedMin = (Date.now() - unsavedSince) / 60000;
        log(`保存の失敗：${(e as Error).message}`);
        if (unsavedMin > cfg.maxUnsavedMinutes) {
          emit({ state: 'waiting-save', message: `Dropbox に ${Math.round(unsavedMin)} 分保存できていないため、計算を止めて保存を待っています：${(e as Error).message}` });
          // 保存できるまで計算しない（未保存の計算が増えすぎないように）
          while (!quit) {
            await sleep(60000);
            try { await save('auto'); unsavedSince = null; lastSave = Date.now(); break; } catch { /* 次の1分 */ }
            const c = control.next(); if (c?.type === 'quit') quit = true;
          }
          emit({ state: 'running', message: '保存できたので計算を再開しました' });
        } else emit({ state: 'running', message: `保存できませんでした（1分後に再試行）：${(e as Error).message}` });
      }
    }
    emit({ simTime: world.simTime });
  }
  try { await save('manual', world.simTime >= job.targetYears ? '目標の年代まで計算しました' : 'PC 計算を終了'); } catch (e) { emit({ message: '最後の保存に失敗しました：' + (e as Error).message }); }
  await engine.close().catch(() => {});
  emit({ state: 'done', message: world.simTime >= job.targetYears ? '目標の年代まで計算しました' : '終了しました' });
  return st;
}

// ───────── 画面（コンソール） ─────────
export function yearsWords(y: number) {
  const a = Math.abs(y);
  if (a >= 1e8) return `${(y / 1e8).toFixed(2)}億年`;
  if (a >= 1e4) return `${(y / 1e4).toFixed(1)}万年`;
  return `${y.toFixed(1)}年`;
}
function etaWords(s: number | null) {
  if (s === null || !Number.isFinite(s)) return '計測中';
  if (s > 86400 * 2) return `約${(s / 86400).toFixed(1)}日`;
  if (s > 3600) return `約${Math.floor(s / 3600)}時間${Math.round((s % 3600) / 60)}分`;
  return `約${Math.max(1, Math.round(s / 60))}分`;
}
function statusLine(s: JobStatus) {
  const icon = { starting: '⏳', running: '▶️', paused: '⏸', saving: '💾', done: '✅', error: '⛔', 'waiting-save': '📡' }[s.state];
  const saved = s.lastSavedAt ? `${Math.round((Date.now() - s.lastSavedAt) / 60000)}分前` : 'まだ';
  return `${icon} ${s.name}：${yearsWords(s.simTime)} / 目標 ${yearsWords(s.target)}　速さ ${yearsWords(s.rate)}/秒　残り ${etaWords(s.etaSec)}　メモリ ${s.rssMB} MB　保存 ${saved}\n    ${s.message}`;
}

// ───────── 起動 ─────────
async function interactiveSetup(rl: readline.Interface): Promise<PcConfig> {
  const ask = (q: string) => new Promise<string>(r => rl.question(q, a => r(a)));
  console.log('\n🌍 EARTH TERRARIUM PC 計算エンジン ― はじめての設定\n');
  let appKey = BUILT_APP_KEY;
  if (!appKey) appKey = (await ask('Dropbox の App key（ブラウザ版の ☁️ 画面で使っているもの）を貼り付けて Enter：')).trim();
  const cpu = Number((await ask('CPU を何％まで使いますか？（CAD/CAM と同時に使うなら 30〜50 がおすすめ）[50]：')).trim() || 50);
  const mem = Number((await ask('メモリを何 MB まで使いますか？ [2048]：')).trim() || 2048);
  const cfg: PcConfig = { ...DEFAULTS, appKey, deviceId: crypto.randomUUID(), cpuPercent: Math.min(100, Math.max(5, cpu)), memoryMB: Math.max(512, mem), jobs: [] };
  saveConfig(cfg);
  return cfg;
}

async function chooseJob(rl: readline.Interface, cfg: PcConfig, auth: TokenSource): Promise<Job> {
  const ask = (q: string) => new Promise<string>(r => rl.question(q, a => r(a)));
  const engine = new CloudSaveEngine({ deviceId: cfg.deviceId, deviceLabel: `PC計算（${os.hostname()}）` });
  engine.setBackend(new DropboxBackend(auth)); engine.setAutoSave(false);
  const worlds = await engine.listWorlds().catch(() => []);
  console.log('\n計算する地球を選んでください：');
  worlds.forEach((w, i) => console.log(`  ${i + 1}. ${w.name}（${yearsWords(w.simTime ?? 0)}）`));
  console.log(`  N. 新しい地球を作る`);
  const a = (await ask('番号（または N）：')).trim().toUpperCase();
  let job: Job;
  if (a !== 'N' && worlds[Number(a) - 1]) {
    const w = worlds[Number(a) - 1];
    job = { name: w.name, worldId: w.worldId, preset: 'modern', seed: '', targetYears: 0, speed: 'myr' };
  } else {
    PRESETS.forEach((p, i) => console.log(`  ${i + 1}. ${p.name}`));
    const k = Number((await ask('どの惑星から始めますか？（番号）[1]：')).trim() || 1);
    const preset = PRESETS[Math.max(0, Math.min(PRESETS.length - 1, k - 1))];
    const seed = `pc-${Date.now().toString(36)}`;
    job = { name: `${preset.name}・${seed}`, worldId: null, preset: preset.id, seed, targetYears: 0, speed: 'myr' };
  }
  const target = Number((await ask('何年まで計算しますか？（例：100万年 = 1e6、10億年 = 1e9、46億年 = 4.6e9）[1e8]：')).trim() || 1e8);
  job.targetYears = target;
  job.speed = target <= 1e3 ? 'year' : target <= 1e6 ? 'kyr' : 'myr';
  cfg.jobs = [job];
  saveConfig(cfg);
  return job;
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string) => new Promise<string>(r => rl.question(q, a => r(a)));
  const args = new Set(process.argv.slice(2));
  let cfg = loadConfig();
  if (!cfg || args.has('--setup')) cfg = await interactiveSetup(rl);
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 優先度を変えられない環境でも続ける */ }
  let auth = args.has('--reconnect') ? null : NodeDropboxAuth.load();
  if (!auth) auth = await NodeDropboxAuth.connect(cfg.appKey, ask);
  if (!cfg.jobs.length || args.has('--new')) await chooseJob(rl, cfg, auth);
  else {
    const j = cfg.jobs[0];
    console.log(`\n前回の続きを計算します：${j.name}（目標 ${yearsWords(j.targetYears)}）。別の地球にするには「--new」を付けて起動してください。`);
  }
  rl.close();
  console.log('\n操作：[p] 一時停止／再開　[s] いま保存　[q] 保存して終了\n');
  log(`起動：エンジン ${ENGINE_VERSION}、CPU ${cfg.cpuPercent}%、メモリ ${cfg.memoryMB} MB、地球 ${cfg.jobs.length}`);

  // 地球ごとに1つのスレッド（CPU のコア）で計算する
  const statuses = new Map<number, JobStatus>();
  const workers = cfg.jobs.map((job, i) => {
    const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { job, cfg, token: JSON.parse(fs.readFileSync(tokenPath(), 'utf8')) }, resourceLimits: { maxOldGenerationSizeMb: Math.max(256, Math.floor(cfg!.memoryMB / cfg!.jobs.length)) } });
    wk.on('message', (m: { type: string; status?: JobStatus; worldId?: string }) => {
      if (m.type === 'status' && m.status) statuses.set(i, m.status);
      if (m.type === 'worldId' && m.worldId) { cfg!.jobs[i].worldId = m.worldId; saveConfig(cfg!); }
    });
    wk.on('error', e => { log(`スレッドのエラー：${e.stack ?? e}`); statuses.set(i, { ...(statuses.get(i) as JobStatus), state: 'error', message: `エラーで停止しました：${e.message}` }); });
    return wk;
  });
  const send = (m: Control) => workers.forEach(w => w.postMessage(m));
  if (process.stdin.isTTY) { process.stdin.setRawMode(true); }
  process.stdin.resume();
  let paused = false;
  process.stdin.on('data', (d: Buffer) => {
    const k = d.toString().toLowerCase();
    if (k === 'p') { paused = !paused; send({ type: paused ? 'pause' : 'resume' }); }
    else if (k === 's') send({ type: 'save' });
    else if (k === 'q' || k === '\u0003') { console.log('\n保存して終了します…'); send({ type: 'quit' }); }
  });
  const timer = setInterval(() => {
    const lines = [...statuses.values()].map(statusLine);
    const load = os.loadavg()[0], cores = os.cpus().length;
    process.stdout.write('\x1b[2J\x1b[H🌍 EARTH TERRARIUM PC 計算エンジン（' + ENGINE_VERSION + '）\n' +
      `CPU の上限 ${cfg!.cpuPercent}%（コア ${cores}${process.platform !== 'win32' ? `・負荷 ${load.toFixed(1)}` : ''}）　メモリの上限 ${cfg!.memoryMB} MB　自動保存 ${cfg!.autosaveMinutes} 分ごと\n\n` +
      lines.join('\n\n') + '\n\n[p] 一時停止／再開　[s] いま保存　[q] 保存して終了\n');
  }, 2000);
  await Promise.all(workers.map(w => new Promise<void>(r => w.on('exit', () => r()))));
  clearInterval(timer);
  console.log('\n' + [...statuses.values()].map(statusLine).join('\n\n'));
  console.log('\nおわりました。このウィンドウは閉じてかまいません。');
  process.exit(0);
}

async function workerMain() {
  const { job, cfg, token } = workerData as { job: Job; cfg: PcConfig; token: StoredToken };
  const auth = new NodeDropboxAuth(token);
  const queue: Control[] = [];
  parentPort!.on('message', (m: Control) => queue.push(m));
  try {
    await runJob(job, cfg, auth, s => parentPort!.postMessage({ type: 'status', status: s }), { next: () => queue.shift() ?? null }, id => parentPort!.postMessage({ type: 'worldId', worldId: id }));
  } catch (e) {
    log(`停止：${(e as Error).stack ?? e}`);
    parentPort!.postMessage({ type: 'status', status: { name: job.name, worldId: job.worldId, simTime: 0, target: job.targetYears, rate: 0, etaSec: null, state: 'error', message: `エラーで停止しました：${(e as Error).message}`, lastSavedAt: null, rssMB: 0, checks: '' } });
  }
  process.exit(0);
}

const isEntry = typeof process !== 'undefined' && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (!isMainThread) void workerMain();
else if (isEntry) main().catch(e => { log(`起動エラー：${(e as Error).stack ?? e}`); console.error('\n⛔ ' + (e as Error).message); process.exit(1); });
