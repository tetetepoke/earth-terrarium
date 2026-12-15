// Phase G1：料理（食材の組み合わせ・調理方法・時代・栄養の変化）。描画なし。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';
import { cookNutrition, methodById, resolveDish, METHODS, DISHES } from '../src/game/cooking';
import { ITEMS } from '../src/game/data';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = () => new Game(env, regionFromBuffers(env, H, WR), 1);
const withFire = () => { const g = newGame(); g.fires.push({ id: 99, x: g.player.x + 1, z: g.player.z, lit: true, fuel: 500, cooking: [], cooked: 0 }); return g; };

describe('G1 料理', () => {
  it('組み合わせで料理が決まり、決まらない組み合わせは「ごちゃまぜ焼き」', () => {
    expect(resolveDish(['raw_meat'], 'grill')).toEqual({ dish: 'cooked_meat', named: true });
    expect(resolveDish(['raw_meat', 'raw_meat'], 'skewer')!.dish).toBe('meat_skewer');
    expect(resolveDish(['walnut', 'berries', 'raw_meat'], 'stone_bake')!.dish).toBe('forest_platter'); // 順番は自由
    expect(resolveDish(['berries', 'walnut'], 'grill')).toEqual({ dish: 'mixed_grill', named: false });
    expect(resolveDish([], 'grill')).toBeNull();
  });
  it('調理方法で栄養が変わる：火を通すと食あたりの危険がなくなり、ビタミンCが減り、直火・串焼きは脂が落ちる', () => {
    const raw = ITEMS.raw_meat.food!, berries = ITEMS.berries.food!;
    const grill = cookNutrition(['raw_meat', 'berries'], methodById('grill')!);
    const stone = cookNutrition(['raw_meat', 'berries'], methodById('stone_bake')!);
    expect(grill.vitC).toBeLessThan(berries.vitC);
    expect(grill.fat).toBeLessThan(raw.fat + berries.fat);
    expect(stone.fat).toBeCloseTo(raw.fat + berries.fat, 5);
    expect(grill.protein).toBeCloseTo(raw.protein + berries.protein, 5);
    expect((grill as { rawRisk?: number }).rawRisk).toBeUndefined();
  });
  it('焚き火のそばでしか料理できず、串焼きは枝を1本使い、石焼きは石が必要（なくならない）', () => {
    const g = newGame(); g.inv.add('raw_meat', 3); g.inv.add('branch', 1); g.inv.add('stone', 1);
    expect(g.cookProblem(['raw_meat'], 'grill')).toContain('焚き火');
    const f = withFire(); f.inv.add('raw_meat', 4); f.inv.add('branch', 1);
    expect(f.cookDish(['raw_meat', 'raw_meat'], 'skewer')).toBe('meat_skewer');
    expect(f.inv.count('branch')).toBe(0); expect(f.inv.count('raw_meat')).toBe(2);
    expect(f.cookProblem(['raw_meat'], 'stone_bake')).toContain('石');
    f.inv.add('stone'); expect(f.cookDish(['raw_meat'], 'stone_bake')).toBe('cooked_meat'); expect(f.inv.count('stone')).toBe(1);
  });
  it('時代：石器時代では「煮る」などは使えず、時代が進むと使える構造', () => {
    const f = withFire(); f.inv.add('raw_meat');
    expect(METHODS.some(m => m.era !== 'stone')).toBe(true);
    expect(f.cookProblem(['raw_meat'], 'boil')).toContain('次の時代');
    f.era = 'pottery'; expect(f.cookProblem(['raw_meat'], 'boil')).toBeNull();
  });
  it('食べると、作った方法の栄養が体に入る（同じ料理は持っている分で平均）', () => {
    const f = withFire(); f.inv.add('raw_meat', 2); f.inv.add('stone');
    f.cookDish(['raw_meat'], 'grill'); f.cookDish(['raw_meat'], 'stone_bake');
    const g1 = cookNutrition(['raw_meat'], methodById('grill')!), s1 = cookNutrition(['raw_meat'], methodById('stone_bake')!);
    expect(f.foodOf('cooked_meat')!.fat).toBeCloseTo((g1.fat + s1.fat) / 2, 5);
    const k = f.body.kcal = 800; f.eat('cooked_meat');
    expect(Math.abs(f.body.kcal - (k + (g1.kcal + s1.kcal) / 2))).toBeLessThan(5); // 食べる3分の消費ぶん
    expect(f.knownDishes).toContain('cooked_meat');
  });
  it('どの料理にも図鑑の共通ID・3Dモデルの対応表・代表の栄養がある', () => {
    const atlas = JSON.parse(readFileSync(new URL('../public/play/atlas/game-atlas.json', import.meta.url), 'utf8'));
    for (const d of [...DISHES.map(x => x.id), 'mixed_grill' as const]) { expect(atlas.entries[ITEMS[d].atlasId], d).toBeTruthy(); expect(ITEMS[d].food!.kcal).toBeGreaterThan(0); expect(ITEMS[d].category).toBe('dish'); }
  });
  it('以前の保存データ（料理の情報なし）でも再開できる', () => {
    const g = newGame(); g.inv.add('cooked_meat'); const s = JSON.parse(JSON.stringify(g.save())); delete s.era; delete s.dishFood; delete s.knownDishes;
    const h = newGame(); expect(h.load(s)).toBe(true); expect(h.era).toBe('stone'); expect(h.foodOf('cooked_meat')!.kcal).toBeGreaterThan(0);
  });
});
