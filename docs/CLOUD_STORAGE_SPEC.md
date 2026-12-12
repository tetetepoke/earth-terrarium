# CLOUD STORAGE SPEC — Dropbox 保存エンジン

EARTH TERRARIUM の地球データを **Dropbox だけ** に永続保存する仕組み。クラウド保存形式 版1（`CLOUD_SCHEMA_VERSION = 1`）。

---

## 0. はじめにやること（Dropbox の初期設定・約5分）

アプリが Dropbox に保存するには、Dropbox 側に「このアプリを使います」という登録（＝Dropbox アプリ）が1つ必要です。
作るのは無料で、**秘密の情報（App secret）は使いません**。

### 手順

1. パソコンかiPhoneのブラウザで **https://www.dropbox.com/developers/apps** を開き、自分の Dropbox アカウントでログインします。
2. **「Create app」** を押します。
   - 1. Choose an API → **Scoped access**
   - 2. Choose the type of access → **App folder**（このアプリ専用のフォルダだけを使う。ほかのファイルには一切触れない）
   - 3. Name your app → 好きな名前（例：`EARTH TERRARIUM Tetsuya`。世界で重複しない名前が必要）
   - 「Create app」を押すと、アプリの設定画面が開きます。
3. **Permissions** タブを開き、次の5つにチェックを入れて、下の **Submit** を押します。
   - `files.metadata.read` / `files.metadata.write`
   - `files.content.read` / `files.content.write`
   - `account_info.read`（容量の表示に使う）
4. **Settings** タブに戻り、**OAuth 2 → Redirect URIs** に次のURLを入れて **Add** を押します（両方入れてOK）。
   - 公開版：`https://tetetepoke.github.io/earth-terrarium/`
   - 開発用：`http://localhost:5173/`
   - ※ 末尾の `/` まで完全に一致している必要があります。アプリの ☁️ 画面にも、いま開いているページのURLが表示されます。
5. 同じ Settings の上の方にある **App key**（英数字15文字ほど）をコピーします。
   - **App secret は使いません。コピーもしないでください。**
6. App key をアプリに設定します。方法は2つ（どちらか一方でよい）。
   - **かんたん**：アプリの ☁️ ボタン → 「アプリキー」に貼り付けて保存（その端末のブラウザに記憶されます。端末ごとに1回）
   - **おすすめ（全端末で不要になる）**：GitHub のリポジトリ → Settings → Secrets and variables → Actions → **Variables** タブ → New repository variable
     - Name：`DROPBOX_APP_KEY`　Value：コピーした App key
     - 保存後、Actions で「GitHub Pages」を再実行（または次の push）すると、公開版に App key が組み込まれます。
     - App key は「このアプリの名札」で、秘密ではありません（PKCE 方式ではアプリの識別にだけ使われ、これだけではあなたの Dropbox に入れません）。それでもリポジトリのファイルには書かず、Variables に置きます。
7. アプリの ☁️ → **「Dropbox に接続」** → Dropbox の画面で「許可」を押すと、アプリに戻って接続完了です。

### 保存場所

Dropbox の **「アプリ / （手順2で付けた名前）」** フォルダの中に `earths/` と `backups/` ができます。
このフォルダを消したり中身を編集したりすると保存が壊れることがあります（壊れていれば検出して古い保存から読みます）。

### よくあるつまずき

| 症状 | 原因と対処 |
|---|---|
| Dropbox の画面で「Invalid redirect_uri」 | 手順4のURLが一致していない。末尾の `/`、`http`／`https` を確認 |
| 「missing_scope」などのエラー | 手順3の Submit を押し忘れ。チェック後に Submit し、接続し直す |
| 接続後しばらくして「認証が切れました」 | Dropbox の設定で連携を解除した等。☁️ から接続し直す |
| 別の iPhone で保存が見えない | 同じ Dropbox アカウントで接続しているか確認（App key が端末ごとの設定なら、その端末でも設定が必要） |

---

## 1. 基本方針

