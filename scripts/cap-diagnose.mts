/**
 * 系統の容量（同時に計算する系統の数）の診断（Phase 2-12A S12.3、チャッピーの S12.2 再レビュー項目1）。
 * 使い方：npx vite-node scripts/cap-diagnose.mts -- [刻みの数 60] [容量 32,64,128,256] [種 cap-a,cap-b,cap-c] [N 8] [出力 JSON]
 * 同じ長期計算（生命誕生前の惑星・刻み 100 万年・Λ 1e-14）を、容量だけを変えて複数の種で比べる。
 *
 * 事前に決めた収束の基準（結果を見る前に決め、docs/LIFE_ENGINE.md §49.1d に記録）：容量 k と 2k の組で、すべての種について
 *   (a) 新しい系統を作れなかった回数・容量で除いた回数・計算の都合でまとめた回数が、どちらの容量でも 0
 *       （容量が一度も満杯にならなければ、それより大きい容量は同じ乱数の道筋で同じ結果になる＝厳密に収束）
 *   または、満杯になる場合は (b) すべてを満たす：
 *   (b1) 全球の生物量の相対差の中央値 ≤ 10%
 *   (b2) 代謝の型ごとの生物量の割合の差（種の平均）の最大 ≤ 0.05
 *   (b3) 生物量の割合 10⁻³ 以上の代謝の型の集合が、半数以上の種で同じ
 *   (b4) 大気の O₂・CH₄ のモル分率の相対差の中央値 ≤ 10%（10⁻¹² 未満は 0 とみなす）
 * どれかを満たさなければ「未収束」と報告する。この基準は仮の許容差で、科学的な同等性一般を保証しない。
 * (c) 種の集団としての比較（1 種・10 刻みの試しの計算を見た後に足した参考の指標。判定には使わない）：log₁₀ 生物量の種の平均の差と、その標準誤差
 *     （容量を変えると乱数の使われ方が変わり、別の種と同じように道筋が分かれるため、種ごとの差は道筋のばらつきを含む）
 * 種を分けて並列に計算したとき：npx vite-node scripts/cap-diagnose.mts -- combine 出力1.json 出力2.json … [-o 合わせた出力.json]
 *   （S12.4：刻みの数・N・種と容量の組の重複・欠損を確かめ、合わない入力はエラー。以前は steps = 0 と書いていた）
 * S12.4：各行に刻みごとの生データ（生物量・系統の数・RSS・ArrayBuffer）と、ヒープ・RSS・ArrayBuffer の最大を記録する（以前はヒープだけ）。
 * 注意：docs/data/cap-diagnose-S12.3.json は occupancy・cellsPerLineage を足す前の版のスクリプトの出力で、その2つの値を含まない
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { LongRun } from '../src/runner/long-run';
import { METABOLISMS, Biosphere } from '../src/life/biosphere';

const combine = process.argv[2] === 'combine';
let steps = combine ? -1 : Number(process.argv[2] ?? 60);
const caps = (process.argv[3] ?? '32,64,128,256').split(',').map(Number);
const seeds = (process.argv[4] ?? 'cap-a,cap-b,cap-c').split(',');
let N = combine ? -1 : Number(process.argv[5] ?? 8);
const oi = process.argv.indexOf('-o');
const out = combine ? (oi > 0 ? process.argv[oi + 1] : undefined) : process.argv[6];

type Row = {
  cap: number; seed: string; biomass: number; modeBio: number[]; linMode: number[]; lineages: number; maxLineages: number; shannon: number;
  occupancy: number; cellsPerLineage: number; extinctNatural: number; merges: number; drops: number; full: number; born: number; o2: number; ch4: number; error: number; seconds: number; bioBytes: number; heapMB: number;
  /** S12.4：ヒープ・RSS・ArrayBuffer の最大（MB。刻みごとに測る。同じプロセスで前の計算の分が残ることがあるので、RSS は上限の目安） */
  peak?: { heapMB: number; rssMB: number; arrayBuffersMB: number };
  /** S12.4：刻みごとの生データ */
  series?: { biomass: number[]; lineages: number[]; rssMB: number[]; arrayBuffersMB: number[] };
  /** S12.4：満杯のときの枠の探索（まとめる組の全ペア探索など）にかかった時間と回数 */
  slotSeconds?: number; slotCalls?: number;
};
const rows: Row[] = [];
if (combine) {
  seeds.length = 0; caps.length = 0;
  const files = process.argv.slice(3).filter((f, i, a) => f !== '-o' && a[i - 1] !== '-o');
  for (const f of files) {
    const d = JSON.parse(readFileSync(f, 'utf8'));
    // 入力条件が同じか（刻みの数・N）。違うものを混ぜない
    if (!(d.steps > 0) || !(d.N > 0)) throw new Error(`${f}：刻みの数・N の記録がありません`);
    if (steps < 0) { steps = d.steps; N = d.N; } else if (d.steps !== steps || d.N !== N) throw new Error(`${f}：刻みの数 ${d.steps}・N ${d.N} が他の入力（${steps}・${N}）と違います`);
    for (const r of d.rows as Row[]) {
      if (rows.some(x => x.seed === r.seed && x.cap === r.cap)) throw new Error(`${f}：種 ${r.seed}・容量 ${r.cap} が重複しています`);
      rows.push(r); if (!seeds.includes(r.seed)) seeds.push(r.seed); if (!caps.includes(r.cap)) caps.push(r.cap);
    }
  }
  caps.sort((a, b) => a - b);
  const miss = seeds.flatMap(s => caps.filter(k => !rows.some(r => r.seed === s && r.cap === k)).map(k => `${s}・${k}`));
  if (miss.length) throw new Error(`種と容量の組が欠けています：${miss.join('、')}`);
}
for (const seed of combine ? [] : seeds) for (const cap of caps) {
  const t0 = Date.now();
  Biosphere.prof.slot = 0; Biosphere.prof.slotCalls = 0;
  const r = LongRun.create({ preset: 'prebiotic', seed, dtYears: 1e6, N, lambda: 1e-14, lineageCap: cap }, 'diag');
  const bio = r.life.bio;
  let maxLin = 0;
  const peak = { heapMB: 0, rssMB: 0, arrayBuffersMB: 0 }, series = { biomass: [] as number[], lineages: [] as number[], rssMB: [] as number[], arrayBuffersMB: [] as number[] };
  for (let k = 0; k < steps; k++) {
    r.step(); maxLin = Math.max(maxLin, bio.alive);
    const mu = process.memoryUsage();
    peak.heapMB = Math.max(peak.heapMB, mu.heapUsed / 1e6); peak.rssMB = Math.max(peak.rssMB, mu.rss / 1e6); peak.arrayBuffersMB = Math.max(peak.arrayBuffersMB, mu.arrayBuffers / 1e6);
    series.biomass.push(bio.summary(false).biomass); series.lineages.push(bio.alive); series.rssMB.push(mu.rss / 1e6); series.arrayBuffersMB.push(mu.arrayBuffers / 1e6);
  }
  const s = bio.summary(true), m = r.metrics();
  // 系統ごとの全球の量からシャノンの多様性 H = −Σ p ln p
  const tot = bio.totals(); let T = 0; for (let j = 0; j < bio.cap; j++) if (bio.slot[j] >= 0) T += tot[j];
  let H = 0; for (let j = 0; j < bio.cap; j++) if (bio.slot[j] >= 0 && tot[j] > 0) { const p = tot[j] / T; H -= p * Math.log(p); }
  // 疎な保存の見積もり：セル×系統の配列のうち 0 でない（層・セル・系統）の割合と、系統あたりの（層・セル）の数の中央値
  let nz = 0, tot2 = 0; const per: number[] = [];
  for (const L of bio.layers) for (let i = 0; i < L.bio.length; i++) { tot2++; if (L.bio[i] > 0) nz++; }
  for (let j = 0; j < bio.cap; j++) if (bio.slot[j] >= 0) { let k = 0; for (const L of bio.layers) for (let c = 0; c < bio.n; c++) if (L.bio[c * bio.cap + j] > 0) k++; per.push(k); }
  per.sort((a, b) => a - b);
  const bioBytes = bio.layers.reduce((a, L) => a + L.bio.byteLength + L.growth.byteLength + L.fit.byteLength, 0);
  const row: Row = {
    cap, seed, biomass: s.biomass, modeBio: s.byMode.slice(), linMode: s.linMode.slice(), lineages: s.lineages, maxLineages: maxLin, shannon: H, occupancy: nz / tot2, cellsPerLineage: per.length ? per[per.length >> 1] : 0,
    extinctNatural: s.extinctNatural, merges: s.cap.merges, drops: s.cap.drops, full: s.cap.full, born: s.born,
    o2: m.o2, ch4: m.ch4, error: s.error, seconds: (Date.now() - t0) / 1000, bioBytes, heapMB: process.memoryUsage().heapUsed / 1e6, peak, series,
    slotSeconds: Biosphere.prof.slot / 1000, slotCalls: Biosphere.prof.slotCalls
  };
  rows.push(row);
  console.log(`種 ${seed}・容量 ${cap}：生物量 ${row.biomass.toExponential(3)}・系統 ${row.lineages}（最大 ${maxLin}）・H ${H.toFixed(2)}・自然の絶滅 ${row.extinctNatural}・まとめた ${row.merges}・除いた ${row.drops}・作れなかった ${row.full}・O₂ ${row.o2.toExponential(2)}・CH₄ ${row.ch4.toExponential(2)}・代謝の型ごとの系統 [${row.linMode.join(',')}]・元素の誤差 ${row.error.toExponential(1)}・${row.seconds.toFixed(0)} 秒（うち満杯の枠の探索 ${(row.slotSeconds ?? 0).toFixed(1)} 秒・${row.slotCalls} 回）・最大 RSS ${row.peak!.rssMB.toFixed(0)} MB・ArrayBuffer ${row.peak!.arrayBuffersMB.toFixed(0)} MB・セル×系統の配列 ${(bioBytes / 1e6).toFixed(1)} MB（0 でない割合 ${(row.occupancy * 100).toFixed(1)}%・系統あたりの層×セルの中央値 ${row.cellsPerLineage}／${3 * bio.n}）`);
}

