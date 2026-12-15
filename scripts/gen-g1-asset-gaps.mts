import { readFileSync, writeFileSync } from 'node:fs';
import { ITEMS, SPECIES } from '../src/game/data';
import '../src/game/cooking';
const atlas = JSON.parse(readFileSync('public/play/atlas/game-atlas.json', 'utf8')).entries;
const P1 = new Set(['A00003','A00025','A00042','G1-T002','G1-T001','G1-M003','G1-F003','G1-F004','G1-F001','G1-F002','G1-M001','G1-M002','G1-M004','G1-M011']);
const rows: string[] = [];
const byAtlas = new Map(Object.values(ITEMS).map(i => [i.atlasId, i]));
const plantSize: Record<string,string> = { 'G1-P001': '高さ約6 m', 'G1-P002': '高さ約6.5 m', 'G1-P003': '高さ約1.2 m', 'G1-P004': '高さ約0.9 m', 'G1-P005': '高さ約0.6 m', 'G1-R001': '幅約2.8 m' };
for (const [id, e] of Object.entries<any>(atlas)) {
  if (e.status === 'official' || id === 'HERO') continue;
  const sp = SPECIES.find(s => s.atlasId === id), it = byAtlas.get(id);
  let size = '', use = '', kind = '';
  if (sp) { kind = '動物'; size = `肩の高さ ${sp.heightM} m・体重 ${sp.massKg} kg`; use = '獲物（逃げる・倒れる・解体）。歩く・走る・倒れるの動作があると良い'; }
  else if (it) { kind = it.category === 'dish' ? '料理' : it.category === 'food' ? '食材' : it.category === 'armor' ? '衣服' : it.category === 'material' ? '素材' : '道具・武器';
    size = it.holdM ? `全長 ${it.holdM} m（手に持つ）` : `重さ ${it.massKg} kg`;
    use = it.wear ? `身につける（部位 ${it.wear.slot}）。主人公Cの骨格に合わせる` : it.holdM ? '右手に持つ。持ち方は references/humans の動画を基準に' : it.food ? '食べる・ポーチと図鑑の画像。手の大きさと比べた表示倍率を記録' : 'ポーチと図鑑の画像、地面に置く'; }
  else { kind = id.startsWith('G1-R') ? '岩' : '植物'; size = plantSize[id] ?? ''; use = 'フィールドに多数並ぶ（軽く）・図鑑'; }
  rows.push(`| ${P1.has(id) ? '★' : ''} | ${id} | ${e.name} | ${kind} | ${size} | ${use} |`);
}
const md = `# G1 で使う仮モデルの一覧（図鑑の素材制作担当への依頼）

ゲームは **3D図鑑と同じ共通ID** でモデルを読む（\`public/play/atlas/game-atlas.json\`）。下の ${rows.length} 件は GLB がまだ無いので、
ゲームが図鑑の造形基準で作る仮モデルで動いている。GLB ができたら対応表の \`model\` にパスを書く（または図鑑側の atlas.json を \`?atlas=URL\` で読む）だけで、
フィールド・ポーチ・料理・製作・装備・図鑑の画面がすべて自動で正式モデルに変わる。ゲーム側のコード変更は要らない。

- 「G1-」で始まるIDは仮ID。図鑑の台帳に同じ物があれば正式IDを教えてほしい（対応表の名前を書き換える）。
- 依頼時に「21種類」と数えた後、料理・衣服・植物・岩が増えて ${rows.length} 件になった。★の14件が最優先（ゲーム中ずっと目に入る物）。
- 主人公は C（冒険者）原始時代版 \`HERO_C_primitive.glb\` で解決済み。オオヤマネコ A00128 は正式モデル（Lynx.glb）。

## 造形の仕様（earth-terrarium-assets の CLAUDE.md と同じ）
- Blender 4.3 系、Z 上・正面 −Y・足元（底）Z=0、実寸（m）。面はフラット、頂点カラー Color、基本1材質。
- 動物の目と造形はオオヤマネコ（references/Lynx.glb）が基準。顔に線や毛のテクスチャを描かない。
- 人間（references/humans の A・B・C）と並べて、面の細かさ・色の温かさ・シルエットを比べる。手に持つ物・食べ物は手との大きさと表示倍率を記録する。
- 三角面の目安：動物 2,000〜4,000、道具・食材・衣服 200〜800、植物・岩 150〜600（フィールドに多数並ぶため）。
- 提出は submissions/仮ID/ に GLB・BLEND・再生成用 Python・4方向の比較画像・三角面数・検証結果。自動マージしない。

## 一覧
| 優先 | 共通ID | 名前 | 種類 | 大きさの目安 | ゲームでの使い方 |
|---|---|---|---|---|---|
${rows.join('\n')}

## 受け取り方
1. 図鑑側で GLB が承認されたら、\`game-atlas.json\` の該当IDに \`"model": "models/<ID>_<name>.glb"\`、\`"status": "official"\` を入れる。
2. \`npm test\`（対応表の形式チェック）→ 画面で図鑑の「図鑑の正式モデル」の印を確認。
`;
writeFileSync('docs/G1_ASSET_GAPS.md', md);
console.log(rows.length);
