// Phase G1 のゲームデータ（素材・道具・食べ物・作り方・動物）。Three.js と DOM を使わない（テストで読む）。
// 動物・食材・素材は EARTH TERRARIUM 立体図鑑の共通ID（atlasId）で 3Dモデルと結びつける（src/game/atlas.ts）。
// 図鑑の正式IDが分からないもの（食材・素材の多く）は仮ID「G1-…」を使い、図鑑側で採番されたら atlas の対応表だけを差し替える。

export type ItemId =
  | 'stone' | 'flint' | 'flake' | 'branch' | 'dry_branch' | 'fiber' | 'cord' | 'bark' | 'dry_grass' | 'leaves'
  | 'berries' | 'walnut' | 'raw_meat' | 'cooked_meat' | 'hide' | 'bone' | 'water_bark'
  | 'fur_hood' | 'fur_vest' | 'fiber_tunic' | 'grass_skirt' | 'fur_leggings' | 'fur_boots' | 'bark_shield'
  | 'meat_skewer' | 'berry_meat' | 'walnut_meat' | 'forest_platter' | 'roasted_walnut' | 'baked_berries' | 'mixed_grill'
  | 'stone_axe' | 'spear' | 'bark_container' | 'hand_drill'
  // G3-2 から植物カタログの食材（fig・wild_yam など）と、その焼いた物（roast_…）をデータから足す
  | (string & {});

export interface Nutrition { kcal: number; protein: number; fat: number; carb: number; vitC: number; water: number }

export type Category = 'weapon' | 'tool' | 'food' | 'material' | 'dish' | 'armor';
export const CATEGORIES: { id: Category; icon: string; name: string }[] = [
  { id: 'weapon', icon: '⚔️', name: '武器' }, { id: 'tool', icon: '🧰', name: '道具' }, { id: 'food', icon: '🍎', name: '食材' },
  { id: 'dish', icon: '🍖', name: '料理' }, { id: 'material', icon: '🪨', name: '素材' }, { id: 'armor', icon: '🛡️', name: '防具' },
];

export type Slot = 'head' | 'body' | 'legs' | 'feet' | 'lhand' | 'rhand';
export const SLOTS: { id: Slot; icon: string; name: string }[] = [
  { id: 'head', icon: '🧢', name: '頭' }, { id: 'body', icon: '👕', name: '胴' }, { id: 'legs', icon: '👖', name: '脚' }, { id: 'feet', icon: '🥾', name: '足' },
  { id: 'rhand', icon: '✋', name: '右手' }, { id: 'lhand', icon: '🤚', name: '左手' },
];

export interface ItemDef {
  id: ItemId;
  category: Category;
  name: string;
  icon: string;
  atlasId: string;      // 図鑑の共通ID（正式 A/F…、仮は G1-…）
  massKg: number;
  note: string;         // 実在の素材としての説明（短く）
  use?: string;         // 道具スロットで手に持ったときの使い方（日本語）
  cond?: string;        // 使う条件
  food?: Nutrition & { rawRisk?: number };
  tool?: { reach: number; damage: number; chop: number; cut: number };
  /** 使える回数（耐久性）。使うたびに減り、0 で壊れる */
  durability?: number;
  /** 身につける物：部位・保温（0〜）・防御 */
  wear?: { slot: Slot; insulation: number; defense: number };
  /** 手に入る場所（足りない素材の案内） */
  source?: string;
  /** 手に持った時の長さ m（主人公の手に持たせる大きさ） */
  holdM?: number;
  stack?: number;
}

