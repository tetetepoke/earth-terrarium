import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { saturatedColumn } from '../src/sim/atmosphere';
import { encodeFields, newRecord, physicsHash, restore } from '../src/sim/history';
import { DAY, YEAR } from '../src/sim/constants';

const modern = { ...presetById('modern')!.params, gridResolution: 32 };

function run(params = modern, years = 5, dt = 10 * DAY, seed = 'atm') {
  const w = generateWorld(seed, params);
  const sim = new Simulation(w);
  const atm = sim.atmosphere;
  const water0 = atm.vaporMass() + sim.hydrology.landWater() + w.waterOffset[0];
  let maxErr = 0;
  while (w.simTime < years) maxErr = Math.max(maxErr, sim.step(dt));
  return { w, sim, atm, water0, maxErr };
}

/** 緯度帯の面積平均 */
function zonal(w: ReturnType<typeof generateWorld>, f: (c: number) => number, lo: number, hi: number) {
  let s = 0, a = 0;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const lat = Math.asin(w.grid.center[c * 3 + 1]) * 180 / Math.PI;
    if (lat >= lo && lat < hi) { s += f(c) * w.area[c]; a += w.area[c]; }
  }
  return s / a;
}
/** 東向きの風の成分 */
function eastward(w: ReturnType<typeof generateWorld>, c: number) {
  const x = w.grid.center[c * 3], z = w.grid.center[c * 3 + 2], r = Math.hypot(x, z) || 1;
  return w.wind[c * 3] * z / r - w.wind[c * 3 + 2] * x / r;
}

describe('大気・気象エンジン', () => {
  it('空気の柱が持てる水蒸気：15℃で約25 kg/m²（観測の全球平均 約25 mm）、気温とともに増える', () => {
    const w288 = saturatedColumn(288);
    expect(w288).toBeGreaterThan(18); expect(w288).toBeLessThan(40);
    expect(saturatedColumn(300)).toBeGreaterThan(w288);
    expect(saturatedColumn(700)).toBe(Infinity);
  });

  const r = run();
  it('水の総量（水蒸気＋陸の水＋海の増減）が保存される（誤差 1e-6 未満）', () => {
    const now = r.atm.vaporMass() + r.sim.hydrology.landWater() + r.w.waterOffset[0];
    expect(Math.abs(now - r.water0) / (r.atm.vaporMass() + r.sim.hydrology.landWater())).toBeLessThan(1e-6);
  });
  it('潜熱を含めてもエネルギー収支の誤差は流量の 1e-4 未満', () => {
    expect(r.maxErr).toBeLessThan(1e-4);
  });
  it('現在の地球：全球の降水量 300〜2000 mm/年、熱帯（±10°）は亜熱帯（20〜35°）より雨が多い', () => {
    const st = r.atm.stats();
    expect(st.precipitation).toBeGreaterThan(300); expect(st.precipitation).toBeLessThan(2000);
    const tropics = zonal(r.w, c => r.w.precipMean[c], -10, 10);
    const subN = zonal(r.w, c => r.w.precipMean[c], 20, 35), subS = zonal(r.w, c => r.w.precipMean[c], -35, -20);
    expect(tropics).toBeGreaterThan(1.3 * (subN + subS) / 2);
  });
  it('ハドレー循環の幅は Held & Hou の式で 15〜35°、極は赤道より乾いている', () => {
    const h = r.atm.circulation.hadley;
    expect(h).toBeGreaterThan(15); expect(h).toBeLessThan(35);
    expect(zonal(r.w, c => r.w.precipMean[c], 70, 90)).toBeLessThan(zonal(r.w, c => r.w.precipMean[c], -10, 10));
  });
  it('貿易風（東風）と偏西風：赤道寄りでは東風、中緯度（40〜60°）では西風が平均で強い', () => {
    // 1年を平均する
    const acc = new Float64Array(r.w.grid.cellCount);
    for (let i = 0; i < 36; i++) { r.sim.step(10 * DAY); for (let c = 0; c < acc.length; c++) acc[c] += eastward(r.w, c) / 36; }
    const trade = (zonal(r.w, c => acc[c], 8, 22) + zonal(r.w, c => acc[c], -22, -8)) / 2;
    const west = (zonal(r.w, c => acc[c], 38, 55) + zonal(r.w, c => acc[c], -55, -38)) / 2;
    expect(trade).toBeLessThan(0);
    expect(west).toBeGreaterThan(trade);
  });
  it('雲量は 0〜1、風は 30 m/s 以下、水蒸気・土壌の水は負にならない', () => {
    const w = r.w;
    for (let c = 0; c < w.grid.cellCount; c++) {
      expect(w.cloud[c]).toBeGreaterThanOrEqual(0); expect(w.cloud[c]).toBeLessThanOrEqual(1);
      expect(Math.hypot(w.wind[c * 3], w.wind[c * 3 + 1], w.wind[c * 3 + 2])).toBeLessThanOrEqual(30.0001);
      expect(w.vapor[c]).toBeGreaterThanOrEqual(0); expect(w.soilWater[c]).toBeGreaterThanOrEqual(0);
      expect(w.soilWater[c]).toBeLessThanOrEqual(150.0001);
    }
  });
  it('マグマオーシャン・高温の水蒸気大気では雨を計算しない（未計算）', () => {
    for (const id of ['molten', 'cooled']) {
      const { atm, w } = run({ ...presetById(id)!.params, gridResolution: 32 }, 0.3);
      expect(atm.moistActive).toBe(false);
      for (const p of w.precipitation) expect(p).toBe(0);
    }
  });
  it('保存して復元しても続きが同じ（水蒸気・土壌の水を含む）', () => {
    const a = run(modern, 0.2, 10 * DAY, 'det');
    const rec = newRecord(a.w); rec.simTime = a.w.simTime;
    const { world: b } = restore(rec, encodeFields(a.w));
    const sb = new Simulation(b);
    for (let i = 0; i < 5; i++) { a.sim.step(10 * DAY); sb.step(10 * DAY); }
    expect(physicsHash(b)).toBe(physicsHash(a.w));
  });
  it('「1日/秒」の刻み（6時間）でも安定し、降水の年平均が育つ', () => {
    const { w } = run(modern, 0.1, 6 * 3600, 'day');
    let s = 0; for (const p of w.precipMean) { expect(Number.isFinite(p)).toBe(true); s += p; }
    expect(s / w.grid.cellCount * YEAR).toBeGreaterThan(0);
  });
});
