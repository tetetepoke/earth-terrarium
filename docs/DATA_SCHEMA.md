# DATA SCHEMA

## 1. 単位

内部はすべて SI 単位。長さ m、質量 kg、時間 s（シミュレーション時刻のみ「年」）、温度 K、圧力 Pa、エネルギー J、仕事率 W。
角度は内部ラジアン、緯度経度・地軸の傾斜は度。描画単位（惑星半径 = 1000）は描画側だけで使い、物理データに混ぜない。

## 2. 座標

- +Y が北極（自転軸）、経度0は +Z 方向、東経は +X 方向。
- 緯度 = asin(y)、経度 = atan2(x, z)。
- 重力：球対称近似で中心向き、大きさ g = GM/R²（`world.ts` の `gravityAt`）。

## 3. セル（WorldState、構造体の配列ではなく量ごとの配列）

セル番号 `id = f·N² + j·N + i`（f=面 0..5、i=U方向、j=V方向）。

| 量 | 配列 | 型 | 単位 | フェーズ |
|---|---|---|---|---|
| 固有ID | 添字 | – | – | 1-1 |
| 中心の方向 | grid.center | Float64×3 | 単位ベクトル | 1-1 |
| 緯度・経度 | cellLatLon() | 計算 | 度 | 1-1 |
| 面積 | area | Float64 | m² | 1-1 |
| 表面の高さ（基準球から） | surfaceHeight | Float32 | m | 1-1 |
| 標高（海面基準） | elevationOf() | 計算 | m | 1-1 |
| 地殻の厚さ | crustThickness | Float32 | m | 1-1 |
| 地殻の平均密度 | crustDensity | Float32 | kg/m³ | 1-1 |
| 大陸地殻らしさ | continentality | Float32 | 0〜1 | 1-1 |
| 岩石組成（主要8酸化物） | rockOxides | Float32×8 | 質量% | 1-1 |
| 表層の状態 | surfaceState | Uint8 | 0=固体, 1=融解 | 1-1 |
| 水深 | waterDepth | Float32 | m | 1-1 |
| 傾斜 | slope | Float32 | 度 | 1-1 |
| 最終更新時刻 | lastUpdate | Float32 | 年 | 1-1 |
| 地表温度 | surfaceTemperature | **Float64** | K | 1-2 |
| 海氷の厚さ | seaIce | Float64 | m | 1-2 |
| マグマの固化で放出した熱 | magmaLatent | Float64 | J/m² | 1-2 |
| 反射率（セルごと） | cellAlbedo()（海氷から計算） | 計算 | − | 1-2 |
| 日射量 | Simulation.insolation（保存しない、時刻から再計算） | Float32 | W/m² | 1-2 |
| プレートID | plateId | Int16 | – | 1-3 |
| 海洋底の年齢（地殻の年齢） | crustAge | Float32 | 年 | 1-3 |
| 岩石の種類 | rockType | Uint8 | 0=玄武岩, 1=大陸地殻, 2=火山弧, 3=変成岩 | 1-3 |
| 火山の活動度 | volcanism | Float32 | 0〜1 | 1-3 |
| 地震モーメント率 | seismicity | Float32 | N·m/年 | 1-3 |
| プレート座標系の配列 | plates.owned / thick / cont / age / rock / claimP / claimL | Uint8・Float32・Int32（プレート数×セル数） | – | 1-3 |
| プレートの情報 | plates.meta（JSON：オイラー極・角速度・ホットスポット・収支・回転） | JSON | – | 1-3 |
| 水蒸気（気柱の積算量） | vapor | Float32 | kg/m² | 1-4 |
| 土壌の水分 | soilWater | Float32 | kg/m²（= mm、最大150） | 1-4 |
| 降水量の1年の移動平均 | precipMean | Float32 | kg/m²/s | 1-4 |
| 地上気圧（診断、保存しない） | pressure | Float32 | Pa | 1-4 |
| 地上風（診断、保存しない） | wind | Float32×3（球面の接線ベクトル） | m/s | 1-4 |
| 雲量・直前の降水率（診断、保存しない） | cloud, precipitation | Float32 | 0〜1, kg/m²/s | 1-4 |
| 地上気温・相対湿度 | API で計算（T_s − Γ·標高、W/W_sat） | 計算 | K, % | 1-4 |
| 積雪（水当量） | snow | Float32 | kg/m² | 1-5 |
| 氷河・氷床（水当量） | glacier | Float32 | kg/m² | 1-5 |
| 地下水 | groundwater | Float32 | kg/m² | 1-5 |
| 湖の水 | lake | Float32 | kg/m² | 1-5 |
| 川の流量（診断、保存しない） | discharge | Float32 | kg/s | 1-5 |
| 海の水の増減 | waterOffset | Float64×2（[0] 累計、[1] 今の海面を計算したときの値） | kg | 1-5 |
| 元素の量 | elements | Float64×118×9（置き場所8＋開始時の総量） | kg | 1-8 |
| 鉱床 | deposits（可変長、保存のキー deposits） | Float64×13×件数 | –, 年, m, kg | 1-8 |
| 海面の値 | seaLevelState | Float64×2 | m, – | 1-10 |
| 気候の見張り | climateState | Float64×8 | K, m, – | 1-9 |
| 地質の速さの潜熱の追従値 | geoLatent | Float64×(n+1) | W/m² | 1-10 |
| 災害の状態 | disasterState | Float64×4（エアロゾルの光学的厚さ、刻みの番号、最後の洪水・干ばつの時刻） | –, 回, 年 | 1-9 |
| 川の流量・降水の平年 | dischargeMean, precip90 | Float32 | kg/s, kg/m²/s | 1-9 |
| 災害の表示（診断、保存しない） | disasterField | Float32×4 | m, 0〜1, 倍, 0〜1 | 1-9 |
| 鉱床の有望度 | API・描画で計算（resources.ts） | 計算 | 0〜1 × 4 種 | 1-8 |
| 侵食の速さ（診断、保存しない） | erosionRate | Float32 | m/年 | 1-8 |
| 堆積物の厚さ | sediment | Float32 | m（正 = たまった、侵食されると減る） | 1-8 |
| 岩石の種類 4 | rockType = 4 | Uint8 | 堆積岩 | 1-8 |
| 大気の CO₂ | carbon | Float64×3（[0] いまの質量、[1] 生成時、[2] 火山の放出の累計） | kg | 1-7 |
| 塩分 | salinity | Float32 | psu | 1-6 |
| 風成循環の流線関数 | streamfunction | Float64 | m³/s | 1-6 |
| 海流を解いた時刻・海の経過時間・風の回転を積算した時間 | oceanState | Float64×3 | s | 1-6 |
| 風の回転の時間積分 | curlSum | Float64 | N/m³·s | 1-6 |
| 表層の流速（診断、保存しない） | current | Float32×3 | m/s | 1-6 |
| 海水温・海水の密度 | API で計算（海のセルの地表温度、線形の状態方程式） | 計算 | K, kg/m³ | 1-6 |
| 鉱物資源量・堆積物量 | – | 予定 | kg / m | 1-8 |

