import { DAY } from '../sim/constants';
import type { CellSample, Quantity } from '../sim/api';
import type { WorldlineRecord } from '../sim/history';
import type { WorldState } from '../sim/world';
import type { MapMode } from '../render/palette';
import type { PerfStats } from '../render/planet-view';
import type { DisplaySettings } from '../render/terrain-sampler';
import { escapeHtml, fixed, km, latlon, metres, num, pct } from './format';
import { bindHelp, helpButton, loadExpert, saveExpert } from './help';

export interface HudHandlers {
  mode(m: MapMode): void;
  north(): void;
  overview(): void;
  save(): void;
  exportFile(): void;
  importFile(file: File): void;
  newPlanet(): void;
  display(d: DisplaySettings): void;
  descend(): void;
  closePoint(): void;
  expertChanged(expert: boolean): void;
}

const GAS_SHORT: Record<string, string> = { N2: 'N₂', O2: 'O₂', CO2: 'CO₂', Ar: 'Ar', CH4: 'CH₄', H2: 'H₂', CO: 'CO', SO2: 'SO₂', NH3: 'NH₃', He: 'He', H2O: 'H₂O' };
const GAS_FRIENDLY: Record<string, string> = { N2: 'ちっ素', O2: '酸素', CO2: '二酸化炭素', Ar: 'アルゴン', CH4: 'メタン', H2: '水素', CO: '一酸化炭素', SO2: '二酸化硫黄', NH3: 'アンモニア', He: 'ヘリウム' };

/** 見え方の切り替え。かんたん表示では4つ、専門表示ではすべて */
const MODES: { id: MapMode; label: string; help: string; expertOnly?: boolean; legend: string; expertLegend: string }[] = [
  { id: 'normal', label: '🌍 いつもの', help: 'modeNormal', legend: '岩や砂の色で表示中（生命が生まれる前なので草や森はありません）', expertLegend: '岩石の種類と標高から着色（植生なし）' },
  { id: 'elevation', label: '⛰️ 高さ', help: 'modeElevation', legend: '青いほど深い海、白いほど高い山', expertLegend: '標高（海面基準）深海 → 浅海 → 低地 → 高地' },
  { id: 'crust', label: '🪨 地面の種類', help: 'modeCrust', legend: 'だいだい色＝陸のもとの軽い岩、青＝海の底の重い岩', expertLegend: '海洋地殻（玄武岩質）→ 大陸地殻（花崗岩〜安山岩質）' },
  { id: 'depth', label: '🌊 海の深さ', help: 'modeDepth', legend: '濃い青ほど深い海（陸は灰色）', expertLegend: '水深 0 → 7000 m' },
  { id: 'thickness', label: '📏 地殻の厚さ', help: 'continentalCrustThickness', expertOnly: true, legend: '', expertLegend: '地殻の厚さ 約5 km → 約50 km' },
  { id: 'slope', label: '📐 傾斜', help: 'modeElevation', expertOnly: true, legend: '', expertLegend: '物理セル間の最大傾斜' },
  { id: 'chunks', label: '🔲 チャンク', help: 'resolution', expertOnly: true, legend: '', expertLegend: '物理計算のチャンク（8×8 セル）とセル' }
];

export class Hud {
  private globalPanel: HTMLElement;
  private pointPanel: HTMLElement;
  private perf: HTMLElement;
  private displayPanel: HTMLElement;
  private legend: HTMLElement;
  private toastEl: HTMLElement;
  private loading: HTMLElement;
  private mode: MapMode = 'normal';
  private last: { w: WorldState; r: WorldlineRecord } | null = null;
  /** 専門表示（数値・科学用語・式）。端末に記憶し、メニューで切り替える */
  expert = loadExpert();

