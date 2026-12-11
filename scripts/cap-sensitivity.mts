/**
 * 系統の記録の枠（LMAX = 32）の数の感度（Phase 2-12A S12.2、チャッピーの再レビュー項目1）。
 * 使い方：npx vite-node scripts/cap-sensitivity.mts -- [刻みの数 60] [種 g212]
 * 同じ長期計算（生命誕生前の惑星・刻み 100 万年・N = 8）を、新しい系統に使える枠を 16・24・32 にして比べる。
 * 枠の不足（まとめた・除いた・作れなかった回数）と、生物量・系統の数・代謝の型・元素の保存の誤差を出す
 */
import { LongRun } from '../src/runner/long-run';
const steps = Number(process.argv[2] ?? 60), seed = process.argv[3] ?? 'g212';
for (const lim of [16, 24, 32]) {
  const t0 = Date.now();
  const r = LongRun.create({ preset: 'prebiotic', seed, dtYears: 1e6, N: 8, lambda: 1e-14 }, 'test');
  const bio = (r.life as unknown as { bio: { slotLimit: number; summary(e?: boolean): { biomass: number; lineages: number; byMode: number[]; cap: { merges: number; drops: number; full: number }; error: number; extinctTotal: number } } }).bio;
  bio.slotLimit = lim;
  let maxLin = 0;
  for (let k = 0; k < steps; k++) { r.step(); maxLin = Math.max(maxLin, bio.summary(false).lineages); }
  const s = bio.summary(true);
  console.log(`枠 ${lim}：生物量 ${s.biomass.toExponential(3)} mol C・生きている系統 ${s.lineages}（最大 ${maxLin}）・絶滅の累計 ${s.extinctTotal}・代謝の型ごとの系統 [${s.byMode.join(',')}]・まとめた ${s.cap.merges}・枠で除いた ${s.cap.drops}・作れなかった ${s.cap.full}・元素の誤差 ${s.error.toExponential(1)}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
}
