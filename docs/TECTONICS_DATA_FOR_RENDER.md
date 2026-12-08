# 地殻・プレートのデータ（Phase 2-8 → 描画・UI 用の連携資料）

描画側（Visual Phase 2 など）が、科学エンジンの地殻・プレートの計算結果を読むための説明。どれも計算した量で、描画側で推測して補う必要はない。

## 1. 受け取り方

- **ブラウザ**：計算 Worker から地形が変わるたびに届く `TerrainUpdate`（src/sim-client.ts）に、次の2つが入る（Phase 2-8 から）。
  - `tectonics`：セルごとの量（`TectonicsFields`、下の表）
  - `tectonicsGlobal`：全球のまとめ（`TectonicsGlobal`）
- **Node.js・テスト・PC 計算**：`tectonicsFields(world, sim.plates)`・`tectonicsGlobal(world, sim.plates)`（src/query/tectonics-query.ts）。地点ごとは `createWorldQuery(sim).cell(c).geology.tectonics`（WORLD_QUERY_VERSION 2）。
- 版：`TECTONICS_QUERY_VERSION = 1`。項目の意味・単位を変えたら上げる。

## 2. セルごとの量（TectonicsFields）

| 項目 | 型 | 単位・値 | 見せたいこと |
| --- | --- | --- | --- |
| velocity | Float32Array（セル×3） | m/年、地表の座標系のベクトル（接平面の向き） | プレートの移動方向（矢印） |
| boundary | Uint8Array | 0 内部, 1 離れる（海嶺・地溝）, 2 近づく（沈み込み帯・衝突帯）, 3 すれちがう（トランスフォーム断層） | 境界の種類 |
| convergentRole | Uint8Array | 0 なし, 1 沈み込む側, 2 上にのる側（火山弧）, 3 大陸どうしの衝突 | プレートの沈み込み |
| recycleRate | Float32Array | m/年（地殻の厚さ／年。なめらかにした値：時定数 500万年） | マントルへの物質の還流（沈み込み・前弧の侵食・下部地殻の剥離・衝突帯） |
| arcRate | Float32Array | m/年 | 火山弧で地殻が生まれる所（火山活動） |
| thickenRate | Float32Array | m/年（正 = 厚くなる） | 山脈の形成（正）、地殻が薄くなる所（負） |
| buoyant | Float32Array | m | 浮力を持つ地殻の厚さ（15 km 以上は沈み込まない：大陸の芯） |

あわせて、既存の地表の量（`TerrainUpdate` の同じメッセージ）：`crustThickness`（地殻の厚さ m）・`continentality`（大陸らしさ 0〜1：大陸の形成と分裂）・`crustAge`（海洋地殻の年齢 年：海底地形の変化）・`waterDepth`・`surfaceHeight`（海底地形）・`plateId`・`volcanism`（火山の活動度 0〜1）・`seismicity`・`rockType`。

## 3. 全球のまとめ（TectonicsGlobal）

- `plates`：生きているプレートごとの面積の割合・大陸の面積の割合・速さ m/年・オイラー極
- `splits`・`merges`：プレートの分裂・合体の累計（大陸の分裂の回数の目安）
- `budget`：累計の体積 m³（海嶺 created・沈み込み subducted・火山弧 arc・ホットスポット hotspot・前弧の侵食 subductionErosion・剥離 delamination・衝突帯 collisionLoss・マントルへ戻った合計 toMantle）
- `continentalVolume`（m³）・`continentalArea`（地表の割合）・`meanCrustThickness`（m）

## 4. 出来事（`events`）

`rift`（大陸の分裂・プレートが2つに分かれた：location あり）、`plateMerge`（小さなプレートの合体）、`earthquake`、`eruption` など。年表と通知に使える。

## 5. 描画の例（main ブランチに最小限だけ入れたもの）

- 地質 → 「🔁 沈み込みと還流」：境界の種類（赤＝海嶺、青＝沈み込む側、ピンク＝火山弧、黄＝衝突、緑＝トランスフォーム）、紫＝還流、茶＝山脈の形成、白い矢印＝プレートの速度
- 地質 → 「🧩 プレート」：プレートの色分けに速度の矢印
- 実装：src/render/surface-material.ts の uMode 29（`tectTexture`）、src/render/planet-view.ts の `updateTectonics`

## 6. 注意

- 地殻の厚さ・境界の位置はセル（N=64 で約 156 km）の大きさで決まる。細かな形は描画用の補完で、科学の量と区別すること。
- プレートは 100万年ごとに動く（内部の刻み）。100万年/秒より遅い速さでは、地形はときどき変わる。
- マントルの中の流れ・スラブの形は計算していない（描くなら「模式」と書く）。
