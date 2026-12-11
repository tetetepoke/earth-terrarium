import { describe, expect, it } from 'vitest';
import { LongRun } from '../src/runner/long-run';
import { SPECIES } from '../src/life/species';
import { RES_COUNT, EL } from '../src/sim/elements';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { moistCycleActive } from '../src/sim/atmosphere';
import { boundaryNormal } from '../src/sim/tectonics';

// 科学計算 S11.3 の回帰テスト（Phase 2-11 で見つけた問題）
const COLS = RES_COUNT + 1;

describe('S11.3：生命と地質のあいだの元素の保存', () => {
  it('リン：元素の台帳と生命エンジンのリンの合計が保存される（埋没したリンを台帳の海から2回引いていた）', () => {
    const r = LongRun.create({ preset: 'prebiotic', seed: 'p113', dtYears: 1e6, N: 8, lambda: 1e-14 }, 'test');
    const eng = r.life as unknown as { totals(): Float64Array; bio: { inventory(): Float64Array } };
    const sysP = () => {
      let s = 0; for (let k = 0; k < RES_COUNT; k++) s += r.world.elements[EL.P * COLS + k] / 0.030974;
      const t = eng.totals(); let ch = 0; SPECIES.forEach((sp, k) => { ch += t[k] * (sp.atoms.P ?? 0); });
      return s + eng.bio.inventory()[4] + ch;
    };
    for (let k = 0; k < 10; k++) r.step();
    const p0 = sysP();
    let worst = 0;
    for (let k = 0; k < 20; k++) { const a = sysP(); r.step(); worst = Math.max(worst, Math.abs(sysP() - a)); }
    // 埋没するリンは 1刻みに 10¹¹〜10¹² mol（以前はこれだけ消えていた）。残りは浮動小数点の丸め（合計 約 10²² mol の 10⁻¹⁵）
    expect(worst).toBeLessThan(1e8);
    expect(Math.abs(sysP() - p0)).toBeLessThan(1e8);
  }, 300000);
});

describe('S11.3：気候の切り替えと格子', () => {
  it('薄い大気（0.2 気圧）でもふつうの気温なら水の循環を計算する（以前は水蒸気が乾燥大気の 5% を越えると温室効果の式が切り替わり 21 → 31 ℃に跳ね、水蒸気が固定されて戻れなかった）', () => {
    const w = generateWorld('m113', { ...presetById('modern')!.params, gridResolution: 8 });
    new Simulation(w);
    const area = 4 * Math.PI * w.params.planetRadius ** 2;
    w.params.dryAtmosphereMass = 0.2e5 * area / w.derived.gravity;
    for (let c = 0; c < w.grid.cellCount; c++) { w.surfaceTemperature[c] = 295; w.vapor[c] = 110; } // いまの水蒸気は乾燥大気の 5% を越える
    expect(moistCycleActive(w)).toBe(true);
    // 水蒸気の多い大気（暖かい）では切り替わる（判定は、いまの水蒸気ではなく気温から決まる釣り合いの水蒸気）
    for (let c = 0; c < w.grid.cellCount; c++) w.surfaceTemperature[c] = 380; // S11.4：水の循環の式を使う温度の上限（373 K）を越える
    expect(moistCycleActive(w)).toBe(false);
    for (let c = 0; c < w.grid.cellCount; c++) w.surfaceTemperature[c] = 290;
    expect(moistCycleActive(w)).toBe(true);
  });

  it('境界の向き（boundaryNormal）は、格子の辺ではなくまわりの配置から、プレート a から b の側を向く', () => {
    const w = generateWorld('b113', { ...presetById('prebiotic')!.params, gridResolution: 8 }), sim = new Simulation(w);
    for (let k = 0; k < 120; k++) sim.stepGeo(1e6 * 31557600);
    const g = w.grid, n = g.cellCount; let checked = 0, ok = 0;
    for (let c = 0; c < n; c++) for (let q = 0; q < 4; q++) {
      const d = g.neighbors[c * 4 + q], pa = w.plateId[c], pb = w.plateId[d];
      if (pa < 0 || pb < 0 || pa === pb) continue;
      const nrm = boundaryNormal(sim.plates, c, pa, pb); if (!nrm) continue;
      const dx = g.center[d * 3] - g.center[c * 3], dy = g.center[d * 3 + 1] - g.center[c * 3 + 1], dz = g.center[d * 3 + 2] - g.center[c * 3 + 2];
      checked++; if (nrm[0] * dx + nrm[1] * dy + nrm[2] * dz > 0) ok++;
    }
    expect(checked).toBeGreaterThan(20);
    expect(ok / checked).toBeGreaterThan(0.9); // 細い半島・飛び地では向きが合わないことがある
  }, 300000);
});
