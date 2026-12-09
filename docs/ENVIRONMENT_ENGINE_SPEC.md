# ENVIRONMENT ENGINE SPEC — 各エンジンの責任範囲

毎回プロジェクト全体を読み直さなくて済むよう、エンジンごとに「責任・入力・出力・関連ファイル・状態」をまとめる。
共通の約束：状態は `WorldState` の TypedArray（SI 単位）、他エンジンの配列を直接書き換えず、収支を報告する。

| エンジン | 責任範囲 | 入力 | 出力（セルの量） | 関連ファイル | 状態 |
|---|---|---|---|---|---|
| 格子・座標 | キューブスフィア、緯度経度、セル面積、隣接、頂点補間、チャンク表 | 解像度 N | center, solidAngle, neighbors, chunks | sim/cubesphere.ts, sim/world.ts（buildChunks） | ✅ 1-1 |
| 惑星パラメーター | 初期条件の保持、従属量（密度・重力・公転周期・日射量・気圧・水の相）の計算、妥当性の警告 | PlanetParams | Derived | sim/planet.ts | ✅ 1-1 |
| 初期地殻・地形 | 初期の地殻分布（仮定）とアイソスタシーによる表面の高さ | params, seed | continentality, crustThickness, crustDensity, rockOxides, surfaceHeight, surfaceState | sim/world.ts | ✅ 1-1（時間変化は 1-3） |
| 海面（静的） | 液体の水の体積を地形の凹みに満たし海面を決める | surfaceHeight, liquidWaterMass | seaLevel, waterDepth | sim/world.ts（fillOceans） | ✅ 1-1（水の移動は 1-5） |
| 歴史保存 | 世界線、スナップショット、イベント、復元、分岐 | WorldState | WorldlineRecord | sim/history.ts, storage/cloud/ | ✅ 1-1（Dropbox 保存・チャンク差分は 0.2.0、CLOUD_STORAGE_SPEC.md） |
| 環境参照API | 生態系・文明エンジン向けの読み取り窓口 | WorldState | CellSample | sim/api.ts | ✅ 1-1 |
| 天体・重力 | 太陽・月の位置、自転・公転、季節、太陽高度、平衡潮汐 | params, 時刻 | 太陽方向, 月の方向, 日射量 | sim/celestial.ts, sim/insolation.ts | ✅ 1-2 |
| 熱・エネルギー | 放射収支（太陽の高さによる反射率・場所ごとの水蒸気の温室効果：2-6）、温室効果（灰色大気）、熱容量、内部熱、潜熱（海氷・マグマ）、熱輸送（拡散）、エネルギー収支誤差 | 日射量, アルベド, 大気 | surfaceTemperature, seaIce, magmaLatent | sim/thermal.ts | ✅ 1-2 |
| 時間進行 | 速さの段階・固定刻み・実速度、Worker での実行 | WorldState | simTime | sim/simulation.ts, workers/sim.worker.ts, sim-client.ts | ✅ 1-2 |
| 地球内部 | 放射性発熱の減衰、長期冷却、内部熱流量、プレートの速さの係数 | params, 時刻 | 熱流量（熱収支へ）, 速さの係数 | sim/interior.ts | ✅ 1-3 |
| 地殻・地質 | プレート、大陸移動、海嶺、沈み込み（浮力）、火山弧、衝突と山脈、ホットスポット、隆起・沈降、岩石、地震、体積収支、地殻の還流（前弧の侵食・剥離・衝突帯）、プレートの分裂と合体、堆積物（2-8） | 地殻の状態, 内部熱 | plateId, crustThickness, continentality, crustAge, rockType, volcanism, seismicity, surfaceHeight（アイソスタシー経由）, イベント | sim/tectonics.ts, sim/world.ts（applyIsostasy, thermalSubsidence） | ✅ 1-3 |
| 大気・気象 | 気温・気圧・風・水蒸気・蒸発・降水・雲・雨陰・潜熱、土壌の水分（バケツ）、水蒸気の鉛直の分布（山のせき止め、2-9） | 地表温度, 地形, 海氷 | vapor, soilWater, precipMean, pressure, wind, cloud, precipitation, 潜熱（熱収支へ） | sim/atmosphere.ts | ✅ 1-4 |
| 水循環 | 雪・氷河・土壌・地下水・川・湖・海面の変化・凝固熱、水の総量の保存 | 陸の降水・蒸発（大気）, 地上気温, 地形 | snow, glacier, groundwater, lake, discharge, waterOffset, 海面（fillOceans）, 潜熱（熱収支へ） | sim/hydrology.ts | ✅ 1-5 |
| 海洋・海流 | 風応力、風成循環（Stommel）、西岸境界流、海面水温の移流、塩分（移流・混合・淡水フラックス）、密度 | 地上風, 蒸発・降水（大気）, 河口の川の水（水循環）, 海水温（熱収支） | streamfunction, current, salinity, 海面水温の移流（熱収支の状態を直接更新）, 熱の移流の加熱率（地質の速さ） | sim/ocean.ts | ✅ 1-6 |
| 大気組成・物質循環 | 炭酸塩・ケイ酸塩サイクル（火山の放出・風化）、大気と海の炭素の分配、CO₂ の温室効果、大気の量と組成の変化、酸素の無い大気の H₂ の光化学（放出と散逸。2-2） | 内部の熱, 陸の気温・降水, 海の量 | carbon, params.atmosphereComposition・dryAtmosphereMass, derived（気圧など）, 温室効果 τ（熱収支へ） | sim/chemistry.ts | ✅ 1-7 |
| 風化・侵食・堆積 | 河川の侵食則・氷河の侵食（釣り合いの速さ・底の温度・Cook 2020、2-9）・斜面の拡散・運搬・湖と河口の海への堆積・堆積岩＋鉱物資源の有望度（sim/resources.ts） | 川の流量と流れの向き（水循環）, 地形, 地殻（プレート） | プレートの地殻の厚さ・大陸らしさ・岩石, sediment, 侵食の速さ | sim/erosion.ts | ✅ 1-8 |
| 鉱物・地下資源 | 生成条件と結びついた資源の分布 | 地質, 熱水, 堆積 | minerals | sim/resources.ts（予定） | 1-8 |
| 天体衝突の時代変化（2-2） | 月のクレーターの年代学による衝突の頻度の倍率 | params（恒星の明るさ → 年代）, 時刻 | 倍率（災害・大気化学・生命へ） | sim/bombardment.ts | ✅ 2-2 |
| 自然災害 | 地震（G-R 則）・津波・噴火とエアロゾル・洪水・干ばつ・天体の衝突（台風・地すべりは未実装） | プレートの速度・境界, 火山の活動度, 水深, 川の流量・降水 | 出来事, disasterState・disasterField, エアロゾルの冷却（熱収支へ）, クレーター（プレートの地殻） | sim/disasters.ts | ✅ 1-9 |
| **生命（Phase 2-1：化学進化、2-2：原始細胞・最初の自己複製系、2-3：個体群・代謝・遺伝・選択、2-4：5つの代謝・共生・埋没、2-5：8つの代謝・鉄・酸素、2-6：10の代謝・海の3層・窒素の循環）** | 環境とは独立したエンジン。環境へ書くのは共通API（Simulation.applyLifeExchange：CO₂・H₂・CH₄・N₂・O₂・リン酸・埋没した有機物と鉄・海洋地殻から溶けた鉄）だけ。地域ごとの条件、有機物の生成・分解・反応・運搬、起源の仮説のそろい具合と仮定 Λ のもとでの起こりやすさ、脂肪酸の小胞、乱数のしきい値による最初の自己複製系の誕生と途絶。**環境の配列は読むだけで書き換えない**。保存は別の領域 `domains.life` | lifeInputs（地表温度・水・降水・海氷・塩分・地殻の年齢・火山・堆積物・川の行き先・CO₂・組成・日射・海のリン・鉄・熱流量） | LifeEngine の amounts・ledger・history、表示の場 | src/life/（engine・environment・species・hypotheses・adapter）、docs/LIFE_ENGINE.md | ✅ 2-1 |
| 地殻・プレートの窓口（2-8） | 描画・UI 用：プレートの速度・境界・沈み込む側・還流・火山弧・山脈の形成・全球の収支（docs/TECTONICS_DATA_FOR_RENDER.md） | WorldState・Plates | TectonicsFields・TectonicsGlobal | query/tectonics-query.ts | ✅ 2-8 |
| 世界の情報の窓口（2-7） | 将来のゲーム用の読み取り（地質・鉱物・水・気候・生態系・エネルギー、版つき） | WorldState・生命エンジン | CellResources | query/world-query.ts | ✅ 2-7 |

