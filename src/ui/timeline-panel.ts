import { METABOLISMS, MODE_COL } from '../life/biosphere';
import type { WorldlineRecord } from '../sim/history';
import type { CommitEntry } from '../storage/cloud/format';
import { decodeMap, MAP_N, type TimelinePoint } from '../sim/timeline';
import { helpButton } from './help';
import { LIFE_SERIES } from './life-ui';

/**
 * 📜 地球の歴史（タイムライン）。保存のたびに記録した時系列（record.timeline）をグラフにし、
 * 大陸の移動の地図・大きな出来事・保存地点を時間の順に見せる。
 * - 「この時代を見る」：その保存地点を読むだけで開く（元の歴史は書き換えない）
 * - 「ここから再計算して見る」：保存されていない年代は、直前の保存地点から計算し直して見る（保存しない）
 * - 「ここから別の世界線」：その時点から別の歴史として続ける（元の世界線は残る）
 */
export interface TimelineActions {
  viewCommit(seq: number): void;
  recompute(seq: number, toYears: number): void;
  branch(seq: number): void;
}

const fmtYears = (y: number) => Math.abs(y) >= 1e8 ? `${(y / 1e8).toFixed(2)}億年` : Math.abs(y) >= 1e4 ? `${(y / 1e4).toFixed(1)}万年` : `${y.toFixed(1)}年`;
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const SERIES: { key: keyof TimelinePoint; label: string; unit: string; f: (v: number) => number; color: string; help: string }[] = [
  { key: 'T', label: '🌡️ 平均気温', unit: '℃', f: v => v - 273.15, color: '#ff8a3d', help: 'modeTemp' },
  { key: 'sea', label: '🌊 海面の変化', unit: 'm', f: v => v, color: '#3aa0ff', help: 'seaLevel' },
  { key: 'co2', label: '🫧 二酸化炭素', unit: 'ppm', f: v => v, color: '#9b8cff', help: 'co2' },
  { key: 'ocean', label: '🗺️ 海の広さ', unit: '%', f: v => v * 100, color: '#2fc6b3', help: 'modeElevation' },
  { key: 'ice', label: '🏔️ 陸の氷', unit: '×10¹⁸ kg', f: v => v / 1e18, color: '#cfe8ff', help: 'snow' },
  { key: 'o2', label: '🌬️ 酸素', unit: '%', f: v => v * 100, color: '#7fd17f', help: 'gas' },
  { key: 'deposits', label: '⛏️ 鉱床の数', unit: 'か所', f: v => v, color: '#ffd400', help: 'minerals' }
];

export class TimelinePanel {
  readonly el: HTMLElement;
  private record: WorldlineRecord | null = null;
  private commits: CommitEntry[] = [];
  private mapIndex = -1;
  private life: number[][] = [];
  /** 化学進化の歴史（生命エンジンの記録。生命の保存領域に入っている） */
  setLife(rows: number[][] | null, bio: number[][] | null = null) { this.life = rows ?? []; this.bio = bio ?? []; if (this.isOpen) this.render(); }
  private bio: number[][] = [];
  constructor(root: HTMLElement, private a: TimelineActions) {
    this.el = document.createElement('section');
    this.el.className = 'panel timeline hidden';
    root.appendChild(this.el);
  }
  get isOpen() { return !this.el.classList.contains('hidden'); }
  close() { this.el.classList.add('hidden'); }
  open(record: WorldlineRecord, commits: CommitEntry[]) {
    this.record = record; this.commits = commits;
    const maps = record.timeline?.maps ?? [];
    if (this.mapIndex < 0 || this.mapIndex >= maps.length) this.mapIndex = maps.length - 1;
    this.el.classList.remove('hidden');
    this.render();
  }
  update(record: WorldlineRecord, commits: CommitEntry[]) { if (this.isOpen) { this.record = record; this.commits = commits; this.render(); } }