const med = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? (b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2) : NaN; };
const rel = (a: number, b: number) => { const x = Math.abs(a) < 1e-12 ? 0 : a, y = Math.abs(b) < 1e-12 ? 0 : b; return x === y ? 0 : Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y)); };
const frac = (r: Row) => { const t = r.modeBio.reduce((a, b) => a + b, 0); return r.modeBio.map(v => t > 0 ? v / t : 0); };
const verdicts: { k: number; k2: number; exact: boolean; bioRel: number; modeDiff: number; sameModes: number; o2Rel: number; ch4Rel: number; converged: boolean }[] = [];
for (let i = 0; i + 1 < caps.length; i++) {
  const k = caps[i], k2 = caps[i + 1];
  const A = seeds.map(s => rows.find(r => r.seed === s && r.cap === k)!), B = seeds.map(s => rows.find(r => r.seed === s && r.cap === k2)!);
  const exact = [...A, ...B].every(r => r.full === 0 && r.drops === 0 && r.merges === 0);
  const bioRel = med(A.map((a, x) => rel(a.biomass, B[x].biomass)));
  const fa = A.map(frac), fb = B.map(frac);
  let modeDiff = 0; for (let m = 0; m < METABOLISMS.length; m++) { const ma = fa.reduce((s, f) => s + f[m], 0) / fa.length, mb = fb.reduce((s, f) => s + f[m], 0) / fb.length; modeDiff = Math.max(modeDiff, Math.abs(ma - mb)); }
  const set = (f: number[]) => f.map((v, m) => v >= 1e-3 ? m : -1).filter(m => m >= 0).join(',');
  const sameModes = fa.filter((f, x) => set(f) === set(fb[x])).length / fa.length;
  const o2Rel = med(A.map((a, x) => rel(a.o2, B[x].o2))), ch4Rel = med(A.map((a, x) => rel(a.ch4, B[x].ch4)));
  const converged = exact || (bioRel <= 0.10 && modeDiff <= 0.05 && sameModes >= 0.5 && o2Rel <= 0.10 && ch4Rel <= 0.10);
  verdicts.push({ k, k2, exact, bioRel, modeDiff, sameModes, o2Rel, ch4Rel, converged });
  const lg = (x: Row[]) => x.map(r => Math.log10(Math.max(1, r.biomass)));
  const la = lg(A), lb = lg(B), d = la.map((v, x) => lb[x] - v), md = d.reduce((a, b) => a + b, 0) / d.length;
  const se = d.length > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - md) ** 2, 0) / (d.length - 1) / d.length) : NaN;
  console.log(`  (c) 参考：log₁₀ 生物量の差の平均 ${md.toFixed(2)}（標準誤差 ${se.toFixed(2)}、種 ${d.length}）・作れなかった回数の平均 ${(A.reduce((a, r) => a + r.full, 0) / A.length).toFixed(0)} → ${(B.reduce((a, r) => a + r.full, 0) / B.length).toFixed(0)}`);
  console.log(`容量 ${k} → ${k2}：${exact ? '容量が満杯にならない（厳密な一致は状態・乱数の比較で別に確かめる。S12.4）' : `生物量の相対差の中央値 ${(bioRel * 100).toFixed(1)}%・代謝の割合の差の最大 ${modeDiff.toFixed(3)}・代謝の型の集合が同じ種 ${(sameModes * 100).toFixed(0)}%・O₂ ${(o2Rel * 100).toFixed(1)}%・CH₄ ${(ch4Rel * 100).toFixed(1)}%`} → ${converged ? '収束' : '未収束'}`);
}
if (out) writeFileSync(out, JSON.stringify({ steps, caps, seeds, N, rows, verdicts }, null, 1));