// 栄養は 1個（1切れ）あたり。値は食品成分表の代表値の概数（100 g あたりから換算）。
// rawRisk（生肉・生水で体をこわす確率）と、焼けば安全という扱いは、ゲーム用の近似で、実際の感染率や加熱の安全基準ではない。
export const ITEMS: Record<ItemId, ItemDef> = {
  stone: { id: 'stone', category: 'material', holdM: 0.16, source: '地面に転がっている灰色の石を拾う',  name: '石', icon: '🪨', atlasId: 'G1-M001', use: '手に持つと動物に「投げる」（約12 m、ウサギなら2回で倒せる）。炉や石斧の材料', cond: '手に持つ。投げた石は拾える', massKg: 0.6, note: '花崗岩・安山岩の丸い石。たたく道具（ハンマーストーン）や炉の囲いに使う' },
  flint: { id: 'flint', category: 'material', source: '青い石。川原や堆積岩の地面に多い',  name: 'チャート（火打ち石）', icon: '🔷', atlasId: 'G1-M002', massKg: 0.4, note: '石英の細かい結晶でできた硬い岩（モース硬度約7）。たたくと貝殻状に割れ、鋭い刃ができる' },
  flake: { id: 'flake', category: 'tool', durability: 30, holdM: 0.14,  name: '石の刃（剥片）', icon: '🔪', atlasId: 'G1-M003', use: '解体する・樹皮をはぐ・道具を作る（持っていれば自動で使う）', cond: '持っているだけで使える。手に持つと素手より少し強くたたける', massKg: 0.05, note: 'チャートを石でたたいて割った鋭い破片。切る・削る・皮をはぐ', tool: { reach: 0.6, damage: 4, chop: 0.3, cut: 1 } },
  branch: { id: 'branch', category: 'material', source: '木や茂みで集める',  name: '生木の枝', icon: '🌿', atlasId: 'G1-M004', massKg: 0.5, note: '水分が多く、燃えにくいが折れにくい。柄や寝床の骨組みに向く' },
  dry_branch: { id: 'dry_branch', category: 'material', source: '木で集める（石斧を持つと多い）',  name: '枯れ枝', icon: '🪵', atlasId: 'G1-M005', massKg: 0.3, note: '乾いた枝。よく燃える。火きり棒・たきぎにする' },
  fiber: { id: 'fiber', category: 'material', source: 'イラクサ（細長い草）から取る',  name: '植物の繊維', icon: '🧵', atlasId: 'G1-M006', massKg: 0.02, note: 'イラクサなどの茎の皮の繊維。よると丈夫なひもになる' },
  cord: { id: 'cord', category: 'material', holdM: 0.12, source: '繊維3本をよって作る',  name: 'ひも', icon: '➰', atlasId: 'G1-M007', use: '手に持つと、輪にして投げて動物を捕まえられる（5 m まで。弱った動物か、しゃがんで近づいて気づかれていない動物）。道具・わな・囲いの材料', cond: '手に持つ。捕まえると1本使う', massKg: 0.03, note: '繊維をよったひも。道具を縛る' },
  bark: { id: 'bark', category: 'material', source: '木から。石の刃が必要',  name: '樹皮', icon: '🟫', atlasId: 'G1-M008', massKg: 0.2, note: '刃物ではいだ木の皮。折り曲げると水を運ぶ入れ物になる' },
  dry_grass: { id: 'dry_grass', category: 'material', source: '黄色い草むらで刈る（雨の日は不可）',  name: '枯れ草', icon: '🌾', atlasId: 'G1-M009', massKg: 0.05, note: '火口（ほくち）。小さな火種で燃え上がる。雨にぬれると使えない' },
  leaves: { id: 'leaves', category: 'material', source: '木の下で集める',  name: '落ち葉', icon: '🍂', atlasId: 'G1-M010', massKg: 0.05, note: '重ねると地面の冷えを防ぐ寝床になる' },
  berries: { id: 'berries', category: 'food', name: '木の実（ベリー）', icon: '🫐', atlasId: 'G1-F001', massKg: 0.1, note: '低木の甘い実。ビタミンCが多い', food: { kcal: 45, protein: 1, fat: 0.4, carb: 10, vitC: 20, water: 0.08 } },
  walnut: { id: 'walnut', category: 'food', name: 'クルミ', icon: '🌰', atlasId: 'G1-F002', massKg: 0.03, note: '脂質が多く、少量でエネルギーになる', food: { kcal: 200, protein: 4.5, fat: 20, carb: 4, vitC: 0, water: 0 } },
  raw_meat: { id: 'raw_meat', category: 'food', name: '生肉', icon: '🥩', atlasId: 'G1-F003', massKg: 0.25, note: '獲物の肉（250 g）。生では寄生虫や細菌で体をこわすことがある', food: { kcal: 300, protein: 55, fat: 6, carb: 0, vitC: 0, water: 0.15, rawRisk: 0.35 } },
  cooked_meat: { id: 'cooked_meat', category: 'dish', name: '焼いた肉', icon: '🍖', atlasId: 'G1-F004', massKg: 0.2, note: '火で中まで焼いた肉。安全で消化しやすい', food: { kcal: 320, protein: 58, fat: 7, carb: 0, vitC: 0, water: 0.05 } },
  hide: { id: 'hide', category: 'material', source: '動物を解体する',  name: '毛皮', icon: '🟤', atlasId: 'G1-M011', massKg: 1.5, note: '獲物の皮。「製作」で毛皮の服・ずきん・足包みになる' },
  log: { id: 'log', category: 'material', holdM: 0.32, source: '石斧を手に持って木を切り倒す',  name: '丸太', icon: '🪵', atlasId: 'G1-M013', massKg: 35, use: '手に持つと「丸太を置く」：向き・傾きを自由に決めて1本ずつ置く。積み重ねて壁、上に渡して屋根にする', cond: '手に持つ。地面かほかの丸太の上に載る', note: '切り倒した木の幹を約3 mに切りそろえた丸太（直径約28 cm）。家の壁や屋根になる' },
  log_short: { id: 'log_short', category: 'material', holdM: 0.3, source: '丸太を石斧で半分に切る（製作）',  name: '短い丸太', icon: '🪵', atlasId: 'G1-M014', massKg: 18, use: '手に持つと「丸太を置く」（長さ約1.5 m）。出入り口のまわりや柱に', cond: '手に持つ', note: '丸太を半分に切った物（約1.5 m）' },
  soil: { id: 'soil', category: 'material', source: '掘り棒で地面を掘る',  name: '土', icon: '🟤', atlasId: 'G1-M015', massKg: 20, note: '掘り出した土（かご1杯ほど）。穴を埋めたり、盛って土の壁にしたりする' },
  bone: { id: 'bone', category: 'material', source: '動物を解体する',  name: '骨', icon: '🦴', atlasId: 'G1-M012', massKg: 0.3, note: '硬い骨。将来、針や道具の材料になる' },
  fur_hood: { id: 'fur_hood', category: 'armor', name: '毛皮のずきん', icon: '🧢', atlasId: 'G1-A001', massKg: 0.3, note: '毛皮を縫い合わせて頭を包む。頭から逃げる熱を防ぐ', wear: { slot: 'head', insulation: 0.12, defense: 1 }, use: '装備画面で頭に。寒さに強くなる', cond: '装備する' },
  fur_vest: { id: 'fur_vest', category: 'armor', name: '毛皮の上着', icon: '🧥', atlasId: 'G1-A002', massKg: 1.4, note: '毛皮2枚をひもで留めた上着。体をいちばん暖かく保つ', wear: { slot: 'body', insulation: 0.35, defense: 3 }, use: '装備画面で胴に。夜の寒さ・雨に強くなり、攻撃のけがも減る', cond: '装備する' },
  fiber_tunic: { id: 'fiber_tunic', category: 'armor', name: '繊維の衣', icon: '👕', atlasId: 'G1-A003', massKg: 0.4, note: '植物の繊維を編んだ衣。軽いが、暖かさは毛皮に劣る', wear: { slot: 'body', insulation: 0.12, defense: 1 }, use: '装備画面で胴に。少し暖かい', cond: '装備する' },
  grass_skirt: { id: 'grass_skirt', category: 'armor', name: '草の腰みの', icon: '🌾', atlasId: 'G1-A004', massKg: 0.3, note: '枯れ草を束ねた腰みの。雨を少しはじく', wear: { slot: 'legs', insulation: 0.05, defense: 0 }, use: '装備画面で脚に', cond: '装備する' },
  fur_leggings: { id: 'fur_leggings', category: 'armor', name: '毛皮の脚当て', icon: '👖', atlasId: 'G1-A005', massKg: 0.8, note: '毛皮を脚に巻いてひもで留める', wear: { slot: 'legs', insulation: 0.18, defense: 2 }, use: '装備画面で脚に。暖かく、かまれてもけがが減る', cond: '装備する' },
  fur_boots: { id: 'fur_boots', category: 'armor', name: '毛皮の足包み', icon: '🥾', atlasId: 'G1-A006', massKg: 0.5, note: '毛皮で足を包む。冷たい地面から足を守る', wear: { slot: 'feet', insulation: 0.1, defense: 1 }, use: '装備画面で足に', cond: '装備する' },
  bark_shield: { id: 'bark_shield', category: 'armor', name: '樹皮の盾', icon: '🛡️', atlasId: 'G1-A007', massKg: 1.0, note: '樹皮を重ねてひもで縛った小さな盾。突進やかみつきを受け止める', wear: { slot: 'lhand', insulation: 0, defense: 4 }, use: '装備画面で左手に。動物の攻撃のけがが減る', cond: '装備する' },
  meat_skewer: { id: 'meat_skewer', category: 'dish', name: '肉の串焼き', icon: '🍢', atlasId: 'G1-F006', massKg: 0.4, note: '生肉2切れを枝に刺して焼いた。むらなく焼け、脂がよく落ちる', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 } },
  berry_meat: { id: 'berry_meat', category: 'dish', name: '木の実ソースの焼き肉', icon: '🍖', atlasId: 'G1-F007', massKg: 0.3, note: '焼いた肉に、つぶしたベリーをからめた。ビタミンCも少しとれる', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 } },
  walnut_meat: { id: 'walnut_meat', category: 'dish', name: 'クルミ焼き肉', icon: '🥩', atlasId: 'G1-F008', massKg: 0.25, note: '砕いたクルミをまぶして焼いた肉。脂質が多く、エネルギーが高い', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 } },
  forest_platter: { id: 'forest_platter', category: 'dish', name: '森の焼き盛り', icon: '🍱', atlasId: 'G1-F009', massKg: 0.4, note: '肉・ベリー・クルミを石で焼き合わせた。栄養のつりあいがよい', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 } },
  roasted_walnut: { id: 'roasted_walnut', category: 'dish', name: '炒りクルミ', icon: '🌰', atlasId: 'G1-F010', massKg: 0.06, note: '熱した石の上で炒ったクルミ。香ばしく日持ちする', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 } },
  baked_berries: { id: 'baked_berries', category: 'dish', name: '焼きベリー', icon: '🫐', atlasId: 'G1-F011', massKg: 0.18, note: 'ベリーを焼いて甘みを引き出した。熱でビタミンCは減る', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 } },
  mixed_grill: { id: 'mixed_grill', category: 'dish', name: 'ごちゃまぜ焼き', icon: '🥘', atlasId: 'G1-F012', massKg: 0.35, note: '決まった料理にならない組み合わせを焼いたもの。栄養は入れた食材しだい', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 0 } },
  water_bark: { id: 'water_bark', category: 'food', name: '水（樹皮の入れ物）', icon: '💧', atlasId: 'G1-F005', massKg: 1.1, note: '入れ物に汲んだ水 1 L', food: { kcal: 0, protein: 0, fat: 0, carb: 0, vitC: 0, water: 1, rawRisk: 0.04 } },
  stone_axe: { id: 'stone_axe', category: 'weapon', durability: 40, holdM: 0.6,  name: '石斧', icon: '🪓', atlasId: 'G1-T001', use: '手に持って木に近づくと「枝を切る」：枝・枯れ枝が多く取れる。動物をたたける', cond: '手に持つ。木のそば・動物のそば（約1.9 m）', massKg: 1.2, note: '石を枝に縛った斧。木を切り、枯れ枝を多く集められる', tool: { reach: 1.0, damage: 14, chop: 1, cut: 0.6 } },
  spear: { id: 'spear', category: 'weapon', durability: 25, holdM: 1.8,  name: '石槍', icon: '🔱', atlasId: 'G1-T002', use: '手に持って動物に近づくと「突く」（約3 m）、離れていれば「投げる」（約18 m、自動でねらう）', cond: '手に持つ。投げた槍は拾いに行く', massKg: 1.0, note: '長い枝の先に石の刃を縛った槍。離れた所から突ける', tool: { reach: 2.2, damage: 30, chop: 0, cut: 0.4 } },
  bark_container: { id: 'bark_container', category: 'tool', durability: 60, holdM: 0.3,  name: '樹皮の入れ物', icon: '🥣', atlasId: 'G1-T003', use: '川や湖で「水を汲む」と、水を1 L運べる。持ち物から飲める', cond: '持っていれば使える', massKg: 0.25, note: '樹皮を折ってひもで留めた入れ物。水を1 L運べる' },
  dig_stick: { id: 'dig_stick', category: 'tool', durability: 80, holdM: 1.2,  name: '掘り棒', icon: '🦯', atlasId: 'G1-T005', use: '手に持つと、前の地面（1 m 四方）を「掘る」（1回 50 cm、土が取れる）・土で「埋める」。穴を掘って屋根をかけると家になる', cond: '手に持つ。水・川岸・木・建物のそばは掘れない', massKg: 0.6, note: '先をとがらせて火で固めた太い枝。土を掘り起こす', tool: { reach: 0.8, damage: 3, chop: 0, cut: 0 } },
  stone_shovel: { id: 'stone_shovel', category: 'tool', durability: 200, holdM: 1.3,  name: '石のシャベル', icon: '🪏', atlasId: 'G1-T006', use: '手に持つと「掘る」「埋める」と「⛰️ 整地する」（3×3〜20×20 m・自由な広さを水平にする）。掘り棒より早い', cond: '手に持つ（整地の続きは持っていればよい）', massKg: 1.4, note: '平たく割った石を木の柄にひもで縛りつけたシャベル。土をすくって運べる', tool: { reach: 0.9, damage: 4, chop: 0, cut: 0 } },
  hand_drill: { id: 'hand_drill', category: 'tool', durability: 12, holdM: 0.5,  name: '火きり棒', icon: '🥢', atlasId: 'G1-T004', use: '炉のそばで「火をおこす」（両手で回して摩擦で火種を作る）', cond: '持っていれば使える。雨の中ではつきにくい', massKg: 0.3, note: '乾いた棒を板にあてて両手で回し、摩擦熱で火種を作る（きりもみ式）' },
};