  private render() {
    const r = this.record!, tl = r.timeline;
    const pts = tl?.points ?? [];
    const charts = pts.length >= 2 ? SERIES.filter(s => pts.some(p => Number.isFinite(p[s.key] as number) && (s.key !== 'o2' || (p.o2 ?? 0) > 0))).map(s => chart(pts, s)).join('') : '<p class="note">まだ記録がありません。保存するたびに1点ずつ増えます（PC 計算では自動保存のたび）。</p>';
    const maps = tl?.maps ?? [];
    const counts = tl?.counts ?? {};
    const KIND: Record<string, string> = { earthquake: '📳 地震', tsunami: '🌊 津波', eruption: '🌋 噴火', flood: '🌧️ 洪水', drought: '🏜️ 干ばつ', impact: '☄️ 天体の衝突', cyclone: '🌀 台風', storm: '⛈️ 暴風雨', cooling: '🥶 寒冷化', warming: '🥵 温暖化', iceAgeStart: '🧊 氷河期', iceAgeEnd: '🌤️ 氷河期の終わり', seaRise: '🌊 海面上昇', seaFall: '🏖️ 海面低下', replicator: '🟢 最初の自己複製系', extinction: '🪦 生命の絶滅', metabolism: '🧫 新しい代謝が広がった', massExtinction: '💀 大量絶滅', oxygenation: '🫧 酸素の急増', deoxygenation: '🌫️ 酸素の減少', snowball: '❄️ 全球凍結', thaw: '🌤️ 全球凍結の終わり' };
    const evs = [...(tl?.events ?? [])].sort((x, y) => y.time - x.time).slice(0, 40);
    this.el.innerHTML = `
      <div class="tl-head"><h3>📜 地球の歴史 ${helpButton('timeline')}</h3><button class="x" id="tlClose" aria-label="閉じる">✕</button></div>
      <p class="note">いま ${fmtYears(r.simTime)}。グラフは保存のたびに記録した値です（間の年代は記録していません）。</p>
      <div class="tl-charts">${charts}</div>
      <h4>🧬 化学進化の歴史 ${helpButton('organics')}</h4>
      ${this.life.length >= 2 ? `<div class="tl-charts">${LIFE_SERIES.map(ls => lifeChart(this.life, ls)).join('')}</div>
        <p class="note">生命エンジンの記録。「起こりやすさ」は仮定の係数 Λ のもとでの目安です。</p>` : '<p class="note">時間を進めると記録されます。</p>'}
      ${this.bio.length >= 2 && this.bio.some(r => r[1] > 0) ? `<h4>🦠 生命の歴史</h4><div class="tl-charts">${[{ key: 'b', label: '生命の量（バイオマスの炭素）', col: 1, unit: 'mol C', log: true }, { key: 'l', label: '生きている系統の数', col: 2, unit: '', log: false }, { key: 'x', label: '絶滅した系統の数（累計）', col: 3, unit: '', log: false }].map(ls => lifeChart(this.bio, ls)).join('')}${modeChart(this.bio)}</div>` : ''}
      ${ecoSection(this.bio)}
      ${maps.length ? `<h4>🧩 大陸の移動</h4>
        <canvas id="tlMap" width="${MAP_N * 12}" height="${MAP_N * 6}" class="tl-map"></canvas>
        <input type="range" id="tlMapRange" min="0" max="${maps.length - 1}" value="${this.mapIndex}" class="tl-range">
        <p class="note" id="tlMapLabel"></p>` : ''}
      <h4>🚨 大きな出来事</h4>
      <p class="note">${Object.entries(counts).map(([k, v]) => `${KIND[k] ?? k} ${v.toLocaleString()}回`).join('　') || 'まだありません'}</p>
      <div class="tl-events">${evs.map(e => `<div class="row"><span>${KIND[e.kind] ?? e.kind}${e.magnitude !== undefined ? ` ${e.magnitude}` : ''}</span><small>${fmtYears(e.time)}</small></div>`).join('')}</div>
      <h4>💾 保存地点</h4>
      ${this.commits.length ? this.commits.map(c => `<div class="row tl-commit"><span>#${c.seq} ${fmtYears(c.simTime)}${c.label ? '・' + esc(c.label) : ''}</span>
        <span><button class="mini" data-view="${c.seq}">👀 見る</button> <button class="mini" data-branch="${c.seq}">🌿 別の世界線</button></span></div>`).join('') : '<p class="note">Dropbox に保存すると、ここから過去の地球を開けます。</p>'}
      ${this.commits.length ? `<h4>⏪ 保存していない年代を見る</h4>
        <p class="note">直前の保存地点から計算し直して見ます（もとの歴史は変わらず、保存もしません）。</p>
        <div class="row"><input type="number" id="tlYear" placeholder="年（例：250000000）" step="any"><button class="mini" id="tlGo">計算して見る</button></div>` : ''}`;
    const q = (id: string) => this.el.querySelector('#' + id) as HTMLElement | null;
    q('tlClose')!.onclick = () => this.close();
    this.el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach(b => b.onclick = () => this.a.viewCommit(+b.dataset.view!));
    this.el.querySelectorAll<HTMLButtonElement>('[data-branch]').forEach(b => b.onclick = () => {
      if (confirm('この保存地点から、別の世界線（別の歴史）として続けますか？もとの世界線はそのまま残ります。')) this.a.branch(+b.dataset.branch!);
    });
    const go = q('tlGo');
    if (go) go.onclick = () => {
      const t = Number((q('tlYear') as HTMLInputElement).value);
      if (!Number.isFinite(t) || t < 0) return;
      const before = [...this.commits].filter(c => c.simTime <= t).sort((x, y) => y.simTime - x.simTime)[0];
      if (!before) { alert('その年代より前の保存地点がありません'); return; }
      if (t - before.simTime > 2e8 && !confirm(`${fmtYears(t - before.simTime)}ぶん計算し直すので時間がかかります。続けますか？`)) return;
      this.a.recompute(before.seq, t);
    };
    const range = q('tlMapRange') as HTMLInputElement | null;
    if (range) { range.oninput = () => { this.mapIndex = +range.value; this.drawMap(); }; this.drawMap(); }
  }