## エンジン間の因果関係（Phase 1-10 で統合）

- 太陽光 → 海水温上昇 → 蒸発 → 雲 → 降水
- 降水 → 河川形成 → 侵食 → 堆積 → 地形変化
- プレート衝突 → 山脈形成 → 風の変化 → 降水分布の変化
- 火山活動 → 大気組成変化 → 放射収支変化 → 気候変化
- 気温低下 → 氷の増加 → 反射率上昇 → さらなる寒冷化（アイス・アルベド・フィードバック）
- 海流変化 → 熱輸送変化 → 地域の気候変化
- 岩石の風化 → 鉱物の移動 → 海洋の化学組成変化

## 追加の手順（新しいエンジンを足すとき）

1. `sim/<engine>.ts` に状態の配列と `step(world, dt)` を作る（Three.js と DOM を import しない）。
2. 状態を保存するなら `history.ts` の `SNAPSHOT_FIELDS` に追加し、`ENGINE_VERSION` を上げる。
3. 環境参照API の `NOT_YET` を実際の値に置き換える。
4. 収支（保存量の誤差）のテストを `tests/` に追加する。
5. 表示モードが必要なら `render/palette.ts` に追加する（色は物理量から決める）。
6. `DATA_SCHEMA.md`・`SIMULATION_MODELS.md`・`DEVELOPMENT_STATUS.md` を更新する。
