import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { ENTRIES, FOODS, entryById } from '../src/atlas/entries';
import { airBlock, spread, suits, type CellEnv } from '../src/atlas/habitat';
import { FOOD_SHAPES, foodModel } from '../src/atlas/food-models';
import { animalModel, hasAnimalShape } from '../src/atlas/animal-models';
import { GroundFauna } from '../src/render/ground-fauna';
import * as THREE from 'three';
import { parseEarth } from '../src/earth/data';
import { floraAt } from '../src/earth/flora';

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
  it('地上から別の土地へ移るときも、会いに来た動物が着いた所の正面にいる', async () => {
    const f = new GroundFauna(), from = new THREE.Vector3(0, 0, 1), to = new THREE.Vector3(0, 0.3, 1).normalize();
    const sampler = { seaRadius: () => 999, surfaceRadiusAt: () => 1000, grid: { cellAt: (_x: number, y: number) => y > 0.2 ? 1 : 0 } } as any;
    const a = (id: string) => ({ id, sea: false, fly: false, size: 0.05 });
    f.source = { at: c => c ? [a('DOG'), a('GORILLA')] : [a('DOG')], first: () => 'GORILLA', model: async () => new THREE.Group() };
    for (let i = 0; i <= 40; i++) f.update(from.clone().lerp(to, 1 - (1 - i / 40) ** 3).normalize(), true, sampler, i * 16, i < 40);
    await new Promise(r => setTimeout(r, 0)); f.update(to, true, sampler, 800);
    const at = to.clone().multiplyScalar(1000), near = f.group.children.reduce((p, q) => p.position.distanceTo(at) < q.position.distanceTo(at) ? p : q);
    expect(near.userData.figure).toBe('GORILLA');
    expect(near.position.distanceTo(at)).toBeLessThan(0.05);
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
  const earth = () => { const b = gunzipSync(readFileSync('public/earth/earth-data.bin')); return parseEarth(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer); };
  it('統合版の地球：酸素があり、図鑑のほとんどの生き物に場所がある', () => {
    const e = earth(), env = Array.from({ length: e.cells }, (_, c) => e.env(c));
    expect(e.head.o2).toBeGreaterThan(0.18); expect(e.head.o2).toBeLessThan(0.25);
    expect(airBlock('land', e.air)).toBeNull();
    for (const v of env) expect(Number.isFinite(v.tempC) && Number.isFinite(v.precipMm!) && v.depthM >= 0).toBe(true);
    const need = ENTRIES.filter(x => x.need), none = need.filter(x => !env.some(v => suits(x.need!, v) > 0));
    expect(none.length / need.length).toBeLessThan(0.05);
  });
  it('陸か海かが、データの高さと水深で一致する', () => {
    const e = earth(); let bad = 0;
    for (let c = 0; c < e.cells; c++) if ((e.f.depth[c] > 0) !== (e.f.height[c] < e.head.seaLevel)) bad++;
    expect(bad / e.cells).toBeLessThan(0.002);
  });
  it('植生：海には無く、氷・砂漠・森が気候どおりに分かれ、地球には緑の陸がある', () => {
    expect(floraAt(land({ depthM: 10 }))).toBeNull();
    expect(floraAt(land({ ice: true }))!.name).toBe('氷の大地');
    expect(floraAt(land({ tempC: 25, precipMm: 50 }))!.name).toBe('砂漠');
    expect(floraAt(land({ tempC: 26, precipMm: 2500 }))!.name).toBe('熱帯の森');
    expect(floraAt(land({ tempC: 0, precipMm: 700 }))!.name).toBe('針葉樹の森');
    const e = earth(), names = new Set(Array.from({ length: e.cells }, (_, c) => floraAt(e.env(c))?.name));
    expect(names.size).toBeGreaterThanOrEqual(8);
  });
});