| 方針 | 実装 |
|---|---|
| シミュレーションデータをブラウザに永続保存しない | IndexedDB・LocalStorage・Cache への保存処理を削除。旧版の IndexedDB 保存は**移行のために1回だけ読み**、Dropbox に保存できたらデータベースごと削除する（`loadLegacy` / `deleteLegacyDatabase`） |
| 計算中のデータは RAM | `WorldState`（TypedArray）だけが正。保存は「その時点の RAM の写し」を送る |
| 永続保存先は Dropbox | `storage/cloud/`。アプリ専用フォルダ（App folder）権限 |
| 安全な認証 | OAuth 2.0 Authorization Code + **PKCE（S256）**、`token_access_type=offline`。App secret は使わない |
| 秘密情報を GitHub に置かない | リポジトリに入るのは App key の読み込み口だけ。トークンは端末内にのみ存在 |
| 毎フレーム通信しない | 変更の通知（`markDirty`）→ 待ち時間をおいてまとめて非同期保存 |
| 未完了を保存済みと表示しない | `world.json`（HEAD）の更新成功後にだけ「保存済み」。保存中に変化した分は未保存のまま |

### ブラウザ内に置くもの（シミュレーションデータではない）

| キー | 場所 | 内容 |
|---|---|---|
| `earthTerrarium.dropbox.auth` | localStorage（「この端末で接続を記憶する」をオフにすると sessionStorage） | 更新トークン・App key・アカウントID |
| `earthTerrarium.dropbox.appKey` | localStorage | 画面から入力した App key（ビルドに組み込んだ場合は不要） |
| `earthTerrarium.dropbox.pkce` | sessionStorage | 認証の往復中だけ使う検証子（戻ったら削除） |
| `earthTerrarium.deviceId` | localStorage | 端末の識別子（競合・使用中の表示用） |
| `earthTerrarium.lastWorldId` | localStorage | 最後に開いた地球のID（目印のみ） |

アクセストークン（約4時間で失効）は **RAM のみ**。更新トークンは XSS に弱い localStorage に置くことになるため、
外部スクリプトを読み込まない・`innerHTML` に入れる値はすべて `escapeHtml` を通す、を守る。気になる端末では記憶をオフにする。

---

## 2. 構成

```
src/storage/
  save-store.ts            gzip 圧縮・ファイル書き出し／読み込み・旧 IndexedDB からの移行（新規保存はしない）
  cloud/
    backend.ts             保存先の抽象（CloudBackend）とエラー種別（CloudError）
    dropbox-auth.ts        OAuth 2.0 PKCE、トークンの更新・失効
    dropbox-client.ts      Dropbox API v2 を fetch で呼ぶ実装（SDK なし）
    chunks.ts              チャンク分割・SHA-256・圧縮・破損検出・正規化 JSON
    format.ts              保存形式（world.json / commit / パス / 保持数）
    retry.ts               指数バックオフ＋ジッター、同時実行数の制限
    save-engine.ts         保存エンジン本体（一覧・新規・保存・読み込み・競合・バックアップ・掃除・自動保存）
    memory-guard.ts        メモリの見張り（一時停止の判断）
src/ui/cloud-panel.ts      ☁️ 画面（接続・保存・一覧・履歴・容量・競合の解決）
```

依存の向き：`ui/` → `storage/cloud/` → `storage/save-store.ts`（圧縮のみ）。`storage/` は `sim/` の**型以外**を import しない。
地球環境エンジン（`sim/`）・描画（`render/`）は変更していない（ENGINE_VERSION 1.2.0 のまま）。

---

## 3. Dropbox 上の構造

パスはアプリ専用フォルダからの相対パス。

```
/earths/{worldId}/
  world.json                 見出し（HEAD）。rev つきで更新（楽観ロック）
  commits/00000001.json      コミット（1回の保存の目録）
  commits/00000002.json
  chunks/{sha256}.bin        物理量の片（gzip。内容アドレス＝同じ内容は1ファイル）
/backups/{worldId}/{UTC日時}-{seq}.etbak    単体で復元できるバックアップ（gzip JSON）
```

`worldId` は `earth-{時刻36進}-{乱数12桁}`。

### 3.1 world.json（WorldHead）

```jsonc
{
  "format": "earth-terrarium/cloud-world", "schemaVersion": 1,
  "worldId": "earth-…", "name": "現在の地球に近い惑星・iwa-13121",
  "createdAt": "ISO", "updatedAt": "ISO",
  "heads": { "wl-…": 7 },            // 世界線ごとの最新コミット
  "activeWorldline": "wl-…",
  "latestSeq": 7, "saveCount": 7,
  "pinned": [ { "seq": 1, "kind": "initial", … } ],  // 自動では消さない（初期・スナップショット・バックアップ）
  "recent": [ { "seq": 6, "kind": "auto", … } ],      // 自動保存5件・手動保存10件まで保持
  "simTime": 0,
  "writer": { "deviceId": "…", "deviceLabel": "iPhone（3f2a）", "at": "ISO" },
  "lease": { "deviceId": "…", "deviceLabel": "…", "until": "ISO", "token": "…" },  // 使用中の印（10分。保存のたびに延長）。token は書き込みごとの識別子（0.30.17〜。無い保存も読める）
  "integrity": "sha256(正規化JSON)"
}
```

