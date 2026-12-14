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
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { generateWorld, type WorldState } from '../src/sim/world';
import { PRESETS, presetById } from '../src/sim/planet';
import { failureReason } from '../src/sim/failure-reason';
import { errorWithin, firstBadError, fmtErr } from '../src/sim/error-within';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { newRecord, type HistoryEvent, type WorldlineRecord } from '../src/sim/history';
import { YEAR } from '../src/sim/constants';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import type { CloudBackend } from '../src/storage/cloud/backend';
import { DropboxBackend, type TokenSource } from '../src/storage/cloud/dropbox-client';
import { payloadFromWorld, recordTimeline, worldFromPayload } from '../src/storage/world-payload';
import { LifeEngine } from '../src/life/engine';
import { coupledStep } from '../src/runner/coupled-step';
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
/** 記録の書き込み先（テストで失敗を注入できるように差し替え可能）。S12.31：記録の失敗は計算・保存の成否に影響させない */
export const pcLogSink = {
  write(line: string) { fs.mkdirSync(configDir(), { recursive: true }); fs.appendFileSync(logPath(), `${new Date().toISOString()} ${line}\n`, 'utf8'); }
};
function log(line: string) {
  try { pcLogSink.write(line); } catch { /* 記録できなくても計算は続ける */ }
}

import { NodeDropboxAuth, type StoredToken } from './dropbox-node';
export { NodeDropboxAuth };

// ───────── 計算（1つの地球） ─────────
export interface JobStatus {
  name: string; worldId: string | null; simTime: number; target: number; rate: number; etaSec: number | null;
  state: 'starting' | 'running' | 'paused' | 'saving' | 'done' | 'error' | 'waiting-save';
  message: string; lastSavedAt: number | null; rssMB: number; checks: string;
}
type Control = { type: 'pause' } | { type: 'resume' } | { type: 'save' } | { type: 'quit' };

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export { errorWithin } from '../src/sim/error-within';
/** S12.30（チャッピー S12.29 項目3）：知らせ（onStatus）の例外。保存・計算の失敗と区別する */
export class NotifyError extends Error {
  /**
   * S12.32（チャッピー S12.31 項目1）：committed は「この知らせの直前に保存が確定していた」ことの記録（地球の ID・確定の時刻・保存の種類）。
   * 停止の知らせで「保存は確定、通知に失敗」と明示するために使う（確定前の知らせの失敗では undefined）
   */
  constructor(readonly cause0: unknown, readonly committed?: { worldId: string | null; savedAt: number; kind: string }) {
    super(`状態の知らせの失敗：${failureReason(cause0)}`); this.name = 'NotifyError';
  }
}

/** 数値の健康診断：温度・水・元素・エネルギー。問題があれば説明を返す */
export function healthCheck(sim: Simulation): string | null {
  const w = sim.world;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const t = w.surfaceTemperature[c];
    if (!Number.isFinite(t)) return `温度が数値でなくなりました（セル ${c}）`;
    if (t < 20 || t > 5000) return `温度が極端な値になりました（${Math.round(t)} K、セル ${c}）`;
  }
  const el = sim.minerals.initialized ? sim.minerals.conservationError() : 0;
  if (!errorWithin(el, 1e-6, true)) return `元素の総量がずれました（相対誤差 ${fmtErr(el, 2)}）`;
  const audit = sim.thermal.audit;
  // S12.29（チャッピー S12.28 項目2）：非有限値（NaN・∞）も異常として拒否する（以前は Number.isFinite で外していたので NaN の収支を見逃した）
  // S12.30：負の値（−∞ を含む）も拒否（errorWithin）
  if (audit && !errorWithin(audit.relativeError, 1e-2)) return `エネルギー収支がずれました（${fmtErr(audit.relativeError, 2)}）`;
  return null;
}

/** S12.27・S12.28：例外の理由（空にしない・文字列化の失敗でも例外を出さない）。実体は src/sim/failure-reason.ts（LongRun・Simulation と共通） */
export { failureReason };

