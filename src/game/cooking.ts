// 料理（Phase G1）。Three.js と DOM を使わない。
// - 調理方法は時代ごとに増える（ERAS・METHODS の era）。いまの時代で使えない方法は「🔒 次の時代」と表示する
// - 食材を自由に組み合わせ、決まった組み合わせなら名前のある料理、それ以外は「ごちゃまぜ焼き」
// - 栄養は食材の合計に調理方法の変化を掛ける（ゲーム用の近似）：加熱で食あたりの危険がなくなり、
//   ビタミンC・水分が減り、直火・串焼きは脂が落ちる。消化しやすくなる分としてエネルギーをわずかに増やす
import { ITEMS, type ItemId, type Nutrition } from './data';
import { PLANT_FOODS } from './catalog';

export type EraId = 'stone' | 'pottery' | 'metal';
export const ERAS: { id: EraId; name: string; icon: string }[] = [
  { id: 'stone', name: '石器時代', icon: '🪨' },
  { id: 'pottery', name: '土器の時代', icon: '🏺' },
  { id: 'metal', name: '金属の時代', icon: '⚒️' },
];
export const eraIndex = (e: EraId) => ERAS.findIndex(x => x.id === e);

export interface Method {
  id: string; name: string; icon: string; era: EraId; minutes: number; note: string;
  needFire: boolean;
  tool?: ItemId;            // 使う道具（なくならない）
  consume?: ItemId;         // 1回ごとに使う物（串の枝など）
  kcal: number; fat: number; vitC: number; water: number;
}
export const METHODS: Method[] = [
  { id: 'grill', name: '直火焼き', icon: '🔥', era: 'stone', minutes: 15, needFire: true, note: '焚き火で直接焼く。脂が少し落ち、ビタミンCは半分に', kcal: 1.05, fat: 0.9, vitC: 0.5, water: 0.6 },
  { id: 'skewer', name: '串焼き', icon: '🍢', era: 'stone', minutes: 12, needFire: true, consume: 'branch', note: '生木の枝に刺して焼く。むらなく焼け、脂がよく落ちる（枝を1本使う）', kcal: 1.05, fat: 0.85, vitC: 0.6, water: 0.7 },
  { id: 'stone_bake', name: '石焼き', icon: '🪨', era: 'stone', minutes: 20, needFire: true, tool: 'stone', note: '焚き火で熱した平らな石の上で焼く。脂が残り、焦げにくい（石は使っても残る）', kcal: 1.05, fat: 1.0, vitC: 0.7, water: 0.5 },
  { id: 'boil', name: '煮る', icon: '🏺', era: 'pottery', minutes: 30, needFire: true, note: '土器で煮る。水分が増え、栄養が汁に溶ける', kcal: 1.0, fat: 1.0, vitC: 0.4, water: 1.5 },
  { id: 'smoke', name: '燻製', icon: '💨', era: 'pottery', minutes: 120, needFire: true, note: '煙でいぶして長持ちさせる', kcal: 1.0, fat: 0.8, vitC: 0.2, water: 0.3 },
  { id: 'pan', name: '鍋で炒める', icon: '🍳', era: 'metal', minutes: 10, needFire: true, note: '金属の鍋で炒める', kcal: 1.05, fat: 1.0, vitC: 0.6, water: 0.6 },
];
export const methodById = (id: string) => METHODS.find(m => m.id === id);

