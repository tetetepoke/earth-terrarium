/**
 * 酸素の収支の窓口（Phase 2-10）：O₂ の生成・消費・蓄積を、描画・UI・診断のスクリプトから同じ形で読む。
 * 物理の状態は変えない（読むだけ）。単位はすべて mol O₂/年（たまりは mol O₂）。
 *
 * 正の向き：生成（光合成）→ 水の中の消費（呼吸・硝化・鉄と硫化物の酸化）→ 大気へ出る分 → 大気の消費（メタン・水素・岩石の風化）。
 * 地球全体の酸化の源は「有機炭素・黄鉄鉱の埋没」と「水素の宇宙への散逸」で、それ以外は O₂ をやりとりするだけの循環。
 */
import type { Simulation } from '../sim/simulation';
import type { LifeEngine } from '../life/engine';

export const OXYGEN_QUERY_VERSION = 1;

export interface OxygenBudget {
  version: number;
  /** 光合成の O₂ の生成（水を分解した分） */
  production: number;
  /** 水の中の消費 */
  water: { respiration: number; nitrification: number; ironOxidation: number; sulfideOxidation: number };
  /** 海・湖から大気へ出た正味の O₂（− は大気から海へ） */
  toAir: number;
  /** 大気の消費 */
  air: { methane: number; hydrogen: number; organicWeathering: number; pyriteWeathering: number; ironWeathering: number };
  /** 地球全体の酸化の源（埋没した有機炭素 1 mol で O₂ 1 mol が残る。水素の散逸 H₂ 1 mol で O₂ 0.5 mol） */
  sources: { organicBurial: number; hydrogenEscape: number };
  /** 還元的な火山ガス（H₂、mol H₂/年。O₂ 0.5 mol を消費できる量）・生物のいないメタンの放出（mol CH₄/年） */
  reductants: { volcanicH2: number; abioticCH4: number };
  /** たまり（mol O₂）：大気・海（全層の溶けた O₂） */
  reservoirs: { atmosphere: number; ocean: number };
  /** 大気の O₂ のモル分率 */
  atmosphericFraction: number;
}

export function oxygenBudget(sim: Simulation, life?: LifeEngine | null): OxygenBudget {
  const w = sim.world, ph = sim.chemistry.photo, comp = (sim.chemistry.stats().composition ?? {}) as Record<string, number>;
  const nAtm = w.params.dryAtmosphereMass / Math.max(1e-6, w.derived.meanMolarMass);
  let r = { oxy: 0, resp: 0, nitr: 0, feox: 0, sox: 0, bury: 0 }, ocean = 0;
  if (life) {
    const b = life.bio, R = b.rates;
    r = { oxy: R.oxy, resp: R.resp, nitr: R.nitr, feox: R.feox, sox: R.sox, bury: R.bury };
    const s = b.summary(false) as unknown as { layerO2: number[] };
    ocean = (s.layerO2 ?? []).reduce((a, x) => a + x, 0);
  }
  return {
    version: OXYGEN_QUERY_VERSION,
    production: r.oxy,
    water: { respiration: r.resp, nitrification: 2 * r.nitr, ironOxidation: r.feox / 4, sulfideOxidation: 2 * r.sox },
    toAir: sim.chemistry.bioO2Source,
    air: { methane: ph.ch4Ox ?? 0, hydrogen: ph.h2Ox ?? 0, organicWeathering: ph.weatherOx, pyriteWeathering: 3.75 * ph.pyrWeather, ironWeathering: ph.feWeather ?? 0 },
    sources: { organicBurial: r.bury, hydrogenEscape: 0.5 * ph.h2Escape },
    reductants: { volcanicH2: ph.h2Source, abioticCH4: ph.ch4Source },
    reservoirs: { atmosphere: (comp.O2 ?? 0) * nAtm, ocean },
    atmosphericFraction: comp.O2 ?? 0
  };
}
