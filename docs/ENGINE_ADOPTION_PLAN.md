# ENGINE ADOPTION PLAN — 何を取り込み、何を自作するか

## 結論

**Procedural World Generation を土台（フォーク元）にはしない。** 設計の質は非常に高いが、次の理由で EARTH TERRARIUM の土台と合わない。

1. 一度に完成形を作る**生成器**で、時間とともに変化し続ける物理シミュレーションの構造（状態・時間刻み・収支監査）を持たない。
2. 最初からバイオーム（植生）を作るため、生命誕生前の地球を表現できない。
3. 描画が独自 WebGL2 のリアル系で、ポップなローポリ（Three.js）と入れ替えるとほぼ全面の書き直しになる。
4. TypeScript 7・Vite 8 を前提とし、既存の自作プロジェクトの構成と異なる。

代わりに、**設計判断と手法を選択的に取り込み、EARTH TERRARIUM 共通のデータ構造（WorldState・SI 単位・SoA 配列）の上に独自に実装する。** 初期地形の生成（`generateWorld`）と時間経過による変化（Phase 1-2 以降の `step`）は明確に分ける。

## Phase 1-1 で取り込んだもの

| 技術 | 採用元 | 取り込み方 | 変更点 | 理由 |
|---|---|---|---|---|
| 等角キューブスフィア格子、面の境界だけを特別扱いする隣接 | Procedural World Generation（docs/research/10、src/gen/grid/cube.ts の設計） | 設計を参考に独自実装（`sim/cubesphere.ts`） | tan を5次多項式で近似（端末間の再現性）、頂点共有による境界で連続な補間を追加 | 面積比が小さく、チャンク・LOD に素直。正二十面体・緯度経度との比較は ARCHITECTURE.md §3 |
| 6面の四分木 LOD・スカート・地平線カリング | Procedural World Generation（CDLOD 球）、Demiurge（ChunkMesher） | 独自実装（`render/quadtree.ts`, `mesh-builder.ts`） | ローポリ用に三角形ごとの単色、子がそろうまで親を表示、三角形予算 | iPhone での負荷を予算内に抑えるため |
| メインと Worker で同じ地形関数を共有 | Demiurge（terrainSampler） | 方針を採用（`render/terrain-sampler.ts`） | 陸か海かを物理セルと一致させる制約を追加 | 継ぎ目の割れと、物理と表示のずれを防ぐ |
| 地球儀カメラ（惑星を回す → 近づくと傾いた視点へ） | Procedural World Generation（globeCamera）、Demiurge（GlobeControls） | 方針を参考に独自実装（`render/globe-camera.ts`） | 四元数で局所座標系を回す（極で特異点なし）、距離で自動的に傾く | 地上視点への移行 |
| 決定性の基準ハッシュテスト | Procedural World Generation（golden.test.ts） | 方針を採用（`tests/world.test.ts`） | 物理状態の FNV-1a ハッシュ | 同じシードで同じ地形の保証 |
| IndexedDB の二重保存、Vite＋Pages 構成 | モンスターテラリウム | 方式を採用（`storage/save-store.ts`, `.github/workflows`） | gzip 圧縮、世界線・スナップショットの記録 | 実績のある方式 |

外部コードの複製は無い（THIRD_PARTY_LICENSES.md）。依存ライブラリは three（MIT）のみ。

## 今後の取り込み候補（各フェーズで検証してから）

| フェーズ | 候補 | 採用元 | 条件・注意 |
|---|---|---|---|
| 1-3 地殻・地質 | プレートの成長・運動・境界の分類、大陸の目標数への成長 | Procedural World Generation（src/gen/stages/plates.ts、MIT） | 生成の一工程を「時間発展するプレート」に作り直す必要がある。コードを取り込む場合は MIT の著作権表示を残し、THIRD_PARTY_LICENSES に記録 |
| 1-3 | 衝突の種類による標高の与え方 | Red Blob Games 1843（Apache-2.0） | 変更の明示が必要。考え方の参考にとどめる予定 |
| 1-5 水循環 | Priority-Flood による窪地処理、河川グラフ、湖の水収支 | Procedural World Generation（src/gen/hydro/*、MIT）、Barnes et al. (2014) | 水量の保存（収支）を監査できる形にする |
| 1-8 侵食 | stream power 侵食（E = K·A^m·S^n）、熱的侵食 | Procedural World Generation（src/gen/lem/streamPower.ts、MIT）、Braun & Willett (2013) | 侵食された物質を堆積へ回す質量収支を追加する |
| 1-4 気象 | 緯度帯の風、水分の移流、地形性降雨と雨陰 | Procedural World Generation（climate、MIT）、Demiurge（climate.ts、MIT） | 経験的な場ではなく、熱収支から気圧・風を導く形に作り直す |
| 1-7 物質循環 | 物質・反応のデータ構造 | ELEMENT 118（自作） | 元素保存の自動検査 |

検証の手順（毎回）：①該当ファイルとライセンスの再確認（コミットIDを固定）②純粋関数として切り出せるか ③単位と収支を EARTH TERRARIUM 形式に合わせられるか ④iPhone の予算内か ⑤テストを先に書く。
