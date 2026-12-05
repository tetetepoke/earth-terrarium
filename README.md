# EARTH TERRARIUM

**見た目はポップで可愛く、内部は科学的に精密な地球。**

生命のいない原始の惑星から、環境が自然に形成される法則をシミュレーションするプロジェクト。現在は Phase 1-1（球体地球・基盤）。

▶ https://tetetepoke.github.io/earth-terrarium/

## できること（Phase 1-1）

- 初期条件（質量・半径・太陽・軌道・地殻・水・大気など）を決めて、生命のいない惑星を生成
- ローポリの球体惑星を 360° 回転、宇宙から地上付近までズーム
- 地点をタップして標高・地殻・岩石組成・水深などを確認（まだ計算していない量は「未計算」と表示）
- 標高・地殻・水深・傾斜・チャンクなどの表示モード
- Dropbox への保存・読み込み（自動保存・スナップショット・バックアップ・複数端末の競合防止）。ブラウザ内には保存しない
  - はじめに Dropbox の設定が必要です → [docs/CLOUD_STORAGE_SPEC.md の「はじめにやること」](docs/CLOUD_STORAGE_SPEC.md)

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
npm run dev     # 開発サーバー
npm test        # 自動テスト
npm run build   # 本番ビルド
```

開発ルールは [AGENTS.md](AGENTS.md)、現在の状態は [docs/DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md)。

## ライセンスと謝辞

依存ライブラリは three.js（MIT）。設計の参考にした外部プロジェクトは [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md) に記録している。