### 3.2 commits/{seq}.json（Commit）

```jsonc
{
  "format": "earth-terrarium/cloud-commit", "schemaVersion": 1,
  "worldId": "…", "seq": 7, "parentSeq": 6, "worldlineId": "wl-…",
  "kind": "auto | manual | snapshot | backup | initial", "label": "任意",
  "createdAt": "ISO", "simTime": 0, "deviceId": "…",
  "record": { /* WorldlineRecord（DATA_SCHEMA.md §6）*/ },
  "view": { "camera": {…}, "display": {…}, "presetId": "…" },
  "domains": {
    "environment": {
      "version": 1,
      "fields": {
        "surfaceHeight": { "type": "Float32Array", "byteLength": 98304,
          "chunks": [ { "hash": "sha256", "offset": 0, "rawSize": 65536, "storedSize": 41234, "encoding": "gzip" }, … ] }
      }
    }
  },
  "rawBytes": 0, "storedBytes": 0, "uploadedBytes": 0,
  "integrity": "sha256(正規化JSON)"
}
```

### 3.3 領域（ドメイン）と将来の拡張

保存エンジンは中身を解釈せず、`domains[名前] = { version, fields: { 量: TypedArray のバイト列 } }` を扱うだけ。
今は `environment`（`encodeFields` の物理量。Worker の最新状態を `sim.snapshot()` で受け取る）のみ。将来は同じ仕組みで追加する：

| 領域 | 予定の内容 | 備考 |
|---|---|---|
| `environment` | 地殻・水・大気・気候の場 | 実装済み（版1） |
| `life` | 生物の個体・種・分布 | 個体は SoA の TypedArray に |
| `humans` / `genealogy` | 人類・家系図 | ノード配列＋親子インデックス配列 |
| `civilization` / `cities` | 文明・都市 | |
| `history` | 出来事の記録 | 時刻順に分けて、古い部分はチャンクごとに読む |
| `timeline` | タイムトラベル用の時刻索引 | `pinned` のスナップショット＋`heads` |

- **世界線分岐**：`branch()`（sim/history.ts）で新しい `worldlineId` を作ると、保存時に `heads` に新しい世界線が加わる。分岐元のコミットのチャンクはそのまま共有される（内容アドレスなので複製しない）。
- **タイムトラベル**：時刻ごとのスナップショットを `pinned` に残し、`simTime` で探して `open(worldId, { seq })` で読む。
- 一部の領域だけ読む：`open(worldId, { domains: ['environment'] })`。量の一部だけ読む：`fetchFieldRange(domain, field, start, end)`（必要なチャンクだけ取得）。
- 領域の `version` がアプリの知る版より新しければ、読み込みを拒否する（`ENV_DOMAIN_VERSION`）。

---

## 4. 保存の流れ

```
markDirty()（意味のある変化のときだけ。毎フレーム呼ばない）
   │ 自動保存：変更から8秒待ち、前回の保存から「間隔（既定60秒）」以上あけて1回
   ▼
provider() … RAM から WorldPayload を作る（record・view・domains）
   ▼
① 各量を 64 KB ごとに区切り SHA-256 を計算（差分の判定）
② 前回のコミットに無いハッシュのチャンクだけ gzip して送信（同時3本・再試行つき）
③ commits/{latestSeq+1}.json を「add」（同じ番号が既にあれば競合）
④ world.json を「update（読み込んだ rev）」で更新（他の端末が更新していれば競合）
⑤ ここで初めて「保存済み」。古い自動・手動コミットを整理し、10回に1回不要なチャンクを掃除
```

| 種類 | 操作 | 保持 |
|---|---|---|
| 自動保存 | 変更があれば間隔ごと（30秒〜5分を選べる）、画面を離れたとき | 最新5件 |
| 手動保存 | 💾 ボタン | 最新10件 |
| スナップショット | ☁️ → 📸（名前を付けられる） | 消さない |
| バックアップ | ☁️ → 🗄。スナップショットに加え、`/backups/` に単体で復元できるファイルを書く | 消さない |

- **差分保存**：変わったチャンクだけ送る。変化が無ければ送るのはコミットと world.json だけ。
- **圧縮**：CompressionStream（gzip）。圧縮で大きくなる片・使えない端末は無圧縮（`encoding: raw`）。
- **保存中の変更**：保存開始時点の変更番号を記録し、完了時にそれ以降の変更があれば「未保存」のまま次の自動保存に回す。
- **未接続で作った地球**：RAM のみ（「Dropbox未接続・未保存」と表示）。接続後の最初の保存で新しい地球として作成される。