大気層・海洋層・地下層は、必要になった段階で層の数 × セル数の配列として分離する（例：`airTemp[layer * cellCount + cell]`）。

## 4. チャンク

| 項目 | 内容 |
|---|---|
| 大きさ | 8×8 セル（N=64 で 6×8×8 = 384 チャンク） |
| ofCell | セル → チャンク番号 |
| center | チャンク中心の方向 |
| 隣接 | CSR（neighborStart / neighborList）。面の境界をまたぐ隣も含む |

用途：差分スナップショット、変化したチャンクだけの再計算、イベント駆動の更新（Phase 1-10）。描画の四分木ノードとは独立。

## 5. 惑星の初期条件（PlanetParams）

`src/sim/planet.ts` の型定義が正。独立な量だけを持ち、密度・重力・公転周期・太陽日・日射量・大気圧・水の相は `derive()` が計算する。

## 6. 保存形式（版1）

```jsonc
{
  "record": {
    "format": "earth-terrarium/worldline", "formatVersion": 1, "engineVersion": "1.13.0",
    "worldlineId": "wl-xxxxxxxx-xxxxxxxx", "parentWorldlineId": null, "branchTime": null,
    "seed": "...", "params": { /* PlanetParams */ }, "simTime": 0, "rng": [u32, u32, u32, u32],
    "createdAt": "ISO8601", "savedAt": "ISO8601",
    "snapshots": [{ "time": 0, "hash": "fnv1a", "fields": ["surfaceHeight", ...] }],
    "events": [{ "time": 0, "kind": "generated", "cause": "..." }]
  },
  "fields": { "surfaceHeight": { "type": "Float32Array", "encoding": "gzip", "data": <bytes> }, ... },
  "view": { "camera": {...}, "display": {...}, "presetId": "..." }
}
```

