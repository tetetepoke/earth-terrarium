// 立体図鑑（ゲーム内）：見つけた動物・植物・食べ物・鉱物・道具を、3D図鑑と同じ共通IDで登録する。
// モデルは Atlas（game-atlas.json）から読むので、図鑑側の正式 GLB が対応表に入れば図鑑画面も自動で差し替わる。
// 文章は実在の生き物・素材の一般的な性質（G1 の簡略化：地域の気候との厳密な対応はまだ見ていない）。
import { ITEMS, SPECIES, type ItemId, type SpeciesDef } from './data';
import type { NodeKind } from './world';

export type ZCat = 'animal' | 'plant' | 'food' | 'mineral' | 'craft';
export const ZCATS: { id: ZCat; icon: string; name: string }[] = [
  { id: 'animal', icon: '🦌', name: '動物' },
  { id: 'plant', icon: '🌿', name: '植物' },
  { id: 'food', icon: '🍖', name: '食べ物' },
  { id: 'mineral', icon: '🪨', name: '鉱物' },
  { id: 'craft', icon: '🛠️', name: '道具・素材' },
];

export interface ZEntry {
  atlasId: string; cat: ZCat; name: string;
  habitat: string; features: string; uses: string;
  nutrition?: string;
  /** どうすると登録されるか（未発見のときのヒント） */
  how: string;
}

const ANIMAL_TEXT: Record<string, { habitat: string; features: string }> = {
  deer: { habitat: '森と草地の境目。朝夕に草地へ出てくる', features: '草や木の葉・芽を食べる反芻動物。耳と鼻が良く、気づくとすぐ走って逃げる' },
  rabbit: { habitat: '草原や林のふち。やぶの近く', features: '大きな耳で音を聞き分け、ジグザグに走って逃げる。夜明けと夕方に活発' },
  boar: { habitat: '森・やぶ・水辺。泥浴びをする', features: '何でも食べる雑食。鼻で土を掘る。追い詰められると突進してくる' },
  lynx: { habitat: '深い森。岩場や倒木の多い所', features: '単独で狩りをする肉食獣。耳の先の黒い房毛と短い尾が目印' },
};

const DIET: Record<string, string> = {
  grazer: '草を食べる', browser: '木の葉や芽を食べる', frugivore: '果実や種を食べる', omnivore: '植物も動物も食べる雑食',
  carnivore: 'ほかの動物を狩って食べる肉食', insectivore: '虫を食べる', filter: '水中の小さな生き物をこして食べる', nectar: '花のみつを吸う', herbivore: '植物を食べる', detritivore: '落ち葉や死がいを食べる',
};

/** 資源（フィールドの木・草・石）→ 図鑑ID。石と火打ち石は持ち物と同じID */
export const NODE_ATLAS: Record<NodeKind, string> = {
  tree: 'G1-P001', walnut_tree: 'G1-P002', bush: 'G1-P003', nettle: 'G1-P004', grass: 'G1-P005',
  stone: 'G1-M001', flint: 'G1-M002', boulder: 'G1-R001',
};

const PLANTS: ZEntry[] = [
  { atlasId: 'G1-P001', cat: 'plant', name: '広葉樹', habitat: '雨の多い低地の森。川沿い', features: '平たい葉を広げる木。枝・樹皮・落ち葉が採れる', uses: '生木の枝（道具の柄・柵）、枯れ枝（燃料）、樹皮（ひも・入れ物）', how: '木に近づく' },
  { atlasId: 'G1-P002', cat: 'plant', name: 'クルミの木', habitat: '日当たりの良い森のふち、川の近く', features: '固い殻の実をつける木。秋に実が落ちる', uses: 'クルミ（脂質の多い食べ物）、枝', how: 'クルミの木に近づく' },
  { atlasId: 'G1-P003', cat: 'plant', name: 'ベリーの低木', habitat: '林のふち・開けた所', features: '甘い実をつける低い木。鳥や動物も実を食べる', uses: '木の実（ビタミンC）', how: '低木に近づく' },
  { atlasId: 'G1-P004', cat: 'plant', name: 'イラクサ', habitat: '湿った肥えた土。水辺や林の中', features: '茎に細い刺毛がある草。茎の繊維がとても丈夫', uses: '植物の繊維 → ひも・衣服', how: 'イラクサに近づく' },
  { atlasId: 'G1-P005', cat: 'plant', name: 'イネ科の草', habitat: '草原・川原', features: '細長い葉の草。乾くとよく燃える', uses: '枯れ草（火口）、腰みの', how: '草むらに近づく' },
];
const ROCKS: ZEntry[] = [
  { atlasId: 'G1-R001', cat: 'mineral', name: '大岩', habitat: '斜面・川原。その土地の岩盤が地表に出たもの', features: '動かせない大きな岩。割れた石が周りに転がっていることが多い', uses: '目印・風よけ（建物は重ねて建てられない）', how: '大岩に近づく' },
];

function foodLine(id: ItemId): string | undefined {
  const f = ITEMS[id].food; if (!f || !f.kcal) return undefined;
  return `${Math.round(f.kcal)} kcal・たんぱく質 ${f.protein.toFixed(1)} g・脂質 ${f.fat.toFixed(1)} g・炭水化物 ${f.carb.toFixed(1)} g・ビタミンC ${f.vitC.toFixed(0)} mg${f.water ? `・水分 ${(f.water * 1000).toFixed(0)} mL` : ''}`;
}

function catOf(id: ItemId): ZCat {
  const it = ITEMS[id];
  if (it.category === 'food' || it.category === 'dish') return 'food';
  if (id === 'stone' || id === 'flint') return 'mineral';
  return 'craft';
}

/** 図鑑の全項目（表示順）。料理の栄養は cooking.ts が読み込み時に入れるので、呼ぶたびに作る */
/** species：図鑑に並べる動物（ふつうはこの土地に住む種。省略するとカタログの全種） */
export function zukanEntries(species: SpeciesDef[] = SPECIES): ZEntry[] {
  const animals: ZEntry[] = species.map(s => ({
    atlasId: s.atlasId, cat: 'animal', name: s.name,
    habitat: ANIMAL_TEXT[s.id]?.habitat ?? s.profile.habitat.text, features: `${ANIMAL_TEXT[s.id]?.features ?? `${s.sci}。${DIET[s.diet] ?? ''}`}（体重 約${s.massKg} kg・肩の高さ 約${s.heightM} m）`,
    uses: Object.keys(s.yields).length ? Object.keys(s.yields).map(k => ITEMS[k as ItemId].name).join('・') + '（解体して得る）' : '小さすぎて狩りの対象にならない', how: '近くで見かける',
  }));
  const seen = new Set<string>();
  const items: ZEntry[] = [];
  for (const it of Object.values(ITEMS)) {
    if (seen.has(it.atlasId)) continue; seen.add(it.atlasId);
    items.push({ atlasId: it.atlasId, cat: catOf(it.id), name: it.name, habitat: it.source ?? (it.category === 'dish' ? '焚き火の「料理」で作る' : '「製作」で作る'), features: it.note, uses: it.use ?? (it.wear ? `身につける（保温 ${it.wear.insulation}・防御 ${it.wear.defense}）` : it.food ? '食べる・料理の材料' : '製作・建築の材料'), nutrition: foodLine(it.id), how: '手に入れる' });
  }
  const order: ZCat[] = ZCATS.map(c => c.id);
  return [...animals, ...PLANTS, ...items, ...ROCKS].sort((a, b) => order.indexOf(a.cat) - order.indexOf(b.cat));
}
