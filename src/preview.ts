/**
 * 開発版プレビュー（`npm run build:preview` のときだけ有効）。
 * - 画面の上に「開発版」・版と SHA・科学的に未検証の箇所を出す
 * - Dropbox に接続しない・旧ブラウザ保存（IndexedDB）に触れない（本番の保存と分ける。main.ts 側で分岐）
 * - 起動の各段階の時間を画面で見られるようにする（表示だけ。計算の状態・乱数には触れない）
 */
import { startupRecord, STARTUP_LABELS } from './startup-timing';
import { escapeHtml } from './ui/format';

export const IS_PREVIEW = import.meta.env.VITE_PREVIEW === '1';

/** 開発版で科学的に未検証・既知の問題として画面に出すもの（docs/DEVELOPMENT_STATUS.md の「既知の問題」の要約） */
export const PREVIEW_UNVERIFIED = [
  '生命エンジン（Phase 2-12A）の結果は系統の容量 32 の影響を強く受けている（未収束）',
  '世界全体の C・H・N・O・S の収支は二重計上のため未検証（P・Fe は全体が一定であることを確認。ただし P は全体の数値の分解能が生命の在庫の約 1% で、生命の規模の誤りはこの検査では見分けられない）',
  '栄養（N・S）不足のときの死亡・維持の扱い、全球 CO₂ の取り合いの順序依存は未修正（2-12B）',
  '生命誕生の仮説のモデルの係数 Λ は仮定の値',
  '雲・大気の多層・海の熱輸送は近似（既知の問題 6）'
];

export function installPreview(root: HTMLElement) {
  if (!IS_PREVIEW) return;
  const bar = document.createElement('div');
  bar.className = 'preview-bar';
  bar.innerHTML = `<b>🧪 開発版</b><span>${escapeHtml(__BUILD__)}</span><button type="button" data-a="info">未検証</button><button type="button" data-a="time">起動の時間</button>`;
  const box = document.createElement('div');
  box.className = 'preview-box';
  box.hidden = true;
  bar.addEventListener('click', e => {
    const a = (e.target as HTMLElement).closest('button')?.dataset.a;
    if (!a) return;
    if (!box.hidden && box.dataset.a === a) { box.hidden = true; return; }
    box.dataset.a = a; box.hidden = false;
    box.innerHTML = a === 'info' ? infoHtml() : timeHtml();
  });
  root.append(bar, box);
}

function infoHtml() {
  return `<p><b>開発版プレビュー</b>：本番（公開版）とは別の開発中の版です。保存は Dropbox に接続せず、本番の保存データには触れません。科学的に未検証・既知の問題：</p>
  <ul>${PREVIEW_UNVERIFIED.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ul>`;
}

function timeHtml() {
  const r = startupRecord();
  const rows = r.marks.map(m => `<tr><td>${escapeHtml(STARTUP_LABELS[m.name] ?? m.name)}</td><td>${m.t} ms</td></tr>`).join('');
  const net = r.net ? r.net.scripts.filter(s => s.end >= s.start).map(s => `<tr><td>取得 ${escapeHtml(s.name)}（${Math.round(s.bytes / 1024)} KB）</td><td>${s.start}〜${s.end} ms</td></tr>`).join('') : '';
  return `<p>ページの読み込みの開始からの時間（この端末の実測）。「初期設定の画面」から「地形の生成の開始」までは、ボタンを押すまでの待ち時間を含みます。</p>
  <table>${r.net ? `<tr><td>HTML の取得</td><td>${r.net.htmlEnd} ms</td></tr>` : ''}${net}${rows}</table>`;
}