- 永続保存は Dropbox（`docs/CLOUD_STORAGE_SPEC.md`）。上の `record`・`view` はコミットにそのまま入り、`fields` は 64 KB のチャンク（SHA-256 の内容アドレス）に分けて保存する。
- 旧版の IndexedDB（データベース `earthTerrarium.world`、ストア `saves`、キー `current`／`previous`）は移行のために1回読み、Dropbox への保存が成功したら削除する。
- ファイル書き出しでは bytes を base64 にする。
- 描画データ（メッシュ）は保存しない。読み込み時に、初期条件から格子を再生成→スナップショットで物理量を上書き→初期スナップショットのハッシュで再生成結果と照合する。

- `record.saveRepro`（S12.18、アプリ 0.30.19）：実行・保存の再現性の版。1 = 保存に計算中の params（大気の組成・乾燥大気の量）を書く手順。科学計算の式の版とは別で、旧アプリとの結果の互換性は保証しない。`record.origin`：`'app'`（アプリ）／`'pc-longrun'`（PC 計算エンジン）。どちらも無い保存は 0.30.18 より前のアプリか由来不明として、計算が進んでいれば読み込みの時に注意を出す（欠けた値は補わない）。
- `record.saveRepro` 2（S12.19、アプリ 0.30.20・エンジン 1.29.0）：環境と生命を環境の 1 刻みごとに同じ関数で結合する（docs/SIMULATION_MODELS.md §36.11）。1 以下の保存は生命の区切りが実時間・保存の時期で決まっていた。`record.reproLowest`（S12.19）：この世界線がこれまでに通った保存の再現性の版のいちばん古いもの（永続的な来歴。保存のたびに `min(前の来歴, 前の saveRepro（無く計算が進んでいれば 0）)` で、下がる向きにだけ変わる）。読み込みの注意は来歴で決める（古い保存を保存し直しても注意を消さない）。いまより新しい・整数でない・負の `saveRepro` も注意する（以前は >= で黙って通していた）。
- スナップショットは「生成時」と「最新の保存時」の2件（差分スナップショットは 1-10）。速さの変更はイベントとして記録。
- 版 1.1.0・1.2.0 の保存も読める（新しい項目は省略可能。温室効果 τ が無い保存はその場で仮定値を補う。プレートの配列が無い保存は、読み込んだ地殻からプレートを作り直す）。
- Dropbox の environment 領域の版：1 = 1.2.0 まで、2 = プレート（plates.*）を追加（1.3.0）、3 = 水蒸気・土壌の水・降水の年平均（1.4.0）、4 = 雪・氷河・地下水・湖・海の水の増減（1.5.0）、5 = 塩分・流線関数・海流の状態（1.6.0）、6 = 大気の CO₂（1.7.0。変わった組成と乾燥大気の量は params に保存される）、7 = 堆積物（1.8.0）、8 = 災害の状態（1.9.0）、9 = 元素・鉱床・気候の見張り（1.10.0）、10 = 海面の値（1.11.0）、11 = 大気化学の状態（chemState）、12 = プレートの格子の堆積物 `plates.sed`（Float32Array、プレート数×セル）と `plates.meta` の `pending`（まだ1刻みにならない年）・`untilRegrid`・`reorg`（分裂・合体の回数）・予算の `eroded`・`delaminated`・`collisionLoss`（とその大陸性の成分）（1.20.0、アプリ 0.22.0。無い保存は、堆積物を地表の値から（地殻の厚さの半分まで）補う。プレートの数は分裂で増えることがあり、配列の大きさは `plates.meta.count` × セル）。