// 植物の食材（G3-2）：植物カタログ（catalog/plants.json）から ITEMS に入れる。食材ごとのプログラムは書かない。
// 焼いた物（単品の料理「焼いた〇〇」）も同じデータから作る（栄養は cooking.ts が調理法から計算して入れる）
for (const f of PLANT_FOODS) {
  const from = PLANT_CATALOG.filter(p => p.parts.some(x => x.item === f.item)).map(p => p.name).join('・');
  ITEMS[f.item] = { id: f.item, category: 'food', name: f.name, icon: f.icon, atlasId: f.id, massKg: f.massKg, note: f.note, source: from ? `${from}から取る` : '囲いで飼う鳥が産む（えさを食べた日）', food: { ...f.food, ...(f.rawRisk ? { rawRisk: f.rawRisk } : {}) } };
  ITEMS[`roast_${f.item}`] = { id: `roast_${f.item}`, category: 'dish', name: `焼いた${f.name}`, icon: f.icon, atlasId: `${f.id}C`, massKg: Math.round(f.massKg * 85) / 100, note: `${f.name}を焚き火で焼いた。${f.rawRisk ? '加熱で体に悪い成分が抜け、安全に食べられる' : '香ばしくなり、ビタミンCは減る'}` };
}

export type BuildKind = 'campfire' | 'bed' | 'shelter' | 'storage' | 'fence' | 'farm' | 'workbench' | 'pen' | 'trap' | 'cabin';
/** 住める建物（簡易住居と、丸太や穴で作った家） */
export const isDwelling = (k: string) => k === 'shelter' || k === 'cabin';
export interface Recipe { id: string; out: ItemId | BuildKind; n: number; need: Partial<Record<ItemId, number>>; tools?: ItemId[]; minutes: number; place?: boolean; note: string }

