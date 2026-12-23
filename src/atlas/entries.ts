// 図鑑の項目（統合版）：動物カタログ・食べ物図鑑・ゲームの原始の食べ物を、同じ形にそろえる。Three.js・DOM を使わない。
import { CATALOG, PLANT_CATALOG, type AnimalProfile } from '../game/catalog';
import { ITEMS } from '../game/data';
import '../game/cooking'; // 料理の栄養（食材の合計）を ITEMS に入れる
import foodsJson from './foods.json';
import detailsJson from './animal-details.json';
import type { Need } from './habitat';

export interface AnimalDetail { en?: string; order?: string; family?: string; habitat?: string; diet?: string; lifespan?: string; sources?: string[] }
export interface FoodSource { kind: 'crop' | 'sea' | 'animal' | 'made' | 'none'; tempC?: [number, number]; precipMm?: [number, number]; elevMaxM?: number; depthM?: [number, number]; animal?: string; from?: string[] }
export interface FoodDef { id: string; name: string; icon: string; cat: string; shape: string; colors: string[]; source: FoodSource; kcal: number; note: string; est: boolean }

export interface Entry {
  id: string; kind: 'animal' | 'food'; name: string; cat: string; icon: string;
  /** 自然に暮らす・育つのに要る条件。null は場所を決められないもの（料理など） */
  need: Need | null;
  /** 条件を借りている動物（肉・卵・乳） */
  fromAnimal?: string;
  /** 材料 */
  madeOf?: string[];
  heightM: number;
  animal?: AnimalProfile; detail?: AnimalDetail; food?: FoodDef;
  note?: string; energy?: string;
}

export const FOODS = (foodsJson as unknown as { foods: FoodDef[] }).foods;
const DETAILS = detailsJson as Record<string, AnimalDetail>;

/** 表面の水温で決められない深い海の種：水深だけで見る [m] */
const DEEP: Record<string, [number, number]> = { 'CL-A013': [200, 2500], 'CL-A025': [200, 9000], 'CL-A027': [100, 1000], A00120: [100, 700] };
/** 海辺だけの種の海の深さの上限 [m] */
const SHORE = 200;
const SMALL = new Set(['fish', 'insect', 'crustacean', 'cephalopod', 'mollusc', 'echinoderm', 'arachnid', 'annelid', 'cnidarian', 'chelicerate', 'tardigrade', 'myriapod', 'amphibian']);

export function animalNeed(a: AnimalProfile): Need {
  const h = a.habitat, breath = SMALL.has(a.class) ? 'small' as const : 'land' as const;
  const inSea = h.biomes.includes('ocean');
  if (a.move === 'sea') {
    if (DEEP[a.id]) return { kind: 'sea', tempC: null, depthM: DEEP[a.id], breath };
    return { kind: 'sea', tempC: h.tempC, depthM: [0, inSea ? 12000 : SHORE], breath };
  }
  const land = { tempC: h.tempC, precipMm: h.precipMm, elevMaxM: h.elevMaxM, breath };
  if (a.move === 'swim' || (a.class === 'fish')) {
    if (!h.biomes.includes('river')) return h.biomes.includes('coast') ? { kind: 'land', ...land, elevMaxM: 500, coastOnly: true } : { kind: 'sea', tempC: h.tempC, depthM: [0, 3000], breath };
    return { kind: 'river', ...land, elevMaxM: Math.max(50, h.elevMaxM), seaToo: inSea };
  }
  const coastOnly = h.biomes.every(b => b === 'coast');
  return { kind: 'land', ...land, elevMaxM: Math.max(coastOnly ? 500 : 0, h.elevMaxM), coastOnly, fresh: h.water > 0 && !coastOnly };
}