## 6b. 生命エンジンの保存領域（`domains.life`、版7、アプリ 0.21.0。版1〜6も読める）

環境の領域（`domains.environment`）とは別の領域。Dropbox のコミットの `domains.life = { version: 1, fields }`、ファイルの書き出しでは `life`、PC 計算も同じ。無い保存データ（0.14.0 以前）は化学進化を最初から始める。版がアプリより新しいと読み込まない。ファイルの書き出しには S12.18（0.30.19）から生命の版 `lifeVersion` を入れる（古いファイルには無く、そのときは項目から版の下限を推定する）。復元の前に `LifeEngine.checkFields` が版ごとの必須の項目（版2：ledger 64・events・rep、版3：evFounder・history・bioSlot・bioLedger、版4：bioNT、版6：bioLayers、版7：buriedCIdx/Val）と型・長さ・値域（非有限値・負の在庫・rep と evFounder の整数）を確かめ、合わなければ復元の失敗にする。

| フィールド | 型 | 大きさ | 内容 |
| --- | --- | --- | --- |
| `amounts` | Float64Array | セル数 × 11 | 分子ごとの量 mol/m²（順：hcn・hcho・nh3・h2s・aa・sugar・base・fa・nt・pep・rna、src/life/species.ts の SPECIES の順） |
| `ledger` | Float64Array | 32 | 0〜5：環境から取った元素 mol（C・H・N・O・P・S）、6〜11：環境に返した元素、12〜18：仮説ごとの累積の起こりやすさ ∫λdt、19〜25：仮説ごとの log₁₀Λ（0 なら既定）、26：最後の時刻（年）、27：歴史の行数、28：初期化済み |
| `history` | Float64Array | 1000 × 16（輪） | 化学進化の歴史：時刻・有機物の炭素・アミノ酸・糖・核酸塩基・脂肪酸・ヌクレオチド・ペプチド・RNA・HCN・HCHO（mol）・そろい具合の最大・その仮説・起こりやすさ・最大の段階・反応の量（mol/年） |

| `events`（版2） | Float64Array | 64 × 6 | 最初の自己複製系の記録：時刻（年）・セル・仮説の番号・種類（0 代謝 1 RNA）・生存(1)/途絶(0)・途絶えた時刻 |
| `rep`（版2） | Float32Array | セル数 | そのセルにいる自己複製系（events の行 + 1、いなければ 0） |

版2の ledger は 64 個：32〜38 仮説ごとの次のしきい値（∫λdt がこれを超えると生まれる）、40〜43 乱数の状態、44 乱数の初期化済み、45 生まれた数。版1（ledger 32）を読むと、しきい値と乱数は最初の刻みで地球のシードから決める。

