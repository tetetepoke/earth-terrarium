import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { ENTRIES, FOODS, entryById } from '../src/atlas/entries';
import { airBlock, spread, suits, type CellEnv } from '../src/atlas/habitat';
import { FOOD_SHAPES, foodModel } from '../src/atlas/food-models';
import { animalModel, hasAnimalShape } from '../src/atlas/animal-models';
import { GroundFauna } from '../src/render/ground-fauna';
import * as THREE from 'three';
import { fromFileJSON, unpackFields } from '../src/storage/save-store';
import { physicsHash, restore } from '../src/sim/history';
import { ENGINE_VERSION } from '../src/sim/version';

const land = (o: Partial<CellEnv> = {}): CellEnv => ({ tempC: 25, precipMm: 900, elevM: 300, depthM: 0, fresh: true, coast: false, ice: false, ...o });
const of = (name: string) => ENTRIES.find(e => e.name === name)!;
const AIR = { pO2: 21200, pCO2: 42 };

describe('統合版の図鑑', () => {
  it('ID が重複せず、材料と動物のつながりが切れていない', () => {
    expect(new Set(ENTRIES.map(e => e.id)).size).toBe(ENTRIES.length);
    expect(ENTRIES.filter(e => e.kind === 'animal').length).toBeGreaterThanOrEqual(179);
    expect(FOODS.length).toBeGreaterThanOrEqual(100);
    for (const e of ENTRIES) { for (const m of e.madeOf ?? []) expect(entryById(m), `${e.name} ${m}`).toBeTruthy(); if (e.fromAnimal) expect(entryById(e.fromAnimal)?.kind).toBe('animal'); }
  });
  it('すべての食べ物の形が作れる（中身があり、NaN が無い）', () => {
    for (const f of FOODS) {
      expect(FOOD_SHAPES, f.name).toContain(f.shape);
      let n = 0; foodModel(f.shape, f.colors).traverse(o => { const g = (o as any).geometry; if (g) { n += g.attributes.position.count; expect([...g.attributes.position.array].every(Number.isFinite), f.name).toBe(true); } });
      expect(n, f.name).toBeGreaterThan(30);
    }
  });
  it('正式な GLB の無い動物には、すべて種ごとの仮モデルがある', () => {
    const atlas = JSON.parse(readFileSync('public/play/atlas/game-atlas.json', 'utf8'));
    for (const e of ENTRIES) if (e.animal && !atlas.entries[e.id]?.model) {
      expect(hasAnimalShape(e.id), e.name).toBe(true);
      animalModel(e.animal)!.traverse(o => { const g = (o as any).geometry; if (g) expect([...g.attributes.position.array].every(Number.isFinite), e.name).toBe(true); });
    }
  });
  it('気候に合う所だけを選ぶ', () => {
    expect(suits(of('ライオン').need!, land())).toBeGreaterThan(0);
    expect(suits(of('ライオン').need!, land({ tempC: -10 }))).toBe(0);
    expect(suits(of('ライオン').need!, land({ depthM: 100 }))).toBe(0);
    expect(suits(of('バナナ').need!, land({ precipMm: 2000 }))).toBeGreaterThan(0);
    expect(suits(of('バナナ').need!, land({ tempC: 8, precipMm: 2000 }))).toBe(0);
    expect(suits(of('コムギ').need!, land({ precipMm: null }))).toBe(0);
    expect(suits(of('コムギ').need!, land({ tempC: 10, precipMm: 600, ice: true }))).toBe(0);
    expect(suits(of('クマノミ').need!, land({ depthM: 50, tempC: 27 }))).toBeGreaterThan(0);
    expect(suits(of('カワウソ').need!, land({ tempC: 12, fresh: false }))).toBe(0);
  });
  it('酸素の無い空気・二酸化炭素の多い空気では暮らせない', () => {
    expect(airBlock('land', AIR)).toBeNull();
    expect(airBlock('land', { pO2: 0, pCO2: 42 })).toBe('o2');
    expect(airBlock('land', { pO2: 21200, pCO2: 1e4 })).toBe('co2');
    expect(airBlock('plant', { pO2: 21200, pCO2: 1e4 })).toBeNull();
  });
  it('動物は地面に降りるまで見えず、離れると消える。会いに来た動物が目の前にいる', async () => {
    const f = new GroundFauna(), up = new THREE.Vector3(0, 0, 1);
    const sampler = { seaRadius: () => 999, surfaceRadiusAt: () => 1000, grid: { cellAt: () => 0 } } as any;
    const land = (id: string) => ({ id, sea: false, fly: false, size: 0.05 });
    f.source = { at: () => [land('X'), land('LION'), { ...land('FISH'), sea: true }], first: () => 'LION', model: async () => new THREE.Group() };
    f.update(up, false, sampler, 0);
    expect(f.group.visible).toBe(false); expect(f.count).toBe(0);
    f.update(up, true, sampler, 0); await new Promise(r => setTimeout(r, 0));
    expect(f.group.visible).toBe(true); expect(f.count).toBeGreaterThan(5);
    f.update(up, true, sampler, 16);
    const near = f.group.children.reduce((a, b) => a.position.distanceTo(up.clone().multiplyScalar(1000)) < b.position.distanceTo(up.clone().multiplyScalar(1000)) ? a : b);
    expect(near.userData.figure).toBe('LION');
    expect(f.group.children.some(o => o.userData.figure === 'FISH')).toBe(false);
    f.update(up, false, sampler, 32);
    expect(f.group.visible).toBe(false); expect(f.group.children.length).toBe(0);
  });
  it('離れた場所を選び、同じ入力なら同じ結果', () => {
    const c = [1, 0, 0, 0.999, 0.0447, 0, 0, 1, 0, 0, 0, 1];
    const a = spread([0, 1, 2, 3], [1, 1, 1, 1], c, 4, 0.3);
    expect(a.length).toBe(3);
    expect(spread([0, 1, 2, 3], [1, 1, 1, 1], c, 4, 0.3)).toEqual(a);
  });
  it('取り込んだ GLB がすべて対応表につながっている', () => {
    const atlas = JSON.parse(readFileSync('public/play/atlas/game-atlas.json', 'utf8'));
    for (let i = 2; i <= 40; i++) { const e = atlas.entries[`CL-A${String(i).padStart(3, '0')}`]; expect(e?.model, `CL-A${i}`).toBeTruthy(); expect(existsSync('public/play/atlas/' + e.model)).toBe(true); }
  });
  it('同梱の地球：いまのエンジンの版で復元でき、気候ができていて、図鑑のほとんどに場所がある', async () => {
    const d = fromFileJSON(gunzipSync(readFileSync('public/atlas/earth.bin')).toString());
    expect(d.record.engineVersion).toBe(ENGINE_VERSION); // 変わったら scripts/build-atlas-earth.mts で作り直す
    const { world: w } = restore(d.record, await unpackFields(d.fields));
    expect(physicsHash(w)).toBe(d.record.snapshots[d.record.snapshots.length - 1].hash);
    const sea = w.seaLevel ?? 0;
    const env = Array.from({ length: w.grid.cellCount }, (_, c): CellEnv => { const depthM = w.waterDepth[c], elevM = depthM > 0 ? 0 : Math.max(0, w.surfaceHeight[c] - sea); return { tempC: w.surfaceTemperature[c] - 273.15 - 0.0065 * elevM, precipMm: w.precipMean[c] * 31557600, elevM, depthM, fresh: w.discharge[c] > 10 || w.lake[c] > 0, coast: depthM <= 0 && [0, 1, 2, 3].some(k => w.waterDepth[w.grid.neighbors[c * 4 + k]] > 0), ice: w.glacier[c] > 50 }; });
    const need = ENTRIES.filter(e => e.need), none = need.filter(e => !env.some(v => suits(e.need!, v) > 0));
    expect(none.length / need.length).toBeLessThan(0.05);
  });
});
