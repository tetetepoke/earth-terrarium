/**
 * プレートの数の診断（環境だけ。Phase 2-9）：プレートごとの面積の割合の移り変わり・分裂・合体・消滅の原因。
 * npx vite-node scripts/plate-diag.mts -- <preset> <seed> <年> <刻み年> <N>   環境変数 EVERY（既定 1e7）
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
const [preset = 'prebiotic', seed = 's2', yearsArg = '6e8', dtArg = '1e6', nArg = '16'] = process.argv.slice(2).filter(a => a !== '--');
const w = generateWorld(seed, { ...presetById(preset)!.params, gridResolution: Number(nArg) });
const sim = new Simulation(w);
const dtY = Number(dtArg), steps = Math.round(Number(yearsArg) / dtY), every = Math.max(1, Math.round(Number(process.env.EVERY ?? 1e7) / dtY));
const pl = sim.plates as unknown as { plateAreas(): Float64Array; reorg: { splits: number; merges: number }; count: number; speed: Float64Array };
let prev: Float64Array | null = null, deaths = 0;
for (let s = 1; s <= steps; s++) {
  sim.stepGeo(dtY * 31557600);
  if (s % every || s * dtY < Number(process.env.FROM ?? 0)) continue;
  const a = pl.plateAreas(); let S = 0; for (const x of a) S += x;
  if (prev) for (let p = 0; p < Math.min(prev.length, a.length); p++) if (prev[p] > 0 && a[p] <= 0) deaths++;
  prev = a.slice();
  const fr = Array.from(a, x => x / S).map((x, p) => x > 0 ? `${p}:${(x * 100).toFixed(1)}` : '').filter(Boolean).join(' ');
  console.log(`${(s * dtY / 1e6).toFixed(0)}Myr n=${Array.from(a).filter(x => x > 0).length} splits ${pl.reorg.splits} merges ${pl.reorg.merges} vanished ${deaths} | ${fr}`);
}