| `evFounder`（版3） | Float64Array | 64 | 自己複製系の誕生ごとの創始の系統 ID |
| `bioSlot`・`bioMode`・`bioCause`（版3） | Float64Array | 容量（既定 32） | 計算中の系統 → 記録の行（−1 空き）、代謝の型、直近の死亡の原因。S12.3：長さ＝保存したときの系統の容量（古い保存は 32）。S12.4：容量が 4096（参照計算は設定した上限）を超える・長さが合わない・記録の番号が範囲外の保存は読み込みでエラー（黙って切り捨てない）。違う容量を指定して読むと capChange に記録 |
| `bioTraits`（版3・4） | Float32Array | 32 × 13（版3は 32 × 12） | 系統の形質（0〜1）。版4で13個目「窒素固定」を追加（版3の読み込みでは 0） |
| `bioNT`（版4） | Float64Array | 2 | 形質の数（13）と歴史の列の数（24）。無ければ版3（12・5）として変換する |
| `bioGenCp`・`bioGenQ`（Phase 2-12A） | Float64Array・Float32Array | 容量 × 部品の数 | 遺伝の部品のコピー数（0〜4 の整数）と質（0〜1）。bioNT の 3 番目＝部品の数。**S12.5：bioNT に部品の数がある保存を「現行の形式」とし、必須の項目（bioSlot・bioTraits・bioMode・bioCause・bioNT・部品・bioLayers=[3, 分子の数]・bioEvents・bioReg・bioLedger（80）・bioHist と、表層・深層・堆積物の全部の疎な配列）が無い・形が違うとエラー。** 部品の無い旧形式は、無い項目を形質・初期値で補って読む（続きの計算は科学計算の版が違うので引き継がない）。**S12.6：bioNT の長さは 2（旧形式）か 3（現行）だけ。長さ 3 で部品の数 ≠ いまの数（0・負を含む）はエラー。部品があるのに bioNT が無い・長さ 2 はエラー（旧形式へ落とさない）。同じ記録の行を指す 2 つの枠・空きの枠の正の生物量・記録の ID の重複／範囲外（1〜NEXT_ID）はどの形式でもエラー。S12.7：層（bioLayers）があって bioNT が無い保存はエラー（bioNT と部品の両方の欠落を旧形式に誤分類しない）。歴史・出来事の記録の長さ違いもエラー（以前は黙って捨てた）。現行の形式では、枠が指す記録は生きている（EXT = −1）・生きている記録はちょうど1つの枠に指される・EXT は −1 か 0 以上** |
| `so4Idx/so4Val`（版4） | Float64Array | 0 でない数 | 硫酸（mol S/m²） |
| `fe2Idx/fe2Val`・`fe3Idx/fe3Val`・`o2Idx/o2Val`・`bifIdx/bifVal`（版5） | Float64Array | 0 でない数 | 溶けた二価鉄（FeO）・酸化鉄（FeO₁.₅）・溶けた O₂・埋没した酸化鉄の累計（mol/m²） |
| `bioEvents`（版5） | Float64Array | 128 × 3 | 出来事（時刻・種類・値）：新しい代謝・大量絶滅・酸素の急増／減少・全球凍結／終わり |
| `no3Idx/no3Val`（版6） | Float64Array | 0 でない数 | 表層（陸・湖を含む）の硝酸（HNO₃、mol N/m²） |
| `bioLayers`（版6） | Float64Array | 2 | 層の数（3）と分子の数（11）。無ければ版5以前として、深層・堆積物を空で始める |
| `L1bio…`・`L2bio…`（版6） | Float64Array | 0 でない数 | 深層（L1）・堆積物（L2）の `bio`・`doc`・`necro`・`ace`・`so4`・`fe2`・`fe3`・`o2`・`no3`・`bif`（それぞれ `Idx/Val`）と、化学の量 `amt`（セル × 11、NH₃・H₂S・有機物） |

版7：`buriedCIdx/buriedCVal`（セルごとの埋没した有機炭素の累計 mol C/m²、Float32 を Float64 で保存）、台帳 75 再生したリン・76 埋没した黄鉄鉱。環境の `chemState`：2 大気に無かった H₂ を生物が使った累計 mol、3 堆積物の黄鉄鉱 mol（酸化的風化の元）。

