/**
 * 生命誕生モデルの感度分析（Phase 2-3）：脂肪酸の小胞（原始細胞）ができない原因を、仮定を1つずつ変えて調べる。
 * 生命を誕生させるための補正ではなく、どの仮定がどれだけ効くかを見るためのもの（既定の値は変えない）。
 * 使い方：npx vite-node scripts/life-sensitivity.mts [preset=prebiotic] [N=16] [steps=20]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine, SRC } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { PROTO_PARAMS } from '../src/life/protocell';
import { SPECIES, SP } from '../src/life/species';

const [preset = 'prebiotic', N = '16', steps = '20'] = process.argv.slice(2);
const g = SPEEDS.find(s => s.id === 'myr')!;
const base = { ...PROTO_PARAMS }, srcBase = { ...SRC }, faHalf = [...SPECIES[SP.fa].halfLife] as typeof SPECIES[number]['halfLife'];
const variants: { name: string; set: () => void }[] = [
  { name: '既定', set: () => {} },
  { name: 'CVC を 1/10（0.002 M：長い鎖の脂肪酸・脂肪族アルコールの混合）', set: () => { PROTO_PARAMS.CVC = base.CVC / 10; } },
  { name: 'CVC を 1/1000（2×10⁻⁵ M：オレイン酸など C18 の膜）', set: () => { PROTO_PARAMS.CVC = base.CVC / 1000; } },
  { name: '乾湿の濃縮を 10倍（×10⁴）', set: () => { PROTO_PARAMS.DRYWET_CONC = base.DRYWET_CONC * 10; } },
  { name: '熱泳動の濃縮を 1000倍（×10⁶：Baaske 2007 の長い分子の上限）', set: () => { PROTO_PARAMS.THERMO_CONC = base.THERMO_CONC * 1000; } },
  { name: '塩に強い膜（塩分の半分の値 5 → 50 psu）', set: () => { PROTO_PARAMS.SALT_HALF = 50; } },
  { name: '脂肪酸の供給を 100倍（熱水・隕石）', set: () => { SRC.FA = srcBase.FA * 100; SRC.IMPACT_FA = srcBase.IMPACT_FA * 100; } },
  { name: '脂肪酸が 10倍分解されにくい', set: () => { SPECIES[SP.fa].halfLife = [faHalf[0], faHalf[1] * 10, faHalf[2], faHalf[3] * 10]; } },
  { name: '上の3つを全部（CVC 1/1000・供給 100倍・塩に強い）', set: () => { PROTO_PARAMS.CVC = base.CVC / 1000; SRC.FA = srcBase.FA * 100; SRC.IMPACT_FA = srcBase.IMPACT_FA * 100; PROTO_PARAMS.SALT_HALF = 50; } }
];
console.log(`# 感度分析：${preset}、N=${N}、地質の速さ ${steps} 刻み（${Number(steps) * 0.25} Myr）`);
for (const v of variants) {
  Object.assign(PROTO_PARAMS, base); Object.assign(SRC, srcBase); SPECIES[SP.fa].halfLife = [...faHalf] as typeof faHalf;
  v.set();
  const w = generateWorld('sens', { ...presetById(preset)!.params, gridResolution: Number(N) });
  const sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
  for (let i = 0; i < Number(steps); i++) { sim.stepGeo(g.dt); life.step(g.dt, lifeInputs(sim)); }
  const s = life.stats(), z = life.sensitivity()!;
  const f = Object.entries(z.factors).map(([k, x]) => `${k} ${x.toExponential(1)}`).join('・');
  console.log(`- ${v.name}：原始細胞のできやすさの最大 ${s.protocellBest.toExponential(1)}・> 0.01 の面積 ${(s.protocellArea / 1e6).toExponential(1)} km²・いちばん効いている係数「${z.limiting}」（${f}）・脂肪酸があと ${z.faNeeded.toExponential(1)} 倍・場所 ${z.vesicle ? ['陸', '海', '湖', '氷'][life.cond!.kind[z.protocellCell]] : '—'}`);
}
Object.assign(PROTO_PARAMS, base); Object.assign(SRC, srcBase); SPECIES[SP.fa].halfLife = [...faHalf] as typeof faHalf;
