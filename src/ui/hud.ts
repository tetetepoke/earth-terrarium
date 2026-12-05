import { DAY } from '../sim/constants';
import type { CellSample, Quantity } from '../sim/api';
import type { WorldlineRecord } from '../sim/history';
import type { WorldState } from '../sim/world';
import { MAP_MODES, type MapMode } from '../render/palette';
import type { PerfStats } from '../render/planet-view';
import type { DisplaySettings } from '../render/terrain-sampler';
import { escapeHtml, fixed, km, latlon, metres, num, pct } from './format';

export interface HudHandlers {
  mode(m: MapMode): void;
  north(): void;
  overview(): void;
  save(): void;
  cloud(): void;
  exportFile(): void;
  importFile(file: File): void;
  newPlanet(): void;
  display(d: DisplaySettings): void;
  descend(): void;
  closePoint(): void;
}

const GAS_SHORT: Record<string, string> = { N2: 'N₂', O2: 'O₂', CO2: 'CO₂', Ar: 'Ar', CH4: 'CH₄', H2: 'H₂', CO: 'CO', SO2: 'SO₂', NH3: 'NH₃', He: 'He', H2O: 'H₂O' };

export class Hud {
  private globalPanel: HTMLElement;
  private pointPanel: HTMLElement;
  private perf: HTMLElement;
  private displayPanel: HTMLElement;
  private legend: HTMLElement;
  private toastEl: HTMLElement;
  private loading: HTMLElement;
  private saveChip!: HTMLElement;
  private pauseBanner!: HTMLElement;
  private mode: MapMode = 'normal';
  private infoOpen = window.innerWidth > 700;

