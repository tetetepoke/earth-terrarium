/**
 * 起動の計測（チャッピーの「起動時の読み込みが非常に遅い」への調査）：保存のある地球を Dropbox から開くときの時間を、
 * 模擬の保存先（メモリ。1 回の通信に遅延を足す）で測る。本物の Dropbox・本番の保存には触れない。
 * 計るもの：保存の大きさ（生・64 KB のチャンクの数・同じ内容をまとめた数・圧縮後）、開く（見出し・コミット・チャンクの取得と展開）時間、復元（restore）の時間。
 * 使い方：npx vite-node scripts/startup-bench.mts [N=64] [steps=3] [遅延 ms の並び=0,150,400] [同時の取得数の並び=4,8,12,16] [429 にする同時の数=なし] [Retry-After ms=1000]
 * 429 の模擬（仮定）：取得中の数が指定の数を超えた通信に 429（Retry-After つき）を返す。本物の Dropbox の制限の値は公開されておらず未計測。
 * メモリの山：開く間 20 ms ごとに process.memoryUsage() の heapUsed + arrayBuffers を測り、開く前との差の最大を出す（Node.js の値。Safari とは違う）。
 * 結果は探索的な計測（この計算機の Node.js。iPhone の Safari の値ではない）。科学計算の結果は変えない。
 */
import { LongRun } from '../src/runner/long-run';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import { CHUNK_BYTES, planChunks, encodeChunk } from '../src/storage/cloud/chunks';
import { restore } from '../src/sim/history';
import { MemoryBackend } from '../tests/memory-backend';
import { CloudError } from '../src/storage/cloud/backend';
import type { WorldPayload } from '../src/storage/cloud/format';

const N = +(process.argv[2] ?? 64), steps = +(process.argv[3] ?? 3);
const delays = (process.argv[4] ?? '0,150,400').split(',').map(Number);
const concs = (process.argv[5] ?? '4,8,12,16').split(',').map(Number);
const rateLimitAbove = process.argv[6] ? Number(process.argv[6]) : Infinity, retryAfterMs = Number(process.argv[7] ?? 1000);
let t = performance.now();
const r = LongRun.create({ preset: 'prebiotic', seed: 'startup-bench', dtYears: 1e6, N, lambda: 1e-14 }, 'bench');
const tCreate = performance.now() - t;
t = performance.now();
for (let k = 0; k < steps; k++) r.step();
const tSteps = performance.now() - t;
const ck = r.checkpoint();
const payload: WorldPayload = {
  name: 'bench', worldlineId: ck.record.worldlineId, simTime: ck.record.simTime, record: ck.record, view: {},
  domains: { environment: { version: 1, fields: ck.fields }, life: { version: 1, fields: ck.life } }
};
const sum = (f: Record<string, { data: Uint8Array }>) => Object.values(f).reduce((s, x) => s + x.data.byteLength, 0);
const nChunks = (f: Record<string, { data: Uint8Array }>) => Object.values(f).reduce((s, x) => s + Math.max(1, Math.ceil(x.data.byteLength / CHUNK_BYTES)), 0);
const uniq = new Map<string, number>();
for (const f of [...Object.values(ck.fields), ...Object.values(ck.life)]) for (const p of await planChunks(f.data)) if (!uniq.has(p.hash)) uniq.set(p.hash, (await encodeChunk(p.bytes)).data.byteLength);

class SlowBackend extends MemoryBackend {
  delay = 0; calls = 0; inflight = 0; maxInflight = 0; limited = 0; limitAbove = Infinity;
  private wait() { this.calls++; return new Promise(res => setTimeout(res, this.delay)); }
  override async download(path: string) {
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try {
      await this.wait();
      if (this.inflight > this.limitAbove) { this.limited++; throw new CloudError('too many requests', 'rate_limit', retryAfterMs); }
      return await super.download(path);
    } finally { this.inflight--; }
  }
  override async metadata(path: string) { await this.wait(); return super.metadata(path); }
  override async upload(...a: Parameters<MemoryBackend['upload']>) { await this.wait(); return super.upload(...a); }
}
const b = new SlowBackend();
b.limitAbove = Infinity;
const noWait = { attempts: 4, sleep: async () => {}, random: () => 0 };
const e = new CloudSaveEngine({ deviceId: 'bench', deviceLabel: 'bench', retry: noWait });
e.setAutoSave(false); e.setBackend(b); e.setProvider(async () => payload);
t = performance.now(); await e.save('manual'); const tSave = performance.now() - t;
const id = (await e.listWorlds())[0].worldId;
const opens: Record<string, number>[] = [];
const mem = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
for (const c of concs) for (const d of delays) {
  b.delay = d; b.calls = 0; b.maxInflight = 0; b.limited = 0; b.limitAbove = rateLimitAbove;
  // 429 の模擬では本当に待つ（Retry-After）。再試行の回数は本番の既定（5 回）
  const e2 = new CloudSaveEngine({ deviceId: 'bench2', deviceLabel: 'bench2', retry: Number.isFinite(rateLimitAbove) ? { attempts: 5 } : noWait, readConcurrency: c });
  e2.setAutoSave(false); e2.setBackend(b);
  (globalThis as { gc?: () => void }).gc?.();
  const m0 = mem(); let peak = 0;
  const timer = setInterval(() => { peak = Math.max(peak, mem() - m0); }, 20);
  t = performance.now();
  let error: string | null = null;
  try { await e2.open(id, { takeOver: true }); } catch (err) { error = (err as Error).message; }
  const openMs = Math.round(performance.now() - t);
  clearInterval(timer); peak = Math.max(peak, mem() - m0);
  opens.push({ concurrency: c, delayMs: d, openMs, requests: b.calls, maxInflight: b.maxInflight, rateLimited: b.limited, finalLimit: e2.lastLoad?.finalLimit ?? -1, memPeakMB: +(peak / 1048576).toFixed(1), ...(error ? { error } : {}) } as Record<string, number>);
}
t = performance.now(); restore(structuredClone(ck.record), ck.fields); const tRestore = performance.now() - t;
console.log(JSON.stringify({
  N, steps, rateLimitAbove: Number.isFinite(rateLimitAbove) ? rateLimitAbove : null, retryAfterMs, simYears: ck.record.simTime / 3.15576e7, createMs: Math.round(tCreate), stepsMs: Math.round(tSteps), saveMs: Math.round(tSave), restoreMs: Math.round(tRestore),
  envBytes: sum(ck.fields), lifeBytes: sum(ck.life), chunks: nChunks(ck.fields) + nChunks(ck.life), uniqueChunks: uniq.size, storedBytes: [...uniq.values()].reduce((s, x) => s + x, 0), opens
}, null, 1));
