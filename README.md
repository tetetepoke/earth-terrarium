# EARTH TERRARIUM

**見た目はポップで可愛く、内部は科学的に精密な地球。**

生命のいない原始の惑星から、環境が自然に形成される法則をシミュレーションするプロジェクト。現在の公開版は **Phase 2-10（酸素の循環・リンの保存・雲と対流・海底の風化・堆積物と大陸）**。phase/2-11 ブランチで **Phase 2-11（地殻の収支・堆積物の行き先・窒素と炭素の深い循環・地形の分類）を開発中**。**開発途中です**：陸が狭く高い・初期の海の条件が約26億年で破綻する・46億年の終わりに気温が高いなど、未解決の既知の問題があります（docs/DEVELOPMENT_STATUS.md の「既知の問題」）。生命の材料の化学から、最初の自己複製系の誕生、増殖・代謝・変異・自然選択・絶滅・系統樹、そしてメタン生成・酸素を出さない光合成・硫酸還元・窒素固定が大気・海・気候を変える生態系までを計算します。酸素を出す光合成が段階的に現れ、酸素が鉄や大気のメタンと反応しながら、供給が消費を上回ったときだけ大気にたまります。海は表層・深層・海底の堆積物の3層で、窒素は固定・アンモニア化・硝化・脱窒でめぐります。真核生物・多細胞生物はまだありません（docs/LIFE_ENGINE.md）。将来構想は docs/FUTURE_WORLD_VISION.md（記録のみ）。

▶ https://tetetepoke.github.io/earth-terrarium/

## できること

- 初期条件から生命のいない惑星を生成し、ローポリの球体で観察（宇宙〜地上付近）
- 地球環境エンジン：天体と日射（恒星の明るさの進化つき）・熱収支・プレートテクトニクス・大気と気象・水循環・海流と深層循環・大気化学（炭素）・風化と侵食・118元素と鉱床・災害（地震・津波・噴火・台風・暴風雨・洪水・干ばつ・天体衝突・氷河期など）
- 3つのモード：🌍 ふつう（表示しながら計算）／👀 観察（Dropbox の地球を見るだけ）／🚀 高速計算（3D を止めて計算）
- 📜 地球の歴史：気温・海面・CO₂・陸の氷などのグラフ、大陸の移動、大きな出来事、保存地点（過去を見る・保存していない年代を計算し直して見る・別の世界線）
- 🔍 くわしい地形：選んだ場所のまわりを約1.2 km の格子で（全球の計算とは分離）
- Dropbox への保存（差分・スナップショット・圧縮・破損検出・再試行・競合防止）。ブラウザ内には保存しない → [docs/CLOUD_STORAGE_SPEC.md](docs/CLOUD_STORAGE_SPEC.md)
- 💻 PC 計算エンジン：Windows のパソコンを計算専用にして、ブラウザを閉じても計算を続ける → [docs/PC_COMPUTE_ENGINE.md](docs/PC_COMPUTE_ENGINE.md)

## 操作

| 操作 | iPhone | PC |
|---|---|---|
| 回転 | 1本指でドラッグ | 左ドラッグ |
| 拡大・縮小 | ピンチ | ホイール |
| 方位・傾き | 2本指でひねる／上下 | 右ドラッグ（Ctrl/Shift＋ドラッグ） |
| 地点を選ぶ | タップ | クリック |

## 開発

```bash
npm install
npm run dev       # 開発サーバー
npm test          # 自動テスト
npm run build     # 本番ビルド（PC 計算エンジンの ZIP も作る）
npx vite-node scripts/long-run.mts -- early-ocean 4.6e9 32 out.json   # 長期計算の検証
```

開発ルールは [AGENTS.md](AGENTS.md)、現在の状態は [docs/DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md)、長期計算の検証は [docs/LONG_TERM_SIMULATION_REPORT.md](docs/LONG_TERM_SIMULATION_REPORT.md)。

## ライセンスと謝辞

依存ライブラリは three.js（MIT）。開発用に esbuild（MIT、Vite に同梱）・@types/node（MIT）。設計の参考にした外部プロジェクトは [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md)。

## PC 計算エンジン（Windows・長期計算用）

- ダウンロード（いつも最新）：https://github.com/tetetepoke/earth-terrarium/releases/latest/download/earth-terrarium-pc.zip
- 版の一覧（エンジンの版・科学計算の版・コミット ID）：https://github.com/tetetepoke/earth-terrarium/releases
- 起動：ZIP を「すべて展開」→ `start-earth-pc.bat` をダブルクリック → ブラウザの操作画面（http://127.0.0.1:8765/）
- 更新：操作画面で「保存して終了」→ 新しい ZIP を別のフォルダに展開 → その `start-earth-pc.bat`。設定と途中保存は消えない。科学計算の版が同じなら続きから計算し、違えば理由を表示する
- くわしくは ZIP の中の README.txt と docs/PC_COMPUTE_ENGINE.md