export const RECIPES: Recipe[] = [
  { id: 'flake', out: 'flake', n: 2, need: { flint: 1 }, tools: ['stone'], minutes: 5, note: '石でチャートをたたいて割り、鋭い刃を作る' },
  { id: 'dig_stick', out: 'dig_stick', n: 1, need: { branch: 1 }, tools: ['flake'], minutes: 6, note: '太い枝の先を石の刃でとがらせる' },
  { id: 'stone_shovel', out: 'stone_shovel', n: 1, need: { branch: 1, stone: 1, cord: 1 }, tools: ['flake'], minutes: 15, note: '平たい石を割り、太い枝の柄にひもで縛る' },
  { id: 'cut_log', out: 'log_short', n: 2, need: { log: 1 }, tools: ['stone_axe'], minutes: 10, note: '丸太を石斧で半分に切る（約1.5 m を2本）' },
  { id: 'cord', out: 'cord', n: 1, need: { fiber: 3 }, minutes: 8, note: '繊維を2本ずつよりあわせる' },
  { id: 'hand_drill', out: 'hand_drill', n: 1, need: { dry_branch: 2 }, tools: ['flake'], minutes: 10, note: '棒と火きり板を削って作る' },
  { id: 'container', out: 'bark_container', n: 1, need: { bark: 2, cord: 1 }, tools: ['flake'], minutes: 12, note: '樹皮を折りたたみ、ひもで留める' },
  { id: 'spear', out: 'spear', n: 1, need: { branch: 1, flake: 1, cord: 1 }, minutes: 15, note: '枝の先を割って刃をはさみ、ひもで縛る' },
  { id: 'axe', out: 'stone_axe', n: 1, need: { stone: 1, branch: 1, cord: 2 }, tools: ['flake'], minutes: 20, note: '石を枝に縛りつける' },
  { id: 'fur_hood', out: 'fur_hood', n: 1, need: { hide: 1, cord: 1 }, tools: ['flake'], minutes: 20, note: '毛皮を切って縫い合わせる' },
  { id: 'fur_vest', out: 'fur_vest', n: 1, need: { hide: 2, cord: 2 }, tools: ['flake'], minutes: 40, note: '毛皮2枚を合わせ、ひもで留める' },
  { id: 'fiber_tunic', out: 'fiber_tunic', n: 1, need: { fiber: 10, cord: 2 }, minutes: 45, note: '繊維を編んで衣にする' },
  { id: 'grass_skirt', out: 'grass_skirt', n: 1, need: { dry_grass: 6, cord: 1 }, minutes: 15, note: '枯れ草を束ねて腰に巻く' },
  { id: 'fur_leggings', out: 'fur_leggings', n: 1, need: { hide: 1, cord: 2 }, tools: ['flake'], minutes: 25, note: '毛皮を脚の形に切って巻く' },
  { id: 'fur_boots', out: 'fur_boots', n: 1, need: { hide: 1, cord: 1 }, tools: ['flake'], minutes: 20, note: '毛皮で足を包んで縛る' },
  { id: 'bark_shield', out: 'bark_shield', n: 1, need: { bark: 3, cord: 1 }, tools: ['flake'], minutes: 20, note: '樹皮を重ねて縛る' },
  { id: 'campfire', out: 'campfire', n: 1, need: { stone: 3, dry_grass: 2, dry_branch: 3 }, minutes: 6, place: true, note: '石で囲んだ炉。火きり棒で火をつける' },
  { id: 'bed', out: 'bed', n: 1, need: { leaves: 5, branch: 2 }, minutes: 8, place: true, note: '枝の上に落ち葉を重ねた寝床' },
  { id: 'shelter', out: 'shelter', n: 1, need: { branch: 8, leaves: 6, cord: 2 }, tools: ['flake'], minutes: 30, place: true, note: '枝を組んで葉でふいた簡易住居。雨と風をしのぎ、中は暖かい' },
  { id: 'storage', out: 'storage', n: 1, need: { branch: 6, bark: 4, cord: 2 }, tools: ['flake'], minutes: 25, place: true, note: '枝の枠に樹皮を張った物置。持ち物をしまっておける' },
  { id: 'fence', out: 'fence', n: 1, need: { branch: 4, cord: 1 }, minutes: 10, place: true, note: '杭を打ってひもで横木を結んだ柵（長さ約2 m）。人も動物も通れない' },
  { id: 'farm', out: 'farm', n: 1, need: { branch: 4, stone: 2 }, tools: ['flake'], minutes: 40, place: true, note: '土を掘り返して石をよけた小さな畑（3 m 四方）。この土地で育つ実・芋・青菜を植えて育てる' },
  { id: 'trap', out: 'trap', n: 1, need: { cord: 1, branch: 2 }, tools: ['flake'], minutes: 10, place: true, note: '曲げた枝とひもの輪のくくりわな。まわり 120 m の、捕まえられる 60 kg 以下の動物がときどきかかる（2日で抜けて逃げる）' },
  { id: 'pen', out: 'pen', n: 1, need: { branch: 12, cord: 4 }, tools: ['flake'], minutes: 60, place: true, note: '杭を円く打ってひもで横木を結んだ囲い（直径約6 m）。捕まえた動物を6頭まで飼える' },
  { id: 'workbench', out: 'workbench', n: 1, need: { branch: 6, bark: 2, cord: 2, stone: 2 }, tools: ['flake'], minutes: 30, place: true, note: '丸太と平たい石の作業台。近くで道具を作ると早くできる（時間が6割）' },
];