## 5. 読み込みの流れと破損検出

1. world.json を読む → `integrity` を照合。壊れていればコミット一覧（最大20件）から見出しを作り直す。
2. 別の端末の `lease` が期限内なら「使用中」として止める（「それでもこの端末で開く」で続行可）。
3. 最新のコミット → 保持しているコミットを新しい順に試す。各コミットは `integrity`・`seq`・`worldId` を照合。
4. チャンクを同時4本で取得し、展開後に **SHA-256 とバイト数を照合**。1つでも合わなければそのコミットを飛ばし、1つ古いものを試す（飛ばした理由は画面に表示）。
5. RAM に展開 → 既存の `restore()`（初期条件から格子を再生成し、物理量を上書き、初期ハッシュで照合）。
6. world.json に自分の `lease` を書く（同時に、読み込み中に他の端末が保存していないか確認）。rev の競合のときは見出しを読み直し、token と見出し全体（整合性の値）が今回の書き込みと一致するときだけ自分の印とする（0.30.17）。一致しなければ保存できない「競合」の状態で開く。

バックアップファイルは各量の SHA-256 を持ち、復元時に照合する。復元後は「未保存」になり、次の保存で同じ地球の新しいコミットになる。

## 6. 複数端末の競合防止

| 仕組み | 内容 |
|---|---|
| 楽観ロック | world.json を `mode: update, rev` で更新。Dropbox が rev 不一致を `409 path/conflict` で拒否 |
| コミット番号 | `commits/{seq}.json` を `mode: add` で作成。同じ番号を2端末が同時に作ることはできない |
| 使用中の印（lease） | 開いた端末・保存した端末が10分の期限つきで書く。別の端末が開くときに警告 |
| 競合したとき | 保存を止め「⚠️ 他の端末と競合・未保存」。選択肢：相手の最新を読み込む（こちらの未保存分は破棄）／別の地球として保存（複製）／上書き（相手の最新を親にして保存。相手の保存はコミットとして残るが HEAD はこちら） |

競合中は自動保存も止まる。上書きは確認ダイアログを出す。

## 7. 通信エラー・オフライン・メモリ

- **再試行**：通信エラー・429（Retry-After を守る）・5xx は指数バックオフ（0.8秒〜最大30秒、ジッター）で最大5回。401 はトークンを取り直して1回だけやり直す。
- **それでも失敗**：「⚠️ 通信できません・未保存」と表示し、60秒後と `online` イベントで自動保存を再開。保存済みとは表示しない。
- **ページを閉じるとき**：未保存の変更があればブラウザの確認を出す（beforeunload）。
- **メモリの見張り**（`memory-guard.ts`、5秒ごと）：
  - Chrome 系は `performance.memory`、Safari などは「RAM 上のシミュレーションデータの推定量 ÷ 256 MB」で判定。
  - 未保存（未接続・通信失敗・競合）で 70% 以上、または保存済みでも 90% 以上で **一時停止** を表示（⏸ バナー）。保存できて 60% 未満に下がるまで続ける。
  - 一時停止中は時間の進行（シミュレーション Worker）を止める（`sim.setSpeed(null)`）。再開すると、選んでいた速さに戻る。
- **変更の通知**：時間が進んでいる間は、5秒に1回だけ `markDirty()` を呼ぶ（毎フレームではない）。保存されるのは保存時点の Worker の倍精度の状態。

## 8. 保存状態の表示（左上のチップと ☁️ 画面）

| 表示 | 条件 |
|---|---|
| ✅ 保存済み 12/6 00:40 | 接続中・地球あり・未保存の変更なし・処理中でない・最後の保存時刻あり |
| ● 12/6 08:17 保存・以降は未保存 | 保存後に変化した（時間が進んでいる間は通常こうなる。次の自動保存で送られる） |
| ● 未保存の変更あり／まだ一度も保存していません | 変更番号 > 保存済みの変更番号 |
| ⏳ 保存中 45%（未完了） | 送信中（送るバイト数に対する割合） |
| ⏳ 読み込み中 | 読み込み中 |
| ⚠️ 通信できません・未保存 | 再試行しても失敗、オフライン |
| ⚠️ 他の端末と競合・未保存 | rev 不一致・コミット番号の衝突 |
| 🔒 他の端末で使用中 | 期限内の lease |
| ☁️ Dropbox未接続・未保存 | 未接続 |

