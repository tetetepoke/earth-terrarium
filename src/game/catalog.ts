// 動物カタログ（G3-1）。Three.js と DOM を使わない。
// - 動物の種類ごとのプログラムは書かない。性質はすべて catalog/animals.json（元表 scripts/catalog/animals_table.tsv）にあり、
//   ここは「データ → ゲームの種（SpeciesDef）」の共通の変換と、「この土地に住めるか」の共通の判定だけを持つ
// - 住めるかどうかは、地球シミュレーターの気候（気温・降水）と標高・水場、生物地理区で決める（docs/CATALOG_ANIMALS.md）
import animalsJson from './catalog/animals.json';
import plantsJson from './catalog/plants.json';

export type Temperament = 'shy' | 'defensive' | 'predator' | 'docile';
export type Move = 'walk' | 'fly' | 'swim' | 'sea' | 'tiny' | 'domestic';
export type Realm = 'PA' | 'NA' | 'AF' | 'IM' | 'NT' | 'AU' | 'MG' | 'OC' | 'AN' | 'DOM';

export interface AnimalProfile {
  id: string; gid: string; name: string; sci: string; class: string; move: Move; body: string;
  massKg: number; heightM: number; walk: number; run: number;
  habitat: { tempC: [number, number]; precipMm: [number, number]; elevMaxM: number; biomes: string[]; realms: Realm[]; water: 0 | 1 | 2; text: string };
  diet: string; temperament: Temperament; alertM: number; attack: number; group: [number, number];
  perKm2: number; birthsPerYear: number; tame: number; color: string[]; est: boolean;
  hp?: number; yields?: Record<string, number>;
}

export const CATALOG: AnimalProfile[] = (animalsJson as unknown as { animals: AnimalProfile[] }).animals;

export const REALM_NAME: Record<Realm, string> = {
  PA: '旧北区（ユーラシア・北アフリカ）', NA: '新北区（北アメリカ）', AF: 'アフリカ区（サハラ以南）', IM: '東洋区（南・東南アジア）',
  NT: '新熱帯区（中央・南アメリカ）', AU: 'オーストラリア区', MG: 'マダガスカル', OC: '海', AN: '南極', DOM: '家畜',
};

/**
 * 緯度・経度から生物地理区（動物の顔ぶれが大きく違う地域の区分）を選ぶ。
 * 惑星の大陸の歴史（大陸移動と進化）はまだ計算していないため、「現在の地球に近い惑星」プリセットでは
 * 同じ緯度・経度の現実の地球の区分を代理に使う（推定。将来、生命エンジンの結果で置き換える）。
 */
export function realmAt(lat: number, lon: number): Realm {
  const L = ((lon + 540) % 360) - 180;
  if (lat < -60) return 'AN';
  if (lat >= -26 && lat <= -11.5 && L >= 43 && L <= 51) return 'MG';
  if ((L >= 110 && lat <= -10 && lat >= -50) || (L >= 165 && lat <= -33) || (L >= 130 && L <= 156 && lat > -11 && lat <= 0)) return 'AU';
  if (L >= -20 && L <= 52 && lat >= -36 && lat < 17) return 'AF';
  if (L >= 60 && L <= 150 && lat >= -11 && lat < 28) return 'IM';
  if (L >= -170 && L <= -50) return lat >= 20 ? 'NA' : 'NT';
  return 'PA';
}

/** 台形の住みやすさ（範囲の中で 1、端に向かって 0 に下がる。端の幅は範囲の 15%） */
function trap(v: number, [lo, hi]: [number, number]) {
  if (v < lo || v > hi) return 0;
  const m = Math.max(1.5, (hi - lo) * 0.15);
  return Math.min(1, (v - lo) / m, (hi - v) / m);
}

export interface Climate { tempC: number; precipMm: number; elevM: number; realm: Realm; forest: number }

/** その場所の気候での住みやすさ 0〜1（地上を歩く動物だけ。飛ぶ・海・小さすぎる・家畜は 0） */
export function suitability(a: AnimalProfile, c: Climate) {
  if (a.move !== 'walk') return 0;
  if (!a.habitat.realms.includes(c.realm)) return 0;
  if (c.elevM > a.habitat.elevMaxM) return 0;
  const t = trap(c.tempC, a.habitat.tempC), p = trap(c.precipMm, a.habitat.precipMm);
  if (t <= 0 || p <= 0) return 0;
  // 森が好きか、開けた土地が好きか（森の割合で重みを付ける。水辺の種は水場の近くに置くので 1）
  const b = a.habitat.biomes, f = c.forest;
  const w = Math.max(
    b.includes('forest') ? 0.3 + 0.7 * f : 0,
    b.some(x => x === 'savanna' || x === 'grassland' || x === 'desert' || x === 'tundra') ? 0.3 + 0.7 * (1 - f) : 0,
    b.includes('mountain') ? 0.5 : 0,
    a.habitat.water ? 1 : 0, 0.15);
  return Math.min(t, p) * w;
}

