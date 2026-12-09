/**
 * 侵食量の診断（環境だけ、生命なし。Phase 2-9）：川・氷河の侵食の速さ（km³/年）と、それを決める陸の面積・高さ・流量。
 * npx vite-node scripts/erosion-diag.mts -- <preset> <seed> <年> <刻み年> <N>   環境変数 EVERY（記録の間隔の年、既定 1e8）
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
const [preset = 'prebiotic', seed = 's2', yearsArg = '1e9', dtArg = '1e6', nArg = '16'] = process.argv.slice(2).filter(a => a !== '--');
const w = generateWorld(seed, { ...presetById(preset)!.params, gridResolution: Number(nArg) });
const sim = new Simulation(w);
const dtY = Number(dtArg), dt = dtY * 31557600, steps = Math.round(Number(yearsArg) / dtY), every = Math.max(1, Math.round(Number(process.env.EVERY ?? 1e8) / dtY));
let e0 = 0, t0 = 0, g0 = 0;
const rep = (t: number) => {
  const n = w.grid.cellCount, sea = w.seaLevel ?? 0; let A = 0, AL = 0, hL = 0, hMax = 0, q = 0, ice = 0, frozen = 0, steep = 0;
  for (let c = 0; c < n; c++) {
    const a = w.area[c]; A += a;
    if (w.waterDepth[c] <= 0 && w.surfaceState[c] !== 1) {
      AL += a; const h = w.surfaceHeight[c] - sea; hL += h * a; hMax = Math.max(hMax, h);
      if (w.glacier[c] > 100) ice += a; if (w.surfaceTemperature[c] < 273.15) frozen += a; if (h > 2000) steep += a;
    }
    if (sim.hydrology.receiver[c] >= 0 && w.waterDepth[sim.hydrology.receiver[c]] > 0 && w.waterDepth[c] <= 0) q += w.discharge[c] / 1000;
  }
  const E = sim.erosion.budget.eroded, rate = t > t0 ? (E - e0) / (t - t0) / 1e9 : 0; const G = sim.erosion.budget.glacier, grate = t > t0 ? (G - g0) / (t - t0) / 1e9 : 0; g0 = G; e0 = E; t0 = t;
  const r = sim.erosion.last;
  let us = 0, ua = 0, umax = 0, wb = 0; for (let c = 0; c < n; c++) if (w.glacier[c] > 100 && w.waterDepth[c] <= 0) { const u = sim.erosion.iceSpeed[c]; us += u * w.area[c]; ua += w.area[c]; umax = Math.max(umax, u); if (u > 0) wb += w.area[c]; }
  console.log(`${(t / 1e6).toFixed(0)}Myr ero ${rate.toFixed(1)} km3/yr (glacier ${grate.toFixed(1)}) | land ${(AL / A).toFixed(2)} (${(AL / 1e12).toFixed(0)} Mkm2) hMean ${(hL / Math.max(1, AL)).toFixed(0)} m hMax ${hMax.toFixed(0)} >2km ${(steep / Math.max(1, AL)).toFixed(2)} | glacier ${(ice / Math.max(1, AL)).toFixed(2)} frozen ${(frozen / Math.max(1, AL)).toFixed(2)} | iceU mean ${(us / Math.max(1, ua)).toFixed(1)} max ${umax.toFixed(0)} m/yr slidingArea ${(wb / Math.max(1, ua)).toFixed(2)} | riverToSea ${(q * 31557600 / 1e9).toFixed(0)} km3/yr | meanLandRate ${(r.meanLandRate * 1e3).toFixed(3)} mm/yr max ${(r.maxRate * 1e3).toFixed(2)}`);
};
rep(0);
for (let s = 1; s <= steps; s++) { sim.stepGeo(dt); if (s % every === 0) rep(s * dtY); }