  constructor(root: HTMLElement, private h: HudHandlers, private display: DisplaySettings) {
    root.innerHTML = `
      <div class="topbar">
        <div class="logo"><span class="logo-earth">EARTH</span><span class="logo-terr">TERRARIUM</span><small>Phase 1-1 · 地球環境エンジン <i id="build"></i></small></div>
      </div>
      <button class="save-chip muted" id="saveChip">☁️ 確認中…</button>
      <div class="pause-banner hidden" id="pauseBanner"></div>
      <button class="chip-btn info-toggle" id="infoToggle">📊 惑星の状態</button>
      <section class="panel global" id="global"></section>
      <section class="panel point hidden" id="point"></section>
      <section class="panel display hidden" id="displayPanel"></section>
      <div class="perf hidden" id="perf"></div>
      <div class="legend" id="legend"></div>
      <nav class="modes" id="modes">${MAP_MODES.map(m => `<button data-mode="${m.id}" class="${m.id === 'normal' ? 'on' : ''}">${m.label}</button>`).join('')}</nav>
      <div class="tools">
        <button id="tNorth" title="北を上に">🧭</button>
        <button id="tOverview" title="惑星全体">🌍</button>
        <button id="tDisplay" title="表示設定">🎨</button>
        <button id="tCloud" title="Dropbox 保存">☁️</button>
        <button id="tSave" title="Dropbox に保存">💾</button>
        <button id="tMenu" title="メニュー">☰</button>
      </div>
      <div class="menu hidden" id="menu">
        <button id="mNew">🪐 新しい惑星をつくる</button>
        <button id="mCloud">☁️ Dropbox（保存・読み込み）</button>
        <button id="mExport">📤 保存ファイルを書き出す</button>
        <label class="as-btn">📥 保存ファイルを読み込む<input type="file" id="mImport" accept=".json,application/json" hidden></label>
        <button id="mPerf">📈 処理速度を表示</button>
      </div>
      <div class="toast hidden" id="toast"></div>
      <div class="loading hidden" id="loading"><div class="spinner"></div><p id="loadingText">生成中…</p></div>`;
    const $ = (id: string) => root.querySelector('#' + id) as HTMLElement;
    $('build').textContent = __BUILD__;
    this.globalPanel = $('global'); this.pointPanel = $('point'); this.perf = $('perf'); this.displayPanel = $('displayPanel');
    this.legend = $('legend'); this.toastEl = $('toast'); this.loading = $('loading');
    this.globalPanel.classList.toggle('hidden', !this.infoOpen);
    $('infoToggle').onclick = () => { this.infoOpen = !this.infoOpen; this.globalPanel.classList.toggle('hidden', !this.infoOpen); };
    root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b => b.onclick = () => {
      this.mode = b.dataset.mode as MapMode;
      root.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b));
      this.updateLegend();
      h.mode(this.mode);
    });
    $('tNorth').onclick = () => h.north();
    $('tOverview').onclick = () => h.overview();
    $('tSave').onclick = () => h.save();
    $('tCloud').onclick = () => h.cloud();
    $('saveChip').onclick = () => h.cloud();
    this.saveChip = $('saveChip'); this.pauseBanner = $('pauseBanner');
    $('tDisplay').onclick = () => { this.renderDisplay(); this.displayPanel.classList.toggle('hidden'); };
    const menu = $('menu');
    $('tMenu').onclick = () => menu.classList.toggle('hidden');
    $('mNew').onclick = () => { menu.classList.add('hidden'); h.newPlanet(); };
    $('mCloud').onclick = () => { menu.classList.add('hidden'); h.cloud(); };
    $('mExport').onclick = () => { menu.classList.add('hidden'); h.exportFile(); };
    ($('mImport') as HTMLInputElement).onchange = e => { const f = (e.target as HTMLInputElement).files?.[0]; menu.classList.add('hidden'); if (f) h.importFile(f); };
    $('mPerf').onclick = () => { menu.classList.add('hidden'); this.perf.classList.toggle('hidden'); };
    this.updateLegend();
  }

  private updateLegend() { this.legend.textContent = MAP_MODES.find(m => m.id === this.mode)!.legend; }

  private renderDisplay() {
    const d = this.display;
    this.displayPanel.innerHTML = `
      <h3>表示設定 <small>（見た目だけ。物理計算には影響しません）</small></h3>
      <label>高さの誇張 <b id="exv">×${d.exaggeration}</b><input type="range" min="1" max="60" step="1" value="${d.exaggeration}" id="ex"></label>
      <label>段々表示（テラス） <b id="tsv">${d.terraceStep ? d.terraceStep + ' m' : 'なし'}</b><input type="range" min="0" max="1000" step="50" value="${d.terraceStep}" id="ts"></label>
      <label>細部の起伏 <b id="dtv">${fixed(d.detail, 1)}</b><input type="range" min="0" max="1.5" step="0.1" value="${d.detail}" id="dt"></label>
      <p class="note">細部の起伏は物理セル（約150 km）より細かい表示用の起伏で、標高データ・水の量は変わりません。</p>`;
    const q = (id: string) => this.displayPanel.querySelector('#' + id) as HTMLInputElement;
    const apply = () => {
      this.display = { exaggeration: +q('ex').value, terraceStep: +q('ts').value, detail: +q('dt').value };
      q('exv').textContent = '×' + this.display.exaggeration;
      q('tsv').textContent = this.display.terraceStep ? this.display.terraceStep + ' m' : 'なし';
      q('dtv').textContent = fixed(this.display.detail, 1);
    };
    for (const id of ['ex', 'ts', 'dt']) { q(id).oninput = apply; q(id).onchange = () => { apply(); this.h.display(this.display); }; }
  }

  updateGlobal(w: WorldState, record: WorldlineRecord) {
    const d = w.derived, s = w.stats, p = w.params;
    const comp = Object.entries(p.atmosphereComposition).sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([g, x]) => `${GAS_SHORT[g] ?? g} ${x >= 0.01 ? fixed(x * 100, 1) : num(x * 100, 2)}%`).join('　');
    const nc = (label: string, phase: string) => `<div class="row muted"><span>${label}</span><b>未計算 <em>${phase}</em></b></div>`;
    const row = (label: string, v: string) => `<div class="row"><span>${label}</span><b>${v}</b></div>`;
    this.globalPanel.innerHTML = `
      <h3>惑星の状態</h3>
      ${row('経過年数', `${num(w.simTime, 3)} 年`)}
      <div class="row muted"><span>時間の進行</span><b>Phase 1-2 から <em>（今は初期状態の観察）</em></b></div>
      ${row('半径 / 重力', `${num(p.planetRadius / 1000, 5)} km / ${fixed(d.gravity, 2)} m/s²`)}
      ${row('平均日射量', `${fixed(d.meanInsolation, 0)} W/m²`)}
      ${row('放射平衡温度（参考）', `${fixed(d.equilibriumTemperature, 0)} K`)}
      ${nc('平均気温・最高・最低', 'Phase 1-2')}
      ${row('地表気圧', `${num(d.surfacePressure / 1e5, 4)} bar`)}
      ${row('大気組成（乾燥）', comp)}
      ${row('水の総量', `${num(p.waterMass, 3)} kg`)}
      ${row('　うち液体／水蒸気', `${pct(d.liquidWaterMass / Math.max(1, p.waterMass))} ／ ${pct(d.vaporMass / Math.max(1, p.waterMass))}`)}
      ${row('氷の総量', d.waterPhase === 'ice' ? `${num(d.liquidWaterMass, 3)} kg（地表の水がすべて氷）` : '0 kg（地表温度が融点以上）')}
      ${row('海洋面積', w.seaLevel === null ? 'なし' : `${pct(s.oceanFraction)}（${num(s.oceanArea / 1e6, 3)} km²）`)}
      ${row('陸地面積', `${pct(1 - s.oceanFraction)}`)}
      ${row('海面高度（基準球から）', w.seaLevel === null ? '—' : metres(w.seaLevel))}
      ${row('平均水深', w.seaLevel === null ? '—' : metres(s.meanOceanDepth))}
      ${row('最高 / 最低標高', `${metres(s.maxElevation)} / ${metres(s.minElevation)}`)}
      ${nc('火山活動', 'Phase 1-3')}
      ${row('地表の状態', d.molten ? 'マグマオーシャン' : '固体の地殻')}
      ${row('太陽日 / 1年', `${Number.isFinite(d.solarDay) ? fixed(d.solarDay / 3600, 1) + ' 時間' : '—'} / ${fixed(d.orbitalPeriod / DAY, 1)} 日`)}
      <details><summary>記録</summary>
        ${row('シード', escapeHtml(record.seed))}
        ${row('世界線ID', escapeHtml(record.worldlineId))}
        ${row('エンジン', escapeHtml(record.engineVersion))}
        ${row('計算セル', `${w.grid.cellCount.toLocaleString()}（チャンク ${w.chunks.count}）`)}
        ${row('スナップショット', `${record.snapshots.length} 件`)}
        ${row('水の体積の誤差', `${num(s.waterVolumeError, 2)}`)}
        ${row('生成時間', `${fixed(s.generationMs, 0)} ms`)}
      </details>`;
  }

  showPoint(sample: CellSample, record: WorldlineRecord) {
    const q = (x: Quantity<number>, f: (v: number) => string) => x.value === null ? `<b class="muted">${x.phase ? '未計算 <em>' + escapeHtml(x.phase) + '</em>' : '—'}</b>` : `<b>${f(x.value)}</b>`;
    const row = (label: string, html: string) => `<div class="row"><span>${label}</span>${html}</div>`;
    const ox = sample.rockOxides.value ?? {};
    const pending = (Object.entries(sample) as [string, Quantity<unknown>][]).filter(([, v]) => v && typeof v === 'object' && 'value' in v && v.value === null && v.phase);
    const LABEL: Record<string, string> = { plateId: 'プレートID', surfaceTemperature: '地表温度', airTemperature: '気温', pressure: '気圧', humidity: '湿度', wind: '風向・風速', precipitation: '降水量', groundwater: '地下水量', seaTemperature: '海水温', salinity: '塩分濃度', snowIce: '氷雪量', albedo: '反射率', minerals: '鉱物資源量', sediment: '堆積物量', crustThickness: '地殻の厚さ' };
    this.pointPanel.innerHTML = `
      <div class="point-head"><h3>📍 ${latlon(sample.lat, sample.lon)}</h3><button class="x" id="pClose">✕</button></div>
      ${row('標高', q(sample.elevation as Quantity<number>, metres))}
      ${row('地殻', `<b>${escapeHtml(sample.crustType.value ?? '—')}</b>`)}
      ${row('地殻の厚さ / 密度', `<b>${sample.crustThickness.value === null ? '—' : km(sample.crustThickness.value)} / ${num(sample.crustDensity.value ?? 0, 4)} kg/m³</b>`)}
      ${row('岩石の主成分', `<b>SiO₂ ${fixed(ox.SiO2 ?? 0)}%・Al₂O₃ ${fixed(ox.Al2O3 ?? 0)}%・FeO ${fixed(ox.FeO ?? 0)}%・MgO ${fixed(ox.MgO ?? 0)}%</b>`)}
      ${row('水深', q(sample.waterDepth as Quantity<number>, v => v > 0 ? metres(v) : '陸（0 m）'))}
      ${row('傾斜（セル間）', q(sample.slope as Quantity<number>, v => `${fixed(v, 2)}°`))}
      ${row('表層', `<b>${escapeHtml(sample.surfaceState.value ?? '')}</b>`)}
      ${row('セル / チャンク', `<b>#${sample.id} / #${sample.chunkId}　${num((sample.area.value ?? 0) / 1e6, 3)} km²</b>`)}
      <details><summary>まだ計算していない量（${pending.length}）</summary>${pending.map(([k, v]) => row(LABEL[k] ?? k, `<b class="muted">${escapeHtml(v.phase!)}</b>`)).join('')}</details>
      <details><summary>過去の変化</summary><p class="note">記録されているのは生成時（${fixed(record.snapshots[0]?.time ?? 0, 0)} 年）の状態のみです。時間の進行は Phase 1-2 から始まり、その後はここに推移が表示されます。</p></details>
      <button class="primary wide" id="pDescend">⬇️ この場所の地上へ</button>`;
    this.pointPanel.classList.remove('hidden');
    (this.pointPanel.querySelector('#pClose') as HTMLElement).onclick = () => { this.pointPanel.classList.add('hidden'); this.h.closePoint(); };
    (this.pointPanel.querySelector('#pDescend') as HTMLElement).onclick = () => this.h.descend();
    if (window.innerWidth < 700) { this.globalPanel.classList.add('hidden'); this.infoOpen = false; }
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
  /** 保存状態の表示。保存が完了していないときに「保存済み」と出さないよう、文言は statusText が決める */
  setSaveState(text: string, tone: 'ok' | 'warn' | 'busy' | 'muted') {
    this.saveChip.textContent = text;
    this.saveChip.className = `save-chip ${tone}`;
  }
  setPause(reason: string | null) {
    this.pauseBanner.classList.toggle('hidden', !reason);
    this.pauseBanner.textContent = reason ? '⏸ ' + reason : '';
  }
  setMode(m: MapMode) { this.mode = m; this.updateLegend(); }
  setDisplay(d: DisplaySettings) { this.display = d; }
}