// ---------- ゲームで使う種（データから共通の式で作る） ----------
export interface SpeciesDef {
  id: string; atlasId: string; name: string; sci: string; cls: string; body: string; color: string[];
  massKg: number; heightM: number; walk: number; run: number; alert: number; hp: number;
  temperament: Temperament; attack?: number; yields: Record<string, number>;
  density: number; birthsPerYear: number; diet: string; group: [number, number]; water: number; tame: number;
  /** 狩って解体できる大きさ（0.3 kg 以上） */
  huntable: boolean;
  profile: AnimalProfile;
}

/** 体重から肉・毛皮・骨の量（肉は 250 g の切り身で数える。体重の約4割が肉。大きい動物は運べる分まで） */
export function yieldsFor(a: AnimalProfile): Record<string, number> {
  if (a.yields) return a.yields;
  const m = a.massKg, y: Record<string, number> = {};
  if (m < 0.3) return y;
  y.raw_meat = Math.max(1, Math.min(24, Math.round(1.2 * m ** 0.47)));
  if (a.class === 'mammal' && m >= 1) y.hide = m > 300 ? 2 : 1;
  if ((a.class === 'mammal' || a.class === 'reptile') && m >= 10) y.bone = Math.max(1, Math.min(4, Math.round(1 + m / 60)));
  return y;
}

export function toSpecies(a: AnimalProfile): SpeciesDef {
  const hp = a.hp ?? Math.max(4, Math.min(400, Math.round(10 * a.massKg ** 0.45)));
  return {
    id: a.gid, atlasId: a.id, name: a.name, sci: a.sci, cls: a.class, body: a.body, color: a.color,
    massKg: a.massKg, heightM: a.heightM, walk: a.walk, run: a.run, alert: a.alertM, hp,
    temperament: a.temperament, attack: a.attack || undefined, yields: yieldsFor(a),
    density: a.perKm2, birthsPerYear: a.birthsPerYear, diet: a.diet, group: a.group, water: a.habitat.water, tame: a.tame,
    huntable: a.massKg >= 0.3, profile: a,
  };
}

export const ALL_SPECIES: SpeciesDef[] = CATALOG.map(toSpecies);
const byGid = new Map(ALL_SPECIES.map(s => [s.id, s]));
const byAtlas = new Map(ALL_SPECIES.map(s => [s.atlasId, s]));
export const speciesById = (id: string) => byGid.get(id) ?? byAtlas.get(id);

// ---------- 植物（G3-2） ----------

export type PlantForm = 'tree' | 'fruit_tree' | 'bush' | 'herb' | 'grass' | 'palm';
export interface PlantPart { item: string; stock: number; regrow: number; take: number; axe?: number; blade?: boolean; dry?: boolean; wood?: boolean }
export interface PlantDef {
  gid: string; id: string; name: string; sci: string; form: PlantForm;
  habitat: { tempC: [number, number]; precipMm: [number, number]; elevMaxM: number; realms: Realm[]; text: string };
  abundance: number; colors: { trunk: string | null; leaf: string | null; fruit: string | null };
  parts: PlantPart[]; label: string; icon: string; features: string; est: boolean;
  /** 畑で育てるとき（植える物・数・とれる数・日数）。無ければ畑では育てない */
  crop?: { seed: string; seedN: number; yieldN: number; days: number };
}
export interface PlantFood { item: string; id: string; name: string; icon: string; massKg: number; food: { kcal: number; protein: number; fat: number; carb: number; vitC: number; water: number }; rawRisk: number; note: string }

const pj = plantsJson as unknown as { plants: PlantDef[]; foods: PlantFood[] };
export const PLANT_CATALOG: PlantDef[] = pj.plants;
export const PLANT_FOODS: PlantFood[] = pj.foods;
const plantByGid = new Map(PLANT_CATALOG.map(p => [p.gid, p]));
export const plantById = (gid: string) => plantByGid.get(gid);

/** その場所の気候で植物が育つか 0〜1（生物地理区・気温・降水・標高） */
export function plantSuitability(p: PlantDef, c: Climate) {
  if (!p.habitat.realms.includes(c.realm)) return 0;
  if (c.elevM > p.habitat.elevMaxM) return 0;
  return Math.min(trap(c.tempC, p.habitat.tempC), trap(c.precipMm, p.habitat.precipMm));
}