版6：代謝 10（8 硝化・9 脱窒）、歴史 48 列（38〜47：代謝 8・9 のバイオマス・硝酸の総量・硝化・脱窒・深層の O₂・堆積物の O₂・アンモニア化の速さ・深層と堆積物のバイオマス）、台帳 70〜74（硝化・脱窒・アンモニア化・同化した硝酸・絶滅の累計）。版5以前の保存は深層・堆積物が空のまま続く（表層の量はそのまま）。

版5：形質は 15 個（14 水を分解する力・15 酸素への耐性。版4の読み込みでは 0）、記録 27 列、歴史 40 列（24〜39：代謝 5〜7 のバイオマス・大気の O₂・海の O₂・オゾン・紫外線・二価鉄・酸化鉄の堆積・O₂ の生産・鉄の酸化・好気性の割合・黄鉄鉱・酢酸）、台帳 80（鉄の出入り・O₂ の交換・各速さの累計・出来事の数）。環境の `chemState`（版11、Float64Array 8）：0 堆積物の有機炭素 mol、1 生物圏の O₂ の放出の速さ。
| `bioIdx`・`bioVal`（版3） | Float64Array | 0 でない数 | セル × 系統のバイオマス（mol C/m²）。番号 = セル × 容量 + 系統（容量 = bioSlot の長さ。読み込みでいまの容量の並びに直す。S12.3）。S12.4：番号が範囲外・番号と値の長さが違うとエラー（資源の疎な配列も同じ）。S12.5：番号の重複・量が NaN/Infinity・負の量もエラー（どの形式でも） |
| `docIdx/docVal`・`aceIdx/aceVal`・`necroIdx/necroVal`（版3） | Float64Array | 0 でない数 | 分解しやすい溶けた有機物・酢酸・死骸（mol C/m²） |
| `bioReg`（版3・4） | Float64Array | 記録の数 × 25（版3は × 24） | 系統の記録：ID・親・誕生の時刻とセル・代謝（0 発酵・1 酢酸生成・2 メタン生成・3 酸素を出さない光合成・4 硫酸還元）・形質13（版3は12）・最大の量・いまの量・セル数・絶滅の時刻（−1 生存）・原因・起源の仮説・まとめた先／生まれ方 |
| `bioLedger`（版3・4） | Float64Array | 64（版3は 40） | 元素の出入り（環境・化学）、化学エネルギーの累計、乱数の状態、記録の数、交換の累計（CO₂・H₂・リン酸・水・版4：CH₄・N₂・硫酸）、歴史の行数、版4：系統の上限の数え（まとめ・消した・作れなかった・年齢・最大の量）、埋没した炭素・窒素固定・硫黄の酸化・硫酸の還元・メタン生成の累計。S12.4：78 番 EXT_BASE＝Phase 2-6 より前の保存を読んだ時点のまとめた＋除いた回数（自然の絶滅の数の互換。新しい計算は 0）。記録の数は bioReg の行の数と一致しないとエラー。S12.5：79 番 EXT_UNKNOWN＝1 のとき、それ以前の自然の絶滅の数が分からない（台帳が EXT_TOTAL より前の版・EXT_BASE を置いた保存・累計 0 なのに絶滅した記録がある保存）。現行の形式は長さ 80 でないとエラー。S12.6：どの形式でも、整数のカウンタ（REG_COUNT・NEXT_ID・HCOUNT・MERGES・CAPDROPS・CAPFULL・EVN・PRESENT・EXT_TOTAL・EXT_BASE）が 0 以上の整数でない、RNG_INIT・EXT_UNKNOWN が 0・1 でない、RNG_INIT=1 で乱数の状態が 32 ビットの符号なし整数でない、REG_COUNT > NEXT_ID、EXT_BASE > MERGES+CAPDROPS はエラー。台帳の無い旧形式は EXT_UNKNOWN=1。S12.7：カウンタ・記録の ID は安全な整数（Number.isSafeInteger）、REG_COUNT ≤ 2¹⁸、PRESENT < 2^10。現行の形式は EXT_TOTAL ≥ MERGES+CAPDROPS−EXT_BASE かつ ≥ 絶滅の記録の数でないとエラー（旧形式は EXT_UNKNOWN=1）。乱数 sfc32 には禁止の状態が無い |
| `bioHist`（版3・4） | Float64Array | 400 × 24（版3は × 5） | 生命の歴史：時刻・バイオマス・生きている系統・絶滅した系統・独立栄養の割合・代謝ごとのバイオマス5・CH₄・CO₂ の速さ・窒素固定・埋没・硫黄の酸化・硫酸の還元、大気の CH₄（ppm）・H₂・CO₂・N₂、平均気温、海の pH、NH₃ の総量、硫酸の総量 |

