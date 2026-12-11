/**
 * EARTH TERRARIUM ― PC 計算エンジン（Phase 2-11 で作り直し。Windows で長期計算を行う専用のプログラム）
 *
 * - 科学計算は Web 版と同じコード（src/runner/long-run.ts → src/sim/・src/life/）。このファイルは操作・保存・画面だけ
 * - 計算は Node.js のプロセスで行い、操作はブラウザの画面（http://127.0.0.1:8765）。ブラウザを閉じても計算は続く
 * - 計算中の途中保存はこのパソコンの中（%LOCALAPPDATA%\EARTH TERRARIUM\pc）。確定した保存・時代アーカイブ・記録は、
 *   指定したフォルダ（Dropbox のフォルダも可）へ、書き終えてから名前を付け替えて置く（同期中の壊れたファイルを残さない）
 * - 地球ごとに別のスレッド（並列）または1つずつ（順次）。パソコンを再起動しても、続きから計算を再開できる
 * - 時代アーカイブ：計算結果から出来事（海・生命・光合成・大気の変化・大陸・全球凍結など）を見つけて、観察専用の時代データを作る
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn, execFile } from 'node:child_process';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { LongRun, compatible, detectEras, newEraState, diagnose, newDiagState, type Anomaly, CHECKPOINT_FORMAT, DEFAULT_RUN, type Checkpoint, type Fields, type RunConfig, type EraState, type Metrics, type EraEvent } from '../src/runner/long-run';
import { ERA_ARCHIVE_KIND } from '../src/storage/era-archive';
import { ENGINE_VERSION, SCIENCE_VERSION } from '../src/sim/version';
import v8 from 'node:v8';
import crypto from 'node:crypto';
import { DASHBOARD_HTML } from './dashboard';
import { NodeDropboxAuth } from './dropbox-node';
import { DropboxBackend } from '../src/storage/cloud/dropbox-client';

declare const __COMMIT__: string;
declare const __DROPBOX_APP_KEY__: string;
const BUILT_APP_KEY = typeof __DROPBOX_APP_KEY__ === 'string' ? __DROPBOX_APP_KEY__ : '';
const COMMIT = typeof __COMMIT__ === 'string' ? __COMMIT__ : 'dev';
export const PORT = Number(process.env.EARTH_PC_PORT ?? 8765);

// ───────── 場所 ─────────
export function localDir() {
  return process.env.EARTH_PC_HOME ?? (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'EARTH TERRARIUM', 'pc') : path.join(os.homedir(), '.earth-terrarium', 'pc'));
}
const statePath = () => path.join(localDir(), 'state.json');
const workDir = (id: string) => path.join(localDir(), 'work', id);
const logFile = () => path.join(localDir(), 'pc-log.txt');
const errFile = () => path.join(localDir(), 'errors.log');
const dbxTokenFile = () => path.join(localDir(), 'dropbox-token.json');
/** 保存先の既定：Dropbox の「アプリ」の中のフォルダが1つだけなら、その中の pc-runs（iPhone の Web 版から Dropbox の接続で見られる場所） */
export function defaultOutput() {
  const home = os.homedir();
  for (const d of [path.join(home, 'Dropbox'), path.join(home, 'Dropbox (個人)'), path.join(home, 'Dropbox (Personal)')]) {
    if (!fs.existsSync(d)) continue;
    for (const apps of ['アプリ', 'Apps']) {
      const a = path.join(d, apps);
      try { const subs = fs.readdirSync(a, { withFileTypes: true }).filter(e => e.isDirectory()); if (subs.length === 1) return path.join(a, subs[0].name, 'pc-runs'); } catch { /* 無い */ }
    }
    return path.join(d, 'EARTH TERRARIUM');
  }
  return path.join(home, 'Documents', 'EARTH TERRARIUM');
}
export function log(line: string, error = false) {
  try {
    fs.mkdirSync(localDir(), { recursive: true });
    const s = `${new Date().toISOString()} ${line}\n`;
    fs.appendFileSync(logFile(), s, 'utf8');
    if (error) fs.appendFileSync(errFile(), s, 'utf8');
  } catch { /* 記録できなくても計算は続ける */ }
}

// ───────── 設定と状態 ─────────
export type JobState = 'idle' | 'queued' | 'running' | 'paused' | 'done' | 'error';
export interface JobDef { id: string; label: string; preset: string; seed: string; dtYears: number; N: number; lambda: number; targetYears: number; importPath?: string }
export interface JobRec extends JobDef {
  state: JobState; simTime: number; message: string; error: string | null; lastSavedAt: number | null; startedAt: number | null; computeSec: number;
  rate: number; etaSec: number | null; heapMB: number; eras: { key: string; label: string; time: number; file: string }[]; metrics: Metrics | null;
  /** 再計算が必要な理由（科学計算の版などが違って続きから計算できないとき） */
  needsRestart?: string | null;
}
export type Priority = 'low' | 'belowNormal' | 'normal';
export interface Settings {
  outputDir: string; mode: 'parallel' | 'sequential'; concurrency: number; cpuPercent: number; saveMinutes: number; eraYears: number[]; resumeOnLaunch: boolean;
  /** Phase 2-11：メモリの上限 [MB]（すべての地球の合計）・使う CPU のコアの数（0 = 制限しない）・計算の優先度・負荷の設定の名前 */
  memoryMB: number; cores: number; priority: Priority; profile: 'low' | 'standard' | 'max' | 'custom';
  /** Phase 2-11：Dropbox のデスクトップアプリを使わず、確定したファイルを Dropbox の API で直接アップロードする（アプリのフォルダの中の dropboxFolder へ） */
  dropboxUpload: boolean; dropboxAppKey: string; dropboxFolder: string;
}
export const PROFILES: Record<'low' | 'standard' | 'max', Pick<Settings, 'cpuPercent' | 'cores' | 'priority' | 'concurrency'>> = {
  low: { cpuPercent: 30, cores: 1, priority: 'low', concurrency: 1 },
  standard: { cpuPercent: 70, cores: Math.max(1, os.cpus().length - 2), priority: 'belowNormal', concurrency: Math.max(1, Math.min(3, os.cpus().length - 2)) },
  max: { cpuPercent: 100, cores: 0, priority: 'normal', concurrency: Math.max(1, Math.min(3, os.cpus().length)) }
};
export const DEFAULT_SETTINGS = (): Settings => ({ outputDir: defaultOutput(), mode: 'parallel', saveMinutes: 10, eraYears: [], resumeOnLaunch: true, memoryMB: Math.min(8192, Math.max(1024, Math.round(os.totalmem() / 1048576 / 3))), profile: 'standard', ...PROFILES.standard, dropboxUpload: false, dropboxAppKey: BUILT_APP_KEY, dropboxFolder: '/pc-runs' });
export interface PcState { version: 1; engine?: string; settings: Settings; jobs: JobRec[]; pendingUpdate?: { engine: string; commit: string; at: number } | null; uploads?: string[];
  /** 送ったファイルの中身のハッシュ（同じ中身は二度送らない）と、送った数・最後に送った時刻 */
  uploaded?: Record<string, { hash: string; size: number; at: number }>; uploadStats?: { done: number; skipped: number; lastAt: number | null } }