// 動物の種は catalog.ts（データ：catalog/animals.json）から作る。種類ごとの定義はここに書かない（G3-1）
export { type SpeciesDef, type Temperament, ALL_SPECIES as SPECIES, speciesById } from './catalog';
import { PLANT_FOODS, PLANT_CATALOG } from './catalog';

// 主人公（承認済みデザインが特定できるまで仮モデル。atlas の 'HERO' を差し替える）
export const HERO_ATLAS_ID = 'HERO';

/** 建てる物：名前・絵文字・足もと（当たりの大きさ m）・置ける傾き（足もとの高さの差 m） */
export const BUILDS: Record<BuildKind, { name: string; icon: string; w: number; d: number; maxRise: number; solid: boolean; note: string }> = {
  campfire: { name: '焚き火（炉）', icon: '🔥', w: 1.2, d: 1.2, maxRise: 0.5, solid: false, note: '暖をとり、料理する。火きり棒で火をつける' },
  bed: { name: '寝床', icon: '🍂', w: 1.0, d: 2.0, maxRise: 0.4, solid: false, note: 'よく眠れて、疲れが早く取れる' },
  shelter: { name: '簡易住居', icon: '🛖', w: 3.2, d: 3.2, maxRise: 0.8, solid: false, note: '雨と風をしのぐ。中は暖かい（保温）' },
  storage: { name: '物置', icon: '📦', w: 1.2, d: 0.9, maxRise: 0.4, solid: true, note: '持ち物をしまっておける' },
  fence: { name: '柵', icon: '🚧', w: 2.2, d: 0.3, maxRise: 0.9, solid: true, note: '通れない。拠点を囲う' },
  farm: { name: '畑', icon: '🌱', w: 3.0, d: 3.0, maxRise: 0.4, solid: false, note: '種をまいて作物を育てる。雨か水やりで育つ' },
  workbench: { name: '作業台', icon: '🪚', w: 1.4, d: 0.8, maxRise: 0.4, solid: true, note: '近くで道具を作ると早い' },
  trap: { name: 'わな', icon: '🪤', w: 0.9, d: 0.9, maxRise: 0.6, solid: false, note: '獣道にひもの輪を仕掛ける。近くを通る動物がときどきかかる' },
  cabin: { name: '丸太の家', icon: '🏠', w: 0, d: 0, maxRise: 9, solid: false, note: '丸太（や掘った穴）で囲い、屋根をかけた家。建てるのでなく、囲いと屋根ができると家になる' },
  pen: { name: '囲い', icon: '🐐', w: 6.8, d: 6.8, maxRise: 1.0, solid: false, note: '捕まえた動物を飼う。えさを入れると食べ、なれて、増える' },
};
