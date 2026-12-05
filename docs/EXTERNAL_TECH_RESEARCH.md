# EXTERNAL TECH RESEARCH — 既存オープンソースの調査

調査日：2026-12-06。各リポジトリは `git clone --depth 1` で取得し、**コードを読んで調査した。取得したコードは実行していない**（第三者コードをこの開発環境で実行しない方針）。性能の数値は各 README の記載、またはコード構造からの見積もりで、実測ではない。

## 一覧

| リポジトリ | コミット | ライセンス | 商用 | 改変・再配布 | 言語・描画 | 判定 |
|---|---|---|---|---|---|---|
| davudk/procedural-world-generation | f7b1daa7a61af3ce9bf7e06fa77dfc4fcf89296c（2026-11-24） | MIT | 可 | 可（著作権表示とライセンス文を残す） | TypeScript, WebGL2, Web Worker | **設計を採用**（コードは未複製） |
| owenyuwono/demiurge | cb3e1785f7f3e6e3e9b65df76133bbbce747c0be（2026-08-20） | MIT | 可 | 可（同上） | TypeScript, Three.js **WebGPU** | 設計を参考 |
| redblobgames/1843-planet-generation | 7441e099a297333d7925554452005beeed285806（2026-03-29） | Apache-2.0 | 可 | 可（NOTICE・変更の明示が必要） | JavaScript, WebGL（regl） | アルゴリズムを参考（Phase 1-3 候補） |
| FreezeDriedMangos/realistic-planet-generation-and-simulation | b78054d31e111244ca3e31db49b6e4e63e1bc53d（2023-02-16） | **記載なし** | 不可と判断 | 不可と判断 | JavaScript, 2D キャンバス | **コードは使わない**。公開論文・一般的手法として考え方のみ |
| dunkean/neural-earth | f39b361b54313d68e506a7ea5d6bb11ba397988c（2026-11-12） | リポジトリ全体のライセンス**なし**。部品は GPL-3.0 / AGPL-3.0 / MIT 混在 | GPL/AGPL 部分は条件付き | GPL/AGPL は派生物全体の公開義務 | Python（PyTorch, GPU）＋Rust/WASM＋WebGPU | **採用しない**（ライセンスと実行環境が合わない） |
| weigert/proceduralweather | 8bdf5bdb117dae9e3488f2166ada52f65e755ea6（2018-12-09） | **記載なし** | 不可と判断 | 不可と判断 | C++, SFML | **コードは使わない**。考え方のみ |

「ライセンス記載なし」は著作権法上すべての権利が留保されているため、コードのコピー・改変・再配布はしない。

## 1. Procedural World Generation（第一候補）

- **実装されている機能**（README とコードで確認）：プレート（運動・境界の分類）、隆起と侵食されやすさの場、火山・ホットスポット・クレーター、stream power 侵食（Braun–Willett 系）、緯度帯の風・上流からの水分移流・地形性降雨と雨陰・海流・ケッペン風の25バイオーム、湖（水収支）・河川グラフ（Strahler 次数）・蛇行・三角州、氷河地形、CDLOD 地形、Web Worker 生成、スマホ向け品質段階、決定性テスト（golden ハッシュ）。2026-10 から**キューブスフィア球体**に対応。
- **科学的根拠**：docs/research/01〜11 に手法と文献（stream power、Priority-Flood など）が整理されている。
- **計算精度・時間発展**：完成した世界を一度に作る**生成器**で、時間とともに環境が変わり続けるシミュレーションではない（侵食は生成の一工程）。物理量の単位は m・km だが、水・エネルギーの収支を監査する仕組みは無い。
- **処理速度・メモリ**：既定の球は「小さな惑星」（半径約652 km、6×512² セル）。地球サイズは「全体像のみ」と README に記載。詳細表示に 4096² の GPU 高さマップを使う。
- **iPhone Safari**：WebGL2 と品質段階あり。README にスマホ品質の記載がある（実機確認はしていない）。
- **保存・復元**：URL のシードとピン留めで再現、世界 JSON の書き出し。時間発展の状態保存は無い。
- **生命・文明との互換**：バイオーム（植生）を最初から作るため、生命誕生前の地球にはそのまま使えない。
- **TypeScript 7 / Vite 8 / 独自 WebGL2** で、こちらの Three.js 構成とは描画層が合わない。