export const STANDARD_JOBS: JobDef[] = [
  { id: 'prebiotic-s1', label: '原始地球 Seed 1', preset: 'prebiotic', seed: 's1', ...DEFAULT_RUN, targetYears: 4.6e9 },
  { id: 'prebiotic-s2', label: '原始地球 Seed 2', preset: 'prebiotic', seed: 's2', ...DEFAULT_RUN, targetYears: 4.6e9 },
  { id: 'early-ocean-s1', label: '初期の海', preset: 'early-ocean', seed: 's1', ...DEFAULT_RUN, targetYears: 4.6e9 }
];
const newJob = (d: JobDef): JobRec => ({ ...d, state: 'idle', simTime: 0, message: '未開始', error: null, lastSavedAt: null, startedAt: null, computeSec: 0, rate: 0, etaSec: null, heapMB: 0, eras: [], metrics: null });

export function loadState(): PcState {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(), 'utf8')) as PcState;
    // 古い版の設定ファイルの移行：足りない項目は既定の値で補い、利用者の設定は残す
    s.settings = { ...DEFAULT_SETTINGS(), ...s.settings };
    for (const d of STANDARD_JOBS) if (!s.jobs.some(j => j.id === d.id)) s.jobs.push(newJob(d));
    for (const j of s.jobs) { j.eras ??= []; j.needsRestart ??= null; }
    if (s.engine && s.engine !== ENGINE_VERSION) log(`設定ファイルをエンジン ${s.engine} から ${ENGINE_VERSION} へ引き継ぎました`);
    s.engine = ENGINE_VERSION; s.pendingUpdate = null;
    return s;
  } catch {
    return { version: 1, engine: ENGINE_VERSION, settings: DEFAULT_SETTINGS(), jobs: STANDARD_JOBS.map(newJob) };
  }
}
export function saveState(s: PcState) {
  fs.mkdirSync(localDir(), { recursive: true });
  const tmp = statePath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1), 'utf8');
  fs.renameSync(tmp, statePath());
}

