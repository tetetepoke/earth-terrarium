import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { compositionTau } from '../src/sim/chemistry';
import { vaporMolarRatio, STEAM_BLEND_START } from '../src/sim/atmosphere';

// 科学計算 S11.4 の回帰テスト
describe('S11.4：気圧と温室効果・水蒸気', () => {
  it('温室効果は全体の気圧で弱まる（圧力広がり）。1 気圧では以前と同じ', () => {
    const a = compositionTau(64.6, 1.9e-3), b = compositionTau(64.6, 1.9e-3, 1), c = compositionTau(64.6 * 0.15, 1.9e-3, 0.15);
    expect(b).toBe(a);
    expect(c).toBeLessThan(a);
    expect(compositionTau(64.6 * 1.8, 1.9e-3, 1.8)).toBeGreaterThan(a);
  });

  it('水蒸気の多い大気へ温室効果が連続につながる（モル比 0.25 の前後で光学的厚さが跳ねない）', () => {
    const w = generateWorld('s114', { ...presetById('modern')!.params, gridResolution: 8 });
    const sim = new Simulation(w);
    const area = 4 * Math.PI * w.params.planetRadius ** 2;
    w.params.dryAtmosphereMass = 0.15e5 * area / w.derived.gravity;
    // 気温を少しずつ上げて、モル比が 0.25 を越える前後の光学的厚さの変化を見る
    let prev = NaN, prevR = 0, worst = 0, crossed = false;
    for (let T = 290; T <= 355; T += 0.25) {
      for (let c = 0; c < w.grid.cellCount; c++) w.surfaceTemperature[c] = T;
      const r = vaporMolarRatio(w), tau = sim.chemistry.updateTau();
      if (prevR < STEAM_BLEND_START && r >= STEAM_BLEND_START) crossed = true;
      if (!isNaN(prev)) worst = Math.max(worst, Math.abs(tau - prev));
      prev = tau; prevR = r;
    }
    expect(crossed).toBe(true);
    expect(worst).toBeLessThan(0.05); // S11.3 までは境で +0.5 跳ねた
  });
});
