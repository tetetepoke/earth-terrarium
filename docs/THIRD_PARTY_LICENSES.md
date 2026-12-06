# THIRD PARTY LICENSES

## 1. 依存ライブラリ（配布物に含まれる）

| パッケージ | 版 | ライセンス | 用途 |
|---|---|---|---|
| three | 0.174.0 | MIT（Copyright © 2010-2025 three.js authors） | 3D 描画 |

開発時のみ：typescript（Apache-2.0）、vite（MIT）、vitest（MIT）。配布物には含まれない。

## 2. 取り込んだ外部コード

**なし。** Phase 1-1 時点で、外部リポジトリのソースコードをコピー・改変して含めた箇所は無い。

## 3. 設計・手法を参考にしたもの（コードは未複製）

ライセンス上の義務は発生しないが、出所として記録する。

| 参考元 | URL | コミット | ライセンス | 参考にした内容 | 反映先 |
|---|---|---|---|---|---|
| Procedural World Generation | https://github.com/davudk/procedural-world-generation | f7b1daa7a61af3ce9bf7e06fa77dfc4fcf89296c | MIT © 2026 Davud Kaplan | 等角キューブスフィアの選択理由と境界の扱い（docs/research/10）、6面 CDLOD、地球儀カメラ、決定性ハッシュテスト | src/sim/cubesphere.ts, src/render/quadtree.ts, src/render/globe-camera.ts, tests/world.test.ts |
| Demiurge | https://github.com/owenyuwono/demiurge | cb3e1785f7f3e6e3e9b65df76133bbbce747c0be | MIT © 2026 owenyuwono | メインと Worker で地形関数を共有する方針、スカート、Worker プール | src/render/terrain-sampler.ts, src/render/mesh-builder.ts |
| モンスターテラリウム（自作） | https://github.com/tetetepoke/monster-terrarium | 7e626602d9ee532c132daf6cbaab3c6e3a80e18c | 自作 | IndexedDB 二重保存、Vite / Pages 構成 | src/storage/save-store.ts, .github/workflows |
| ELEMENT 118（自作） | https://github.com/tetetepoke/element118 | fd9decf8be01b623564a2b7c867b825e3e9d098f | 自作 | 物質と反応を分けたデータ構造（Phase 1-7 で使用予定） | – |

Phase 1-8 後半の資源（sim/resources.ts）・Phase 1-9 の災害（sim/disasters.ts。クレーターの式は Collins et al. 2005 の論文から自作、Earth Impact Effects Program のコードは使っていない）、Phase 1-6 の海洋（sim/ocean.ts。BiCGSTAB は教科書の手順から自作）、Phase 1-4 の大気（sim/atmosphere.ts）・Phase 1-5 の水循環（sim/hydrology.ts。Priority-Flood は Barnes et al. 2014 の論文の手順から自作）も外部のコードは取り込んでいない。

Phase 1-3 のプレートテクトニクス（sim/tectonics.ts）・地球内部（sim/interior.ts）は、上の文献の式から自作した。外部のコードは取り込んでいない（Procedural World Generation の plates.ts も参照のみで未複製）。

## 4. 使用しないと判断したもの

| リポジトリ | 理由 |
|---|---|
| FreezeDriedMangos/realistic-planet-generation-and-simulation | ライセンスの記載が無い（全権利留保）ためコードを使わない |
| weigert/proceduralweather | ライセンスの記載が無いためコードを使わない |
| dunkean/neural-earth | リポジトリ全体のライセンスが無く、GPL-3.0/AGPL-3.0 の部品を含む。GPU と Python が必要で iPhone で動かない |
| redblobgames/1843-planet-generation | Apache-2.0 で利用可能だが、ボロノイ格子がキューブスフィアと合わないため現時点では未使用（Phase 1-3 で再検討） |

## 5. 今後コードを取り込むときの決まり

1. 取り込む前に、そのコミットの LICENSE を再確認し、この文書に URL・コミット・ファイル・ライセンスを記録する。
2. MIT：元の著作権表示とライセンス文を、取り込んだファイルの先頭コメントと `third_party/LICENSES/` に残す。
3. Apache-2.0：上記に加え、NOTICE があれば同梱し、変更したことをファイルに明記する。
4. GPL・AGPL・ライセンス不明のコードは取り込まない。