☁️ 画面：保存状態・進捗バー・前回の送信量（差分）・この地球の容量・Dropbox 全体の使用量・保存履歴（任意の時点を開く）・バックアップ（復元）・保存済みの地球一覧（開く）・新しい地球・自動保存の間隔・接続解除。

## 9. 制限と既知の問題

1. Dropbox への実接続は自動テストでは行っていない（API を模擬した Vitest と、Playwright で HTTP を模擬した `scripts/cloud_smoke.py` で確認）。**実機での初回接続はユーザーの確認が必要。**
2. `lease` は目安で、強制ロックではない。最終的な安全装置は rev による楽観ロック。
3. 競合で作られなかった（HEAD に入らなかった）コミットファイルは残ることがある（読み込みには影響しない）。
4. 掃除は「参照されていない・1時間以上前のチャンク」だけを、10回の保存に1回行う。
5. 1ファイルの送信上限（Dropbox 150 MB）より大きい片は作らない設計（チャンク 64 KB）。領域が大きくなってもチャンク数が増えるだけ。
6. iPhone Safari の `performance.memory` は無いため、メモリは推定値で判断する。
7. 自動保存の通信量の目安：初回 約0.3 MB（24,576 セル）。変化が無ければ約3 KB（コミット＋見出し）。

## 10. テスト

- `tests/cloud.test.ts`（15件）：チャンク分割・正規化 JSON、新規→一覧→読み込みの往復、使用中の検出、差分保存（1か所の変更で1チャンク、無変更で0）、保存中の変更は保存済みにならない、再試行と失敗時の未保存、競合の検出と上書き、破損チャンクの検出と古いコミットへの退避、壊れた world.json の復旧、保持数の整理とスナップショットの保持、バックアップからの復元、チャンク単位の部分読み込み、バックオフ、メモリの一時停止判断。
- `scripts/cloud_smoke.py`：ビルド版をブラウザで開き、自動保存→無変更の手動保存（送信0チャンク）→バックアップ→通信断で未保存表示→復帰で自動保存→競合の検出と複製→再読み込みで Dropbox から復元→IndexedDB に地球が無いこと、を確認。

---

## 10. Phase 1-10 の追加（観察モード・歴史・PC 計算）

| 要求 | 実装 | 状態 |
|---|---|---|
| PC から計算結果を保存 | PC 計算エンジン（pc/earth-pc.ts）が同じ保存エンジンで保存（端末名「PC計算（パソコン名）」） | 実装済み・模擬でテスト済み |
| iPhone から同じ地球を読む・計算中の地球を観察 | `CloudSaveEngine.openReadOnly()`：使用中の印をつけずに読む。`peekHead()`：見出しだけ読んで新しい保存を確かめる（1分ごと） | 実装済み・模擬でテスト済み |
| 差分のみ保存・定期的な完全スナップショット・圧縮・破損検出・再試行・競合防止・容量管理 | 既存の仕組み（§1〜9：64 KB チャンクの内容アドレス、gzip、SHA-256、指数バックオフ、rev による更新、使用中の印、掃除） | 実装済み（Phase 1-0） |
| 保存できないときに未保存データを増やさない | PC：保存できない時間が `maxUnsavedMinutes` を超えたら計算を止める。ブラウザ：メモリの見張り（§既存） | 実装済み |
| ブラウザに永続保存しない | 変更なし（RAM のみ） | 実装済み |
| 認証情報を GitHub に置かない | ブラウザ：アクセストークンはメモリ、更新トークンは端末のブラウザのみ。PC：%APPDATA%\EARTH TERRARIUM\dropbox-token.json | 実装済み |
| 地球の歴史 | 記録（record）に `timeline`（時系列 最大4000点・大陸の地図・出来事・回数）を追加。古い保存には無い（空として扱う） | 実装済み |
| 過去の地球を見ても歴史を書き換えない | 保存地点を `openReadOnly(seq)` で開き、観察中は保存しない（provider が拒否） | 実装済み |
| 別の世界線 | 保存地点を読み、`branch()` で新しい世界線 ID の記録にして、新しい地球として保存（もとの地球は残る） | 実装済み |

**実際の Dropbox での確認（ユーザーにお願いすること）**：§0 の初期設定のあと、(1) パソコンで PC 計算エンジンを起動して新しい地球を作り、(2) 10分ほど待って iPhone の ☁️ →「👀 見る」で開けるか、(3) 1分ごとに新しい保存が読み込まれるか、を確認する。
