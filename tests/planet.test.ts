import { describe, expect, it } from 'vitest';
import { derive, presetById, PRESETS, saturationVaporPressure, boilingPoint, cloneParams } from '../src/sim/planet';
import { DAY } from '../src/sim/constants';

describe('惑星の初期条件と従属量', () => {
  const earth = derive(presetById('modern')!.params);
  it('現在の地球：重力・密度・公転周期・太陽定数・気圧が観測値と一致', () => {
    expect(earth.gravity).toBeCloseTo(9.82, 1);          // 平均半径での GM/R²（NASA: 9.798 m/s² は赤道・自転込みの値）
    expect(earth.density).toBeCloseTo(5513, -1);         // NASA: 5513 kg/m³
    expect(earth.orbitalPeriod / DAY).toBeCloseTo(365.256, 1); // 恒星年
    expect(earth.meanInsolation).toBeGreaterThan(1355);  // TSI 1361 W/m²（Kopp & Lean 2011）
    expect(earth.meanInsolation).toBeLessThan(1368);
    expect(earth.surfacePressure).toBeGreaterThan(98000); // 平均海面気圧 101325 Pa（地形を含む平均地表気圧は約98500 Pa）
    expect(earth.surfacePressure).toBeLessThan(102000);
    expect(earth.equilibriumTemperature).toBeGreaterThan(252);  // 放射平衡温度 約254–255 K
    expect(earth.equilibriumTemperature).toBeLessThan(257);
    expect(earth.solarDay / 3600).toBeCloseTo(24, 1);
    expect(earth.moonOrbitalPeriod / DAY).toBeCloseTo(27.3, 0);
    expect(earth.tideSunToMoonRatio).toBeCloseTo(0.46, 1);
    expect(earth.warnings).toEqual([]);
  });
  it('質量や半径を変えると従属量が連動する（g ∝ M/R²）', () => {
    const p = cloneParams(presetById('modern')!.params);
    p.planetMass *= 2;
    expect(derive(p).gravity / earth.gravity).toBeCloseTo(2, 10);
    p.planetRadius *= 2;
    expect(derive(p).gravity / earth.gravity).toBeCloseTo(0.5, 10);
    expect(derive(p).density / earth.density).toBeCloseTo(2 / 8, 10);
  });
  it('太陽光度・距離を変えると受け取るエネルギーが変わる（∝ L/a²）', () => {
    const p = cloneParams(presetById('modern')!.params);
    p.starLuminosity *= 0.7;
    expect(derive(p).meanInsolation / earth.meanInsolation).toBeCloseTo(0.7, 10);
    p.semiMajorAxis *= 2;
    expect(derive(p).meanInsolation / earth.meanInsolation).toBeCloseTo(0.7 / 4, 10);
  });
  it('飽和水蒸気圧と沸点', () => {
    // IAPWS-95 の表値：373.124 K で 101325 Pa、298.15 K で 3169.9 Pa、500 K で 2.6392 MPa、273.15 K（氷）で 611.15 Pa
    expect(Math.abs(saturationVaporPressure(298.15) / 3169.9 - 1)).toBeLessThan(0.002);
    expect(Math.abs(saturationVaporPressure(500) / 2.6392e6 - 1)).toBeLessThan(0.002);
    expect(Math.abs(saturationVaporPressure(273.15) / 611.15 - 1)).toBeLessThan(0.002);
    expect(boilingPoint(101325)).toBeCloseTo(373.124, 2);
    expect(boilingPoint(1e8)).toBeCloseTo(647.096, 3);
  });
  it('生命誕生前のプリセットは遊離酸素を含まない', () => {
    for (const p of PRESETS.filter(p => p.id !== 'modern')) expect(p.params.atmosphereComposition.O2 ?? 0).toBe(0);
  });
  it('マグマオーシャンでは水はすべて大気中、海は無い', () => {
    const d = derive(presetById('molten')!.params);
    expect(d.molten).toBe(true);
    expect(d.liquidWaterMass).toBe(0);
    expect(d.surfacePressure).toBeGreaterThan(1e7);
  });
  it('どのプリセットも大気組成の合計が100%で、警告が出ない', () => {
    for (const p of PRESETS) {
      const sum = Object.values(p.params.atmosphereComposition).reduce((a, b) => a + b, 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
      expect(derive(p.params).warnings).toEqual([]);
    }
  });
});
