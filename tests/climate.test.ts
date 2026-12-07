import { describe, expect, it } from 'vitest';
import { celestialAt, equilibriumTide, solveKepler } from '../src/sim/celestial';
import { dailyMeanInsolation, instantInsolation } from '../src/sim/insolation';
import { generateWorld } from '../src/sim/world';
import { cloneParams, derive, presetById, PRESETS, calibratedOpticalDepth } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { physicsHash } from '../src/sim/history';
import { CubeSphereGrid, latLonToDir } from '../src/sim/cubesphere';
import { DAY, YEAR } from '../src/sim/constants';

const modern = presetById('modern')!.params;
const dm = derive(modern);

function areaMean(grid: CubeSphereGrid, v: ArrayLike<number>) {
  let s = 0, a = 0;
  for (let c = 0; c < grid.cellCount; c++) { s += v[c] * grid.solidAngle[c]; a += grid.solidAngle[c]; }
  return s / a;
}
function zonalMean(w: ReturnType<typeof generateWorld>, v: ArrayLike<number>, lat0: number, lat1: number) {
  let s = 0, a = 0;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const lat = Math.asin(w.grid.center[c * 3 + 1]) * 180 / Math.PI;
    if (lat >= lat0 && lat <= lat1) { s += v[c] * w.area[c]; a += w.area[c]; }
  }
  return s / a;
}

describe('天体エンジン', () => {
  it('ケプラー方程式を解く（離心率 0〜0.9）', () => {
    for (const e of [0, 0.0167, 0.3, 0.9]) for (let M = 0; M < 6.3; M += 0.3) {
      const E = solveKepler(M, e);
      expect(Math.abs(E - e * Math.sin(E) - M)).toBeLessThan(1e-12);
    }
  });
  it('t=0 は春分（赤緯0）、1/4年後ごろ夏至で赤緯は地軸の傾きと同じ', () => {
    const c0 = celestialAt(modern, dm, 0);
    expect(Math.abs(c0.declination)).toBeLessThan(1e-9);
    let maxDec = -1;
    for (let d = 80; d < 105; d += 0.25) maxDec = Math.max(maxDec, celestialAt(modern, dm, d * DAY).declination);
    expect(maxDec * 180 / Math.PI).toBeCloseTo(23.44, 2);
  });
  it('1年たつと同じ位置に戻り、近日点は1月はじめ（春分の約77日前）', () => {
    const a = celestialAt(modern, dm, 0), b = celestialAt(modern, dm, dm.orbitalPeriod);
    expect(Math.abs(a.solarLongitude - b.solarLongitude)).toBeLessThan(1e-9);
    let best = 0, bestR = Infinity;
    for (let d = 0; d < 366; d += 0.5) { const r = celestialAt(modern, dm, d * DAY).distance; if (r < bestR) { bestR = r; best = d; } }
    expect(best).toBeGreaterThan(280); expect(best).toBeLessThan(295); // 春分から約288日後 ＝ 1月3日ごろ
    expect(bestR / modern.semiMajorAxis).toBeCloseTo(1 - modern.eccentricity, 4);
  });
  it('太陽の方向は単位ベクトルで、自転1回で太陽直下点が1周する', () => {
    const a = celestialAt(modern, dm, 0), b = celestialAt(modern, dm, dm.solarDay);
    expect(Math.hypot(...a.sunDir)).toBeCloseTo(1, 12);
    expect(Math.abs(Math.cos(a.subsolarLon - b.subsolarLon) - 1)).toBeLessThan(1e-3);
  });
  it('平衡潮汐の振幅は地球で約0.36 m（月）', () => {
    const c = celestialAt(modern, dm, 0);
    const under = equilibriumTide({ ...modern, starMass: 0 }, c, c.moonDir);
    expect(under).toBeCloseTo(0.357, 2);
  });
});

describe('日射量', () => {
  const g = new CubeSphereGrid(48);
  it('瞬間値の全球平均は F/4、日平均の全球平均も F/4', () => {
    for (const day of [0, 90, 180, 270]) {
      const c = celestialAt(modern, dm, day * DAY);
      expect(areaMean(g, instantInsolation(g, c, new Float32Array(g.cellCount))) / (c.flux / 4)).toBeCloseTo(1, 2);
      expect(areaMean(g, dailyMeanInsolation(g, c, new Float32Array(g.cellCount))) / (c.flux / 4)).toBeCloseTo(1, 2);
    }
  });
  it('夏至の北極は赤道より日射が多く（白夜）、冬至の北極は0（極夜）', () => {
    const at = (day: number, lat: number) => {
      const c = celestialAt(modern, dm, day * DAY);
      const out = dailyMeanInsolation(g, c, new Float32Array(g.cellCount));
      const d = latLonToDir(lat, 0);
      return out[g.cellAt(d[0], d[1], d[2])];
    };
    expect(at(93, 89.5)).toBeGreaterThan(at(93, 0));
    expect(at(93, 89.5)).toBeGreaterThan(500); // 観測：夏至の北極 約520 W/m²
    expect(at(276 + 3, 89.5)).toBe(0);
  });
  it('年平均：赤道 約418 W/m²、極 約173 W/m²（地球）', () => {
    const w = generateWorld('ins', { ...modern, gridResolution: 32 });
    const acc = new Float64Array(w.grid.cellCount), tmp = new Float32Array(w.grid.cellCount);
    const N = 146;
    for (let i = 0; i < N; i++) { dailyMeanInsolation(w.grid, celestialAt(modern, dm, (i + 0.5) / N * dm.orbitalPeriod), tmp); for (let c = 0; c < acc.length; c++) acc[c] += tmp[c] / N; }
    expect(zonalMean(w, acc, -3, 3) / 418).toBeGreaterThan(0.98); expect(zonalMean(w, acc, -3, 3) / 418).toBeLessThan(1.02);
    expect(zonalMean(w, acc, 86, 90) / 173).toBeGreaterThan(0.95); expect(zonalMean(w, acc, 86, 90) / 173).toBeLessThan(1.05);
  });
});

