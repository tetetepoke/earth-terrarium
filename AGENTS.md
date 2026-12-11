# AGENTS.md — EARTH TERRARIUM 開発ルール（Claude・Codex 共通）

## プロジェクト

球体惑星の環境が「法則から自然に形成される」ことをシミュレーションする Web アプリ。
**見た目はポップで可愛いローポリ、内部は科学的に精密。** 現在は Phase 1（地球環境エンジン）のみを開発する。

- リポジトリ：tetetepoke/earth-terrarium（公開）。GitHub Pages に Actions で公開（main への push で `npm test` → `npm run build` → 公開）。
- 構成：Vite 6 + TypeScript 5.8 + Three.js 0.174、テストは Vitest。
- 保存データの名前空間：`earthTerrarium.`（他のプロジェクトの保存と混ぜない）。
- 永続保存は Dropbox のみ（`docs/CLOUD_STORAGE_SPEC.md`）。シミュレーションデータを IndexedDB・LocalStorage・Cache に保存しない。トークン・秘密情報をリポジトリに入れない。

## コマンド

| コマンド | 内容 |
|---|---|
| `npm run dev` | 開発サーバー |
| `npm test` | 自動テスト（収支・再現性・境界・保存） |
| `npm run build` | 型チェック＋本番ビルド＋PC 計算エンジンの ZIP（dist/earth-terrarium-pc.zip） |
| `npx vite-node scripts/long-run.mts -- <preset> <年> <N> <out.json>` | 長期計算の検証（docs/LONG_TERM_SIMULATION_REPORT.md） |
| `npx vite-node scripts/compare-timescales.mts` | 詳細の刻みと長期の刻みの比べ |
| `npm run bench` | 生成とメッシュの処理速度 |
| `python3 scripts/smoke.py URL OUT` | ブラウザでの動作確認（preview 起動後） |
| `python3 scripts/cloud_smoke.py URL OUT` | Dropbox 保存のブラウザ確認（API を模擬） |

## ディレクトリと責任

| 場所 | 責任 | 依存してよいもの |
|---|---|---|
| src/sim/ | 物理状態と法則（SI 単位、TypedArray） | sim/ 内のみ |
| src/life/ | 生命エンジン（Phase 2-1〜）。環境（sim/）を読むだけで書き換えない。保存は `domains.life` | sim/（読むだけ）, life/ |
| src/render/ | 描画（状態を読むだけ） | sim/, three |
| src/workers/ | メッシュ生成 Worker | render/, sim/ |
| src/storage/ | 保存（Dropbox・ファイル書き出し） | sim/ の型 |
| src/ui/ | 画面 | すべて（ただし物理計算はしない） |
| pc/ | PC 計算エンジン（Node.js。3D なし） | sim/, storage/（DOM・three は使わない） |
| docs/ | 設計資料（下表） | – |

## ルール

1. 環境を直接配置せず、法則から形成する。仮定（初期条件など）は仮定として明記する。
2. 簡略化した式・近似は `docs/SIMULATION_MODELS.md` に書く。書いていない式は使わない。出典は `docs/SCIENTIFIC_REFERENCES.md`。
3. 保存量（水・物質・エネルギー）の収支をテストする。NaN・Infinity・負の量を出さない。
4. 同じシード・初期条件・エンジン版なら同じ結果。物理状態が変わる変更をしたら `src/sim/version.ts` の `ENGINE_VERSION` を上げ、基準ハッシュのテストを更新する。乱数は `Rng.fromSeed(seed, stream)` を使い、`Math.random` を物理に使わない。
5. 描画は物理状態を変えない。描画解像度・誇張・細部ノイズを変えても歴史と収支は同じ。
6. 未実装をダミーで埋めない。未計算は `api.ts` の `NOT_YET` のように null とフェーズ名で表す。
7. 性能予算（`docs/PERFORMANCE_BUDGET.md`）を超えない。iPhone Safari を基準にする。
8. 保存形式を変えるときは古い保存を読めるようにするか、版を上げて安全に拒否する。
9. 既存の正常な機能を作り直さない。差分で直す。
10. 外部コードはライセンスを確認し、`docs/THIRD_PARTY_LICENSES.md` に記録してから取り込む。
11. 段階の終わりに報告して止まる（ユーザーが「続けて進めて」と指示したときは、科学的な矛盾・重大な不具合・ユーザーの操作が必要なときだけ止まる）。main へのマージ・公開は、ユーザーの指示がある段階の作業として行う。

12. 認証情報（Dropbox のトークンなど）はリポジトリに置かない。PC 計算エンジンの接続情報は利用者のパソコンの中（%APPDATA%\EARTH TERRARIUM）だけ。
13. 実装済み・検証済み・未検証・未実装を docs で区別して書く。

## 設計資料

MASTER_PLAN / DEVELOPMENT_ROADMAP / ENVIRONMENT_ENGINE_SPEC / ARCHITECTURE / DATA_SCHEMA / CLOUD_STORAGE_SPEC / VISUAL_STYLE_GUIDE / SCIENTIFIC_REFERENCES / SIMULATION_MODELS / PERFORMANCE_BUDGET / PERFORMANCE_BENCHMARK / TEST_PLAN / DEVELOPMENT_STATUS / EXTERNAL_TECH_RESEARCH / ENGINE_ADOPTION_PLAN / THIRD_PARTY_LICENSES / PC_COMPUTE_ENGINE / LONG_TERM_SIMULATION_REPORT（すべて docs/）、CHANGELOG.md（ルート）。

## 連携（2026-12-11〜）

開発監督・品質管理は ChatGPT（チャッピー）、実装は Claude。Pull Request で報告・レビュー・指示をやりとりする。手順とコメントの見出しは docs/COLLABORATION.md。ユーザーは 2026-12-11 に、完成まで main へのマージ・公開・設計方針の変更を事前に承認した（条件と禁止は docs/COLLABORATION.md）。CLAUDE.md の「段階ごとに止まる」は、チャッピーのレビューとこの事前の承認で満たす。
