/**
 * 気候の診断（Phase 2-6）。npx vite-node scripts/climate-diag.mts -- <年数> <N> [geo]
 * 現在の地球の設定を「1年/秒」の刻みで進め、全球と緯度帯ごとの 気温・反射率・吸収日射・外向き放射・水蒸気・雲・海氷・熱輸送 を出す。
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { SIGMA, YEAR } from '../src/sim/constants';

const args = process.argv.slice(2).filter(a => a !== '--');
const years = Number(args[0] ?? 30), N = Number(args[1] ?? 32), geo = args[2] === 'geo';
const pr = presetById('modern')!;
const w = generateWorld('modern-diag', { ...pr.params, gridResolution: N });
const sim = new Simulation(w);
const t0 = performance.now();
if (geo) { const sp = SPEEDS.find(s => s.id === 'kyr')!; while (w.simTime < years) sim.stepGeo(sp.dt); }
else {
  const sp = SPEEDS.find(s => s.id === 'year')!;
  while (w.simTime < years) sim.step(sp.dt);
}
// 最後の1年は統計を取る
const nb = 9, n = w.grid.cellCount;
const acc = { T: new Float64Array(nb), A: new Float64Array(nb), Q: new Float64Array(nb), sabs: new Float64Array(nb), olr: new Float64Array(nb), wv: new Float64Array(nb), cl: new Float64Array(nb), ice: new Float64Array(nb), area: new Float64Array(nb) };
const th = sim.thermal as any;
let cnt = 0;
const annQ = sim.annualInsolation();
const yr = SPEEDS.find(s => s.id === 'year')!;
const tEnd = w.simTime + 1;
while (w.simTime < tEnd) {
  if (!geo) sim.step(yr.dt); else sim.stepGeo(SPEEDS.find(s => s.id === 'kyr')!.dt / 20);
  const Q = annQ;
  for (let c = 0; c < n; c++) {
    const lat = Math.asin(Math.max(-1, Math.min(1, w.grid.center[c * 3 + 1])));
    const b = Math.min(nb - 1, Math.floor((lat / Math.PI + 0.5) * nb));
    const a = w.area[c], T = w.surfaceTemperature[c];
    const k = th.kc[c];
    acc.T[b] += T * a; acc.A[b] += th.albedo(c) * a; acc.olr[b] += k * SIGMA * T ** 4 * a;
    if (Q) { acc.Q[b] += Q[c] * a; acc.sabs[b] += (1 - th.albedo(c)) * Q[c] * a; }
    acc.wv[b] += w.vapor[c] * a; acc.cl[b] += w.cloud[c] * a; acc.ice[b] += (w.waterDepth[c] > 0 && w.seaIce[c] > 0.01 ? 1 : 0) * a;
    acc.area[b] += a;
  }
  cnt++;
}
const row = (k: keyof typeof acc, f = (x: number) => x.toFixed(1)) => Array.from(acc[k]).map((v, i) => f(v / acc.area[i])).join('\t');
const glob = (k: keyof typeof acc) => { let s = 0, a = 0; for (let i = 0; i < nb; i++) { s += acc[k][i]; a += acc.area[i]; } return s / a; };
console.log(`years=${w.simTime.toFixed(1)} N=${N} geo=${geo} ms=${(performance.now() - t0).toFixed(0)} tau=${th.tauBase.toFixed(3)} k=${th.k.toFixed(3)} D=${th.gsum[0].toExponential(2)}`);
console.log('lat bands (S→N):', Array.from({ length: nb }, (_, i) => (-90 + (i + 0.5) * 180 / nb).toFixed(0)).join('\t'));
console.log('T(C)\t', row('T', x => (x - 273.15).toFixed(1)));
console.log('albedo\t', row('A', x => x.toFixed(3)));
console.log('Q\t', row('Q', x => x.toFixed(0)));
console.log('absorbed\t', row('sabs', x => x.toFixed(0)));
console.log('OLR\t', row('olr', x => x.toFixed(0)));
console.log('vapor\t', row('wv'));
console.log('cloud\t', row('cl', x => x.toFixed(2)));
console.log('seaice\t', row('ice', x => x.toFixed(2)));
console.log(`GLOBAL T=${(glob('T') - 273.15).toFixed(2)}C albedo=${glob('A').toFixed(3)} Q=${glob('Q').toFixed(1)} abs=${glob('sabs').toFixed(1)} OLR=${glob('olr').toFixed(1)} vapor=${glob('wv').toFixed(1)} cloud=${glob('cl').toFixed(3)} ice=${glob('ice').toFixed(3)}`);
// 子午面の熱輸送（大気上端の収支から逆算：緯度帯ごとに 吸収 − 外向き を北極側から積分）PW
{
  const R = w.params.planetRadius, Atot = 4 * Math.PI * R * R; let cum = 0; const out: string[] = [];
  const net = Array.from({ length: nb }, (_, i) => (acc.sabs[i] - acc.olr[i]));
  let mean = 0, at = 0; for (let i = 0; i < nb; i++) { mean += net[i]; at += acc.area[i]; } mean /= at;
  for (let i = nb - 1; i > 0; i--) { cum += (net[i] - mean * acc.area[i]) / acc.area.reduce((a, b) => a + b, 0) * Atot; out.push(`${(-90 + i * 180 / nb).toFixed(0)}°: ${(-cum / 1e15).toFixed(2)}`); }
  console.log('heat transport northward (PW) at band edges', out.reverse().join('  '));
}
const ts = sim.thermal.stats();
console.log(`ocean ice frac=${ts.iceFraction.toFixed(3)} landfrac=${(1 - w.stats.oceanFraction).toFixed(3)}`);
void YEAR;
