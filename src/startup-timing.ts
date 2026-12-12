/**
 * 起動の各段階の時間の計測（表示と記録だけ。計算の状態・乱数には触れない）。
 * 時刻は performance.now()（ページの読み込みの開始からのミリ秒）。
 * HTML・JS の取得は Navigation/Resource Timing から読む。
 * window.__etStartup に置くので、開発版の画面・ブラウザの自動テスト（Playwright）から読める。
 */
export interface StartupRecord {
  marks: { name: string; t: number }[];
  /** ネットワーク：HTML の取得の終わり・JS/CSS の取得の合計・最も遅い取得の終わり */
  net?: { htmlEnd: number; domInteractive: number; scripts: { name: string; start: number; end: number; bytes: number }[] };
}

const rec: StartupRecord = { marks: [] };
(globalThis as unknown as { __etStartup: StartupRecord }).__etStartup = rec;

/** 段階の印。同じ名前は最初の1回だけ記録する */
export function startupMark(name: string) {
  if (rec.marks.some(m => m.name === name)) return;
  rec.marks.push({ name, t: Math.round(performance.now()) });
  if (name === 'interactive') collectNet();
}

function collectNet() {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const res = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    rec.net = {
      htmlEnd: Math.round(nav?.responseEnd ?? 0),
      domInteractive: Math.round(nav?.domInteractive ?? 0),
      scripts: res.filter(r => /\.(js|css|mjs)(\?|$)/.test(r.name)).map(r => ({
        name: r.name.split('/').pop() ?? r.name, start: Math.round(r.startTime), end: Math.round(r.responseEnd), bytes: r.transferSize || r.encodedBodySize || 0
      }))
    };
  } catch { /* 計測できない環境では記録しない */ }
}

export function startupRecord(): StartupRecord { return rec; }

/** 画面に出す短い説明（開発版のみ） */
export const STARTUP_LABELS: Record<string, string> = {
  'main-start': 'JS の取得と解析が終わった',
  'three-init': '3D（WebGL）の初期化',
  'ui-ready': '画面の部品の準備',
  'setup-shown': '初期設定の画面',
  'generate-start': '地形の生成の開始',
  'generate-end': '地形の生成の終わり',
  'restore-start': '保存の復元の開始',
  'restore-end': '保存の復元の終わり',
  'world-shown': '惑星の表示の準備',
  'worker-first-state': '計算の Worker の最初の応答',
  'interactive': '操作できる（最初の描画）'
};
