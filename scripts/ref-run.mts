/**
 * 参照計算（統合・除去なしの動的容量）の小規模実証（Phase 2-12A S12.4、チャッピーの容量診断レビュー項目1 (A)）。
 * 使い方：npx vite-node scripts/ref-run.mts -- [刻みの上限 60] [種 cap-a,cap-b,cap-c,cap-d] [N 8] [容量の上限 4096] [出力 JSON]
 *
 * 種ごとに、生命誕生前の惑星（刻み 100 万年・Λ 1e-14）を
 *   (R) 参照計算：系統をまとめず・除かず、満杯で容量を倍に。上限に達したら止める（ReferenceStop：直前の刻みの状態に戻す）
 *   (F) 固定の容量 32 の計算（いまの本番の計算）
 * で、R が止まった刻み（または刻みの上限）まで進め、刻みごとの生データを記録する。
 * これは探索的な実証で、収束・同等性の判定はしない（判定の基準は docs/LIFE_ENGINE.md §49.1e に、次の計算の前に記録した）。
 * 時間・メモリは測った値で、系統の数や容量に比例するとは仮定しない。
 */
import { writeFileSync } from 'node:fs';
import { LongRun, ReferenceStop } from '../src/runner/long-run';
import { METABOLISMS } from '../src/life/biosphere';

const maxSteps = Number(process.argv[2] ?? 60);
const seeds = (process.argv[3] ?? 'cap-a,cap-b,cap-c,cap-d').split(',');
const N = Number(process.argv[4] ?? 8);
const capLimit = Number(process.argv[5] ?? 4096);
const out = process.argv[6];

type Series = { t: number[]; biomass: number[]; lineages: number[]; cap: number[]; registry: number[]; born: number[]; extinctNatural: number[]; extinctCompute: number[]; full: number[]; modeFrac: number[][]; o2: number[]; ch4: number[]; ms: number[]; rssMB: number[]; heapMB: number[]; arrayBuffersMB: number[]; error: number[] };
const newSeries = (): Series => ({ t: [], biomass: [], lineages: [], cap: [], registry: [], born: [], extinctNatural: [], extinctCompute: [], full: [], modeFrac: [], o2: [], ch4: [], ms: [], rssMB: [], heapMB: [], arrayBuffersMB: [], error: [] });

function record(r: LongRun, S: Series, ms: number) {
  const b = r.life.bio, s = b.summary(false), m = r.metrics(), mu = process.memoryUsage();
  const tot = s.byMode.reduce((a, v) => a + v, 0);
  S.t.push(m.t); S.biomass.push(s.biomass); S.lineages.push(s.lineages); S.cap.push(b.cap); S.registry.push(b.regCount); S.born.push(s.born);
  S.extinctNatural.push(s.extinctNatural); S.extinctCompute.push(s.extinctCompute); S.full.push(s.cap.full);
  S.modeFrac.push(s.byMode.map(v => tot > 0 ? v / tot : 0)); S.o2.push(m.o2); S.ch4.push(m.ch4); S.ms.push(ms);
  S.rssMB.push(mu.rss / 1e6); S.heapMB.push(mu.heapUsed / 1e6); S.arrayBuffersMB.push(mu.arrayBuffers / 1e6);
  S.error.push(Math.max(b.conservationError(), r.life.conservationError())); // 生物圏・生命エンジンの元素の保存の誤差（相対）
  const h = r.health(); if (h) throw new Error(`異常：${h}`);
}

const results: { seed: string; stoppedAt: number | null; stopReason: string | null; steps: number; ref: Series; fixed: Series; refSeconds: number; fixedSeconds: number }[] = [];
for (const seed of seeds) {
  const base = { preset: 'prebiotic', seed, dtYears: 1e6, N, lambda: 1e-14 };
  const R = LongRun.create({ ...base, reference: true, refCapLimit: capLimit }, 'ref-run');
  const ref = newSeries();
  let stoppedAt: number | null = null, stopReason: string | null = null;
  const t0 = Date.now();
  for (let k = 0; k < maxSteps; k++) {
    const t1 = performance.now();
    try { R.step(); } catch (err) {
      if (!(err instanceof ReferenceStop)) throw err;
      stoppedAt = err.step; stopReason = err.cause.message;
      // 直前の刻みの状態に戻せることを確かめる（戻した状態の生物圏の系統の数・刻み）
      const back = LongRun.restore(err.checkpoint, 'ref-run');
      if (back.steps !== k || back.life.bio.alive !== ref.lineages[ref.lineages.length - 1]) throw new Error('戻した状態が直前の刻みと合いません');
      break;
    }
    record(R, ref, performance.now() - t1);
  }
  const refSeconds = (Date.now() - t0) / 1000;
  const steps = ref.t.length;
  const F = LongRun.create(base, 'ref-run'), fixed = newSeries();
  const t2 = Date.now();
  for (let k = 0; k < steps; k++) { const t1 = performance.now(); F.step(); record(F, fixed, performance.now() - t1); }
  const fixedSeconds = (Date.now() - t2) / 1000;
  results.push({ seed, stoppedAt, stopReason, steps, ref, fixed, refSeconds, fixedSeconds });
  const last = (S: Series) => S.t.length - 1;
  const fr = (S: Series) => S.modeFrac[last(S)].map((v, m) => v >= 0.01 ? `${METABOLISMS[m].short} ${(100 * v).toFixed(0)}%` : '').filter(Boolean).join('・');
  console.log(`種 ${seed}：参照計算は ${stoppedAt === null ? `${steps} 刻みまで止まらず` : `${stoppedAt + 1} 刻み目で上限に達して停止（${steps} 刻みまでの状態を使う）`}・${refSeconds.toFixed(0)} 秒・最大 RSS ${Math.max(...ref.rssMB).toFixed(0)} MB`);
  if (steps > 0) {
    const a = last(ref), b = last(fixed);
    console.log(`  ${steps} 刻み目：参照 生物量 ${ref.biomass[a].toExponential(2)}・系統 ${ref.lineages[a]}（容量 ${ref.cap[a]}・記録 ${ref.registry[a]}）・自然の絶滅 ${ref.extinctNatural[a]}・計算の都合 ${ref.extinctCompute[a]}・${fr(ref)}・O₂ ${ref.o2[a].toExponential(2)}・CH₄ ${ref.ch4[a].toExponential(2)}・元素誤差 ${ref.error[a].toExponential(1)}`);
    console.log(`           固定32 生物量 ${fixed.biomass[b].toExponential(2)}・系統 ${fixed.lineages[b]}・自然の絶滅 ${fixed.extinctNatural[b]}・計算の都合 ${fixed.extinctCompute[b]}・作れず ${fixed.full[b]}・${fr(fixed)}・O₂ ${fixed.o2[b].toExponential(2)}・CH₄ ${fixed.ch4[b].toExponential(2)}・${fixedSeconds.toFixed(0)} 秒`);
  }
}
if (out) writeFileSync(out, JSON.stringify({ maxSteps, seeds, N, capLimit, results }, null, 1));
