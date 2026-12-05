# ARCHITECTURE

## 1. 構成

```
src/
  sim/            シミュレーション（Three.js にも DOM にも依存しない。Node のテストから直接読み込める）
    constants.ts    物理定数・単位
    rng.ts          再現可能な乱数（cyrb128 + sfc32、状態を保存できる）
    noise.ts        シード付き3次元ノイズ（加減乗除のみ・エンジン間で同じ値）
    cubesphere.ts   キューブスフィア格子（座標変換・隣接・面積・頂点共有・補間）
    planet.ts       惑星の初期条件・プリセット・従属量の計算（derive）
    world.ts        初期状態の生成（地殻→アイソスタシー→海面）、チャンク表
    history.ts      世界線・スナップショット・イベント・復元・分岐
    api.ts          環境参照API（将来の生態系・文明エンジン用）
    hash.ts / version.ts
  render/         描画（sim の状態を読むだけ）
    terrain-sampler.ts  描画用の地形関数（メインと Worker で共有）
    mesh-builder.ts     四分木ノードのローポリメッシュ
    quadtree.ts         6面の四分木 LOD・カリング・キャッシュ・Worker への依頼
    globe-camera.ts     地球儀カメラとタッチ／マウス操作
    planet-view.ts      レンダラー・照明・大気の縁・品質の自動調整・地点選択
    palette.ts          表示モードの配色
  workers/mesh.worker.ts  メッシュ生成 Worker
  storage/save-store.ts   gzip 圧縮・ファイル書き出し／読み込み・旧 IndexedDB 保存からの移行
  storage/cloud/          Dropbox 保存エンジン（PKCE 認証・チャンク差分・競合防止。docs/CLOUD_STORAGE_SPEC.md）
  ui/               初期設定画面・情報パネル
  main.ts           組み立てだけ（物理計算はしない）
```

## 2. データの流れ

```
初期条件(PlanetParams) + シード
        │ generateWorld()               ← 初期状態の生成（時間発展ではない）
        ▼
WorldState（SoA の TypedArray 群、RAM のみ）──► history.ts ──► storage/cloud（Dropbox）／ファイル書き出し
        │ makeRenderSource()（セル値→頂点値）
        ▼
RenderSource ──► mesh.worker（TerrainSampler + buildNodeMesh）──► quadtree ──► Three.js
        │
        └──► api.ts（環境参照API）──► UI の地点情報（将来は生態系エンジン）
```

- 物理状態は**セル単位**で、描画は**四分木ノード単位**。描画の細かさは物理の解像度と独立している。
- 描画用の細部ノイズは表示専用。陸か海かはその点を含む物理セルと必ず一致させる（`terrain-sampler.ts`）。

## 3. 格子の選択：キューブスフィア

| 観点 | キューブスフィア（採用） | 正二十面体格子 | 緯度経度格子 |
|---|---|---|---|
| 計算精度 | 面積比 約1.42（等角近似）。4近傍の差分が素直 | 面積比 約1.2 と最も均一 | 極でセルがつぶれる |
| チャンク管理 | 各面が正方格子なので矩形チャンク・四分木にそのまま分けられる | 菱形10枚などの番号付けが必要 | 極付近が破綻 |
| 地上への移行 | 面ごとの四分木 LOD（CDLOD 系）で連続的に細かくできる | 三角形の四分木が必要 | 極で破綻 |
| 処理負荷 | 面内は配列の連続アクセス。境界の 4N セルだけ特別扱い | 隣接表が必須で間接参照が増える | 軽いが極で時間刻みが厳しくなる |

採用理由：チャンク・LOD・テクスチャ（将来 GPU 計算）への対応がもっとも素直で、Procedural World Generation（MIT）の調査（research 10）とも結論が一致した。
変更点：`tan(πs/4)` を5次多項式で近似した**近似等角**写像にした。`Math.tan` はJSエンジンによって最下位ビットが異なり得るため、シードからの再現性（端末間）を優先した。誤差は最大約0.1%、面積比は1.42〜1.45。

## 4. スレッド

| スレッド | 仕事 |
|---|---|
| メイン | UI、カメラ、四分木の判定、Three.js の描画、初期状態の生成（N=64 で約0.1秒） |
| mesh.worker ×（コア数−1、最大3） | 四分木ノードのメッシュ生成（1ノード約1 ms） |

Phase 1-2 以降で時間発展が始まったら、シミュレーションを専用 Worker（sim.worker）へ移す。`sim/` は DOM に依存しないのでそのまま動く。

## 5. 時間尺度の分離（Phase 1-2 以降の設計）

エンジンごとに更新周期を持ち、共通の時計から呼ぶ。物理的に不安定な巨大タイムステップは使わない。数億年規模は検証済みの長期近似モデル（平均化した気候・地質速度）へ切り替える。詳細は `SIMULATION_MODELS.md` §6。

## 6. 将来の双方向構造

各エンジンは「状態（TypedArray）」「更新関数 step(world, dt)」「収支レポート」を持つ。生命・文明エンジンは環境参照API（読み取り）と**フラックス（加える量）**だけを通して環境を変える（例：光合成で CO₂ を減らし O₂ を増やす）。フラックスは物質収支の監査を通るため、保存則が破れない。

## 7. 外部技術

キューブスフィア格子・四分木 LOD・地球儀カメラなどの設計は外部プロジェクトの調査結果を参考に独自に実装した。コードの複製はしていない（`ENGINE_ADOPTION_PLAN.md`、`THIRD_PARTY_LICENSES.md`）。