// ───────── 保存データ（JSON。物理量のバイト列は gzip＋base64：Web 版の保存ファイルと同じ形） ─────────
type Packed = Record<string, { type: string; encoding: 'gzip'; base64: string }>;
const pack = (f: Fields): Packed => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, encoding: 'gzip', base64: zlib.gzipSync(v.data, { level: 6 }).toString('base64') }]));
const unpack = (f: Record<string, { type: string; encoding?: string; base64?: string; data?: string }>): Fields => Object.fromEntries(Object.entries(f).map(([k, v]) => {
  const raw = Buffer.from(v.base64 ?? v.data ?? '', 'base64');
  return [k, { type: v.type, data: new Uint8Array(v.encoding === 'gzip' ? zlib.gunzipSync(raw) : raw) }];
}));
/** S11.3：異常の分類の表示 */
const KIND_NOTE: Record<Anomaly['kind'], string> = { program: 'プログラムの誤りの疑い（計算は止めずに記録）', model: '科学モデルの適用範囲・時間刻みによるもの（止めない）', environment: '環境の条件から説明できる大きな変化（自然に起こり得る。止めない）', undetermined: '原因未確定（止めない）' };
const KIND_LABEL: Record<Anomaly['kind'], string> = { program: '⚠ プログラムの異常の疑い', model: '🧮 モデルの適用範囲・時間刻み', environment: '🔍 大きな環境の変化', undetermined: '❓ 原因未確定' };
export function checkpointToJSON(ck: Checkpoint) { return JSON.stringify({ format: ck.format, version: ck.version, meta: ck.meta, record: ck.record, fields: pack(ck.fields), life: pack(ck.life) }); }
export function checkpointFromJSON(text: string): Checkpoint {
  const j = JSON.parse(text);
  if (j.format !== CHECKPOINT_FORMAT) throw new Error('PC 計算エンジンの保存データではありません');
  return { ...j, fields: unpack(j.fields), life: unpack(j.life) } as Checkpoint;
}
/** 書いてから名前を付け替える（途中で止まっても壊れたファイルを残さない。Dropbox が書きかけを同期しない） */
export function writeAtomic(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').trim();
/** 保存先：<保存先>\<地球>\<科学計算の版>（版の違う計算の結果を同じフォルダに混ぜない） */
export const jobOutDir = (st: Settings, j: JobDef) => path.join(st.outputDir, safeName(j.label), SCIENCE_VERSION);

export interface EraIndexEntry { file: string; time: number; key: string; label: string; detail: string; metrics: { T: number; o2: number; co2: number; ch4: number; ice: number; land: number; biomass: number; lineages: number; oxyphoto: number } }
export interface EraIndex { format: 'earth-terrarium/era-index'; version: 1; earth: string; preset: string; seed: string; science: string; engine: string; eras: EraIndexEntry[] }

/** 時代アーカイブ（1つの時代）のファイル：Web 版の「🗂️ 時代アーカイブを開く」で読める */
export function eraFileJSON(ck: Checkpoint, ev: EraEvent, j: JobDef, m?: Metrics) {
  const label = `${(ev.time / 1e8).toFixed(2)}億年：${ev.label}（${j.label}）`;
  return JSON.stringify({
    app: 'EARTH TERRARIUM', kind: ERA_ARCHIVE_KIND, observationOnly: true, version: 1,
    source: { preset: j.preset, seed: j.seed, dtYears: j.dtYears, engineVersion: ck.meta.engineVersion, commit: ck.meta.commit, generatedAt: new Date().toISOString(), note: `PC 計算エンジンが計算結果から見つけた出来事：${ev.detail}` },
    eras: [{ time: ev.time, label, event: ev, earth: j.label, metrics: m ? { T: m.T, o2: m.o2, co2: m.co2, ch4: m.ch4, ice: m.ice, land: m.landFraction, biomass: m.biomass, lineages: m.lineages, oxyphoto: m.oxyphoto } : undefined, file: { record: ck.record, fields: pack(ck.fields), life: pack(ck.life), view: { speed: null } } }]
  });
}
// ───────── 計算（スレッドごとに1つの地球） ─────────
type ToWorker = { type: 'pause' } | { type: 'resume' } | { type: 'save' } | { type: 'era' } | { type: 'stop' } | { type: 'settings'; cpuPercent: number; saveMinutes: number; outputDir: string };
type FromWorker = { type: 'file'; local: string } | { type: 'status'; p: Partial<JobRec> } | { type: 'era'; era: JobRec['eras'][number] } | { type: 'log'; line: string; error?: boolean } | { type: 'exit'; state: JobState; message: string; error?: string; restart?: string };

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** 地球を作るか、途中保存から続ける。互換性が無い保存は使わず、理由を返す */
/** 続きから計算できない（再計算が必要）。理由を利用者に見せ、勝手に最初からは始めない */
export class NeedsRestart extends Error {}
export function openRun(j: JobDef, eraYears: number[]): { run: LongRun; eras: EraState; note: string } {
  const cfg: RunConfig = { preset: j.preset, seed: j.seed, dtYears: j.dtYears, N: j.N, lambda: j.lambda };
  const local = path.join(workDir(j.id), 'checkpoint.json');
  for (const f of [local, local + '.prev']) {
    if (!fs.existsSync(f)) continue;
    try {
      const ck = checkpointFromJSON(fs.readFileSync(f, 'utf8'));
      const bad = compatible(ck.meta, cfg);
      if (bad) throw new NeedsRestart(bad);
      return { run: LongRun.restore(ck, COMMIT), eras: ck.meta.eras ?? newEraState(eraYears), note: `途中保存（${(ck.meta.simTime / 1e8).toFixed(2)}億年）から続けます` };
    } catch (e) { if (e instanceof NeedsRestart) throw e; log(`途中保存を読めません：${f} ${(e as Error).message}`, true); }
  }
  if (j.importPath) {
    const text = fs.readFileSync(j.importPath, 'utf8'), k = JSON.parse(text);
    if (k.format === CHECKPOINT_FORMAT) {
      const ck = checkpointFromJSON(text), bad = compatible(ck.meta, cfg);
      if (bad) throw new Error(`引き継ぐファイルは使えません：${bad}`);
      return { run: LongRun.restore(ck, COMMIT), eras: ck.meta.eras ?? newEraState(eraYears), note: `引き継いだ保存（${(ck.meta.simTime / 1e8).toFixed(2)}億年）から続けます` };
    }
    if (k.record && k.fields && k.life) { // scripts/gyr-run.mts の途中保存
      if (k.record.engineVersion !== ENGINE_VERSION) throw new Error(`引き継ぐファイルのエンジンの版が違います（${k.record.engineVersion}、いま ${ENGINE_VERSION}）`);
      const run = LongRun.fromGyrCheckpoint({ record: k.record, fields: unpack(k.fields), life: unpack(k.life) }, cfg, COMMIT);
      return { run, eras: newEraState(eraYears.filter(y => y > run.world.simTime)), note: `長期計算スクリプトの途中保存（${(run.world.simTime / 1e8).toFixed(2)}億年）から続けます。初期条件は、ファイルの記録と設定が同じものとして扱います` };
    }
    throw new Error('引き継ぐファイルの形式が分かりません');
  }
  return { ...fresh(cfg, eraYears), note: '最初から計算します' };
}
const fresh = (cfg: RunConfig, eraYears: number[]) => ({ run: LongRun.create(cfg, COMMIT), eras: newEraState(eraYears) });

async function workerMain() {
  const { job, settings } = workerData as { job: JobRec; settings: Settings };
  const post = (m: FromWorker) => parentPort!.postMessage(m);
  const queue: ToWorker[] = [];
  parentPort!.on('message', (m: ToWorker) => queue.push(m));
  let cpu = settings.cpuPercent, saveMin = settings.saveMinutes, outDir = settings.outputDir;
  try {
    post({ type: 'status', p: { state: 'running', message: '準備しています' } });
    const { run, eras, note } = openRun(job, settings.eraYears);
    post({ type: 'log', line: `${job.label}：${note}` });
    post({ type: 'status', p: { message: note, simTime: run.world.simTime } });
    const dir = () => jobOutDir({ ...settings, outputDir: outDir }, job);
    const csv = () => path.join(dir(), '経過の記録.csv');
    let lastSave = Date.now(), paused = false, computeSec = job.computeSec ?? 0;
    let win = { t: Date.now(), y: run.world.simTime };
    const saveNow = (reason: string) => {
      const bad = run.health();
      if (bad) throw new Error(`異常な状態なので保存しません：${bad}`);
      const ck = run.checkpoint(eras);
      const text = checkpointToJSON(ck);
      const local = path.join(workDir(job.id), 'checkpoint.json');
      fs.mkdirSync(path.dirname(local), { recursive: true });
      if (fs.existsSync(local)) fs.copyFileSync(local, local + '.prev'); // ひとつ前だけ残す（重複を増やさない）
      writeAtomic(local, text);
      try { const f = path.join(dir(), '最新の保存.json'); writeAtomic(f, text); post({ type: 'file', local: f }); post({ type: 'file', local: csv() }); }
      catch (e) { post({ type: 'log', line: `${job.label}：保存先に書けませんでした（パソコンの中には保存済み）：${(e as Error).message}`, error: true }); }
      lastSave = Date.now();
      post({ type: 'status', p: { lastSavedAt: lastSave, computeSec, message: `保存しました（${reason}）` } });
      return ck;
    };
    // 時代の一覧（eras/index.json）：iPhone が時代のファイルを読む前に、年代・地球の名前・生命・気温・酸素などを見られるように
    const indexFile = () => path.join(dir(), 'eras', 'index.json');
    const loadIndex = (): EraIndexEntry[] => { try { return (JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as EraIndex).eras ?? []; } catch { return []; } };
    const saveEra = (ev: EraEvent, ck?: Checkpoint, m: Metrics = run.metrics()) => {
      const c = ck ?? run.checkpoint(eras);
      const name = `${String(Math.round(ev.time / 1e6)).padStart(5, '0')}Myr-${ev.key}.json`;
      try {
        const f = path.join(dir(), 'eras', name);
        if (!fs.existsSync(f)) writeAtomic(f, eraFileJSON(c, ev, job, m)); // 同じ出来事のファイルは作り直さない（時代の重複を作らない）
        post({ type: 'file', local: f });
        const idx = loadIndex().filter(e => e.file !== name);
        idx.push({ file: name, time: ev.time, key: ev.key, label: ev.label, detail: ev.detail, metrics: { T: m.T, o2: m.o2, co2: m.co2, ch4: m.ch4, ice: m.ice, land: m.landFraction, biomass: m.biomass, lineages: m.lineages, oxyphoto: m.oxyphoto } });
        idx.sort((a, b) => a.time - b.time);
        writeAtomic(indexFile(), JSON.stringify({ format: 'earth-terrarium/era-index', version: 1, earth: job.label, preset: job.preset, seed: job.seed, science: SCIENCE_VERSION, engine: ENGINE_VERSION, eras: idx } satisfies EraIndex));
        post({ type: 'file', local: indexFile() });
        post({ type: 'era', era: { key: ev.key, label: ev.label, time: ev.time, file: name } });
        post({ type: 'log', line: `${job.label}：時代を保存 ${name}（${ev.detail}）` });
      } catch (e) { post({ type: 'log', line: `${job.label}：時代を保存できませんでした ${name}：${(e as Error).message}`, error: true }); }
    };
    if (!fs.existsSync(csv())) { try { writeAtomic(csv(), '﻿年,気温℃,氷の割合,CO2,O2,CH4,N2,気圧Pa,海の割合,陸の割合,大陸性の地殻の割合,生物量molC,系統,酸素発生型の生物量\n'); } catch { /* 保存先が無くても計算は続ける */ } }
    let nextCsv = Math.ceil(run.world.simTime / 1e7) * 1e7;
    // 異常の自動検出：10 刻みごとに診断。異常の前（25〜50 刻み前）と後の保存と、直前の経過を diagnostics に残す
    const diag = newDiagState();
    const ring: Checkpoint[] = [];
    let anomalies = 0;
    const saveAnomaly = (a: Anomaly) => {
      if (anomalies >= 30) return;
      const d = path.join(dir(), 'diagnostics', `${String(Math.round(a.time / 1e6)).padStart(5, '0')}Myr-${a.key}`);
      if (fs.existsSync(d)) return;
      try {
        anomalies++;
        const report = { anomaly: a, kindNote: KIND_NOTE[a.kind], engine: ENGINE_VERSION, science: SCIENCE_VERSION, commit: COMMIT, job: { preset: job.preset, seed: job.seed, dtYears: job.dtYears }, history: diag.hist };
        writeAtomic(path.join(d, 'report.json'), JSON.stringify(report, null, 1));
        if (ring.length) writeAtomic(path.join(d, 'before.json'), checkpointToJSON(ring[0]));
        writeAtomic(path.join(d, 'after.json'), checkpointToJSON(run.checkpoint(eras)));
        for (const f of ['report.json', 'before.json', 'after.json']) if (fs.existsSync(path.join(d, f))) post({ type: 'file', local: path.join(d, f) });
        post({ type: 'log', line: `${job.label}：${KIND_LABEL[a.kind]}「${a.title}」${(a.time / 1e8).toFixed(2)}億年：${a.detail}`, error: a.kind === 'program' });
      } catch (e) { post({ type: 'log', line: `${job.label}：診断データを保存できませんでした：${(e as Error).message}`, error: true }); }
    };
    // 最初の状態の出来事（地球形成期など）
    { const m = run.metrics(); for (const ev of detectEras(m, eras)) saveEra(ev, undefined, m); }
    while (run.world.simTime < job.targetYears - 1) {
      for (let c = queue.shift(); c; c = queue.shift()) {
        if (c.type === 'pause') { paused = true; post({ type: 'status', p: { state: 'paused', message: '一時停止中' } }); try { saveNow('一時停止'); } catch (e) { post({ type: 'log', line: (e as Error).message, error: true }); } }
        else if (c.type === 'resume') { paused = false; post({ type: 'status', p: { state: 'running', message: '計算しています' } }); }
        else if (c.type === 'save') saveNow('手動');
        else if (c.type === 'era') saveEra({ key: `manual-${Math.round(run.world.simTime / 1e6)}`, label: '手動で保存した時代', time: run.world.simTime, detail: '利用者の操作' });
        else if (c.type === 'settings') { cpu = c.cpuPercent; saveMin = c.saveMinutes; outDir = c.outputDir; }
        else if (c.type === 'stop') { saveNow('終了'); post({ type: 'exit', state: 'paused', message: '保存して止めました（続きから再開できます）' }); return; }
      }
      if (paused) { await sleep(300); continue; }
      const t0 = performance.now();
      run.step();
      const sec = (performance.now() - t0) / 1000;
      computeSec += sec;
      if (cpu < 100) await sleep(sec * 1000 * (100 / Math.max(5, cpu) - 1)); else await sleep(0);
      // 出来事の検出（5刻みごと。読むだけなので結果は変わらない）と記録
      if (run.steps % 5 === 0 || run.world.simTime >= job.targetYears - 1) {
        const m = run.metrics();
        const evs = detectEras(m, eras);
        if (evs.length) { const ck = run.checkpoint(eras); for (const ev of evs) saveEra(ev, ck, m); }
        if (run.world.simTime >= nextCsv) {
          nextCsv += 1e7;
          try { fs.appendFileSync(csv(), [m.t, m.T, m.ice, m.co2, m.o2, m.ch4, m.n2, m.pressure, m.oceanFraction, m.landFraction, m.continentalArea, m.biomass, m.lineages, m.oxyphoto].map(v => +Number(v).toPrecision(6)).join(',') + '\n'); } catch { /* 次の記録で */ }
        }
        const now = Date.now();
        if (now - win.t > 20000) {
          const rate = (run.world.simTime - win.y) / ((now - win.t) / 1000);
          win = { t: now, y: run.world.simTime };
          post({ type: 'status', p: { rate, etaSec: rate > 0 ? (job.targetYears - run.world.simTime) / rate : null } });
        }
        post({ type: 'status', p: { simTime: run.world.simTime, metrics: m, computeSec, heapMB: Math.round(process.memoryUsage().heapUsed / 1048576) } });
      }
      if (run.steps % 25 === 0) { ring.push(run.checkpoint(eras)); while (ring.length > 2) ring.shift(); }
      if (run.steps % 10 === 0) for (const a of diagnose(run, diag)) saveAnomaly(a);
      if (run.steps % 20 === 0) { const bad = run.health(); if (bad) throw new Error(`計算の異常のため止めました（最後の保存は正常な状態です）：${bad}`); }
      // メモリの上限：スレッドのヒープが上限の 85% を超えたら、保存して一時停止（業務のパソコンのメモリを使い切らない）
      if (run.steps % 5 === 0) {
        const h = v8.getHeapStatistics();
        if (h.used_heap_size > 0.85 * h.heap_size_limit) { saveNow('メモリの上限'); post({ type: 'exit', state: 'paused', message: `メモリの上限に近づいたため、保存して一時停止しました（${Math.round(h.used_heap_size / 1048576)} / ${Math.round(h.heap_size_limit / 1048576)} MB）。設定のメモリの上限を上げるか、同時に計算する数を減らしてください` }); return; }
      }
      if (Date.now() - lastSave > saveMin * 60000) saveNow('自動');
    }
    saveNow('目標の年代まで計算しました');
    saveEra({ key: 'final', label: '計算の終わり', time: run.world.simTime, detail: '目標の年代' });
    post({ type: 'exit', state: 'done', message: '目標の年代まで計算しました' });
  } catch (e) {
    post({ type: 'log', line: `${job.label}：${(e as Error).stack ?? e}`, error: true });
    if (e instanceof NeedsRestart) post({ type: 'exit', state: 'paused', message: '続きから計算できません（再計算が必要です）', restart: e.message });
    else post({ type: 'exit', state: 'error', message: 'エラーで止まりました', error: (e as Error).message });
  }
}

// ───────── 管理（メインのスレッド） ─────────
export class Manager {
  state: PcState;
  private workers = new Map<string, Worker>();
  private cpuPrev = os.cpus().map(c => c.times);
  private procPrev = { u: process.cpuUsage(), t: Date.now() };
  sys = { cpuTotal: 0, cpuThis: 0, memUsedMB: 0, memTotalMB: Math.round(os.totalmem() / 1048576), rssMB: 0, cores: os.cpus().length };
  logs: string[] = [];
  /** Dropbox への直接のアップロード（デスクトップアプリを使わない） */
  dbx = { auth: null as NodeDropboxAuth | null, begin: null as { verifier: string; appKey: string } | null, busy: false, lastError: null as string | null, lastErrorAt: null as number | null, authError: false, retryAt: 0, space: null as { used: number; allocated: number | null; at: number } | null };
  /** Dropbox の送り先（テストではメモリの送り先に差し替える） */
  makeBackend: (auth: NodeDropboxAuth) => Pick<DropboxBackend, 'upload' | 'spaceUsage'> = auth => new DropboxBackend(auth);
  constructor(readonly entry: string) {
    this.state = loadState();
    this.state.uploads ??= []; this.state.uploaded ??= {}; this.state.uploadStats ??= { done: 0, skipped: 0, lastAt: null };
    setInterval(() => void this.refreshSpace(), 10 * 60000);
    this.dbx.auth = NodeDropboxAuth.load(dbxTokenFile());
    setInterval(() => void this.upload(), 5000);
    this.applyLoad();
    for (const j of this.state.jobs) if (j.state === 'running' || j.state === 'queued') j.state = this.state.settings.resumeOnLaunch ? 'queued' : 'paused';
    setInterval(() => this.sample(), 2000);
    setInterval(() => saveState(this.state), 10000);
    this.schedule();
  }
  note(line: string, error = false) { log(line, error); this.logs.push(`${new Date().toLocaleString()} ${line}`); if (this.logs.length > 200) this.logs.shift(); }
  private sample() {
    const now = os.cpus().map(c => c.times);
    let idle = 0, total = 0;
    now.forEach((t, i) => { const p = this.cpuPrev[i] ?? t; const d = (k: keyof typeof t) => t[k] - p[k]; const tot = d('user') + d('nice') + d('sys') + d('idle') + d('irq'); total += tot; idle += d('idle'); });
    this.cpuPrev = now;
    const u = process.cpuUsage(), t = Date.now(), dt = (t - this.procPrev.t) * 1000 * os.cpus().length;
    this.sys.cpuTotal = total > 0 ? 100 * (1 - idle / total) : 0;
    this.sys.cpuThis = dt > 0 ? 100 * ((u.user - this.procPrev.u.user) + (u.system - this.procPrev.u.system)) / dt : 0;
    this.procPrev = { u, t };
    this.sys.memUsedMB = Math.round((os.totalmem() - os.freemem()) / 1048576);
    this.sys.rssMB = Math.round(process.memoryUsage().rss / 1048576);
  }
  job(id: string) { return this.state.jobs.find(j => j.id === id); }
  // ───────── Dropbox への直接のアップロード ─────────
  queueUpload(local: string) {
    if (!this.state.settings.dropboxUpload) return;
    const q = this.state.uploads!;
    if (!q.includes(local)) q.push(local);
  }
  /** 保存先のフォルダの中の、確定したファイル（最新の保存・時代・経過の記録）を全部アップロードの順番に入れる */
  queueAll() {
    const root = this.state.settings.outputDir;
    const walk = (d: string, depth: number) => { let es: fs.Dirent[] = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory() && depth < 4) walk(p, depth + 1); else if (e.isFile() && /\.(json|csv)$/.test(e.name) && !e.name.endsWith('.part')) this.queueUpload(p); } };
    walk(root, 0);
  }
  private remotePath(local: string) {
    const rel = path.relative(this.state.settings.outputDir, local).split(path.sep).join('/');
    if (rel.startsWith('..')) return null;
    return `${this.state.settings.dropboxFolder.replace(/\/+$/, '') || ''}/${rel}`.replace(/^([^/])/, '/$1');
  }
  /**
   * 送る順番のファイルを Dropbox へ。中身のハッシュが前に送ったものと同じなら送らない（同じファイルを何度も送らない・変わったものだけ）。
   * 最新の保存・経過の記録・時代の一覧は同じ名前で上書き、時代のファイルは名前が出来事ごとに決まっているので重ならない。
   * 通信が切れたら1分ごとに送り直す（順番は state.json に残るので、再起動しても続きから）。認証が切れたら再接続を求める（更新トークンでの取り直しは自動）
   */
  private async upload() {
    const q = this.state.uploads!, up = this.state.uploaded!, stats = this.state.uploadStats!;
    if (this.dbx.busy || !q.length || !this.state.settings.dropboxUpload || !this.dbx.auth || this.dbx.authError || Date.now() < this.dbx.retryAt) return;
    this.dbx.busy = true;
    try {
      const b = this.makeBackend(this.dbx.auth);
      while (q.length) {
        const local = q[0], remote = this.remotePath(local);
        if (remote && fs.existsSync(local)) {
          const data = fs.readFileSync(local);
          const hash = crypto.createHash('sha256').update(data).digest('hex');
          if (up[local]?.hash === hash) stats.skipped++;
          else {
            await b.upload(remote, new Uint8Array(data), { kind: 'overwrite' });
            up[local] = { hash, size: data.length, at: Date.now() };
            stats.done++; stats.lastAt = Date.now();
          }
        }
        q.shift();
      }
      this.dbx.lastError = null;
      if (!this.dbx.space || Date.now() - this.dbx.space.at > 10 * 60000) void this.refreshSpace();
    } catch (e) {
      const code = (e as { code?: string }).code;
      this.dbx.lastError = (e as Error).message; this.dbx.lastErrorAt = Date.now();
      if (code === 'auth') { this.dbx.authError = true; this.note('Dropbox の認証が切れました。操作画面で「Dropbox に接続」をもう一度行ってください（送る順番は残っています）', true); }
      else {
        const wait = code === 'rate_limit' ? Math.max(60000, (e as { retryAfterMs?: number }).retryAfterMs ?? 60000) : 60000;
        this.dbx.retryAt = Date.now() + wait;
        this.note(`Dropbox に送れませんでした（${Math.round(wait / 60000)}分後にもう一度。パソコンの中には保存済み）：${(e as Error).message}`, true);
      }
    } finally { this.dbx.busy = false; saveState(this.state); }
  }
  private async refreshSpace() {
    if (!this.dbx.auth || this.dbx.authError) return;
    try { const u = await this.makeBackend(this.dbx.auth).spaceUsage(); this.dbx.space = { ...u, at: Date.now() }; } catch { /* 容量の表示だけなので、次の機会に */ }
  }
  private limit() { const st = this.state.settings; return st.mode === 'sequential' ? 1 : Math.max(1, Math.min(st.concurrency, st.cores > 0 ? st.cores : Infinity)); }
  /** 計算の優先度と、使う CPU のコア（Windows：プロセスのアフィニティ） */
  applyLoad() {
    const st = this.state.settings, P = os.constants.priority;
    try { os.setPriority(process.pid, st.priority === 'low' ? P.PRIORITY_LOW : st.priority === 'normal' ? P.PRIORITY_NORMAL : P.PRIORITY_BELOW_NORMAL); } catch (e) { this.note(`優先度を変えられません：${(e as Error).message}`); }
    if (process.platform === 'win32') {
      const n = os.cpus().length, k = st.cores > 0 ? Math.min(st.cores, n) : n;
      const mask = k >= 63 ? -1 : (2 ** k - 1);
      execFile('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${process.pid}).ProcessorAffinity = [IntPtr]${mask}`], e => { if (e) this.note(`使うコアを設定できません：${e.message}`); });
    }
  }
  schedule() {
    for (const j of this.state.jobs) {
      if (this.workers.size >= this.limit()) break;
      if (j.state === 'queued' && !this.workers.has(j.id)) this.launch(j);
    }
    saveState(this.state);
  }
  private launch(j: JobRec) {
    j.state = 'running'; j.startedAt ??= Date.now(); j.error = null;
    const heapMB = Math.max(512, Math.floor(this.state.settings.memoryMB / this.limit()));
    const w = new Worker(this.entry, { workerData: { job: j, settings: this.state.settings }, resourceLimits: { maxOldGenerationSizeMb: heapMB } });
    this.workers.set(j.id, w);
    this.note(`開始：${j.label}`);
    w.on('message', (m: FromWorker) => {
      if (m.type === 'file') this.queueUpload(m.local);
      else if (m.type === 'status') Object.assign(j, m.p);
      else if (m.type === 'era') j.eras.push(m.era); // 時代のファイルは1つずつ（まとめたファイルは作らない：同じデータを二重に置かない）
      else if (m.type === 'log') this.note(m.line, m.error);
      else if (m.type === 'exit') { j.state = m.state; j.message = m.message; j.error = m.error ?? null; j.needsRestart = m.restart ?? null; if (m.error) this.note(`${j.label}：${m.error}`, true); if (m.restart) this.note(`${j.label}：再計算が必要です：${m.restart}`); }
    });
    w.on('error', e => { j.state = 'error'; j.error = e.message; this.note(`${j.label}：スレッドのエラー ${e.stack ?? e}`, true); });
    w.on('exit', () => { this.workers.delete(j.id); if (j.state === 'running') j.state = 'error'; saveState(this.state); this.schedule(); });
  }
  start(ids: string[]) {
    for (const id of ids) {
      const j = this.job(id);
      if (!j) continue;
      if (j.needsRestart) { j.message = '再計算が必要です。理由を確かめて「新しい版で最初から」を押してください'; continue; }
      if (j.state === 'idle' || j.state === 'paused' || j.state === 'error') { j.state = 'queued'; j.message = '順番を待っています'; }
    }
    this.schedule();
  }
  send(id: string, m: ToWorker) { this.workers.get(id)?.postMessage(m); }
  pause(id: string) { const j = this.job(id); if (!j) return; if (this.workers.has(id)) this.send(id, { type: 'pause' }); else if (j.state === 'queued') j.state = 'paused'; }
  resume(id: string) { const j = this.job(id); if (!j) return; if (this.workers.has(id)) this.send(id, { type: 'resume' }); else this.start([id]); }
  stop(id: string) { if (this.workers.has(id)) this.send(id, { type: 'stop' }); else { const j = this.job(id); if (j && j.state === 'queued') j.state = 'paused'; } }
  /** 最初から計算し直す（パソコンの中の途中保存を消す。保存先のファイルは残す） */
  reset(id: string) {
    const j = this.job(id); if (!j || this.workers.has(id)) return false;
    // 前の途中保存は1つだけ残す（checkpoint-old.json。版の違う計算と混ぜないため、続きには使わない）
    const d = workDir(id), ck = path.join(d, 'checkpoint.json');
    try { if (fs.existsSync(ck)) fs.renameSync(ck, path.join(d, 'checkpoint-old.json')); fs.rmSync(ck + '.prev', { force: true }); } catch (e) { this.note(`前の途中保存を片付けられません：${(e as Error).message}`, true); }
    Object.assign(j, newJob(j), { label: j.label, importPath: undefined, needsRestart: null });
    return true;
  }
  updateSettings(s: Partial<Settings>) {
    if (s.profile && s.profile !== 'custom') Object.assign(s, PROFILES[s.profile]);
    const wasUp = this.state.settings.dropboxUpload;
    Object.assign(this.state.settings, s);
    if (!wasUp && this.state.settings.dropboxUpload) this.queueAll();
    this.applyLoad();
    for (const id of this.workers.keys()) this.send(id, { type: 'settings', cpuPercent: this.state.settings.cpuPercent, saveMinutes: this.state.settings.saveMinutes, outputDir: this.state.settings.outputDir });
    this.schedule();
  }
  updateJob(id: string, p: Partial<JobDef>) {
    const j = this.job(id); if (!j || this.workers.has(id)) return false;
    for (const k of ['label', 'seed', 'targetYears', 'dtYears', 'importPath'] as const) if (p[k] !== undefined) (j as unknown as Record<string, unknown>)[k] = p[k];
    return true;
  }
  async stopAll() { for (const id of [...this.workers.keys()]) this.send(id, { type: 'stop' }); const t = Date.now(); while (this.workers.size && Date.now() - t < 120000) await sleep(300); saveState(this.state); }
  snapshot() {
    const d = this.dbx;
    const st = this.state.uploadStats!;
    const dropbox = { connected: !!d.auth, authError: d.authError, appKey: d.auth?.appKey ?? this.state.settings.dropboxAppKey, builtKey: !!BUILT_APP_KEY, waiting: !!d.begin, queue: this.state.uploads?.length ?? 0, done: st.done, skipped: st.skipped, lastAt: st.lastAt, lastError: d.lastError, lastErrorAt: d.lastErrorAt, retryAt: d.retryAt > Date.now() ? d.retryAt : null, busy: d.busy, space: d.space };
    return { dropbox, engine: ENGINE_VERSION, science: SCIENCE_VERSION, commit: COMMIT, local: localDir(), sys: this.sys, settings: this.state.settings, profiles: PROFILES, pendingUpdate: this.state.pendingUpdate ?? null, jobs: this.state.jobs.map(j => ({ ...j, elapsedSec: j.computeSec, outDir: jobOutDir(this.state.settings, j) })), logs: this.logs.slice(-40) };
  }
}