  constructor(private root: HTMLElement, private h: HudHandlers, private display: DisplaySettings) {
    root.innerHTML = `
      <div class="topbar">
        <div class="logo"><span class="logo-earth">EARTH</span><span class="logo-terr">TERRARIUM</span><small class="expert-only">Phase 1-1 · 地球環境エンジン <i id="build"></i></small></div>
      </div>
      <button class="chip-btn info-toggle" id="infoToggle"></button>
      <section class="panel global hidden" id="global"></section>
      <section class="panel point hidden" id="point"></section>
      <section class="panel display hidden" id="displayPanel"></section>
      <div class="perf hidden" id="perf"></div>
      <div class="legend" id="legend"></div>
      <nav class="modes" id="modes">${MODES.map(m => `<button data-mode="${m.id}" class="${m.id === 'normal' ? 'on' : ''} ${m.expertOnly ? 'expert-only' : ''}">${m.label}</button>`).join('')}<button class="mode-help" id="modeHelp" aria-label="説明">？</button></nav>
      <div class="tools">
        <button id="tNorth" aria-label="北を上に">🧭</button>
        <button id="tOverview" aria-label="惑星全体を見る">🌍</button>
        <button id="tDisplay" aria-label="見た目の設定">🎨</button>
        <button id="tSave" aria-label="保存">💾</button>
        <button id="tMenu" aria-label="メニュー">☰</button>
      </div>
      <div class="menu hidden" id="menu">
        <button id="mNew">🪐 新しい惑星をつくる</button>
        <button id="mExpert"></button>
        <button id="mExport">📤 惑星をファイルに保存</button>
        <label class="as-btn">📥 ファイルから惑星を読み込む<input type="file" id="mImport" accept=".json,application/json" hidden></label>
        <button id="mPerf" class="expert-only">📈 処理速度を表示</button>
      </div>
      <div class="toast hidden" id="toast"></div>
      <div class="loading hidden" id="loading"><div class="spinner"></div><p id="loadingText">惑星が生まれています…</p></div>`;
    const $ = (id: string) => root.querySelector('#' + id) as HTMLElement;
    $('build').textContent = __BUILD__;
    this.globalPanel = $('global'); this.pointPanel = $('point'); this.perf = $('perf'); this.displayPanel = $('displayPanel');
    this.legend = $('legend'); this.toastEl = $('toast'); this.loading = $('loading');
    bindHelp(root, () => this.expert);
    $('infoToggle').onclick = () => { this.globalPanel.classList.toggle('hidden'); this.closeOthers(this.globalPanel); };
    root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b => b.onclick = () => {
      this.mode = b.dataset.mode as MapMode;
      root.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b));
      this.updateLegend();
      h.mode(this.mode);
    });
    $('modeHelp').onclick = e => { e.stopPropagation(); import('./help').then(m => m.showHelp(MODES.find(x => x.id === this.mode)!.help, this.expert)); };
    $('tNorth').onclick = () => h.north();
    $('tOverview').onclick = () => h.overview();
    $('tSave').onclick = () => h.save();
    $('tDisplay').onclick = () => { this.renderDisplay(); this.displayPanel.classList.toggle('hidden'); this.closeOthers(this.displayPanel); };
    const menu = $('menu');
    $('tMenu').onclick = () => menu.classList.toggle('hidden');
    $('mNew').onclick = () => { menu.classList.add('hidden'); h.newPlanet(); };
    $('mExpert').onclick = () => { menu.classList.add('hidden'); this.setExpert(!this.expert); };
    $('mExport').onclick = () => { menu.classList.add('hidden'); h.exportFile(); };
    ($('mImport') as HTMLInputElement).onchange = e => { const f = (e.target as HTMLInputElement).files?.[0]; menu.classList.add('hidden'); if (f) h.importFile(f); };
    $('mPerf').onclick = () => { menu.classList.add('hidden'); this.perf.classList.toggle('hidden'); };
    this.applyExpert();
  }

  /** 画面を広く使うため、パネルは一度に1つだけ開く */
  private closeOthers(keep: HTMLElement) {
    for (const p of [this.globalPanel, this.displayPanel, this.pointPanel]) if (p !== keep) p.classList.add('hidden');
    (this.root.querySelector('#menu') as HTMLElement).classList.add('hidden');
  }

  setExpert(v: boolean) {
    this.expert = v;
    saveExpert(v);
    this.applyExpert();
    this.h.expertChanged(v);
    this.toast(v ? '🔬 専門表示にしました（数値・科学用語・式が見られます）' : '🧒 かんたん表示にしました');
  }

  private applyExpert() {
    document.body.classList.toggle('expert', this.expert);
    (this.root.querySelector('#mExpert') as HTMLElement).textContent = this.expert ? '🧒 かんたん表示にする' : '🔬 専門表示にする';
    (this.root.querySelector('#infoToggle') as HTMLElement).textContent = this.expert ? '📊 惑星の状態' : '📖 惑星カード';
    if (!this.expert && MODES.find(m => m.id === this.mode)?.expertOnly) (this.root.querySelector('[data-mode="normal"]') as HTMLButtonElement).click();
    this.updateLegend();
    if (this.last) this.updateGlobal(this.last.w, this.last.r);
    this.pointPanel.classList.add('hidden');
    if (!this.displayPanel.classList.contains('hidden')) this.renderDisplay();
  }

  private updateLegend() {
    const m = MODES.find(x => x.id === this.mode)!;
    this.legend.textContent = this.expert ? m.expertLegend : m.legend;
  }

  private renderDisplay() {
    const d = this.display;
    const ex = this.expert;
    this.displayPanel.innerHTML = `
      <h3>🎨 見た目の設定</h3>
      <p class="note">見た目だけが変わります。惑星の計算の結果は変わりません。</p>
      <div class="srow"><div class="shead"><span class="sicon">🗻</span><span class="slabel">山の強調${ex ? '<em>鉛直誇張率</em>' : ''}</span>${helpButton('exaggeration')}<b class="sval" id="exv">${d.exaggeration} 倍</b></div><input type="range" min="1" max="60" step="1" value="${d.exaggeration}" id="ex"></div>
      <div class="srow"><div class="shead"><span class="sicon">🧱</span><span class="slabel">段々の見た目${ex ? '<em>テラス段差</em>' : ''}</span>${helpButton('terrace')}<b class="sval" id="tsv">${terraceLabel(d.terraceStep, ex)}</b></div><input type="range" min="0" max="1000" step="50" value="${d.terraceStep}" id="ts"></div>
      <div class="srow"><div class="shead"><span class="sicon">✨</span><span class="slabel">小さなでこぼこ${ex ? '<em>細部ノイズ</em>' : ''}</span>${helpButton('detail')}<b class="sval" id="dtv">${detailLabel(d.detail)}</b></div><input type="range" min="0" max="1.5" step="0.1" value="${d.detail}" id="dt"></div>`;
    const q = (id: string) => this.displayPanel.querySelector('#' + id) as HTMLInputElement;
    const apply = () => {
      this.display = { exaggeration: +q('ex').value, terraceStep: +q('ts').value, detail: +q('dt').value };
      q('exv').textContent = this.display.exaggeration + ' 倍';
      q('tsv').textContent = terraceLabel(this.display.terraceStep, ex);
      q('dtv').textContent = detailLabel(this.display.detail);
    };
    for (const id of ['ex', 'ts', 'dt']) { q(id).oninput = apply; q(id).onchange = () => { apply(); this.h.display(this.display); }; }
  }

  updateGlobal(w: WorldState, record: WorldlineRecord) {
    this.last = { w, r: record };
    if (this.expert) this.expertGlobal(w, record); else this.simpleGlobal(w);
  }

  /** かんたん表示の「惑星カード」：子どもにも分かる言葉と、比べやすい数だけ */
  private simpleGlobal(w: WorldState) {
    const d = w.derived, s = w.stats, p = w.params;
    const ocean = w.seaLevel === null ? 0 : s.oceanFraction;
    const state = d.molten ? '🔥 地面がどろどろに溶けた、マグマの惑星' : d.waterPhase === 'ice' ? '🧊 海がこおった、つめたい惑星'
      : ocean > 0.95 ? '🌊 ほとんどが海の、水の惑星' : ocean > 0 ? '🏝️ 海と陸がある惑星' : '🏜️ 水のない、岩の惑星';
    const gases = Object.entries(p.atmosphereComposition).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => GAS_FRIENDLY[g] ?? g).join('・');
    const row = (icon: string, label: string, v: string, help?: string) => `<div class="row"><span>${icon} ${label}${help ? helpButton(help) : ''}</span><b>${v}</b></div>`;
    this.globalPanel.innerHTML = `
      <h3>📖 惑星カード</h3>
      <p class="planet-state">${state}</p>
      ${w.seaLevel === null ? '' : `<div class="sea-bar"><i style="width:${(ocean * 100).toFixed(1)}%"></i></div><div class="sea-legend"><span>🌊 海 ${Math.round(ocean * 100)}%</span><span>🏝️ 陸 ${Math.round((1 - ocean) * 100)}%</span></div>`}
      ${row('🪶', '重さ（重力）', `地球の ${fixed(d.gravity / 9.82, 2)} 倍`, 'planetMass')}
      ${row('☀️', 'とどく太陽の光', `地球の ${fixed(d.meanInsolation / 1361, 2)} 倍`, 'sun')}
      ${row('🌫️', '空気が押す力', `地球の ${fixed(d.surfacePressure / 101325, d.surfacePressure > 1e6 ? 0 : 2)} 倍`, 'air')}
      ${row('🫧', '空気のおもな成分', gases, 'gas')}
      ${row('🌀', '1日', Number.isFinite(d.solarDay) && d.solarDay > 0 ? `${fixed(d.solarDay / 3600, 1)} 時間` : '—', 'day')}
      ${row('📅', '1年', `${fixed(d.orbitalPeriod / DAY, 0)} 日`, 'distance')}
      <p class="note">⏳ 時間が進む（昼と夜・季節・天気が動く）のは、次の段階からです。今は生まれたばかりの惑星をながめられます。</p>`;
  }

  private expertGlobal(w: WorldState, record: WorldlineRecord) {
    const d = w.derived, s = w.stats, p = w.params;
    const comp = Object.entries(p.atmosphereComposition).sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([g, x]) => `${GAS_SHORT[g] ?? g} ${x >= 0.01 ? fixed(x * 100, 1) : num(x * 100, 2)}%`).join('　');
    const nc = (label: string, phase: string) => `<div class="row muted"><span>${label}</span><b>🚧 じゅんび中 <em>${phase}</em></b></div>`;
    const row = (label: string, v: string, help?: string) => `<div class="row"><span>${label}${help ? helpButton(help) : ''}</span><b>${v}</b></div>`;
    this.globalPanel.innerHTML = `
      <h3>📊 惑星の状態 <small>専門表示</small></h3>
      ${row('経過年数', `${num(w.simTime, 3)} 年`)}
      <div class="row muted"><span>時間発展</span><b>🚧 Phase 1-2 から</b></div>
      ${row('半径 / 表面重力', `${num(p.planetRadius / 1000, 5)} km / ${fixed(d.gravity, 2)} m/s²`, 'planetRadius')}
      ${row('平均日射量 S̄', `${fixed(d.meanInsolation, 0)} W/m²`, 'sun')}
      ${row('放射平衡温度 T_e（参考）', `${fixed(d.equilibriumTemperature, 0)} K`, 'albedo')}
      ${nc('平均・最高・最低気温', 'Phase 1-2')}
      ${row('地表気圧', `${num(d.surfacePressure / 1e5, 4)} bar`, 'air')}
      ${row('乾燥大気組成', comp, 'gas')}
      ${row('水の総量', `${num(p.waterMass, 3)} kg`, 'water')}
      ${row('　液体／水蒸気', `${pct(d.liquidWaterMass / Math.max(1, p.waterMass))} ／ ${pct(d.vaporMass / Math.max(1, p.waterMass))}`, 'temp')}
      ${row('氷の総量', d.waterPhase === 'ice' ? `${num(d.liquidWaterMass, 3)} kg` : '0 kg')}
      ${row('海洋面積', w.seaLevel === null ? 'なし' : `${pct(s.oceanFraction)}（${num(s.oceanArea / 1e6, 3)} km²）`)}
      ${row('陸地面積', pct(1 - s.oceanFraction), 'land')}
      ${row('海面高度（基準球から）', w.seaLevel === null ? '—' : metres(w.seaLevel))}
      ${row('平均水深', w.seaLevel === null ? '—' : metres(s.meanOceanDepth))}
      ${row('最高 / 最低標高', `${metres(s.maxElevation)} / ${metres(s.minElevation)}`)}
      ${nc('火山活動', 'Phase 1-3')}
      ${row('表層', d.molten ? 'マグマオーシャン' : '固体地殻', 'solidusTemperature')}
      ${row('太陽日 / 公転周期', `${Number.isFinite(d.solarDay) ? fixed(d.solarDay / 3600, 1) + ' h' : '—'} / ${fixed(d.orbitalPeriod / DAY, 1)} 日`, 'day')}
      <details><summary>記録</summary>
        ${row('シード', escapeHtml(record.seed), 'seed')}
        ${row('世界線ID', escapeHtml(record.worldlineId))}
        ${row('エンジン', escapeHtml(record.engineVersion))}
        ${row('計算セル', `${w.grid.cellCount.toLocaleString()}（チャンク ${w.chunks.count}）`, 'resolution')}
        ${row('スナップショット', `${record.snapshots.length} 件`)}
        ${row('水の体積の相対誤差', num(s.waterVolumeError, 2))}
        ${row('生成時間', `${fixed(s.generationMs, 0)} ms`)}
      </details>`;
  }

  showPoint(sample: CellSample, record: WorldlineRecord) {
    this.closeOthers(this.pointPanel);
    if (!this.expert) return this.showPlace(sample);
    this.pointPanel.classList.remove('compact');
    const q = (x: Quantity<number>, f: (v: number) => string) => x.value === null ? `<b class="muted">${x.phase ? '🚧 じゅんび中 <em>' + escapeHtml(x.phase) + '</em>' : '—'}</b>` : `<b>${f(x.value)}</b>`;
    const row = (label: string, html: string) => `<div class="row"><span>${label}</span>${html}</div>`;
    const ox = sample.rockOxides.value ?? {};
    const pending = (Object.entries(sample) as [string, Quantity<unknown>][]).filter(([, v]) => v && typeof v === 'object' && 'value' in v && v.value === null && v.phase);
    const LABEL: Record<string, string> = { plateId: 'プレートID', surfaceTemperature: '地表温度', airTemperature: '気温', pressure: '気圧', humidity: '湿度', wind: '風向・風速', precipitation: '降水量', groundwater: '地下水量', seaTemperature: '海水温', salinity: '塩分濃度', snowIce: '氷雪量', albedo: '反射率', minerals: '鉱物資源量', sediment: '堆積物量', crustThickness: '地殻の厚さ' };
    this.pointPanel.innerHTML = `
      <div class="point-head"><h3>📍 ${latlon(sample.lat, sample.lon)}</h3>${helpButton('place')}<button class="x" id="pClose">✕</button></div>
      ${row('標高', q(sample.elevation as Quantity<number>, metres))}
      ${row('地殻', `<b>${escapeHtml(sample.crustType.value ?? '—')}</b>`)}
      ${row('地殻の厚さ / 密度', `<b>${sample.crustThickness.value === null ? '—' : km(sample.crustThickness.value)} / ${num(sample.crustDensity.value ?? 0, 4)} kg/m³</b>`)}
      ${row('岩石の主成分', `<b>SiO₂ ${fixed(ox.SiO2 ?? 0)}%・Al₂O₃ ${fixed(ox.Al2O3 ?? 0)}%・FeO ${fixed(ox.FeO ?? 0)}%・MgO ${fixed(ox.MgO ?? 0)}%</b>`)}
      ${row('水深', q(sample.waterDepth as Quantity<number>, v => v > 0 ? metres(v) : '陸（0 m）'))}
      ${row('傾斜（セル間）', q(sample.slope as Quantity<number>, v => `${fixed(v, 2)}°`))}
      ${row('表層', `<b>${escapeHtml(sample.surfaceState.value ?? '')}</b>`)}
      ${row('セル / チャンク', `<b>#${sample.id} / #${sample.chunkId}　${num((sample.area.value ?? 0) / 1e6, 3)} km²</b>`)}
      <details><summary>🚧 まだ計算していない量（${pending.length}）</summary>${pending.map(([k, v]) => row(LABEL[k] ?? k, `<b class="muted">${escapeHtml(v.phase!)}</b>`)).join('')}</details>
      <details><summary>過去の変化</summary><p class="note">記録は生成時（${fixed(record.snapshots[0]?.time ?? 0, 0)} 年）のみ。時間発展は Phase 1-2 から。</p></details>
      <button class="primary wide" id="pDescend">⬇️ ここへ降りる</button>`;
    this.pointPanel.classList.remove('hidden');
    (this.pointPanel.querySelector('#pClose') as HTMLElement).onclick = () => { this.pointPanel.classList.add('hidden'); this.h.closePoint(); };
    (this.pointPanel.querySelector('#pDescend') as HTMLElement).onclick = () => this.h.descend();
  }

  /** かんたん表示：数値は出さず、その場所の様子だけをやさしい言葉で伝える */
  private showPlace(sample: CellSample) {
    const depth = sample.waterDepth.value ?? 0, elev = sample.elevation.value ?? 0, k = sample.continentality.value ?? 0;
    const [icon, name, line] = sample.surfaceState.value === '融解' ? ['🔥', 'マグマの海', 'どろどろに溶けた岩が広がっています']
      : depth > 2500 ? ['🌊', '深い海', `深さはおよそ ${(depth / 1000).toFixed(1)} km`]
      : depth > 0 ? ['🐚', '浅い海', '陸の近くの、浅い海です']
      : elev > 1200 ? ['⛰️', '高い大地', '海より高く盛り上がった陸です']
      : k > 0.5 ? ['🏜️', '岩と砂の大地', 'まだ草も木もない、むき出しの陸です'] : ['🪨', '黒い岩の島', '海の底と同じ、重い岩でできた陸です'];
    this.pointPanel.classList.add('compact');
    this.pointPanel.innerHTML = `
      <div class="place"><span class="place-icon">${icon}</span><div><b>${name}</b><small>${line}</small></div>${helpButton('place')}<button class="x" id="pClose" aria-label="閉じる">✕</button></div>
      <button class="primary wide" id="pDescend">⬇️ ここへ降りる</button>`;
    this.pointPanel.classList.remove('hidden');
    (this.pointPanel.querySelector('#pClose') as HTMLElement).onclick = () => { this.pointPanel.classList.add('hidden'); this.h.closePoint(); };
    (this.pointPanel.querySelector('#pDescend') as HTMLElement).onclick = () => this.h.descend();
  }

  hidePoint() { this.pointPanel.classList.add('hidden'); }

  updatePerf(s: PerfStats) {
    if (this.perf.classList.contains('hidden')) return;
    this.perf.textContent = `${fixed(s.fps, 0)} fps (${fixed(s.frameMs, 1)} ms)　△${(s.triangles / 1000).toFixed(0)}k　描画 ${s.drawCalls}　ノード ${s.visibleNodes}/${s.cachedNodes}　生成待ち ${s.pending}　メッシュ ${fixed(s.meshMs, 1)} ms　解像度 ×${s.pixelRatio}${s.heapMB !== null ? `　JS ${fixed(s.heapMB, 0)} MB` : ''}`;
  }

  toast(text: string, ms = 2600) {
    this.toastEl.textContent = text;
    this.toastEl.classList.remove('hidden');
    clearTimeout((this.toastEl as unknown as { t: number }).t);
    (this.toastEl as unknown as { t: number }).t = window.setTimeout(() => this.toastEl.classList.add('hidden'), ms);
  }
  setLoading(text: string | null) {
    this.loading.classList.toggle('hidden', text === null);
    if (text) (this.loading.querySelector('#loadingText') as HTMLElement).textContent = text;
  }
  setMode(m: MapMode) { this.mode = m; this.updateLegend(); }
  setDisplay(d: DisplaySettings) { this.display = d; }
}

function terraceLabel(step: number, expert: boolean) { return step === 0 ? 'なし' : expert ? `${step} m` : step <= 200 ? 'こまかい' : step <= 500 ? 'ふつう' : '大きい'; }
function detailLabel(v: number) { return v === 0 ? 'なし' : v < 0.6 ? 'すこし' : v < 1.1 ? 'ふつう' : 'たくさん'; }
