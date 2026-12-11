import type { Simulation } from '../sim/simulation';
import { interiorAt } from '../sim/interior';
import { DEGAS } from '../sim/minerals';
import { EL, RES } from '../sim/elements';
import { impactFluxFactor } from '../sim/bombardment';
import type { LifeInputs } from './environment';

/** 環境エンジン（Simulation）から、生命エンジンが読む環境の値を集める（読むだけ） */
export function lifeInputs(sim: Simulation): LifeInputs {
  const w = sim.world, ch = sim.chemistry.stats(), m = sim.minerals;
  const oceanMass = Math.max(1, (w.stats.oceanVolume ?? 0) * 1025);
  const tect = interiorAt(w.params, w.derived, w.simTime).tectonicSpeed;
  return {
    world: w,
    pCO2: sim.chemistry.pCO2,
    receiver: sim.hydrology.receiver,
    composition: (ch.composition ?? {}) as Record<string, number>,
    insolation: sim.annualInsolation(),
    oceanP: m.initialized ? m.mass(EL.P, RES.OCEAN) / oceanMass / 0.030974 : 2e-6,
    oceanPmol: m.initialized ? m.mass(EL.P, RES.OCEAN) / 0.030974 : undefined,
    oceanFe: m.initialized ? m.mass(EL.Fe, RES.OCEAN) / oceanMass / 0.055845 : 0,
    heatFlow: sim.thermal.geo,
    hydrothermalRate: tect,
    nGeo: (sim as unknown as { nGeoOcean?: number }).nGeoOcean ?? 0,
    sulfurOutgas: DEGAS.S * tect / 0.03206,
    impactFlux: impactFluxFactor(w.params, w.simTime),
    atmH2Mol: ((ch.composition as Record<string, number>).H2 ?? 0) * w.params.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass),
    h2Outgas: sim.chemistry.photo.h2Source,
    surfacePressureAtm: w.derived.surfacePressure / 101325,
    atmMol: w.params.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass),
    co2Exchangeable: Math.max(0, w.carbon[0] / sim.chemistry.atmosphereShare() / 0.0440095),
    so4Weather: sim.chemistry.photo.so4Weather
  };
}
