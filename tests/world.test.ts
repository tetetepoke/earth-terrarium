import { describe, expect, it } from 'vitest';
import { generateWorld, oceanVolumeAt, waterLoadFactor } from '../src/sim/world';
import { presetById, PRESETS, cloneParams } from '../src/sim/planet';
import { physicsHash, newRecord, restore, encodeFields, branch } from '../src/sim/history';
import { createEnvironmentAPI } from '../src/sim/api';
import { RHO_WATER } from '../src/sim/constants';

const modern = presetById('modern')!.params;

function finite(a: ArrayLike<number>) { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true; }

describe('惑星の生成', () => {
  it('同じシードと初期条件なら同じ物理状態（ハッシュ一致）、違うシードなら違う', () => {
    const a = generateWorld('earth-001', modern), b = generateWorld('earth-001', modern), c = generateWorld('earth-002', modern);
    expect(physicsHash(a)).toBe(physicsHash(b));
    expect(physicsHash(a)).not.toBe(physicsHash(c));
    expect(a.seaLevel).toBe(b.seaLevel);
  });
  it('基準ハッシュ（エンジン 1.14.0）：生成結果が意図せず変わっていない', () => {
    // 生成方法を変えたら ENGINE_VERSION を上げ、この値を更新する
    expect(physicsHash(generateWorld('golden', { ...modern, gridResolution: 32 }))).toMatchInlineSnapshot(`"cfa0af78"`);
  });
  for (const preset of PRESETS) {
    it(`${preset.name}: NaN・負の水深・負の地殻厚が無く、水の体積が保存される`, () => {
      const w = generateWorld('check', preset.params);
      for (const f of ['surfaceHeight', 'crustThickness', 'crustDensity', 'continentality', 'waterDepth', 'slope', 'rockOxides'] as const) expect(finite(w[f])).toBe(true);
      expect(Math.min(...w.waterDepth)).toBeGreaterThanOrEqual(0);
      expect(Math.min(...w.crustThickness)).toBeGreaterThanOrEqual(0);
      const V = w.derived.liquidWaterMass / RHO_WATER;
      if (V > 0) {
        expect(w.stats.waterVolumeError).toBeLessThan(1e-6);
        expect(Math.abs(oceanVolumeAt(w, w.seaLevel!) - V) / V).toBeLessThan(1e-6);
      } else expect(w.seaLevel).toBeNull();
      // 水の総量 = 液体 + 水蒸気
      expect(Math.abs(w.derived.liquidWaterMass + w.derived.vaporMass - w.params.waterMass) / w.params.waterMass).toBeLessThan(1e-12);
    });
  }
  it('大陸地殻の面積割合が指定値になる', () => {
    for (const f of [0.15, 0.41]) {
      const w = generateWorld('frac', { ...modern, continentalFraction: f });
      let s = 0;
      for (let c = 0; c < w.grid.cellCount; c++) s += w.continentality[c] * w.area[c];
      expect(s / w.stats.totalArea).toBeCloseTo(f, 3);
    }
  });
  it('現在の地球の設定：海洋面積・平均水深・陸の平均標高が観測値に近い', () => {
    // 観測：海洋 70.8%、平均水深 約3.7 km、陸の平均標高 約0.84 km（ETOPO / Charette & Smith 2010）
    const w = generateWorld('earth-001', modern);
    expect(w.stats.oceanFraction).toBeGreaterThan(0.6);
    expect(w.stats.oceanFraction).toBeLessThan(0.85); // 既知の差：熱沈降・海嶺・水荷重が未実装のため海洋がやや広い（docs/DEVELOPMENT_STATUS.md）
    expect(w.stats.meanOceanDepth).toBeGreaterThan(2500);
    expect(w.stats.meanOceanDepth).toBeLessThan(5000);
  });
  it('水がないときの表面の高さの平均は0（基準球。海底は水の重さで沈む分だけ下がる）', () => {
    const w = generateWorld('mean', modern);
    const k = waterLoadFactor(w);
    let s = 0;
    for (let c = 0; c < w.grid.cellCount; c++) s += (w.surfaceHeight[c] + w.waterDepth[c] * (1 - 1 / k)) * w.area[c];
    expect(Math.abs(s / w.stats.totalArea)).toBeLessThan(0.5);
  });
});

describe('保存・復元・世界線', () => {
  it('記録とスナップショットから同じ状態に戻る', () => {
    const w = generateWorld('save-1', modern);
    const rec = newRecord(w);
    const json = JSON.parse(JSON.stringify(rec));
    const { world, regeneratedMatches } = restore(json, encodeFields(w));
    expect(regeneratedMatches).toBe(true);
    expect(physicsHash(world)).toBe(physicsHash(w));
    expect(world.seaLevel).toBeCloseTo(w.seaLevel!, 6);
  });
  it('壊れたスナップショットは拒否する', () => {
    const w = generateWorld('save-2', { ...modern, gridResolution: 32 });
    const f = encodeFields(w);
    f.surfaceHeight.data = f.surfaceHeight.data.slice(0, 100);
    expect(() => restore(newRecord(w), f)).toThrow();
  });
  it('分岐すると元の世界線を残したまま新しいIDになる', () => {
    const w = generateWorld('branch', { ...modern, gridResolution: 32 });
    const rec = newRecord(w);
    const b = branch(rec, 0);
    expect(b.worldlineId).not.toBe(rec.worldlineId);
    expect(b.parentWorldlineId).toBe(rec.worldlineId);
    expect(rec.parentWorldlineId).toBeNull();
  });
});

describe('環境参照API', () => {
  it('未計算の量は null とフェーズを返す', () => {
    const w = generateWorld('api', { ...cloneParams(modern), gridResolution: 32 });
    const api = createEnvironmentAPI(w);
    const s = api.sample(35.4, 133.3);
    expect(s.elevation.value).not.toBeNull();
    expect(s.surfaceTemperature.value).toBe(w.params.surfaceTemperature);
    expect(s.airTemperature.value).not.toBeNull();
    expect(s.pressure.value).toBeGreaterThan(9e4);
    expect(s.fossilFuels.value).toBeNull();
    expect(s.fossilFuels.phase).toContain('Phase 2');
    expect(api.sample(90, 0).id).toBeGreaterThanOrEqual(0);
    expect(api.sample(-90, 180).id).toBeGreaterThanOrEqual(0);
  });
});