const ANIMAL_CATS: [string, (a: AnimalProfile) => boolean][] = [
  ['人と暮らす', a => a.move === 'domestic'],
  ['けもの', a => a.class === 'mammal' && a.move !== 'sea'],
  ['海のけもの', a => a.class === 'mammal'],
  ['鳥', a => a.class === 'bird'],
  ['は虫・両生', a => a.class === 'reptile' || a.class === 'amphibian'],
  ['魚', a => a.class === 'fish'],
  ['虫・クモ', a => ['insect', 'arachnid', 'myriapod', 'annelid', 'tardigrade'].includes(a.class) || (a.class === 'mollusc' && a.move === 'tiny')],
  ['貝・エビ・タコほか', () => true],
];
const ICON: Record<string, string> = { '人と暮らす': '🏡', 'けもの': '🐾', '海のけもの': '🐋', '鳥': '🐦', 'は虫・両生': '🦎', '魚': '🐟', '虫・クモ': '🐞', '貝・エビ・タコほか': '🐙' };

const animals: Entry[] = CATALOG.map(a => {
  const cat = ANIMAL_CATS.find(([, f]) => f(a))![0];
  return { id: a.id, kind: 'animal', name: a.name, cat, icon: ICON[cat], need: animalNeed(a), heightM: a.heightM, animal: a, detail: DETAILS[a.id] };
});
const animalById = new Map(animals.map(e => [e.id, e]));

const foods: Entry[] = FOODS.map(f => {
  const s = f.source;
  const need: Need | null = s.kind === 'crop' ? { kind: 'land', tempC: s.tempC!, precipMm: s.precipMm!, elevMaxM: s.elevMaxM!, breath: 'plant' }
    : s.kind === 'sea' ? { kind: 'sea', tempC: s.tempC!, depthM: s.depthM!, breath: ['コンブ', 'ワカメ', 'ノリ'].includes(f.name) ? 'plant' : 'small' }
    : s.kind === 'animal' ? animalById.get(s.animal!)!.need : null;
  return { id: f.id, kind: 'food', name: f.name, cat: f.cat, icon: f.icon, need, heightM: 0.2, food: f, note: f.note, fromAnimal: s.animal, madeOf: s.from,
    energy: f.kcal ? `約 ${f.kcal} kcal（100 g あたり）` : undefined };
});

/** 「人類の始まり」で採れる物・作れる料理（共通ID は game-atlas.json と同じ） */
const wild: Entry[] = Object.values(ITEMS).filter(i => (i.category === 'food' || i.category === 'dish') && i.food && i.food.kcal > 0 && !i.id.startsWith('roast_')).map(i => {
  const p = PLANT_CATALOG.find(x => x.parts.some(y => y.item === i.id));
  return { id: i.atlasId, kind: 'food', name: i.name, cat: '原始の食べ物', icon: i.icon, heightM: 0.2, note: i.note,
    need: p ? { kind: 'land', tempC: p.habitat.tempC, precipMm: p.habitat.precipMm, elevMaxM: p.habitat.elevMaxM, breath: 'plant' } : null,
    energy: `約 ${Math.round(i.food!.kcal)} kcal（1つ ${Math.round(i.massKg * 1000)} g）` } as Entry;
});

export const ENTRIES: Entry[] = [...animals, ...foods, ...wild];
const byId = new Map(ENTRIES.map(e => [e.id, e]));
export const entryById = (id: string) => byId.get(id);
export const catsOf = (kind: Entry['kind']) => [...new Set(ENTRIES.filter(e => e.kind === kind).map(e => e.cat))]
  .sort((a, b) => kind === 'animal' ? ANIMAL_CATS.findIndex(c => c[0] === a) - ANIMAL_CATS.findIndex(c => c[0] === b) : 0);
/** この動物からとれる食べ物 */
export const foodsFrom = (animalId: string) => ENTRIES.filter(e => e.fromAnimal === animalId);
/** この食べ物を使う料理 */
export const usedIn = (foodId: string) => ENTRIES.filter(e => e.madeOf?.includes(foodId));