function pickFolder(): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const ps = 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "保存先のフォルダを選んでください（Dropbox のフォルダも選べます）"; $d.ShowNewFolderButton = $true; if ($d.ShowDialog() -eq "OK") { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $d.SelectedPath }';
  return new Promise(r => execFile('powershell', ['-NoProfile', '-STA', '-Command', ps], { encoding: 'utf8' }, (e, out) => r(e ? null : (out.trim() || null))));
}
function openBrowser(url: string) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* 開けなくても、表示したアドレスを使える */ }
}

export function startServer(mgr: Manager, port = PORT): Promise<http.Server> {
  const body = (req: http.IncomingMessage) => new Promise<Record<string, unknown>>(r => { let s = ''; req.on('data', d => s += d); req.on('end', () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });
  const srv = http.createServer(async (req, res) => {
    const json = (o: unknown, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    try {
      // このパソコンからだけ操作できる（127.0.0.1 で待ち受け。別のサイトからの操作を防ぐため Origin も確かめる）
      const origin = req.headers.origin;
      if (req.method === 'POST' && origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return json({ error: 'forbidden' }, 403);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(DASHBOARD_HTML); }
      if (req.method === 'GET' && url.pathname === '/api/state') return json(mgr.snapshot());
      if (req.method !== 'POST') return json({ error: 'not found' }, 404);
      const b = await body(req), id = String(b.id ?? '');
      switch (url.pathname) {
        case '/api/start': mgr.start((b.ids as string[]) ?? []); break;
        case '/api/pause': mgr.pause(id); break;
        case '/api/resume': mgr.resume(id); break;
        case '/api/stop': mgr.stop(id); break;
        case '/api/save': mgr.send(id, { type: 'save' }); break;
        case '/api/era': mgr.send(id, { type: 'era' }); break;
        case '/api/reset': if (!mgr.reset(id)) return json({ error: '計算中は最初からにできません' }, 400); break;
        case '/api/job': if (!mgr.updateJob(id, b as Partial<JobDef>)) return json({ error: '計算中は変えられません' }, 400); break;
        case '/api/settings': mgr.updateSettings(b as Partial<Settings>); break;
        case '/api/pick-folder': return json({ path: await pickFolder() });
        case '/api/dropbox/begin': {
          const appKey = String(b.appKey ?? mgr.state.settings.dropboxAppKey ?? '').trim();
          if (!appKey) return json({ error: 'App key を入れてください（Web 版の ☁️ の画面で使っているもの）' }, 400);
          const r = NodeDropboxAuth.begin(appKey);
          mgr.dbx.begin = { verifier: r.verifier, appKey };
          mgr.state.settings.dropboxAppKey = appKey;
          return json({ url: r.url });
        }
        case '/api/dropbox/finish': {
          if (!mgr.dbx.begin) return json({ error: '先に「Dropbox に接続」を押してください' }, 400);
          mgr.dbx.auth = await NodeDropboxAuth.finish(mgr.dbx.begin.appKey, String(b.code ?? ''), mgr.dbx.begin.verifier, dbxTokenFile());
          mgr.dbx.begin = null; mgr.state.settings.dropboxUpload = true; mgr.dbx.lastError = null; mgr.dbx.authError = false; mgr.dbx.retryAt = 0;
          void mgr['refreshSpace']();
          mgr.note('Dropbox に接続しました（接続の情報はこのパソコンの中にだけ保存）');
          mgr.queueAll();
          break;
        }
        case '/api/dropbox/disconnect': mgr.dbx.auth = null; mgr.dbx.authError = false; mgr.dbx.space = null; fs.rmSync(dbxTokenFile(), { force: true }); mgr.state.settings.dropboxUpload = false; mgr.note('Dropbox との接続を解除しました'); break;
        case '/api/dropbox/upload-all': mgr.queueAll(); mgr.dbx.retryAt = 0; break;
        case '/api/notify-update': mgr.state.pendingUpdate = { engine: String(b.engine ?? ''), commit: String(b.commit ?? ''), at: Date.now() }; mgr.note(`新しい版（${b.engine}・${b.commit}）が起動を待っています。計算中の地球を「保存して終了」してから、新しい版を起動してください`); break;
        case '/api/open-folder': { const d = String(b.path ?? mgr.state.settings.outputDir); fs.mkdirSync(d, { recursive: true }); if (process.platform === 'win32') spawn('explorer', [d], { detached: true, stdio: 'ignore' }).unref(); break; }
        case '/api/exit': json({ ok: true }); await mgr.stopAll(); mgr.note('終了しました'); process.exit(0);
        default: return json({ error: 'not found' }, 404);
      }
      saveState(mgr.state);
      return json({ ok: true });
    } catch (e) { mgr.note(`操作のエラー：${(e as Error).message}`, true); return json({ error: (e as Error).message }, 500); }
  });
  return new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(port, '127.0.0.1', () => resolve(srv)); });
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const url = `http://127.0.0.1:${PORT}/`;
  const mgr = new Manager(fileURLToPath(import.meta.url));
  try { await startServer(mgr); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      // すでに起動している。版が違えば、計算中の古い版に「新しい版が待っている」と知らせる（勝手に止めたり入れ替えたりしない）
      try {
        const st = await (await fetch(url + 'api/state')).json() as { engine: string; commit: string };
        if (st.engine !== ENGINE_VERSION || st.commit !== COMMIT) {
          await fetch(url + 'api/notify-update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: ENGINE_VERSION, commit: COMMIT }) });
          console.log(`別の版（${st.engine}・${st.commit}）が計算中です。操作画面で「保存して終了」を押してから、もう一度このファイルで起動してください。`);
        } else console.log('すでに起動しています。操作画面を開きます：' + url);
      } catch { console.log('すでに起動しています。操作画面を開きます：' + url); }
      if (!args.has('--background')) openBrowser(url);
      process.exit(0);
    }
    throw e;
  }
  mgr.note(`起動：エンジン ${ENGINE_VERSION}（${COMMIT}）、コア ${os.cpus().length}、保存先 ${mgr.state.settings.outputDir}`);
  console.log(`\n🌍 EARTH TERRARIUM PC 計算エンジン（${ENGINE_VERSION}）\n\n  操作画面：${url}\n  （ブラウザを閉じても計算は続きます。このウィンドウを閉じると計算が止まります。止めるときは操作画面の「保存して終了」）\n`);
  if (!args.has('--background')) openBrowser(url);
  let byeing = false;
  const bye = async () => { if (byeing) return; byeing = true; console.log('\n保存して終了します…'); await mgr.stopAll(); process.exit(0); };
  // Windows：ウィンドウを閉じた（SIGHUP）・Ctrl+Break（SIGBREAK）・シャットダウンでも、できるだけ保存してから終わる（間に合わなければ、自動保存の最後の状態から続ける）
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) { try { process.on(sig, bye); } catch { /* その環境に無い合図 */ } }
}

const isEntry = typeof process !== 'undefined' && !!process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (!isMainThread && (workerData as { job?: unknown })?.job) void workerMain().finally(() => parentPort!.close());
else if (isMainThread && isEntry) main().catch(e => { log(`起動エラー：${(e as Error).stack ?? e}`, true); console.error('\n⛔ ' + (e as Error).message); process.exit(1); });
