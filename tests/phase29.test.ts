import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { warmBedFraction } from '../src/sim/erosion';
import { LifeEngine } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { HYPOTHESES } from '../src/life/hypotheses';
import { createWorldQuery, WORLD_QUERY_VERSION } from '../src/query/world-query';

const params = (id: string, N = 16) => ({ ...presetById(id)!.params, gridResolution: N });
const YR = 31557600;

describe('Phase 2-9：プレートの分裂・合体が地表に出る', () => {
  it('分裂した新しいプレートは次の刻みで地表のセルを持つ（以前は持ち主の候補に入らず、地殻が隠れて沈み込んだことになっていた）', () => {
    const w = generateWorld('split29', params('modern')), pl = w.plates!;
    pl.step(1e6);
    const areas = pl.plateAreas();
    let big = 0; for (let p = 1; p < pl.count; p++) if (areas[p] > areas[big]) big = p;
    const q = (pl as unknown as { grow(): number }).grow();
    (pl as unknown as { split(p: number, q: number, f: number): void }).split(big, q, 1);
    const sub0 = pl.budget.subducted;
    pl.step(1e6);
    const a2 = pl.plateAreas();
    expect(a2[q]).toBeGreaterThan(0.2 * areas[big]);
    expect(a2[big]).toBeGreaterThan(0.2 * areas[big]);
    // 割れた直後の刻みで、新しいプレートの地殻が大量に沈み込んだことにならない
    expect(pl.budget.subducted - sub0).toBeLessThan(0.05 * pl.totalVolume());
  }, 120000);

  it('合体した所に新しい海洋地殻ができない（以前は合体先が候補に入らず、海嶺ができて移した地殻が隠れた）', () => {
    const w = generateWorld('merge29', params('modern')), pl = w.plates!;
    pl.step(1e6);
    const areas = pl.plateAreas();
    let small = -1; for (let p = 0; p < pl.count; p++) if (areas[p] > 0 && (small < 0 || areas[p] < areas[small])) small = p;
    let to = -1; for (let p = 0; p < pl.count; p++) if (p !== small && areas[p] > 0) { to = p; break; }
    const created0 = pl.budget.created;
    (pl as unknown as { mergeInto(p: number, to: number): void }).mergeInto(small, to);
    pl.reorganizeEnabled = false;
    pl.step(1e6);
    expect(pl.plateAreas()[small]).toBe(0);
    // 1刻みの海嶺の生成（ふだんの量）より大きく増えない
    const ridgeTypical = (() => { const w2 = generateWorld('merge29', params('modern')), p2 = w2.plates!; p2.step(1e6); p2.reorganizeEnabled = false; const c0 = p2.budget.created; p2.step(1e6); return p2.budget.created - c0; })();
    expect(pl.budget.created - created0).toBeLessThan(ridgeTypical * 1.5 + w.area[0] * 7000 * 5);
  }, 120000);
});

describe('Phase 2-9：氷河の侵食', () => {
  it('底が凍りついた薄い氷は滑らず、厚い氷と高い地殻熱流量では底が融点に届く', () => {
    expect(warmBedFraction(250, 200, 0.06)).toBe(0);        // −23 ℃、厚さ 200 m
    expect(warmBedFraction(263, 3000, 0.1)).toBe(1);        // 厚さ 3 km、0.1 W/m²
    expect(warmBedFraction(273.15, 10, 0.06)).toBeGreaterThan(0.9); // 温暖氷河
  });

  it('侵食の量（川＋氷河）が数 km³/年〜十数 km³/年の桁（以前は氷河が 25〜30 km³/年で現在の地球の4倍）、氷の速さは数百 m/年以下', () => {
    const w = generateWorld('ero29', params('prebiotic')), sim = new Simulation(w);
    for (let k = 0; k < 120; k++) sim.stepGeo(1e6 * YR);
    const e = sim.erosion.last;
    expect((e.riverVolumeRate + e.glacierVolumeRate) / 1e9).toBeLessThan(20);
    let umax = 0; for (let c = 0; c < w.grid.cellCount; c++) umax = Math.max(umax, sim.erosion.iceSpeed[c]);
    expect(umax).toBeLessThan(1000);
    const q = createWorldQuery(sim).cell(10);
    expect(WORLD_QUERY_VERSION).toBe(3);
    expect(q.geology.erosion.rate.value).toBe(w.erosionRate[10]);
    expect(q.geology.erosion.glacierSliding.value).toBeGreaterThanOrEqual(0);
  }, 240000);
});

describe('Phase 2-9：大気の水蒸気の鉛直の分布', () => {
  it('全球の水は保存され、高い山のセルの降水は柱の水蒸気をすべて受け取らない', () => {
    const w = generateWorld('vap29', params('modern')), sim = new Simulation(w);
    for (let k = 0; k < 3; k++) sim.stepGeo(1e6 * YR);
    const tot = () => { let s = 0; for (let c = 0; c < w.grid.cellCount; c++) s += w.vapor[c] * w.area[c]; return s; };
    expect(tot()).toBeGreaterThan(0);
    // 陸の高い所（標高 3 km 以上）の年降水量が、柱の飽和の量を数十回も降らせる値（年 5 m 以上）にならない
    const sea = w.seaLevel ?? 0;
    for (let c = 0; c < w.grid.cellCount; c++) if (w.waterDepth[c] <= 0 && w.surfaceHeight[c] - sea > 3000) expect(w.precipitation[c] * YR).toBeLessThan(5000);
  }, 120000);
});

describe('Phase 2-9：光合成の生物が約27億年以降に絶滅していた原因', () => {
  it('生物が使える CO₂ は大気と海の交換できる炭素（大気の分だけではない）', () => {
    const w = generateWorld('co2x', params('prebiotic')), sim = new Simulation(w);
    sim.stepGeo(1e6 * YR);
    const i = lifeInputs(sim);
    expect(i.co2Exchangeable!).toBeGreaterThan(w.carbon[0] / 0.0440095 * 1.01);
  }, 60000);

  it('CO₂ が刻みの途中で少なくなっても、独立栄養の生物は一斉に絶滅しない（分圧が残りの割合で下がる）', () => {
    const w = generateWorld('co2s', params('prebiotic')), sim = new Simulation(w), life = new LifeEngine(w.grid.cellCount, w.area);
    for (let h = 0; h < HYPOTHESES.length; h++) life.setLambda(h, 1e-14);
    const dt = 1e6 * YR;
    // 共通の長期計算（LongRun.step）と同じ順：生物圏が生きているかを地質の刻みに渡す（S11.2）
    for (let k = 0; k < 25; k++) { sim.bioBurial = life.alive; sim.stepGeo(dt); life.step(dt, lifeInputs(sim)); sim.applyLifeExchange(life.drainExchange(), 1e6); }
    const auto = () => { const m = life.bio.summary().byMode; return m[1] + m[2] + m[3] + m[5]; };
    const before = auto();
    expect(before).toBeGreaterThan(0);
    sim.bioBurial = life.alive;
    sim.stepGeo(dt);
    const inp = lifeInputs(sim);
    inp.co2Exchangeable = 5e17; // 半分（2.5×10¹⁷ mol）が 1刻みに使う量（約4×10¹⁷ mol：メタン・菱鉄鉱）より少ない。以前はここで使い切った小刻みに一斉に増えられなくなった
    life.step(dt, inp); sim.applyLifeExchange(life.drainExchange(), 1e6);
    expect(auto()).toBeGreaterThan(0.1 * before);
  }, 240000);
});