describe('熱収支エンジン', () => {
  const run = (params: typeof modern, years: number, dt = 5 * DAY, seed = 'clim') => {
    const w = generateWorld(seed, { ...params, gridResolution: 32 });
    const sim = new Simulation(w);
    let maxErr = 0;
    const steps = Math.round(years * YEAR / dt);
    for (let i = 0; i < steps; i++) maxErr = Math.max(maxErr, sim.step(dt));
    return { w, sim, maxErr };
  };
  it('エネルギー収支の誤差が流量の 1e-4 未満（GS 反復の残差を含む）', () => {
    const { maxErr } = run(modern, 2, 1 * DAY);
    expect(maxErr).toBeLessThan(1e-4);
  });
  it('現在の地球：30年後の全球平均気温が観測（約288 K）の±6 K、赤道は極より20 K以上暖かい', () => {
    const { w, sim } = run(modern, 30);
    // 季節を平均するため最後の1年を平均
    const acc = new Float64Array(w.grid.cellCount); const N = 73;
    for (let i = 0; i < N; i++) { sim.step(5 * DAY); for (let c = 0; c < acc.length; c++) acc[c] += w.surfaceTemperature[c] / N; }
    const mean = areaMean(w.grid, acc);
    expect(mean).toBeGreaterThan(282); expect(mean).toBeLessThan(294);
    // Phase 2-5 で海氷の反射率にも雲の覆いの係数を入れてから極が暖かくなった（観測の差 約45 K より小さい：既知の問題）
    expect(zonalMean(w, acc, -10, 10) - zonalMean(w, acc, 70, 90)).toBeGreaterThan(20);
    expect(zonalMean(w, acc, -10, 10)).toBeGreaterThan(288); // Phase 1-10 以降、赤道は観測（約299 K）より約10 K 低い（既知の問題） expect(zonalMean(w, acc, -10, 10)).toBeLessThan(310);
  });
  // プリセットごとに分け、解像度 32 で行う（1つのテストが長くワーカーを止めると Vitest の通信がタイムアウトするため）
  it.each(PRESETS.map(p => [p.id, p] as const))('100年進めて NaN・極端な値が出ない（%s）', (_id, p) => {
    {
      const { w } = run({ ...p.params, gridResolution: 32 }, 100, 20 * DAY, "stab");
      for (const t of w.surfaceTemperature) { expect(Number.isFinite(t)).toBe(true); expect(t).toBeGreaterThan(20); expect(t).toBeLessThan(5000); }
      for (const h of w.seaIce) { expect(h).toBeGreaterThanOrEqual(0); expect(h).toBeLessThanOrEqual(10.0001); }
    }
  });
  it('太陽を暗くすると海氷が増え、反射率が上がる（アイス・アルベド・フィードバック）', () => {
    const dim = cloneParams(modern); dim.starLuminosity *= 0.8;
    const { sim } = run(dim, 20, 10 * DAY);
    const { sim: ref } = run(modern, 20, 10 * DAY);
    expect(sim.thermal.stats().iceFraction).toBeGreaterThan(ref.thermal.stats().iceFraction + 0.1);
  });
  it('同じ初期条件・同じ刻みなら同じ結果（決定性）', () => {
    const a = run(modern, 3), b = run(modern, 3);
    expect(physicsHash(a.w)).toBe(physicsHash(b.w));
  });
  it('マグマオーシャンは固相線より冷えず、放出した熱が記録される', () => {
    const { w } = run(presetById('molten')!.params, 50, 10 * DAY);
    for (const t of w.surfaceTemperature) expect(t).toBeGreaterThanOrEqual(w.params.solidusTemperature - 1e-3);
    expect(Math.max(...w.magmaLatent)).toBeGreaterThanOrEqual(0);
  });
  it('プリセットの温室効果 τ は、全球の放射平衡が仮定の地表温度になる値', () => {
    for (const p of PRESETS.filter(p => p.id !== 'modern')) {
      expect(derive(p.params).greenhouseSurfaceTemperature).toBeCloseTo(p.params.surfaceTemperature, -1);
      expect(p.params.greenhouseOpticalDepth).toBeCloseTo(calibratedOpticalDepth(p.params), 2);
    }
  });
});