## 2. Demiurge

- 500 km の小惑星、Three.js **WebGPU**（Safari 18+ が必要）。キューブスフィアの四分木（32×32 チャンク）、画面上の誤差による分割、スカート、Worker プールでのメッシュ生成。
- **決定性の工夫**：地形関数を1つの工場関数（terrainSampler）にしてメインと Worker で共有し、継ぎ目が割れないようにしている → **同じ方針を採用**（`render/terrain-sampler.ts`）。
- 地球儀カメラ → 地上（目の高さ 1.7 m）への移行、重力方向に合わせた一人称移動。
- WebGPU 必須のため iPhone の古い Safari では動かない。描画はリアル系（体積雲・大気散乱）。

## 3. Red Blob Games 1843 Planet Generation

- フィボナッチ球面点＋ドロネー／ボロノイ、ランダムなプレート、衝突の種類による標高、流向と流量による川。9日間の実験的プロジェクト（unmaintained）。
- Apache-2.0。アルゴリズムは単純で分かりやすく、Phase 1-3 のプレート初期配置の参考候補。ボロノイ格子はキューブスフィアと合わないため、考え方のみ。

## 4. Realistic Planet Generation and Simulation

- プレートで地形、気温・海水温・湿度・雲と降水・風・河川・湖・地下水・海流（環流）・昼夜・季節を動的に計算する（README）。
- **ライセンス記載なし** → コードは読まず・使わない判断（README の機能説明のみ参照）。気象と海流の扱いは Phase 1-4／1-6 で論文ベースに独自実装する。

## 5. Neural Earth

- World Orogen（GPL-3.0）と InfiniteDiffusion（学習済みモデル）を組み合わせ、30 m 解像度まで神経網で地形を詳細化。Python バックエンドと GPU が前提。
- リポジトリ全体のライセンスが無く、組み込み部品が GPL/AGPL。iPhone 単体で動かせない。**採用しない。**
- 参考になる点：THIRD_PARTY_NOTICES での出所の記録の仕方、方法の文献（Braun & Willett 2013、Barnes et al. 2014）。

## 6. Procedural Weather（weigert）

- 2D 格子で風・気温・湿度・雲・雨を計算し、平均気候からバイオームを決める C++ の小品（2018）。
- **ライセンス記載なし** → コードは使わない。考え方（風による移流、山での降雨）は一般的な手法として Phase 1-4 で独自実装する。

## 7. 自作プロジェクト（変更はしていない）

### モンスターテラリウム（tetetepoke/monster-terrarium @ 7e626602d9ee532c132daf6cbaab3c6e3a80e18c）
- 構成：Vite＋TypeScript＋Three.js 0.174、GitHub Actions で Pages 公開 → **同じ構成を採用**。
- 保存：IndexedDB で最新と直前の正常なスナップショットを同一トランザクションで更新、地形はシードから再生成 → **同じ方式を採用**（名前空間は `earthTerrarium.`）。
- 最適化：描画は最大30fps、悪化したら解像度と頻度を下げる → 考え方を採用（静止中は描画しない、40fps 未満で段階的に下げる）。
- 時間進行：固定ステップ 0.075 秒、不在時は 0.35 秒刻みで早送り → **刻みを広げる早送りは採用しない**（物理的に不安定になり得るため）。
- チャンク：大規模世界計画が重くて起動できなくなった（2026-12-05 に中止）→ 予算と自動調整を最初から組み込んだ（PERFORMANCE_BUDGET.md）。

### ELEMENT 118（tetetepoke/element118 @ fd9decf8be01b623564a2b7c867b825e3e9d098f）
- `src/data/substances.ts`：物質を「元素どうしの結合／化合物／混合物」に分け、反応は条件と釣り合った反応式で別に扱う。組成は元素→個数、PubChem CID、レビュー済みフラグ、ゲーム上の単純化（gameNotes）と事実（facts）を分離。
- `src3d/chem/bondData.ts`：本物の性質（MaterialProperty）とゲームの能力（Ability）を分離。
- → Phase 1-7（大気組成・物質循環）で、**物質（組成・相・モル質量）と反応（反応物・生成物・条件・元素収支の検査）を分けたデータ構造**として採用する。反応式は元素の保存を自動テストで検査し、実在しない反応は登録しない。