環境の `climateState[5]`・`[6]`（版4から使用）：生物圏が使う H₂ の速さ・出す CH₄ の速さ（前の値と半分ずつ混ぜる値。保存→復元で同じ結果にするため世界の状態に置く。古い保存では 0）。

全世代の全個体は保存しない（個体群のまとまり・系統の記録・重要な出来事だけ）。

条件（pH・紫外線など）・原始細胞のできやすさ・反応の量は保存せず、読み込み後の最初の刻みで環境から計算し直す。
環境の領域は版10のまま（エンジン 1.14.0 の H₂ の量は record.params の大気組成に入る）。

## 7. 環境参照API（sim/api.ts）

`createEnvironmentAPI(world).sample(lat, lon)` → `CellSample`。各量は `{ value, unit, phase? }`。
未計算の量は `value: null` と、それを計算するフェーズ名を返す（推測値は返さない）。

## 9. 世界の情報の窓口（Phase 2-7、`src/query/world-query.ts`、WORLD_QUERY_VERSION = 3：Phase 2-8 で `geology.tectonics`（プレート・速度 m/年 東北・境界の種類・地殻の厚さ・マントルへ戻る地殻 m/年・火山弧の生産 m/年・地殻の厚さの変化 m/年）、Phase 2-9 で `geology.erosion`（`rate` 川と氷河で削る速さ m/年・`glacierSliding` 氷河の底の滑りの速さ m/年、底が凍りついた氷河は 0）を追加）

将来のゲームの仕組みが読む決まった形（読むだけ）。値はどれも `{ value, unit, phase? }`（未計算は value: null と段階）。

| 区分 | 項目 |
| --- | --- |
| geology | elevation・rockType・crustType・crustAge・volcanism・seismicity・sediment |
| minerals | prospect（できやすさ 0〜1）・deposits（種類・金属 kg・深さ・できた時刻）・bandedIron（mol Fe/m²）・organicSourceRock（埋没した有機炭素 mol C/m²） |
| water | oceanDepth・lakeDepth・riverDischarge・groundwater・soilMoisture・salinity・glacier |
| climate | surfaceTemperature・precipitation・wind・cloud |
| ecosystem | biomass・byLayer（表層・深層・堆積物）・byMetabolism（METABOLISMS の key）・lineages・dissolvedO2・nitrate・organicMatter |
| food | いまは null（人類・食料は将来） |
| energy | solar（吸収日射 W/m²）・wind（1/2ρv³）・hydro（流量 × g × 標高 W）・geothermal（W/m²）・chemical |

`global()` は鉱床の種類ごとの金属・埋没した有機炭素・縞状鉄鉱層・バイオマスの合計。項目の意味・単位を変えたら版を上げる。

## 10. 地殻・プレートの窓口（Phase 2-8、`src/query/tectonics-query.ts`、TECTONICS_QUERY_VERSION = 1）

