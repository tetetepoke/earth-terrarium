# PC_COMPUTE_ENGINE — パソコンの計算専用エンジン

自宅や技工所のパソコン（Windows）を、地球の計算専用の機械として使う仕組み。クラウドサーバーの契約は不要。

- ソース：`pc/earth-pc.ts`（環境エンジン `src/sim/` と Dropbox 保存エンジン `src/storage/cloud/` をそのまま使う）
- 配布：`npm run build` で `dist/earth-terrarium-pc.zip` を作り、公開版から https://tetetepoke.github.io/earth-terrarium/earth-terrarium-pc.zip でダウンロードできる（アプリのメニュー「💻 パソコンで計算する」）
- 状態：**実装済み・自動テスト済み（模擬の Dropbox）**。実際の Windows・実際の Dropbox での動作は**未検証**（ユーザーの確認が必要）

## 1. 使い方（利用者向け）

1. ZIP を「すべて展開」して `start-earth-pc.bat` をダブルクリック
   - Node.js が無ければ winget で自動インストール（できなければ nodejs.org を開く）
2. 質問に答える：Dropbox の App key（公開版に組み込み済みなら聞かれない）・CPU の上限（％）・メモリの上限（MB）
3. Dropbox の画面で「許可」→ 表示されたコードを貼り付け（PKCE、リダイレクトなし。App secret は使わない）
4. 計算する地球（Dropbox の地球の続き／新しい地球）と目標の年を選ぶ
5. 操作：`p` 一時停止／再開、`s` いま保存、`q` 保存して終了
6. 再起動後：`start-earth-pc.bat` で続きから。`register-autostart.bat` でログイン時に自動で開始（`unregister-autostart.bat` で解除）。別の地球は `new-earth.bat`

## 2. 必須機能と実装

| 機能 | 実装 | 状態 |
|---|---|---|
| ブラウザを閉じても計算が続く | Node.js の別プロセス | 実装済み |
| 3D 描画を行わない | sim/ だけを使う | 実装済み |
| モニターを切っても続く | `run-earth-pc.ps1` が `SetThreadExecutionState(ES_CONTINUOUS \| ES_SYSTEM_REQUIRED)` でスリープを止める（画面は消えてよい） | 実装済み・Windows 未検証 |
| CPU 使用率の設定 | 計算した時間 × (100/上限 − 1) だけ休む（デューティ比）＋プロセスの優先度を「通常以下」に | 実装済み |
| メモリの上限 | Node の `--max-old-space-size` とスレッドの `resourceLimits`、RSS が上限を超えたら保存して一時停止 | 実装済み |
| マルチコア | 設定ファイルの `jobs` に複数の地球を書くと、地球ごとに別のスレッド（worker_threads）で計算。1つの地球の計算は逐次（刻みの順に依存するため並列化しない） | 実装済み（1つの地球の並列化は未実装） |
| 一時停止・再開 | `p` キー | 実装済み・テスト済み |
| 指定した年代まで自動計算 | 目標の年に達したら保存して終了 | 実装済み・テスト済み |
| Dropbox への自動保存 | 既定 10 分ごと（差分のみ）、6 回に1回スナップショット | 実装済み・テスト済み（模擬） |
| エラー時の安全停止 | 約20刻みごとの健康診断（温度の NaN・極端な値、元素の総量のずれ、エネルギー収支）。異常なら保存せずに止まる（Dropbox には最後の正常な保存が残る）。保存の直前にも診断し、異常なら保存しない | 実装済み・テスト済み |
| 再起動後の復元 | 設定ファイルの地球 ID から最新の保存を開く（地質の速さの続きは保存→復元しても完全に同じ） | 実装済み・テスト済み |
| 計算速度と残り時間 | 直近の速さ（年/秒）と残り時間を2秒ごとに表示 | 実装済み |
| 保存できないときの一時停止 | 保存の失敗は1分ごとに再試行し、`maxUnsavedMinutes`（既定 60 分）を超えたら計算を止めて保存を待つ | 実装済み |

## 3. 設定ファイル（%APPDATA%\EARTH TERRARIUM\pc-config.json）

```json
{
  "appKey": "（Dropbox の App key）",
  "deviceId": "（自動）",
  "cpuPercent": 50,
  "memoryMB": 2048,
  "autosaveMinutes": 10,
  "snapshotEvery": 6,
  "maxUnsavedMinutes": 60,
  "jobs": [{ "name": "…", "worldId": "…", "preset": "early-ocean", "seed": "…", "targetYears": 4600000000, "speed": "myr" }]
}
```

- `dropbox-token.json`：更新トークン（このパソコンの中だけ。GitHub に置かない）
- `pc-log.txt`：起動・保存・異常の記録

## 4. 時間の刻み

| 目標 | 刻み（speed） | 使うモデル |
|---|---|---|
| 1000 年以下 | `year`（10日） | 季節・気象・水循環・嵐 |
| 100 万年以下 | `kyr`（2000年） | 地質の速さ（年平均の気候＋プレート＋侵食＋元素） |
| それ以上 | `myr`（25万年） | 同上 |

## 5. ブラウザ・iPhone との関係

- PC が計算中の地球は、ブラウザの ☁️ →「👀 見る」（観察モード）で見られる。観察モードは読むだけで、使用中の印もつけず、計算も保存もしない（1分ごとに新しい保存を確かめる）
- ブラウザで「この端末で計算する」を選ぶと、PC の計算とぶつかる（どちらかの保存が競合になる）。PC 側を `q` で止めてから使う

## 6. 既知の制限

- 1つの地球の計算は1つのコアだけを使う（熱収支・海流の解法などの並列化は未実装）
- Windows 以外（macOS・Linux）でも `node earth-pc.mjs` で動くが、スリープを止める処理は Windows だけ
- `✕` でウィンドウを閉じると、最後の保存から先の計算は失われる