export async function runJob(job: Job, cfg: PcConfig, auth: TokenSource | CloudBackend, onStatus: (s: JobStatus) => void, control: { next: () => Control | null }, onWorldId: (id: string) => void) {
  const tier = SPEEDS.find(s => s.id === job.speed) ?? SPEEDS.find(s => s.id === 'myr')!;
  const engine = new CloudSaveEngine({ deviceId: cfg.deviceId, deviceLabel: `PC計算（${os.hostname()}）`, isOnline: () => true });
  engine.setBackend('upload' in auth ? auth : new DropboxBackend(auth));
  engine.setAutoSave(false);
  const st: JobStatus = { name: job.name, worldId: job.worldId, simTime: 0, target: job.targetYears, rate: 0, etaSec: null, state: 'starting', message: '準備しています', lastSavedAt: null, rssMB: 0, checks: '' };
  // S12.30（チャッピー S12.29 項目3）：知らせ（onStatus）の例外は NotifyError に包む。保存の失敗（通信）と区別し、保存の catch で握りつぶさずに
  // runJob の catch（停止・close 1 回）へ送る（以前は保存の後の知らせの例外が「保存できませんでした」と誤って扱われえた）
  const emit = (p: Partial<JobStatus>) => {
    Object.assign(st, p); st.rssMB = Math.round(process.memoryUsage().rss / 1048576);
    try { onStatus({ ...st }); } catch (e) { throw new NotifyError(e); }
  };
  const passNotify = (e: unknown) => { if (e instanceof NotifyError) throw e; };
  /**
   * S12.32（チャッピー S12.31 項目1）：保存の失敗の言い方。保存の前の検査で止めた（broken が立った）ときは「保存しなかった」と断定できるが、
   * 通信の失敗は応答だけが失われて Dropbox では確定していることがあるので「確認できなかった（保存されたかどうかは不明）」と言う
   */
  const unsavedWords = (what: string, e: unknown, after: string) => broken !== null
    ? `保存の前の検査で異常が見つかったため${what}をしませんでした：${failureReason(e)}`
    : `${what}を確認できませんでした（保存されたかどうかは不明です。${after}）：${failureReason(e)}`;

  // S12.26（チャッピー S12.25 項目1）：刻みの途中の例外（生命 → 環境の交換の拒否など）で状態が壊れた理由。以後は保存しない（Dropbox には最後の正常な保存が残る）
  let broken: string | null = null;
  let closed = false;
  /**
   * close（保存先の印を外す）の失敗を黙って捨てない（S12.27）。S12.29：正常な終了の close も同じ経路にし（以前は .catch(() => {}) で黙殺）、
   * 失敗の知らせ（emit）そのものが例外でも、例外を外へ出さない（状態 st には残る）。
   * S12.30（チャッピー S12.29 項目3）：1 回だけ（closed）。runJob の finally で必ず呼ばれ、stopBroken などで先に呼ばれていれば何もしない
   */
  const closeAndReport = async (): Promise<string | null> => {
    if (closed) return null;
    closed = true;
    try { await engine.close(); return null; }
    catch (e) {
      const why = failureReason(e);
      try { log(`印の解除を確認できない：${job.name} ${why}`); } catch { /* 記録の失敗でも続ける */ }
      const msg = `${st.message}\n⚠️ 保存先の印（ロック）を外せたか確認できませんでした：${why}。印が残っていると、期限が切れるまで別の PC・iPhone からは「取り上げ」が必要です`;
      try { emit({ message: msg }); } catch { st.message = msg; }
      return why;
    }
  };
  // S12.30（チャッピー S12.29 項目3）：開く（印の取得）より後の全経路を 1 つの try/finally で管理する。
  // 予期しない例外（正常な経路の知らせ onStatus の例外・開く／復元の失敗など）でも、broken を先に立てて以後の保存（provider を含む）を拒否し、
  // finally で close（印の解除）を 1 回だけ試す。runJob は例外を外へ出さず、state = error の st を返す
  try {
    let world: WorldState, record: WorldlineRecord, lifeFields: Record<string, { type: string; data: Uint8Array }> | undefined, lifeVersion: number | undefined;
    if (job.worldId) {
      emit({ message: 'Dropbox から地球を読み込んでいます' });
      const r = await engine.open(job.worldId, { takeOver: true });
      ({ world, record, lifeFields, lifeVersion } = worldFromPayload(r.payload));
      log(`開いた：${job.name} ${job.worldId} #${r.seq} ${world.simTime} 年`);
    } else {
      const preset = presetById(job.preset) ?? PRESETS[0];
      // S12.26：プリセットの params の写しを渡す（以前は共有のプリセットの物体をそのまま渡し、計算が大気の組成・質量を書き換えると
      // 同じプロセスで次に作る地球の初期条件まで変わっていた。worker_threads は 1 つの地球につき 1 つなので配布版の計算は影響を受けないが、
      // 同じプロセスで続けて計算する検査では、対照と注入・再開の初期条件がずれていた）
      world = generateWorld(job.seed, structuredClone(preset.params));
      record = newRecord(world);
    }
    const sim = new Simulation(world);
    // 生命エンジン（Phase 2-1）：環境を読むだけの独立した計算。保存も別の領域（domains.life）
    // S12.20：保存の生命の領域の版を検証してから作る（以前は版を渡さず、Worker と違って checkFields を通していなかった）
    if (lifeFields) { const bad = LifeEngine.checkFields(world.grid.cellCount, lifeFields, lifeVersion); if (bad) throw new Error(`保存された生命のデータを復元できません：${bad}`); }
    const life = new LifeEngine(world.grid.cellCount, world.area, lifeFields);
    const events: HistoryEvent[] = [];
    // S12.29（チャッピー S12.28 項目2）：保存の前の検査。検査そのものの例外・非有限値（NaN の誤差）も異常として返す（fail-closed）。
    // 以前は save の中で healthCheck・conservationError を直接呼んでいたので、それが例外を投げると broken が立たず、lifeErr > 1e-6 は NaN を通した
    const preSaveCheck = (): string | null => {
      try {
        const h = healthCheck(sim);
        if (h) return h;
        // S12.30：2 つの誤差を別々に検査する（以前の Math.max(a, b) は a = −∞ を b で隠した）
        const lifeErr = firstBadError([life.conservationError(), life.bio.conservationError()], 1e-6);
        if (lifeErr !== null) return `生命エンジンの元素の保存の誤差 ${fmtErr(lifeErr, 1)}`;
        return null;
      } catch (e) { return `検査の例外：${failureReason(e)}`; }
    };
    /** 検査が異常なら broken を立てて例外。save と provider（close の中の保留中の保存など、provider が呼ばれる全経路）の両方で使う */
    const guardSave = () => {
      if (broken !== null) throw new Error(`状態が壊れているので保存しません：${broken}`);
      const bad = preSaveCheck();
      if (bad) { broken = `保存の前の検査の異常：${bad}`; throw new Error(`異常な状態なので保存しません：${bad}`); }
    };
    engine.setProvider(async () => {
      guardSave();
      recordTimeline(record, sim, events.splice(0));
      return payloadFromWorld(job.name, record, world, { presetId: job.preset, speed: null, pc: { engine: ENGINE_VERSION, host: os.hostname() } }, life.encode());
    });
    let saves = 0;
    // S12.27（チャッピー S12.26 項目1）：失敗で止まるときの close（保存先の印を外す）の失敗を黙って捨てない。印が残っているかもしれないことを知らせる
    // S12.28（チャッピー S12.27 項目2）：失敗で止まる経路（刻みの例外・健康診断の異常・保存の前の検査の異常）はすべて stopBroken を通す。
    // broken は理由を作る前に（固定の文字列で）立て、理由の文字列化・記録・知らせ・close（印の解除）・保留中の保存の provider の呼び出しの
    // どれが失敗しても、以後の保存（provider・save）は拒否される。印の取り上げ（takeOver）は自動では行わない
    const stopBroken = async (why: () => string, head: string, note = 'Dropbox の最後の保存は正常な状態です') => {
      broken = '計算の異常（理由を確定する前）';
      let r: string;
      try { r = why(); } catch (e) { r = `理由を確定できない異常（${failureReason(e)}）`; }
      broken = r && r.trim() ? r : '理由の無い異常';
      try { log(`停止：${job.name} ${world.simTime} 年 ${broken}`); } catch { /* 記録の失敗でも止める */ }
      // S12.29（チャッピー S12.28 項目2）：知らせ（onStatus）が例外を投げても close（印の解除）を必ず試す。st は emit の中で先に更新される
      try { emit({ state: 'error', message: `${head}（${note}）：${broken}` }); }
      catch (e) { try { log(`停止の知らせの失敗：${job.name} ${failureReason(e)}`); } catch { /* 記録の失敗でも続ける */ } }
      finally { await closeAndReport(); }
      return st;
    };
    const save = async (kind: 'auto' | 'manual' | 'snapshot', label?: string) => {
      // 保存は刻みの間（環境と生命の結合の区切りの上）でだけ呼ばれる。まとめて進める生命の時間は無い（S12.19）
      // S12.28（チャッピー S12.27 項目2）：保存の前の検査で見つかった異常も broken にする（以後の保存・続きの計算をしない。刻みの繰り返しの先頭で止める）
      // S12.29：検査の例外・NaN も異常（guardSave）。provider の中でもう一度同じ検査をする
      guardSave();
      emit({ state: 'saving', message: 'Dropbox に保存しています' });
      engine.markDirty();
      await engine.save(kind, label);
      // S12.31（チャッピー S12.30 項目1）：ここで保存は確定した。確定の記録（worldId・lastSavedAt・回数）を先に済ませ、
      // その後の通知（onWorldId・onStatus）と記録（log）の例外はすべて NotifyError に包む。保存の catch はこれを通信の失敗として扱わない
      // （以前は onWorldId の例外が素の例外のまま出て、確定済みの保存が「保存できませんでした」と扱われえた）
      saves++;
      const newId = !job.worldId && engine.currentWorldId ? engine.currentWorldId : null;
      if (newId) { job.worldId = newId; st.worldId = newId; }
      st.lastSavedAt = Date.now();
      const kindWords = kind === 'snapshot' ? 'スナップショット' : kind === 'manual' ? '手動' : '自動';
      // S12.32（チャッピー S12.31 項目1）：確定の後の知らせの失敗には確定の記録（ID・時刻）を付ける（停止の知らせで「保存は確定」と明示する）
      const committed = { worldId: job.worldId, savedAt: st.lastSavedAt, kind: kindWords };
      try {
        if (newId) onWorldId(newId);
        emit({ message: `保存しました（${kindWords}）` });
        log(`保存：${job.name} ${world.simTime} 年 ${kind}`);
      } catch (e) { throw new NotifyError(e instanceof NotifyError ? e.cause0 : e, committed); }
    };
    // S12.30（チャッピー S12.29 項目3）：開始時の保存の検査の異常は stopBroken（以前は broken を立てて例外が runJob の外へ抜けた）。
    // 通信の失敗は、まだ Dropbox に何も無いことを知らせて止める（印は取っていないが、finally の close は 1 回だけ試す）
    if (!job.worldId) {
      try { await save('manual', 'PC 計算の開始'); }
      catch (e) {
        passNotify(e);
        if (broken !== null) { const b = broken; return stopBroken(() => b, '開始時の保存の前の検査で異常が見つかったため、保存せずに停止しました', 'Dropbox にはまだ保存していません'); }
        // S12.31（チャッピー S12.30 項目1）：送信が Dropbox に届いた後で応答だけが失われることがあるので、保存の有無を断定しない
        // S12.32（チャッピー S12.31 項目1）：もう一度始める前に一覧で照合するよう促す（応答の喪失で確定していた場合、新しく始めると同じ地球が 2 つできる）。
        // 自動の再試行はしない（冪等性・確定状態の照合を確認するまで）
        emit({ state: 'error', message: `最初の保存を確認できなかったため停止しました（Dropbox に保存されたかどうかは確認できていません。もう一度始める前に地球の一覧で「${job.name}」が作られていないか確かめてください。作られていれば、新しく始めずにそれを開いて続けてください（新しく始めると同じ地球が 2 つできます））：${failureReason(e)}` });
        return st;
      }
    }

    const stepYears = tier.dt / YEAR;
    let paused = false, quit = false, lastSave = Date.now(), unsavedSince: number | null = null;
    let window0 = { t: Date.now(), sim: world.simTime };
    const memLimit = cfg.memoryMB * 1048576;
    const duty = Math.min(1, Math.max(0.01, cfg.cpuPercent / 100));
    emit({ state: 'running', message: '計算しています', simTime: world.simTime });
    while (!quit && world.simTime < job.targetYears) {
      if (broken !== null) { const b = broken; return stopBroken(() => b, '計算の異常のため保存せずに停止しました'); }
      for (let c = control.next(); c; c = control.next()) {
        if (c.type === 'pause') { paused = true; emit({ state: 'paused', message: '一時停止中（p で再開）' }); }
        else if (c.type === 'resume') { paused = false; emit({ state: 'running', message: '計算しています' }); }
        else if (c.type === 'save') {
          // S12.32（チャッピー S12.31 項目1）：通信の失敗は「保存できなかった」と断定しない（応答だけ失われ、Dropbox では確定していることがある）。
          // 保存の後は状態（saving）を元に戻す（以前は手動保存の後も saving のままだった）
          try { await save('manual', 'PC から手動で保存'); lastSave = Date.now(); emit({ state: paused ? 'paused' : 'running' }); }
          catch (e) { passNotify(e); emit({ state: paused ? 'paused' : 'running', message: unsavedWords('手動保存', e, '次の保存で同じ地球に上書きされます') }); }
        }
        else if (c.type === 'quit') quit = true;
      }
      if (quit) break;
      // S12.28：操作（手動保存）の保存の前の検査で異常が見つかったら、次の刻みへ進まずに止める
      if (broken !== null) { const b = broken; return stopBroken(() => b, '計算の異常のため保存せずに停止しました'); }
      if (paused) { await sleep(400); continue; }
      // 計算（1刻み）と休み（CPU の上限）
      const t0 = performance.now();
      // 環境と生命の結合の 1 刻み（アプリの Worker・長期計算と同じ関数。S12.19：生命の区切りは計算の時刻で決まり、実時間・保存の時期によらない）
      // S12.26：刻みの途中で例外が出たら（生命の状態は先に進み、環境への交換は拒否された、など）、この状態は続き・保存に使わない。
      // 保存せずに保存先の印を外して止める（以前は例外が runJob の外へ抜け、印を外さずに終わっていた）。続きは最後の正常な保存から開く
      try { coupledStep(sim, life, tier.dt, !!tier.geo); }
      catch (e) {
        // S12.27（チャッピー S12.26 項目1）：理由が空の例外（message = ''）でも保存を禁止する（以前は if (broken) で判定していたので、空文字だと保存できた）
        return stopBroken(() => failureReason(e), '計算の途中で失敗したため、保存せずに停止しました');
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
        // S12.28（チャッピー S12.27 項目2）：以前は broken を立てずに close していた（close が保留中の保存を待つ間に provider が呼ばれると異常な状態を保存しえた）。
        // 健康診断そのものの例外も同じ経路で止める
        let bad: string | null;
        try { bad = healthCheck(sim); } catch (e) { bad = `健康診断の例外：${failureReason(e)}`; }
        if (bad) { const b = bad; return stopBroken(() => b, '計算の異常のため安全に停止しました'); }
        st.checks = `正常（${new Date().toLocaleTimeString()}）`;
      }
      // メモリ
      const rss = process.memoryUsage().rss;
      if (rss > memLimit) {
        // S12.32（チャッピー S12.31 項目1）：以前は保存の前に「保存して一時停止しました」と知らせ、保存の失敗も黙っていた。保存の結果を見てから知らせる
        const head = `メモリが上限（${cfg.memoryMB} MB）を超えたため一時停止しました`;
        emit({ state: 'paused', message: `${head}（保存しています）` });
        log(`メモリ：${Math.round(rss / 1048576)} MB`);
        try { await save('manual', 'メモリの上限による一時停止'); lastSave = Date.now(); emit({ state: 'paused', message: `${head}（保存しました）` }); }
        catch (e) { passNotify(e); emit({ state: 'paused', message: `${head}。${unsavedWords('保存', e, '再開すると次の自動保存で再び保存します')}` }); }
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
          passNotify(e);
          unsavedSince ??= lastSave;
          lastSave = Date.now() - cfg.autosaveMinutes * 60000 + 60000; // 1分後にもう一度
          const unsavedMin = (Date.now() - unsavedSince) / 60000;
          const why = failureReason(e);
          log(`保存の失敗：${why}`);
          if (unsavedMin > cfg.maxUnsavedMinutes) {
            emit({ state: 'waiting-save', message: `Dropbox への保存を ${Math.round(unsavedMin)} 分確認できていないため、計算を止めて保存を待っています：${why}` });
            // 保存できるまで計算しない（未保存の計算が増えすぎないように）
            while (!quit && broken === null) {
              await sleep(60000);
              try { await save('auto'); unsavedSince = null; lastSave = Date.now(); break; } catch (e) { passNotify(e); /* 次の1分 */ }
              const c = control.next(); if (c?.type === 'quit') quit = true;
            }
            if (broken === null) emit({ state: 'running', message: '保存できたので計算を再開しました' });
          } else emit({ state: 'running', message: unsavedWords('自動保存', e, '1分後に再試行します') });
        }
      }
      emit({ simTime: world.simTime });
    }
    if (broken !== null) { const b = broken; return stopBroken(() => b, '計算の異常のため保存せずに停止しました'); }
    // S12.30（チャッピー S12.29 項目3）：最後の保存の通信の失敗を done で上書きしない（以前は警告の直後に「目標の年代まで計算しました」で消えた）。
    // 状態は error、Dropbox に残っているのは前回の保存までであることを知らせる。close は保留中の保存をしない（engine.close は進行中の保存を待つだけ）
    let finalSaveError: string | null = null;
    try { await save('manual', world.simTime >= job.targetYears ? '目標の年代まで計算しました' : 'PC 計算を終了'); } catch (e) { passNotify(e); finalSaveError = failureReason(e); }
    if (broken !== null) { const b = broken; return stopBroken(() => b, '最後の保存の前の検査で異常が見つかったため、保存せずに停止しました'); }
    if (finalSaveError !== null) {
      // S12.31（チャッピー S12.30 項目1）：応答の喪失（Dropbox では確定済み）がありうるので「前回の保存まで」と断定しない
      const last = st.lastSavedAt !== null ? `${new Date(st.lastSavedAt).toLocaleString()} の保存` : '前回の保存';
      emit({ state: 'error', message: `計算は ${yearsWords(world.simTime)} まで進みましたが、最後の保存を確認できませんでした（Dropbox に残っているのは${last}か、今回の保存です。開き直して確認してください）：${finalSaveError}` });
      return st;
    }
    // S12.29：正常な終了でも close の失敗を知らせる（state は done のまま、message に警告を足す）
    emit({ state: 'done', message: world.simTime >= job.targetYears ? '目標の年代まで計算しました' : '終了しました' });
    await closeAndReport();
    return st;
  } catch (e) {
    if (broken === null) broken = `予期しない例外：${failureReason(e)}`;
    try { log(`停止：${job.name} ${broken}`); } catch { /* 記録の失敗でも止める */ }
    // S12.32（チャッピー S12.31 項目1）：保存の確定の直後の知らせ・記録の失敗なら「保存は確定、通知に失敗」と明示し、地球の ID・確定の時刻を示す
    const c = e instanceof NotifyError ? e.committed : undefined;
    const msg = c
      ? `${c.kind}の保存は確定しました（地球の ID：${c.worldId ?? '不明'}、確定：${new Date(c.savedAt).toLocaleString()}）。その後の状態の知らせ・記録に失敗したため停止しました（この後は保存していません）：${broken}`
      : `エラーで停止しました（この後は保存していません。Dropbox には${st.lastSavedAt !== null ? ` ${new Date(st.lastSavedAt).toLocaleString()} に確定した保存か、それより後の確認できなかった保存` : '最後の正常な保存'}が残ります）：${broken}`;
    try { emit({ state: 'error', message: msg }); } catch { st.state = 'error'; st.message = msg; }
    return st;
  } finally {
    await closeAndReport();
  }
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
  let auth = args.has('--reconnect') ? null : NodeDropboxAuth.load(tokenPath());
  if (!auth) auth = await NodeDropboxAuth.connect(cfg.appKey, ask, tokenPath());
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
    wk.on('error', e => { log(`スレッドのエラー：${e.stack ?? e}`); statuses.set(i, { ...(statuses.get(i) as JobStatus), state: 'error', message: `エラーで停止しました：${failureReason(e)}` }); });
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
  const auth = new NodeDropboxAuth(token, tokenPath());
  const queue: Control[] = [];
  parentPort!.on('message', (m: Control) => queue.push(m));
  try {
    await runJob(job, cfg, auth, s => parentPort!.postMessage({ type: 'status', status: s }), { next: () => queue.shift() ?? null }, id => parentPort!.postMessage({ type: 'worldId', worldId: id }));
  } catch (e) {
    log(`停止：${(e as Error).stack ?? e}`);
    parentPort!.postMessage({ type: 'status', status: { name: job.name, worldId: job.worldId, simTime: 0, target: job.targetYears, rate: 0, etaSec: null, state: 'error', message: `エラーで停止しました：${failureReason(e)}`, lastSavedAt: null, rssMB: 0, checks: '' } });
  }
  process.exit(0);
}

const isEntry = typeof process !== 'undefined' && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (!isMainThread) void workerMain();
else if (isEntry) main().catch(e => { log(`起動エラー：${(e as Error).stack ?? e}`); console.error('\n⛔ ' + (e as Error).message); process.exit(1); });
