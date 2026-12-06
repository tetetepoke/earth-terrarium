# Claude Code 向けの指示（EARTH TERRARIUM）

開発ルールの本体は `AGENTS.md`。Claude も Codex も同じルールに従う。

## 作業の始め方（使用量を抑える）

1. `docs/DEVELOPMENT_STATUS.md`（現在の段階・未実装・既知の問題）を読む。
2. 触るエンジンの責任範囲と関連ファイルを `docs/ENVIRONMENT_ENGINE_SPEC.md` で確認し、該当ファイルだけを読む。プロジェクト全体は読まない。
3. 物理式を変えるときは `docs/SIMULATION_MODELS.md`、データ項目を変えるときは `docs/DATA_SCHEMA.md` を先に読む。

## 絶対に守ること

- モンスターテラリウム・ELEMENT 118 のリポジトリは変更しない（読み取りのみ）。
- 段階ごとに止まる。ユーザーが承認するまで次のフェーズに進まない（「続けて進めて」の指示があるときは、科学的な矛盾・重大な不具合・認証などユーザーの操作が必要なときだけ止まる）。
- 認証情報（Dropbox のトークン・App secret）を GitHub に置かない。
- 未実装の機能を完成したように見せるダミーデータ・演出を入れない。未計算の量は「未計算（Phase x）」と表示する。
- 生命誕生前の惑星に植生・動物・現在の酸素濃度を入れない。
- 描画（render/）から物理状態（sim/）を書き換えない。sim/ は Three.js と DOM を import しない（pc/ の Node.js でも同じ sim/ を使うため）。
- ライセンス不明・GPL/AGPL のコードは取り込まない（`docs/THIRD_PARTY_LICENSES.md`）。

## 完了の条件

`npm test` と `npm run build` が通り、関係する docs（STATUS・CHANGELOG・必要なら MODELS/SCHEMA/REFERENCES）を更新してからコミットする。
報告は「実装内容・テスト結果・処理速度・既知の問題・公開URL・次の予定」。