説明は docs/TECTONICS_DATA_FOR_RENDER.md。セルごと（`TectonicsFields`）：velocity（Float32Array セル×3、m/年）・boundary（0 内部 / 1 離れる / 2 近づく / 3 すれちがう）・convergentRole（0 / 1 沈み込む側 / 2 上にのる側 / 3 大陸衝突）・recycleRate・arcRate・thickenRate（m/年）・buoyant（m）。全球（`TectonicsGlobal`）：プレートごとの面積・大陸の面積・速さ・極、分裂・合体の回数、地殻の体積の累計の収支（m³）、大陸地殻の体積・面積、平均の地殻の厚さ。ブラウザでは `TerrainUpdate.tectonics`・`TerrainUpdate.tectonicsGlobal`。保存しない（計算した状態から作る）。


## 10.1 Phase 2-11 の追加（TECTONICS_QUERY_VERSION = 2）
- `TectonicsFields.landform`：Uint8Array（セル）、地形の分類の番号（`LANDFORM_NAMES`：0 —、1 深海平原、2 海溝、3 海嶺、4 大陸棚、5 大陸斜面・ライズ、6 三角州、7 平野、8 丘陵、9 高原、10 山脈、11 火山帯、12 地溝）。判定は SIMULATION_MODELS §36.6
- `TectonicBudget.crust`（保存される。古い保存では無く、0 から数える）：CrustLedger。`arcV/M` `accretedV/M` `subductedV/M` `forearcV/M` `collisionV/M` `delamOrogenV/M` `delamOtherV/M`（大陸性の成分の体積 m³・質量 kg）、`lithifiedV`、`erodedM` `depositedM`、`transferredV`、`sedSubductedV` `sedAccretedV` `sedLithifiedV`（堆積物の層の体積 m³）、`collisionStackV`
- `Minerals.ncFlux`（保存しない）：窒素・炭素の流れ kg/年（`nMantle` `nArc` `nMeta` `nSubducted` `nToMantle` `nAccreted` `cArc` `cMeta` `cSubducted` `cToMantle` `cAccreted`）。`Minerals.released`：そのステップで大気へ出た N₂ mol・CO₂ kg
- `chemistry.photo.coOx`：CO の酸化 mol/年
- 時代アーカイブ（ファイル、観察専用）：`{ app: 'EARTH TERRARIUM', kind: 'era-archive', observationOnly: true, version: 1, source: { preset, seed, dtYears, engineVersion, generatedAt, note }, eras: [{ time, label, file: { record, fields, life?, view } }] }`。`file` はふつうの保存ファイルと同じ形（app を除く）

## 11. 酸素の収支の窓口（Phase 2-10、`src/query/oxygen-query.ts`、OXYGEN_QUERY_VERSION = 1）

`oxygenBudget(sim, life)` → `OxygenBudget`（単位 mol O₂/年、たまりは mol O₂）：`production`（光合成）・`water`（呼吸・硝化・鉄の酸化・硫化物の酸化）・`toAir`（海から大気へ）・
`air`（メタン・水素・有機物の風化・黄鉄鉱の風化・二価鉄の風化）・`sources`（有機炭素の埋没・水素の散逸 × 0.5）・`reductants`（H₂ の放出 mol H₂/年・生物のいないメタン）・
`reservoirs`（大気・海）・`atmosphericFraction`。ワーカーは `SimState.oxygen` で送る。セルごとの生成・消費は `Biosphere.o2Prod`・`o2Cons`（mol O₂/m²/年、保存しない）、
表示は生命のチャンネル `O2FLUX_CHANNEL`（109）・`PHOTO_CHANNEL`（110）。
`TectonicsGlobal` に `landFraction`・`meanLandHeight`・`continentalThickness` を追加（Phase 2-10）。`chemState[4]` = 直前の侵食で削られた岩の二価鉄 [mol Fe/年]（保存される）。