  private drawMap() {
    const maps = this.record?.timeline?.maps ?? [];
    const m = maps[this.mapIndex];
    const cv = this.el.querySelector('#tlMap') as HTMLCanvasElement | null;
    if (!m || !cv) return;
    const bits = decodeMap(m.bits), g = cv.getContext('2d')!, W = cv.width, H = cv.height;
    const img = g.createImageData(W, H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const lat = (0.5 - (y + 0.5) / H) * Math.PI, lon = ((x + 0.5) / W - 0.5) * 2 * Math.PI;
      const d = [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
      const land = bits[faceCell(d)] === 1;
      const o = (y * W + x) * 4;
      img.data.set(land ? [196, 160, 110, 255] : [40, 90, 160, 255], o);
    }
    g.putImageData(img, 0, 0);
    const label = this.el.querySelector('#tlMapLabel');
    if (label) label.textContent = `${fmtYears(m.t)}の陸（${this.mapIndex + 1} / ${maps.length}枚）`;
  }
}

/** 方向 → 16×16×6 の地図のセル（timeline.ts の faceDir の逆） */
function faceCell(d: number[]) {
  const ax = Math.abs(d[0]), ay = Math.abs(d[1]), az = Math.abs(d[2]);
  let f: number, u: number, v: number;
  if (ax >= ay && ax >= az) { f = d[0] > 0 ? 0 : 1; const s = 1 / ax; u = d[0] > 0 ? -d[2] * s : d[2] * s; v = -d[1] * s; }
  else if (ay >= az) { f = d[1] > 0 ? 2 : 3; const s = 1 / ay; u = d[0] * s; v = d[1] > 0 ? d[2] * s : -d[2] * s; }
  else { f = d[2] > 0 ? 4 : 5; const s = 1 / az; u = d[2] > 0 ? d[0] * s : -d[0] * s; v = -d[1] * s; }
  const i = Math.min(MAP_N - 1, Math.max(0, Math.floor((u + 1) / 2 * MAP_N))), j = Math.min(MAP_N - 1, Math.max(0, Math.floor((v + 1) / 2 * MAP_N)));
  return f * MAP_N * MAP_N + j * MAP_N + i;
}

function chart(pts: TimelinePoint[], s: typeof SERIES[number]) {
  const W = 300, H = 70;
  const xs = pts.map(p => p.t), ys = pts.map(p => s.f(p[s.key] as number));
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sx = (x: number) => x1 > x0 ? (x - x0) / (x1 - x0) * (W - 8) + 4 : W / 2;
  const sy = (y: number) => y1 > y0 ? H - 6 - (y - y0) / (y1 - y0) * (H - 12) : H / 2;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${sy(ys[i]).toFixed(1)}`).join('');
  const fmt = (v: number) => Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1);
  return `<div class="tl-chart"><div class="tl-chart-head"><span>${s.label} ${helpButton(s.help)}</span><small>${fmt(ys[ys.length - 1])} ${s.unit}（${fmt(y0)}〜${fmt(y1)}）</small></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
    <div class="tl-axis"><small>${fmtYears(x0)}</small><small>${fmtYears(x1)}</small></div></div>`;
}

/** 化学進化のグラフ（量は対数の目盛り） */
/** 代謝ごとのバイオマス（重ねた線） */
const MODE_COLORS = ['#e0a060', '#7fd17f', '#c78bf0', '#6fc3ff', '#f2d14f', '#3fe0a0', '#ff8a5c', '#9fe8ff', '#d7f26a', '#f28ac0'];
function modeChart(rows: number[][]) {
  if (rows.length < 2 || (rows[0]?.length ?? 0) < 10) return '';
  const W = 300, H = 90, xs = rows.map(r => r[0]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const col = (r: number[], k: number) => r[MODE_COL[k]] ?? 0;
  const all = rows.flatMap(r => METABOLISMS.map((_, k) => col(r, k))).filter(v => v > 0).map(v => Math.log10(v));
  if (!all.length) return '';
  const y0 = Math.min(...all), y1 = Math.max(...all);
  const sx = (x: number) => x1 > x0 ? (x - x0) / (x1 - x0) * (W - 8) + 4 : W / 2;
  const sy = (v: number) => v > 0 ? (y1 > y0 ? H - 6 - (Math.log10(v) - y0) / (y1 - y0) * (H - 12) : H / 2) : H - 2;
  const paths = METABOLISMS.map((m, k) => rows.some(r => col(r, k) > 0) ? `<path d="${rows.map((r, i) => `${i ? 'L' : 'M'}${sx(r[0]).toFixed(1)},${sy(col(r, k)).toFixed(1)}`).join('')}" fill="none" stroke="${MODE_COLORS[k]}" stroke-width="2" vector-effect="non-scaling-stroke"/>` : '').join('');
  const last = rows[rows.length - 1];
  return `<div class="tl-chart"><div class="tl-chart-head"><span>代謝ごとの生命の量（対数）</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${paths}</svg>
    <div class="tl-axis"><small>${fmtYears(x0)}</small><small>${fmtYears(x1)}</small></div>
    <p class="note">${METABOLISMS.map((m, k) => col(last, k) > 0 ? `<span style="color:${MODE_COLORS[k]}">●</span>${m.short} ${col(last, k).toExponential(1)}` : '').filter(Boolean).join('　')} mol C</p></div>`;
}
/** 生命と惑星（大気・海・気候と、生命による物質の流れ） */
function ecoSection(rows: number[][]) {
  if (rows.length < 2 || (rows[0]?.length ?? 0) < 24) return '';
  const S = [
    { key: 'ch4', label: '大気のメタン CH₄', col: 16, unit: 'ppm', log: true },
    { key: 'co2', label: '大気の二酸化炭素 CO₂（モル分率）', col: 18, unit: '', log: false },
    { key: 'h2', label: '大気の水素 H₂（モル分率）', col: 17, unit: '', log: true },
    { key: 't', label: '平均気温', col: 20, unit: '℃', log: false },
    { key: 'ph', label: '海の pH', col: 21, unit: '', log: false },
    { key: 'nh3', label: 'アンモニア NH₃ の総量', col: 22, unit: 'mol', log: true },
    { key: 'so4', label: '海の硫酸の総量', col: 23, unit: 'mol', log: true },
    { key: 'mch4', label: '生命が出すメタン', col: 10, unit: 'mol/年', log: true },
    { key: 'nfix', label: '窒素固定（N₂ → NH₃）', col: 12, unit: 'mol N/年', log: true },
    { key: 'bury', label: '有機炭素の埋没', col: 13, unit: 'mol C/年', log: true },
    { key: 'sox', label: '硫黄の酸化（光合成：H₂S → 硫酸）', col: 14, unit: 'mol S/年', log: true },
    { key: 'sred', label: '硫酸の還元（硫酸 → H₂S）', col: 15, unit: 'mol S/年', log: true },
    { key: 'o2', label: '大気の酸素 O₂（モル分率）', col: 27, unit: '', log: true },
    { key: 'so2', label: '海に溶けた酸素の総量', col: 28, unit: 'mol', log: true },
    { key: 'o3', label: 'オゾンの量（目安）', col: 29, unit: 'DU', log: false },
    { key: 'uv', label: '地表の紫外線（平均）', col: 30, unit: 'W/m²', log: false },
    { key: 'fe', label: '海に溶けた鉄（二価鉄）の総量', col: 31, unit: 'mol', log: true },
    { key: 'bif', label: '酸化鉄の堆積（縞状鉄鉱層）', col: 32, unit: 'mol Fe/年', log: true },
    { key: 'oxy', label: '光合成が出す酸素', col: 33, unit: 'mol/年', log: true },
    { key: 'aer', label: '好気性の生命の割合', col: 35, unit: '', log: false },
    { key: 'pyr', label: '黄鉄鉱の沈殿', col: 36, unit: 'mol/年', log: true },
    { key: 'ace', label: '海の酢酸の総量', col: 37, unit: 'mol C', log: true },
    { key: 'no3', label: '海の硝酸の総量', col: 40, unit: 'mol N', log: true },
    { key: 'nitr', label: '硝化（NH₃ → 硝酸）', col: 41, unit: 'mol N/年', log: true },
    { key: 'denit', label: '脱窒（硝酸 → N₂）', col: 42, unit: 'mol N/年', log: true },
    { key: 'amm', label: 'アンモニア化（死骸 → NH₃）', col: 45, unit: 'mol N/年', log: true },
    { key: 'do2', label: '深い海の酸素の総量', col: 43, unit: 'mol', log: true },
    { key: 'sbio', label: '深い海・海底の泥の生命', col: 46, unit: 'mol C', log: true }
  ].filter(s => rows.some(r => (r[s.col] ?? 0) !== 0));
  if (!S.length) return '';
  return `<h4>🌍 生命と惑星（大気・海・気候・元素の循環）</h4><div class="tl-charts">${S.map(s => lifeChart(rows, s)).join('')}</div>
    <p class="note">生物圏の計算の刻みごとに記録（最大400点）。生命がいない期間の大気・気候も記録します。</p>`;
}

function lifeChart(rows: number[][], s: typeof LIFE_SERIES[number]) {
  const W = 300, H = 70;
  const xs = rows.map(r => r[0]), raw = rows.map(r => r[s.col]);
  const ys = raw.map(v => s.log ? Math.log10(Math.max(1e-30, v)) : v);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sx = (x: number) => x1 > x0 ? (x - x0) / (x1 - x0) * (W - 8) + 4 : W / 2;
  const sy = (y: number) => y1 > y0 ? H - 6 - (y - y0) / (y1 - y0) * (H - 12) : H / 2;
  const d = xs.map((x, i) => `${i ? 'L' : 'M'}${sx(x).toFixed(1)},${sy(ys[i]).toFixed(1)}`).join('');
  const fmt = (v: number) => v === 0 ? '0' : Math.abs(v) >= 1e4 || Math.abs(v) < 1e-2 ? v.toExponential(1) : v.toPrecision(2);
  return `<div class="tl-chart"><div class="tl-chart-head"><span>${s.label}</span><small>${fmt(raw[raw.length - 1])} ${s.unit}${s.log ? '（対数）' : ''}</small></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="#7fd17f" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
    <div class="tl-axis"><small>${fmtYears(x0)}</small><small>${fmtYears(x1)}</small></div></div>`;
}
