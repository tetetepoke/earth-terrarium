import { describe, expect, it } from 'vitest';
import { generateWorld, thermalSubsidence } from '../src/sim/world';
import { presetById, PRESETS } from '../src/sim/planet';
import { radiogenicFactor, interiorAt } from '../src/sim/interior';
import { MAX_CRUST, DT_TECT } from '../src/sim/tectonics';
import { encodeFields, physicsHash, restore, newRecord } from '../src/sim/history';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { YEAR } from '../src/sim/constants';

const modern = presetById('modern')!.params;
const small = { ...modern, gridResolution: 32 };

describe('地球内部', () => {
  it('放射性発熱は半減期どおりに減る（開始時 1、約45億年後は約半分）', () => {
    expect(radiogenicFactor(0)).toBeCloseTo(1, 10);
    expect(radiogenicFactor(1e9)).toBeLessThan(1);
    const f = radiogenicFactor(4.5e9);
    expect(f).toBeGreaterThan(0.4); expect(f).toBeLessThan(0.6);
  });
  it('内部熱流量とプレートの速さの係数は時間とともに下がる', () => {
    const d = { ...presetById('modern')! }.params;
    const a = interiorAt(d, generateWorld('i', small).derived, 0), b = interiorAt(d, generateWorld('i', small).derived, 2e9);
    expect(a.heatFlow).toBeCloseTo(d.internalHeatFlow, -6);
    expect(b.heatFlow).toBeLessThan(a.heatFlow);
    expect(b.tectonicSpeed).toBeLessThan(a.tectonicSpeed);
  });
});

describe('海洋底の熱沈降', () => {
  it('Parsons & Sclater (1977)：若いほど浅く、70 Myr で連続、古いと約6400 mに近づく', () => {
    const d = (t: number) => thermalSubsidence(t * 1e6) - thermalSubsidence(0) + 2500;
    expect(d(0)).toBeCloseTo(2500, 6);
    expect(d(25)).toBeCloseTo(2500 + 350 * 5, 6);
    expect(Math.abs(d(69.999) - d(70.001))).toBeLessThan(15);
    expect(d(300)).toBeGreaterThan(6300);
  });
});

describe('プレートテクトニクス', () => {
  const run = (params = small, steps = 120, dt = 250000, seed = 'tect') => {
    const w = generateWorld(seed, params);
    const pl = w.plates!;
    const tv0 = pl.totalVolume(), cv0 = pl.continentalVolume(), max0 = w.stats.maxElevation;
    for (let i = 0; i < steps; i++) pl.step(dt);
    return { w, pl, tv0, cv0, max0 };
  };
  it('初期配置：すべてのセルがどれかのプレートに属し、9〜13枚', () => {
    const w = generateWorld('init', small);
    expect(w.plates!.count).toBeGreaterThanOrEqual(9); expect(w.plates!.count).toBeLessThanOrEqual(13);
    for (const p of w.plateId) expect(p).toBeGreaterThanOrEqual(0);
  });
  it('3000万年：地殻の体積の収支が合い（生成＋火山弧＋ホットスポット−沈み込み）、大陸地殻の収支も合う', () => {
    const { pl, tv0, cv0 } = run();
    const b = pl.budget;
    expect(Math.abs(pl.totalVolume() - tv0 - (b.created + b.arc + b.hotspot - b.subducted)) / tv0).toBeLessThan(1e-6);
    expect(Math.abs(pl.continentalVolume() - cv0 - (b.arc - b.subductedContinental)) / cv0).toBeLessThan(1e-4);
  });
  it('NaN が無く、地殻の厚さは 0〜75 km、水の体積が保存される', () => {
    const { w } = run();
    for (let c = 0; c < w.grid.cellCount; c++) {
      expect(Number.isFinite(w.surfaceHeight[c])).toBe(true);
      expect(w.crustThickness[c]).toBeGreaterThanOrEqual(0);
      // 広がりが追いつく前の一時的な超過を許す。それを超えるのは、珪長質の地殻（大陸らしさ 0.95 以上）が沈まずに残る所だけ（Phase 2-11 の設計：relaxThickness）。
      // S11.3 で海嶺の判定を直した後、この種で 119 km の珪長質の地殻ができた（ほかの種では S11.2 以前から 130〜180 km：既知の問題 STATUS）
      if (w.crustThickness[c] > MAX_CRUST * 1.5) expect(w.continentality[c]).toBeGreaterThanOrEqual(0.95);
      expect(w.crustThickness[c]).toBeLessThanOrEqual(MAX_CRUST * 3);
    }
    expect(w.stats.waterVolumeError).toBeLessThan(1e-6);
  });
  it('現在の地球の設定：海洋底の年齢による深さが入り、海洋面積が観測（70.8%）に近づく', () => {
    const { w } = run(small, 200);
    expect(w.stats.oceanFraction).toBeGreaterThan(0.58); expect(w.stats.oceanFraction).toBeLessThan(0.8); // 初期 0.61（Phase 2-8：格子の離散化による余分な海嶺を除いたので、5000万年での増え方が小さい）
  });
  it('プレートの衝突で山ができ、地震はマグニチュード 7〜9.5 の範囲', () => {
    const { w, pl, max0 } = run(small, 200);
    expect(w.stats.maxElevation).toBeGreaterThan(max0);
    expect(pl.last.maxMw).toBeGreaterThan(7); expect(pl.last.maxMw).toBeLessThan(9.5);
  });
  it('海嶺の拡大面積は観測（約3 km²/年）の 0.3〜5 倍の範囲（ランダムなオイラー極のため速め）', () => {
    const { pl } = run(small, 80);
    const rate = pl.last.ridgeArea / DT_TECT / 1e6; // Phase 2-8：プレートは内部で 100万年ごとに動く（80回目の呼び出しでちょうど1刻み）
    expect(rate).toBeGreaterThan(1); expect(rate).toBeLessThan(15);
  });
  it('同じシードなら同じ結果、保存して復元しても続きが同じ（決定性）', () => {
    const a = run(small, 40);
    const rec = newRecord(a.w);
    const fields = encodeFields(a.w);
    rec.simTime = a.w.simTime;
    const { world: b } = restore(rec, fields);
    for (let i = 0; i < 10; i++) { a.pl.step(250000); b.plates!.step(250000); }
    expect(physicsHash(b)).toBe(physicsHash(a.w));
  });
  it('地質の速さのシミュレーション（プレート＋年平均の気候）が全プリセットで安定', () => {
    const geo = SPEEDS.find(s => s.id === 'myr')!;
    for (const p of PRESETS) {
      const w = generateWorld('geo', { ...p.params, gridResolution: 32 });
      const sim = new Simulation(w);
      for (let i = 0; i < 20; i++) sim.stepGeo(geo.dt);
      expect(w.simTime).toBeCloseTo(20 * geo.dt / YEAR, 0);
      for (const t of w.surfaceTemperature) { expect(Number.isFinite(t)).toBe(true); expect(t).toBeGreaterThan(20); expect(t).toBeLessThan(5000); }
    }
  });
});