export interface DishDef { id: ItemId; ingredients: Partial<Record<ItemId, number>>; methods: string[] }
/** 名前のある料理（食材の組み合わせ・使える方法）。同じ組み合わせでも方法で栄養が変わる */
export const DISHES: DishDef[] = [
  { id: 'cooked_meat', ingredients: { raw_meat: 1 }, methods: ['grill', 'stone_bake'] },
  { id: 'meat_skewer', ingredients: { raw_meat: 2 }, methods: ['skewer'] },
  { id: 'berry_meat', ingredients: { raw_meat: 1, berries: 1 }, methods: ['grill', 'skewer', 'stone_bake'] },
  { id: 'walnut_meat', ingredients: { raw_meat: 1, walnut: 1 }, methods: ['stone_bake', 'grill'] },
  { id: 'forest_platter', ingredients: { raw_meat: 1, berries: 1, walnut: 1 }, methods: ['stone_bake', 'grill'] },
  { id: 'roasted_walnut', ingredients: { walnut: 2 }, methods: ['stone_bake', 'grill'] },
  { id: 'baked_berries', ingredients: { berries: 2 }, methods: ['stone_bake', 'skewer'] },
];
// 植物の食材の「焼いた〇〇」（単品・直火か石焼き）。データから作る（G3-2）
for (const f of PLANT_FOODS) DISHES.push({ id: `roast_${f.item}`, ingredients: { [f.item]: 1 }, methods: ['grill', 'stone_bake'] });
/** 料理に使える食材：肉と、食べ物の食材すべて（水は除く） */
export const INGREDIENTS: ItemId[] = ['raw_meat', ...Object.values(ITEMS).filter(it => it.category === 'food' && it.id !== 'raw_meat' && it.id !== 'water_bark').map(it => it.id)];
export const MAX_SLOTS = 4;

/** 食材の合計に調理方法の変化を掛けた栄養（1皿ぶん）。食あたりの危険はなくなる */
export function cookNutrition(ingredients: ItemId[], method: Method): Nutrition {
  const sum: Nutrition = { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 };
  for (const id of ingredients) { const f = ITEMS[id].food; if (!f) continue; for (const k of Object.keys(sum) as (keyof Nutrition)[]) sum[k] += f[k]; }
  const fat = sum.fat * method.fat;
  return {
    kcal: Math.round((sum.kcal - (sum.fat - fat) * 9) * method.kcal), // 落ちた脂の分（1 g = 9 kcal）を引く
    protein: round1(sum.protein), fat: round1(fat), carb: round1(sum.carb),
    vitC: round1(sum.vitC * method.vitC), water: round2(sum.water * method.water),
  };
}
const round1 = (v: number) => Math.round(v * 10) / 10, round2 = (v: number) => Math.round(v * 100) / 100;

/** 選んだ食材と方法で何ができるか（名前のある料理か、ごちゃまぜ焼き） */
export function resolveDish(ingredients: ItemId[], methodId: string): { dish: ItemId; named: boolean } | null {
  if (!ingredients.length) return null;
  const count: Partial<Record<ItemId, number>> = {};
  for (const id of ingredients) count[id] = (count[id] ?? 0) + 1;
  const same = (a: Partial<Record<ItemId, number>>) => Object.keys({ ...a, ...count }).every(k => (a[k as ItemId] ?? 0) === (count[k as ItemId] ?? 0));
  const d = DISHES.find(x => same(x.ingredients) && x.methods.includes(methodId));
  return d ? { dish: d.id, named: true } : { dish: 'mixed_grill', named: false };
}

/** 料理の代表の栄養（名前のある料理の図鑑・ポーチ表示用。いちばん目の方法で計算） */
export function dishDefaultNutrition(id: ItemId): Nutrition | null {
  const d = DISHES.find(x => x.id === id); if (!d) return null;
  const ing: ItemId[] = []; for (const [k, n] of Object.entries(d.ingredients) as [ItemId, number][]) for (let i = 0; i < n; i++) ing.push(k);
  return cookNutrition(ing, methodById(d.methods[0])!);
}

// 名前のある料理の代表の栄養を ITEMS に入れる（ポーチ・図鑑の表示用。実際に作った料理は game.dishFood に方法ごとの値を持つ）
for (const d of DISHES) { const n = dishDefaultNutrition(d.id); if (n) ITEMS[d.id].food = n; }
ITEMS.mixed_grill.food = cookNutrition(['raw_meat', 'berries'], METHODS[0]);
