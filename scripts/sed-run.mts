/**
 * 堆積物の行き先と大陸の体積の診断（Phase 2-11）：生命なしで地質の速さだけ進め、侵食した体積・たまった場所（大陸地殻の上／海洋地殻の上）・
 * 沈み込んだ大陸性の地殻・火山弧・陸の割合を出す。npx vite-node scripts/sed-run.mts -- <preset> <seed> <years> <dtYears> [every]
 */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { RHO_SED } from '../src/sim/tectonics';
const [preset = 'prebiotic', seed = 's2', yrs = '3e8', dtA = '1e6', ev = '5e7'] = process.argv.slice(2).filter(a => a !== '--');
const w = generateWorld(seed, { ...presetById(preset)!.params, gridResolution: 16 });
const sim = new Simulation(w);
const dt = Number(dtA) * 31557600, every = Number(ev);
const b = sim.plates.budget as unknown as Record<string, number>;
const pl = sim.plates as unknown as { continentalVolume(): number };
const contMass = () => { const P: any = sim.plates, n = P.n, ρc = w.params.continentalCrustDensity; let m = 0; for (let i = 0; i < P.count * n; i++) if (P.owned[i]) { const th = P.thick[i], sd = Math.min(P.sed[i], th); m += w.area[i % n] * (Math.max(0, P.cont[i] * th - 0.9 * sd) * ρc + 0.9 * sd * RHO_SED); } return m; };
const M0 = contMass();
let next = 0, depCont = 0, depOce = 0, ero = 0;
const p0 = { ...b };
const t0 = Date.now();
while (w.simTime < Number(yrs) - 1) {
  const e = sim.erosion.budget.eroded;
  sim.stepGeo(dt);
  ero += sim.erosion.budget.eroded - e;
  const d = sim.erosion.lastDeposit;
  for (let c = 0; c < w.grid.cellCount; c++) if (d[c] > 0 && w.waterDepth[c] > 0) { if (w.continentality[c] >= 0.5) depCont += d[c] * w.area[c]; else depOce += d[c] * w.area[c]; }
  if (w.simTime >= next) {
    next += every;
    let A = 0, L = 0, sedO = 0, sedC = 0;
    for (let c = 0; c < w.grid.cellCount; c++) { A += w.area[c]; if (w.waterDepth[c] <= 0) L += w.area[c]; if (w.continentality[c] >= 0.5) sedC += w.sediment[c] * w.area[c]; else sedO += w.sediment[c] * w.area[c]; }
    const yr = Math.max(1, w.simTime);
    const sh = (sim.plates as any).subHc as Float64Array, er = sim.erosion as any; console.log("  subHc bins km3/yr", Array.from(sh).map(v => (v / yr / 1e9).toFixed(2)).join(" "), "margin/deep km3/yr", (er.toMargin / yr / 1e9).toFixed(2), (er.toDeep / yr / 1e9).toFixed(2));
    const Lg: any = (sim.plates.budget as any).crust; if (Lg) { const gt = (x: number) => (x / yr / 1e12).toFixed(2); const M = contMass(); const pred = Lg.arcM - Lg.subductedM - Lg.forearcM - Lg.collisionM - Lg.delamOrogenM - Lg.delamOtherM; console.log(`  crust Gt/yr: arc +${gt(Lg.arcM)} accreted ${gt(Lg.accretedM)} subducted -${gt(Lg.subductedM)} forearc -${gt(Lg.forearcM)} delam orogen -${gt(Lg.delamOrogenM)} other -${gt(Lg.delamOtherM)} | eroded ${gt(Lg.erodedM)} deposited ${gt(Lg.depositedM)} | transferred km3/yr ${(Lg.transferredV / yr / 1e9).toFixed(2)} lithified km3/yr ${(Lg.lithifiedV / yr / 1e9).toFixed(2)} | dM ${((M - M0) / yr / 1e12).toFixed(2)} vs ledger ${(pred / yr / 1e12).toFixed(2)} Gt/yr`); }
    { const F: any = sim.minerals.ncFlux, comp: any = w.params.atmosphereComposition; console.log(`  N kg/yr mantle ${F.nMantle.toExponential(1)} arc ${F.nArc.toExponential(1)} meta ${F.nMeta.toExponential(1)} sub ${F.nSubducted.toExponential(1)} acc ${F.nAccreted.toExponential(1)} | C arc ${F.cArc.toExponential(1)} meta ${F.cMeta.toExponential(1)} sub ${F.cSubducted.toExponential(1)} | N2 ${comp.N2?.toFixed(3)} CO ${(comp.CO ?? 0).toExponential(1)} CO2 ${(comp.CO2 ?? 0).toFixed(3)} P ${(w.derived.surfacePressure / 1e5).toFixed(2)}bar`); }
    console.log(`${(w.simTime / 1e6).toFixed(0)}Myr land ${(L / A * 100).toFixed(1)}% contVol ${(pl.continentalVolume() / 1e18).toFixed(3)}e18 | per yr km3: ero ${(ero / yr / 1e9).toFixed(2)} arc ${((b.arc - p0.arc) / yr / 1e9).toFixed(2)} subC ${((b.subductedContinental - p0.subductedContinental) / yr / 1e9).toFixed(2)} eroC ${((b.erodedContinental - p0.erodedContinental) / yr / 1e9).toFixed(2)} delam ${((b.delaminatedContinental - p0.delaminatedContinental) / yr / 1e9).toFixed(2)} coll ${((b.collisionLossContinental - p0.collisionLossContinental) / yr / 1e9).toFixed(2)} | sea dep on cont ${(depCont / Math.max(1, depCont + depOce) * 100).toFixed(0)}% | sed vol cont ${(sedC / 1e15).toFixed(0)} oce ${(sedO / 1e15).toFixed(0)} e15 m3 | T ${(w.stats.meanTemperature ?? 0).toFixed(1)} | ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
}
