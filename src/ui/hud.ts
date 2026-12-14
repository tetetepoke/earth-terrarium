import { RESOURCE_KEYS, RESOURCE_NAMES } from '../sim/resources';
import { DAY } from '../sim/constants';
import type { CellSample, Quantity } from '../sim/api';
import type { HistoryEvent, WorldlineRecord } from '../sim/history';
import type { WorldState } from '../sim/world';
import { lifeCardEasy, lifeCardExpert, lifePointHtml, LIFE_SPECIES } from './life-ui';
import { PROTOCELL_CHANNEL, BIOMASS_CHANNEL, O2_CHANNEL, IRON_CHANNEL, BIF_CHANNEL, UV_CHANNEL, AEROBE_CHANNEL, DEEP_O2_CHANNEL, NO3_CHANNEL, O2FLUX_CHANNEL, PHOTO_CHANNEL, HABITAT_CHANNEL, DIVERSITY_CHANNEL, type PointChem } from '../life/engine';
import { openMicro, openTree } from './life-observe';
import type { MapMode } from '../render/palette';
import type { PerfStats } from '../render/planet-view';
import type { DisplaySettings } from '../render/terrain-sampler';
import { escapeHtml, fixed, km, latlon, metres, num, pct } from './format';
import { bindHelp, helpButton, loadExpert, saveExpert } from './help';
import type { SimState } from '../sim-client';
import { SPEEDS } from '../sim/simulation';
import { seasonOf } from '../sim/celestial';

export interface DepositAtPoint { name: string; key: string; masses: Record<string, number>; formed: number; last: number; depth: number }
export interface PointExtra { insolation: number; tide: number; velocity: { east: number; north: number } | null; deposits?: DepositAtPoint[] }

export interface HudHandlers {
  mode(m: MapMode): void;
  north(): void;
  overview(): void;
  save(): void;
  cloud(): void;
  exportFile(): void;
  importFile(file: File): void;
  /** Phase 2-11：時代アーカイブ（観察専用）を開く */
  importArchive(files: File[]): void;
  /** Phase 2-11：Dropbox の時代アーカイブ（PC 計算エンジンの保存先）を開く */
  archiveDropbox(): void;
  newPlanet(): void;
  display(d: DisplaySettings): void;
  descend(): void;
  closePoint(): void;
  lifeLambda(log10: number): void;
  lifeSpecies(s: number): void;
  lifeTree(): Promise<import('../life/biosphere').LineageRecord[] | null>;
  expertChanged(expert: boolean): void;
  speed(id: string | null): void;
  sunlight(v: boolean): void;
  history(): void;
  observe(): void;
  turbo(): void;
  pcEngine(): void;
  region(): void;
}

const GAS_SHORT: Record<string, string> = { N2: 'N₂', O2: 'O₂', CO2: 'CO₂', Ar: 'Ar', CH4: 'CH₄', H2: 'H₂', CO: 'CO', SO2: 'SO₂', NH3: 'NH₃', He: 'He', H2O: 'H₂O' };
const GAS_FRIENDLY: Record<string, string> = { N2: 'ちっ素', O2: '酸素', CO2: '二酸化炭素', Ar: 'アルゴン', CH4: 'メタン', H2: '水素', CO: '一酸化炭素', SO2: '二酸化硫黄', NH3: 'アンモニア', He: 'ヘリウム' };

/** 見え方の切り替え。かんたん表示では4つ、専門表示ではすべて */
const MODES: { id: MapMode; label: string; help: string; expertOnly?: boolean; legend: string; expertLegend: string }[] = [
  { id: 'normal', label: '🌍 いつもの', help: 'modeNormal', legend: '岩・砂・海・雲・氷・雪はすべて計算した量から（草や森はまだありません）。海が緑がかって見える所は微生物が多い所', expertLegend: '岩石の種類と標高から着色（植生なし）、白い海＝海氷、雲＝雲量、水の緑み＝バイオマス 10⁻¹⁴ → 1 mol C/m²（対数）' },
  { id: 'temperature', label: '🌡️ 気温', help: 'modeTemp', legend: '紫・青＝こおる寒さ　黄＝あたたかい　赤＝とても暑い', expertLegend: '地表温度 −50℃（紫）→ 0℃（水色）→ 15℃（黄）→ 30℃（橙）→ 50℃（赤）' },
  { id: 'rain', label: '🌧️ 雨', help: 'modeRain', legend: '茶色＝雨がほとんど降らない砂漠　緑＝ほどよく降る　青＝とても雨が多い', expertLegend: '年降水量（1年の移動平均）10 → 4000 mm/年（対数）' },
  { id: 'wind', label: '🌬️ 風', help: 'modeWind', legend: '矢印が風の吹く向き。黄色・赤ほど強い風', expertLegend: '地上風（気圧傾度・コリオリ・摩擦のつり合い）0 → 15 m/s、矢印は風下の向き' },
  { id: 'water', label: '💧 川と湖', help: 'modeWater', legend: '青い線＝川　水色＝湖　白＝雪や氷河　緑＝しめった土　茶＝かわいた土', expertLegend: '川の流量 30 → 30000 m³/s（対数）、湖の深さ、積雪＋氷河（水当量）、土壌の水分 0 → 150 mm' },
  { id: 'current', label: '🌊 海流', help: 'modeCurrent', legend: '矢印が海の水の流れる向き。明るい色ほど速い流れ', expertLegend: '風成循環の表層流（Stommel の式、輸送 ÷ 500 m）0 → 0.08 m/s' },
  { id: 'salinity', label: '🧂 塩分', help: 'modeSalinity', expertOnly: true, legend: '', expertLegend: '海面の塩分 32（水色）→ 38 psu（赤）' },
  { id: 'erosion', label: '🏜️ 削れる・たまる', help: 'erosion', legend: '赤＝川や斜面で大地が削られている所　黄＝岩くずがたまった所（三角州・大陸棚・湖の底）', expertLegend: '侵食の速さ 0.005 → 0.5 mm/年（赤）、堆積物の厚さ 10 → 2000 m（黄）。地質の速さでだけ計算' },
  { id: 'resources', label: '⛏️ 資源', help: 'resources', legend: '色＝鉱床ができやすい場所（オレンジ＝銅　黄＝金・すず　白＝塩　赤茶＝アルミ）　宝石＝できた鉱床（青緑＝海底の熱水）', expertLegend: '有望度 0.25 → 0.7 で色が濃くなる（最も高い種類の色）。量は計算しない' },
  { id: 'organics', label: '🧬 有機物', help: 'organics', legend: '緑が濃いほど有機物（生命の材料になる炭素の化合物）が多い　※生き物ではありません', expertLegend: '有機物の炭素の濃さ 10⁻¹² → 10⁻² mol/L（対数）' },
  { id: 'reactions', label: '⚗️ 化学反応', help: 'reactions', legend: '黄色いほど化学反応がさかん', expertLegend: '反応の量 10⁻¹² → 10⁻² mol/m²/年（対数）：ストレッカー・ホルモース・HCN の重合・ヌクレオチド・ペプチド・RNA' },
  { id: 'origin', label: '🌱 生命誕生の候補', help: 'origin', legend: 'ピンクほど、生命の起源の仮説の条件がそろっている（仮説の目安で、確率ではありません）', expertLegend: '7つの仮説のそろい具合の最大（0 → 1）' },
  { id: 'molecules', label: '🔬 分子の分布', help: 'molecules', expertOnly: true, legend: '白いほど、選んだ分子が濃い', expertLegend: '選んだ分子の濃さ 10⁻¹⁴ → 10⁻² mol/L（対数）。分子は「分子の分布」の説明から選べます' },
  { id: 'biomass', label: '🦠 生命の分布', help: 'biosphere', legend: '緑が濃いほど、生命（自己複製系・原始細胞）が多い　地点をタップすると、そこにいる生命を観察できます', expertLegend: 'バイオマスの炭素 10⁻¹⁴ → 1 mol C/m²（対数）' },
  { id: 'habitat', label: '🪨 生息域', help: 'biosphere', legend: '生命がいちばん多い場所　黄緑＝表層の水（光の届く浅い水・陸の水）　青＝深い海　茶＝海の底の泥（堆積物）　色が濃いほど、その場所に集中している　灰色＝生命がいない', expertLegend: '3層（表層 0〜200 m・深層・堆積物）のバイオマスのうち最大の層、濃さ＝その層の割合 1/3 → 1（計算結果そのもの）' },
  { id: 'diversity', label: '🌈 系統の多様さ', help: 'biosphere', legend: '黄色いほど、いろいろな系統（なかまのまとまり）が同じくらいずつ住んでいる　紫＝少ない系統が大部分　灰色＝生命がいない', expertLegend: '実効の系統数 N₁ = exp(シャノン指数)（Hill 1973）、セルの3層のバイオマスの和から 1 → 32 以上（log₂）' },
  { id: 'aerobe', label: '🫁 酸素を使う生命', help: 'oxygen', legend: '水色＝酸素を使う・酸素に耐える生命が多い　紫＝酸素を嫌う（嫌気性の）生命が多い　灰色＝生命がいない', expertLegend: 'バイオマスのうち好気性（好気呼吸・酸素への耐性 0.5 以上）の割合 0 → 1' },
  { id: 'o2flux', label: '⚖️ 酸素の生成と消費', help: 'oxygen', legend: '緑＝光合成で酸素が多くつくられている所　紫＝呼吸・鉄の酸化などで酸素が多く使われている所　灰色＝どちらも少ない', expertLegend: 'セルごとの（生成 − 消費）mol O₂/m²/年。色の濃さは |生成 − 消費| 10⁻⁶ → 1（対数）、白に近いほど釣り合っている' },
  { id: 'photo', label: '🌿 光合成の生物', help: 'oxygen', legend: '緑が濃いほど光合成の生物が多い。黄緑＝酸素を出す光合成、深緑＝酸素を出さない光合成が多い', expertLegend: '表層の光合成の生物のバイオマス 10⁻⁶ → 1 mol C/m²（対数）、色は酸素発生型の割合' },
  { id: 'oxygen', label: '🫧 水の酸素', help: 'oxygen', legend: '青いほど、水に酸素が溶けている', expertLegend: '溶けた O₂ 10⁻⁹ → 10⁻³ mol/L（対数）。現在の海の表層 約 2×10⁻⁴' },
  { id: 'deepO2', label: '🌊 深い海の酸素', help: 'ocean3', legend: '青いほど、深い海（水深200 m より下）に酸素がある　黒っぽい＝酸素の無い深い海　色なし＝浅い海・陸', expertLegend: '深層の溶けた O₂ 10⁻⁹ → 10⁻³ mol/L（対数）。現在の深層 約 1.5×10⁻⁴' },
  { id: 'nitrate', label: '🧪 海の硝酸', help: 'nitrogen', legend: '黄緑が濃いほど、海に硝酸（窒素の栄養）がある。硝酸は酸素を使う微生物（硝化）がつくる', expertLegend: '表層＋深層の硝酸 10⁻¹⁰ → 10⁻⁴ mol/L（対数）。現在の深層 約 3×10⁻⁵' },
  { id: 'iron', label: '🟠 水の鉄', help: 'iron', legend: 'オレンジが濃いほど、水に鉄（二価鉄）が溶けている', expertLegend: '溶けた Fe²⁺ 10⁻⁹ → 10⁻³ mol/L（対数）' },
  { id: 'bif', label: '🟥 酸化鉄の地層', help: 'iron', legend: '赤いほど、酸化鉄（さび）が海の底にたまった（縞状鉄鉱層のもと）', expertLegend: '埋没した酸化鉄の累計 10⁻² → 10⁵ mol Fe/m²（対数）' },
  { id: 'uv', label: '☀️ 紫外線', help: 'oxygen', legend: '紫が濃いほど、地表に届く紫外線が強い（酸素からできるオゾンが紫外線を弱める）', expertLegend: '地表の紫外線（200〜300 nm）0 → 15 W/m²（水の中は深さ平均）' },
  { id: 'protocells', label: '🫧 原始細胞', help: 'protocells', legend: '水色ほど、脂肪酸の膜の小さな袋（原始細胞のもと）ができやすい　緑の点＝最初の自己複製系がいる場所（仮説のモデル）', expertLegend: '原始細胞のできやすさ 10⁻¹² → 1（対数）。緑＝自己複製系が生まれたセル' },
  { id: 'disasters', label: '🚨 災害', help: 'disasters', legend: '赤＝津波が来た海岸　オレンジ＝噴火・衝突　茶＝干ばつ　青＝洪水', expertLegend: '直近の津波の高さ 0.3 → 5 m、干ばつの強さ、洪水（流量 ÷ 平年 2 → 6）、噴火・衝突の印（30日で薄れる）' },
  { id: 'pressure', label: '🌀 気圧', help: 'modePressure', expertOnly: true, legend: '', expertLegend: '海面更正気圧の偏差 −12（青・低気圧）→ +12 hPa（赤・高気圧）' },
  { id: 'plates', label: '🧩 プレート', help: 'modePlates', legend: '色ごとに別のプレート（大地のかたまり）。境目で山や火山ができます', expertLegend: 'プレート番号ごとの色（境界：海嶺・沈み込み帯・トランスフォーム断層）' },
  { id: 'landform', label: '🏔️ 地形の分類', help: 'modePlates', legend: '茶＝山脈　薄茶＝高原　黄土＝丘陵　黄緑＝平野　赤＝火山帯　薄紫＝地溝　黄＝三角州　水色＝大陸棚　青＝大陸斜面　紺＝深海平原　黒紺＝海溝　朱＝海嶺', expertLegend: '地質・水の計算結果から分類（標高・水深・傾斜・境界の種類と役割・火山弧の生産・地殻の厚さの変化・堆積物の厚さ・川の流量の上位10%）。境目は表示の目安（Phase 2-11、SIMULATION_MODELS §36.6）' },
  { id: 'tectonics', label: '🔁 沈み込みと還流', help: 'modePlates', legend: '白い矢印＝プレートの動く向き　赤＝プレートが離れる（海嶺）　青＝沈み込む側　ピンク＝上にのる側（火山弧）　黄＝大陸どうしの衝突　緑＝すれちがう　紫＝地殻がマントルへ戻る所　茶＝山脈ができている所', expertLegend: '境界の種類（相対速度から）、近づく境界の役割（浮力を持つ地殻の厚さ：Cloos 1993）、マントルへ戻る地殻 10⁻⁶ → 10⁻² m/年（紫）、地殻の厚さの変化 ±3×10⁻⁴ m/年（茶・水色）。矢印はプレートの速度（Phase 2-8）' },
  { id: 'geology', label: '🌋 火山と地震', help: 'modeGeology', legend: '赤＝火山が活発な所　黄＝地震が多い所', expertLegend: '赤：火山の活動度　黄：地震モーメント率 10¹⁷〜10²⁰ N·m/年' },
  { id: 'insolation', label: '☀️ 日ざし', help: 'modeSun', legend: '明るいほど太陽の光が強い（暗い所は夜）', expertLegend: '大気上端の瞬間日射量 0 → 1200 W/m²' },
  { id: 'elevation', label: '⛰️ 高さ', help: 'modeElevation', legend: '青いほど深い海、白いほど高い山', expertLegend: '標高（海面基準）深海 → 浅海 → 低地 → 高地' },
  { id: 'crust', label: '🪨 地面の種類', help: 'modeCrust', legend: 'だいだい色＝陸のもとの軽い岩、青＝海の底の重い岩', expertLegend: '海洋地殻（玄武岩質）→ 大陸地殻（花崗岩〜安山岩質）' },
  { id: 'depth', label: '🌊 海の深さ', help: 'modeDepth', legend: '濃い青ほど深い海（陸は灰色）', expertLegend: '水深 0 → 7000 m' },
  { id: 'crustAge', label: '🕰️ 海底の年齢', help: 'modeAge', expertOnly: true, legend: '', expertLegend: '海洋地殻の年齢 0（赤・海嶺）→ 180 Myr（青）、灰色は大陸地殻' },
  { id: 'rock', label: '🧱 岩石の種類', help: 'modeRock', expertOnly: true, legend: '', expertLegend: '灰紫：玄武岩　橙：大陸地殻　赤：火山弧の安山岩　紫：変成岩（衝突帯）' },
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
  private saveChip!: HTMLElement;
  private pauseBanner!: HTMLElement;
  private mode: MapMode = 'normal';
  private last: { w: WorldState; r: WorldlineRecord } | null = null;
  /** 専門表示（数値・科学用語・式）。端末に記憶し、メニューで切り替える */
  expert = loadExpert();
  /** 昼と夜を太陽の光で表示したいか（速すぎるときは自動で観察用の光になる） */
  sunlightWanted = true;
  private speed: string | null = null;
  private lastSpeed = 'x1000';
  private lastState: SimState | null = null;
  /** 最近の大きな地震（新しい順、最大5件） */
  private recent: HistoryEvent[] = [];
  private disasterLog: HistoryEvent[] = [];
  private modeBanner!: HTMLElement;

  constructor(private root: HTMLElement, private h: HudHandlers, private display: DisplaySettings) {
    root.innerHTML = `
      <div class="timebar" id="timebar">
        <button class="play" id="tPlay" aria-label="一時停止／再開">⏸</button>
        <div class="speeds" id="speeds">${SPEEDS.map(sp => `<button data-speed="${sp.id}">${speedLabel(sp.id)}</button>`).join('')}</div>
        ${helpButton('timeSpeed')}
      </div>
      <div class="clock" id="clock"></div>
      <div class="topbar">
        <div class="logo"><span class="logo-earth">EARTH</span><span class="logo-terr">TERRARIUM</span><small class="expert-only">Phase 2-11（開発中）· 地殻の収支・窒素と炭素 <i id="build"></i></small></div>
      </div>
      <button class="save-chip muted" id="saveChip">☁️ 確認中…</button>
      <div class="pause-banner hidden" id="pauseBanner"></div>
      <div class="mode-banner hidden" id="modeBanner"></div>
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
        <button id="tHistory" aria-label="地球の歴史">📜</button>
        <button id="tCloud" aria-label="Dropbox 保存">☁️</button>
        <button id="tSave" aria-label="Dropbox に保存">💾</button>
        <button id="tMenu" aria-label="メニュー">☰</button>
      </div>
      <div class="menu hidden" id="menu">
        <button id="mNew">🪐 新しい惑星をつくる</button>
        <button id="mCloud">☁️ Dropbox（保存・読み込み）</button>
        <button id="mObserve">👀 観察モード（計算中の地球を見る）</button>
        <button id="mTurbo">🚀 高速計算モード（3D を止めて速く）</button>
        <button id="mPc">💻 パソコンで計算する</button>
        <button id="mExpert"></button>
        <button id="mSun"></button>
        <button id="mExport">📤 惑星をファイルに保存</button>
        <label class="as-btn">📥 ファイルから惑星を読み込む<input type="file" id="mImport" accept=".json,application/json" hidden></label>
        <button id="mArchiveDbx">🗂️ Dropbox の時代アーカイブを見る（観察専用）</button>
        <label class="as-btn">🗂️ 時代アーカイブのファイルを開く（観察専用）<input type="file" id="mArchive" accept=".json,application/json" multiple hidden></label>
        <button id="mPerf" class="expert-only">📈 処理速度を表示</button>
      </div>
      <div class="toast hidden" id="toast"></div>
      <div class="loading hidden" id="loading"><div class="spinner"></div><p id="loadingText">惑星が生まれています…</p><button class="loading-cancel hidden" id="loadingCancel">読み込みを中止</button></div>`;
    const $ = (id: string) => root.querySelector('#' + id) as HTMLElement;
    $('build').textContent = __BUILD__;
    this.globalPanel = $('global'); this.pointPanel = $('point'); this.perf = $('perf'); this.displayPanel = $('displayPanel');
    this.legend = $('legend'); this.toastEl = $('toast'); this.loading = $('loading');
    bindHelp(root, () => this.expert);
    $('infoToggle').onclick = () => { this.globalPanel.classList.toggle('hidden'); this.closeOthers(this.globalPanel); if (this.last) this.updateGlobal(this.last.w, this.last.r); };
    root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b => b.onclick = () => {
      this.mode = b.dataset.mode as MapMode;
      root.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b));
      this.updateLegend();
      h.mode(this.mode);
      // 生命の表示の4番目の量：原始細胞のモードでは原始細胞、それ以外は選んだ分子
      const ch: Partial<Record<MapMode, number>> = { normal: BIOMASS_CHANNEL, protocells: PROTOCELL_CHANNEL, biomass: BIOMASS_CHANNEL, oxygen: O2_CHANNEL, iron: IRON_CHANNEL, bif: BIF_CHANNEL, uv: UV_CHANNEL, aerobe: AEROBE_CHANNEL, deepO2: DEEP_O2_CHANNEL, nitrate: NO3_CHANNEL, o2flux: O2FLUX_CHANNEL, photo: PHOTO_CHANNEL, habitat: HABITAT_CHANNEL, diversity: DIVERSITY_CHANNEL };
      h.lifeSpecies(ch[this.mode] ?? this.lifeSel);
    });
    $('modeHelp').onclick = e => { e.stopPropagation(); import('./help').then(m => m.showHelp(MODES.find(x => x.id === this.mode)!.help, this.expert)); };
    $('tNorth').onclick = () => h.north();
    $('tOverview').onclick = () => h.overview();
    $('tSave').onclick = () => h.save();
    $('tCloud').onclick = () => h.cloud();
    $('saveChip').onclick = () => h.cloud();
    this.saveChip = $('saveChip'); this.pauseBanner = $('pauseBanner');
    $('tDisplay').onclick = () => { this.renderDisplay(); this.displayPanel.classList.toggle('hidden'); this.closeOthers(this.displayPanel); };
    const menu = $('menu');
    $('tMenu').onclick = () => menu.classList.toggle('hidden');
    $('mNew').onclick = () => { menu.classList.add('hidden'); h.newPlanet(); };
    $('mExpert').onclick = () => { menu.classList.add('hidden'); this.setExpert(!this.expert); };
    $('mCloud').onclick = () => { menu.classList.add('hidden'); h.cloud(); };
    $('mObserve').onclick = () => { menu.classList.add('hidden'); h.observe(); };
    $('mTurbo').onclick = () => { menu.classList.add('hidden'); h.turbo(); };
    $('mPc').onclick = () => { menu.classList.add('hidden'); h.pcEngine(); };
    $('tHistory').onclick = () => h.history();
    this.modeBanner = $('modeBanner');
    $('mExport').onclick = () => { menu.classList.add('hidden'); h.exportFile(); };
    ($('mImport') as HTMLInputElement).onchange = e => { const f = (e.target as HTMLInputElement).files?.[0]; menu.classList.add('hidden'); if (f) h.importFile(f); };
    $('mArchiveDbx').onclick = () => { menu.classList.add('hidden'); h.archiveDropbox(); };
    ($('mArchive') as HTMLInputElement).onchange = e => { const fs = [...((e.target as HTMLInputElement).files ?? [])]; menu.classList.add('hidden'); if (fs.length) h.importArchive(fs); };
    $('mPerf').onclick = () => { menu.classList.add('hidden'); this.perf.classList.toggle('hidden'); };
    $('mSun').onclick = () => { menu.classList.add('hidden'); this.sunlightWanted = !this.sunlightWanted; this.updateSunLabel(); h.sunlight(this.sunlightWanted && (this.speed === null || this.speed.startsWith('x'))); };
    $('tPlay').onclick = () => h.speed(this.speed ? null : this.lastSpeed);
    root.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach(b => b.onclick = () => h.speed(b.dataset.speed!));
    this.updateSunLabel();
    this.applyExpert();
  }

  private updateSunLabel() { (this.root.querySelector('#mSun') as HTMLElement).textContent = this.sunlightWanted ? '🌗 昼と夜を表示しない' : '🌗 昼と夜を表示する'; }

  /** 📜 地球の歴史（Visual Phase 1 のタイムラインから） */
  historyOpen() { this.h.history(); }

  setSpeed(id: string | null) {
    this.speed = id;
    if (id) this.lastSpeed = id;
    (this.root.querySelector('#tPlay') as HTMLElement).textContent = id ? '⏸' : '▶️';
    this.root.querySelectorAll('[data-speed]').forEach(b => b.classList.toggle('on', (b as HTMLElement).dataset.speed === id));
  }

  noteEvents(events: HistoryEvent[]) {
    for (const e of events) if (e.kind === 'earthquake') this.recent.unshift(e);
    this.recent = this.recent.sort((a, b) => b.time - a.time).slice(0, 5);
    for (const e of events) if (DISASTER_KINDS.includes(e.kind) && (e.kind !== 'earthquake' || (e.magnitude ?? 0) >= 7.5)) this.disasterLog.unshift(e);
    this.disasterLog = this.disasterLog.slice(0, 6);
  }

  /** 時計（何年目・季節・何日目、実際の速さ） */
  updateTime(s: SimState, w: WorldState) {
    this.lastState = s; if (s.lifeStats) this.lifeStats = s.lifeStats; if (s.oxygen) this.oxygen = s.oxygen;
    const d = w.derived;
    const year = Math.floor(s.t / d.orbitalPeriod) + 1;
    const geoTier = SPEEDS.find(x => x.id === s.speed)?.geo;
    const solarDay = Math.abs(d.solarDay);
    const day = Number.isFinite(solarDay) && solarDay > 0 ? Math.floor((s.t % d.orbitalPeriod) / solarDay) + 1 : 0;
    const season = seasonOf(s.solarLongitude);
    const tier = SPEEDS.find(x => x.id === s.speed);
    const slow = tier && s.actualRate > 0 && s.actualRate < tier.rate * 0.8;
    const rate = this.expert ? `実際 ×${num(s.actualRate, 3)}` : slow ? `🐢 計算がおいつかず、実際は ${rateWords(s.actualRate)}` : '';
    const body = geoTier || year > 10000 ? `🗓️ <b>${yearWords(year)}目</b>　${geoTier ? '🌍 大地が動いています' : `${season.icon} 北半球は${season.name}`}` : `🗓️ <b>${year.toLocaleString()}年目</b>　${season.icon} 北半球は${season.name}　${day ? `${day}日目` : ''}`;
    (this.root.querySelector('#clock') as HTMLElement).innerHTML = `${body}${!s.speed ? '　⏸ 止まっています' : ''}${rate ? `<small>${rate}</small>` : ''}`;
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
    if (m.id === 'molecules') {
      const sel = document.createElement('select');
      sel.innerHTML = LIFE_SPECIES.map(([, ja], i) => `<option value="${i}" ${i === this.lifeSel ? 'selected' : ''}>${ja}</option>`).join('');
      sel.onchange = () => { this.lifeSel = Number(sel.value); this.h.lifeSpecies(this.lifeSel); };
      this.legend.append(' ', sel);
    }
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

  updateGlobal(w: WorldState, record: WorldlineRecord, s?: SimState) {
    this.last = { w, r: record };
    if (s) { this.lastState = s; if (s.lifeStats) this.lifeStats = s.lifeStats; if (s.oxygen) this.oxygen = s.oxygen; }
    if (this.globalPanel.classList.contains('hidden') && s) return;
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
      ${this.lastState ? `${row('🌡️', 'みんなの平均気温', `${Math.round(this.lastState.stats.mean - 273.15)}℃`, 'modeTemp')}${row('🔥', 'いちばん暑い所', `${Math.round(this.lastState.stats.max - 273.15)}℃`)}${row('🧊', 'いちばん寒い所', `${Math.round(this.lastState.stats.min - 273.15)}℃`)}${w.seaLevel !== null ? row('❄️', 'こおった海', `海の ${Math.round(this.lastState.stats.iceFraction * 100)}%`, 'iceInfo') : ''}` : ''}
      ${this.lastState?.atmStats ? (this.lastState.atmStats.moistActive ? `${row('🌧️', '雨の量（平均）', `1年に ${Math.round(this.lastState.atmStats.precipitation).toLocaleString()} mm`, 'modeRain')}${row('☁️', '雲が空をおおう割合', `${Math.round(this.lastState.atmStats.cloud * 100)}%`, 'cloud')}${row('🌬️', '風の強さ（平均）', `${fixed(this.lastState.atmStats.wind, 1)} m/秒`, 'modeWind')}` : row('🌫️', '雨', 'まだ降りません（熱い水蒸気の空）', 'modeRain')) : ''}
      ${this.lastState?.hydroStats && this.lastState.atmStats?.moistActive ? `${row('🏞️', 'いちばん大きな川', `1秒に ${Math.round(this.lastState.hydroStats.maxDischarge).toLocaleString()} トンの水`, 'modeWater')}${row('🏔️', '雪や氷でおおわれた陸', `陸の ${Math.round(this.lastState.hydroStats.snowArea / Math.max(1, w.stats.landArea) * 100)}%`, 'snow')}${row('🌊', '海面の高さの変化', `${this.lastState.hydroStats.seaLevelChange >= 0 ? '+' : ''}${fixed(this.lastState.hydroStats.seaLevelChange, 2)} m`, 'seaLevel')}` : ''}
      ${this.disasterLog.length ? row('🚨', '最近の災害', disasterWords(this.disasterLog[0]), 'disasters') : ''}
      ${(this.lastState?.disasterStats?.aerosol ?? 0) > 0.01 ? row('🌋', '火山の灰・ちり', `空がかすんで少し寒くなっています（日ざしが ${Math.round(-this.lastState!.disasterStats.forcing)} W/m² 弱い）`, 'disasters') : ''}
      ${(this.lastState?.mineralStats?.deposits ?? 0) > 0 ? row('⛏️', 'できた鉱床', `${this.lastState!.mineralStats.deposits.toLocaleString()} か所（銅 ${tonWords(this.lastState!.mineralStats.oreTotals.Cu ?? 0)}・金 ${tonWords(this.lastState!.mineralStats.oreTotals.Au ?? 0)}）`, 'minerals') : ''}
      ${this.lastState?.chemStats ? row('🫧', '空気の二酸化炭素', co2Words(this.lastState.chemStats), 'co2') : ''}
      ${lifeCardEasy(this.lifeStats, row)}
      ${this.lastState?.oceanStats?.active ? row('🌊', '大きな海流のうず', `いちばん強いうずで 1秒に約${Math.round(Math.max(this.lastState.oceanStats.gyreMax, -this.lastState.oceanStats.gyreMin) * 100).toLocaleString()}万トンの水`, 'modeCurrent') : ''}
      ${this.lastState?.geo ? `${row('🧩', '大地のかたまり（プレート）', `${this.lastState.geo.plates} 枚`, 'modePlates')}${row('🌋', '活発な火山', `${countAbove(w.volcanism, 0.6)} か所`, 'modeGeology')}${row('⛰️', 'いちばん高い山', `${Math.round(s.maxElevation).toLocaleString()} m`, 'modeElevation')}${this.recent[0] ? row('📳', '最近の大きな地震', `M${fixed(this.recent[0].magnitude ?? 0, 1)}`, 'quake') : ''}` : ''}
      ${row('🪶', '重さ（重力）', `地球の ${fixed(d.gravity / 9.82, 2)} 倍`, 'planetMass')}
      ${row('☀️', 'とどく太陽の光', `地球の ${fixed(d.meanInsolation / 1361, 2)} 倍`, 'sun')}
      ${row('🌫️', '空気が押す力', `地球の ${fixed(d.surfacePressure / 101325, d.surfacePressure > 1e6 ? 0 : 2)} 倍`, 'air')}
      ${row('🫧', '空気のおもな成分', gases, 'gas')}
      ${row('🌀', '1日', Number.isFinite(d.solarDay) && d.solarDay > 0 ? `${fixed(d.solarDay / 3600, 1)} 時間` : '—', 'day')}
      ${row('📅', '1年', `${fixed(d.orbitalPeriod / DAY, 0)} 日`, 'distance')}
      <p class="note">⏳ 昼と夜・季節・気温・大地の動き（プレート・火山・地震）・風・雲・雨・川・湖・雪・氷河・海流・空気の二酸化炭素（火山と岩の風化）・地震や噴火などの災害が計算されて動いています。「🌧️ 雨」「🌬️ 風」「💧 川と湖」「🌊 海流」で、砂漠や風の向き、川や海の流れを見られます。生き物はまだいません。「🧬 有機物」「⚗️ 化学反応」「🌱 生命誕生の候補」で、生命の材料になる分子の化学（Phase 2-1）を見られます。</p>`;
  }

  private expertGlobal(w: WorldState, record: WorldlineRecord) {
    const d = w.derived, s = w.stats, p = w.params;
    const comp = Object.entries(p.atmosphereComposition).sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([g, x]) => `${GAS_SHORT[g] ?? g} ${x >= 0.01 ? fixed(x * 100, 1) : num(x * 100, 2)}%`).join('　');
    const nc = (label: string, phase: string) => `<div class="row muted"><span>${label}</span><b>🚧 じゅんび中 <em>${phase}</em></b></div>`;
    const row = (label: string, v: string, help?: string) => `<div class="row"><span>${label}${help ? helpButton(help) : ''}</span><b>${v}</b></div>`;
    this.globalPanel.innerHTML = `
      <h3>📊 惑星の状態 <small>専門表示</small></h3>
      ${row('経過年数', `${num(w.simTime, 4)} 年`)}
      ${row('半径 / 表面重力', `${num(p.planetRadius / 1000, 5)} km / ${fixed(d.gravity, 2)} m/s²`, 'planetRadius')}
      ${row('平均日射量 S̄', `${fixed(d.meanInsolation, 0)} W/m²`, 'sun')}
      ${row('放射平衡温度 T_e（温室効果なし）', `${fixed(d.equilibriumTemperature, 0)} K`, 'albedo')}
      ${this.lastState ? `${row('地表温度 平均 / 最高 / 最低', `${fixed(this.lastState.stats.mean, 1)} / ${fixed(this.lastState.stats.max, 0)} / ${fixed(this.lastState.stats.min, 0)} K`, 'modeTemp')}
      ${row('海氷の面積率', pct(this.lastState.stats.iceFraction), 'iceInfo')}
      ${row('吸収日射 / 外向き放射 / 内部熱', `${num(this.lastState.audit.absorbed / w.stats.totalArea, 4)} / ${num(this.lastState.audit.emitted / w.stats.totalArea, 4)} / ${num(this.lastState.audit.geothermal / w.stats.totalArea, 3)} W/m²`, 'energy')}
      ${row('蓄熱の変化率', `${num(this.lastState.audit.storageRate / w.stats.totalArea, 3)} W/m²`, 'energy')}
      ${row('エネルギー収支の誤差（相対）', num(this.lastState.audit.relativeError, 2), 'energy')}
      ${row('太陽の赤緯 / 太陽定数', `${fixed(this.lastState.declination * 180 / Math.PI, 2)}° / ${fixed(this.lastState.flux, 1)} W/m²`, 'tilt')}
      ${row('熱の反復（共役勾配）/ 実際の速さ', `${this.lastState.sweeps} 回 / ×${num(this.lastState.actualRate, 3)}`)}` : ''}
      ${row('温室効果 τ（灰色大気）', `${fixed(p.greenhouseOpticalDepth, 3)}`, 'greenhouse')}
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
      ${this.lastState?.geo ? (() => { const g = this.lastState!.geo, b = g.budget, T = Math.max(1, b.time);
        return `${row('内部熱流量', `${num(g.heatFlow / 1e12, 3)} TW`, 'internalHeatFlow')}
      ${row('プレート / 活動中の火山', `${g.plates} 枚 / ${countAbove(w.volcanism, 0.6)} か所`, 'modePlates')}
      ${row('海嶺での生成 / 沈み込み（平均）', `${num(b.created / T / 1e9, 3)} / ${num(b.subducted / T / 1e9, 3)} km³/年`, 'plates')}
      ${row('火山弧での大陸地殻の生成', `${num(b.arc / T / 1e9, 3)} km³/年`, 'volcano')}
      ${row('海嶺の拡大面積（直近）', `${num(g.last.ridgeArea / Math.max(1, (SPEEDS.find(x => x.id === this.speed)?.dt ?? 1) / 3.15576e7) / 1e6, 3)} km²/年`, 'plates')}
      ${row('地質の経過時間', `${num(b.time / 1e6, 4)} 百万年（${b.steps} ステップ）`)}
      ${this.recent.map(e => row(`地震 ${num(e.time, 4)} 年`, `M${fixed(e.magnitude ?? 0, 1)}　${e.location ? latlon(e.location.lat, e.location.lon) : ''}`, 'quake')).join('')}`; })() : nc('火山活動', '時間を進めると計算')}
      ${this.lastState?.atmStats ? (() => { const a = this.lastState!.atmStats, c = a.circulation, b = a.budget, T = Math.max(1, b.time);
        return a.moistActive ? `${row('全球の降水量（1年平均）', `${num(a.precipitation, 4)} mm/年`, 'modeRain')}
      ${row('雲量 / 水蒸気量（平均）', `${pct(a.cloud)} / ${num(a.vapor, 3)} kg/m²`, 'cloud')}
      ${row('平均風速 / 移流の小刻み', `${fixed(a.wind, 2)} m/s / ${a.substeps} 回`, 'modeWind')}
      ${row('熱帯収束帯 / ハドレー循環の幅', `${fixed(c.itcz, 1)}° / ±${fixed(c.hadley, 1)}°（Held & Hou）`, 'modePressure')}
      ${row('蒸発 / 降水 / 川で海へ（累計の平均）', `${num(b.evaporation / T / w.stats.totalArea * 86400, 3)} / ${num(b.precipitation / T / w.stats.totalArea * 86400, 3)} / ${num(b.runoff / T / w.stats.totalArea * 86400, 3)} mm/日`, 'rain')}` : row('水の循環', '未計算（水蒸気が大気の5%以上：薄い水蒸気の近似が成り立たない）', 'rain'); })() : ''}
      ${this.lastState?.hydroStats ? (() => { const h = this.lastState!.hydroStats, b = h.budget;
        return `${row('積雪 / 氷河・氷床（水当量）', `${num(h.snow, 3)} / ${num(h.ice, 3)} kg`, 'snow')}
      ${row('湖 / 地下水 / 土壌の水', `${num(h.lake, 3)} / ${num(h.groundwater, 3)} / ${num(h.soil, 3)} kg`, 'modeWater')}
      ${row('最大の川の流量', `${num(h.maxDischarge, 3)} m³/s`, 'modeWater')}
      ${row('海面の変化（陸の水の増減による）', `${fixed(h.seaLevelChange, 3)} m（海岸線の再計算 ${b.refills} 回）`, 'seaLevel')}
      ${row('川で海へ / 氷河の分離（累計）', `${num(b.toOcean, 3)} / ${num(b.calving, 3)} kg`, 'modeWater')}`; })() : ''}
      ${this.lastState?.chemStats ? (() => { const c = this.lastState!.chemStats;
        const comp = Object.entries(c.composition).filter(([, x]) => x > 1e-6).sort((a, b) => b[1] - a[1]).map(([g, x]) => `${g} ${x >= 0.01 ? (x * 100).toFixed(1) + '%' : (x * 1e6).toFixed(0) + ' ppm'}`).join('・');
        return `${row('CO₂（分圧 / モル分率）', `${num(c.pCO2, 3)} Pa / ${c.co2Ppm >= 1e4 ? (c.co2Ppm / 1e4).toFixed(1) + '%' : num(c.co2Ppm, 4) + ' ppm'}`, 'co2')}
      ${row('火山からの放出 / ケイ酸塩の風化', `${fixed(c.outgassing / 1e12, 3)} / ${fixed(c.weathering / 1e12, 3)} Gt CO₂/年`, 'weathering')}
      ${row('天体衝突の頻度（現在の何倍）', `${num(c.photo.impactFlux, 3)} 倍（月のクレーターの年代学）`, 'disasters')}
      ${c.photo.active ? row('光化学：H₂ の放出 / 宇宙への散逸', `${num(c.photo.h2Source, 3)} / ${num(c.photo.h2Escape, 3)} mol/年（CH₄ の生物なしの平衡 ${num(c.photo.ch4Equilibrium * 1e6, 2)} ppm。大気の CH₄ は初期条件を保つ仮定）`, 'gas') : row('光化学', '酸素のある大気・マグマの惑星では計算しない', 'gas')}
      ${row('CO₂ の放射強制力 / 温室効果 τ', `${fixed(c.forcing, 2)} W/m² / ${fixed(c.tau, 3)}`, 'co2')}
      ${row('乾燥大気の組成', comp, 'co2')}
      ${row('地表気圧 / 大気にある炭素の割合', `${num(c.surfacePressure / 1e5, 4)} bar / ${pct(c.share)}`, 'co2')}`; })() : ''}
      ${this.land ? row('🌍 陸の面積 / 大陸性の地殻の面積（堆積物を除く）', `${pct(this.land.landFraction)} / ${pct(this.land.continentalArea)}（陸の平均の高さ ${fixed(this.land.meanLandHeight, 0)} m・大陸の地殻の厚さ ${fixed(this.land.continentalThickness / 1000, 1)} km。現在の地球：陸 29%・840 m）`, 'crust') : ''}
      ${this.oxygen ? (() => { const o = this.oxygen!; const g = (v: number) => num(v, 3);
        const wSum = o.water.respiration + o.water.nitrification + o.water.ironOxidation + o.water.sulfideOxidation;
        const aSum = o.air.methane + o.air.hydrogen + o.air.organicWeathering + o.air.pyriteWeathering + o.air.ironWeathering;
        return `${row('🫧 O₂ の生成（光合成）', `${g(o.production)} mol/年`, 'oxygen')}
      ${row('🫧 O₂ の消費（水の中：呼吸 / 硝化 / 鉄 / 硫化物）', `${g(wSum)}（${g(o.water.respiration)} / ${g(o.water.nitrification)} / ${g(o.water.ironOxidation)} / ${g(o.water.sulfideOxidation)}） mol/年`, 'oxygen')}
      ${row('🫧 O₂ の消費（大気：メタン / 水素 / 有機物・黄鉄鉱・鉄の風化）', `${g(aSum)}（${g(o.air.methane)} / ${g(o.air.hydrogen)} / ${g(o.air.organicWeathering)}・${g(o.air.pyriteWeathering)}・${g(o.air.ironWeathering)}） mol/年`, 'oxygen')}
      ${row('🫧 酸化の源（有機炭素の埋没 / 水素の散逸）', `${g(o.sources.organicBurial)} / ${g(o.sources.hydrogenEscape)} mol O₂/年（還元的な火山ガス H₂ ${g(o.reductants.volcanicH2)} mol/年）`, 'oxygen')}
      ${row('🫧 O₂ のたまり（大気 / 海）', `${g(o.reservoirs.atmosphere)} / ${g(o.reservoirs.ocean)} mol（大気の ${o.atmosphericFraction >= 1e-3 ? (o.atmosphericFraction * 100).toFixed(2) + '%' : num(o.atmosphericFraction, 2)}）`, 'oxygen')}`; })() : ''}
      ${this.lastState?.disasterStats ? (() => { const d = this.lastState!.disasterStats;
        return `${row('地震モーメント率 / M6.5 以上の頻度', `${num(d.momentRate, 3)} N·m/年 / ${fixed(d.rateM65, 1)} 回/年`, 'disasters')}
      ${row('起きた地震（M6.5 以上）/ 最大', `${d.quakes} 回 / M${fixed(d.maxMw, 1)}`, 'disasters')}
      ${row('噴火（VEI 3 以上）/ 最大', `${d.eruptions} 回 / VEI ${d.maxVEI}`, 'disasters')}
      ${row('成層圏のエアロゾル τ / 放射強制力', `${fixed(d.aerosol, 4)} / ${fixed(d.forcing, 2)} W/m²`, 'disasters')}
      ${this.disasterLog.map(e => row(`${disasterIcon(e.kind)} ${num(e.time, 6)} 年`, `${disasterWords(e)}　${e.location ? latlon(e.location.lat, e.location.lon) : ''}`, 'disasters')).join('')}`; })() : ''}
      ${this.lastState?.mineralStats?.initialized ? (() => { const m = this.lastState!.mineralStats;
        const RES = ['マントル', '海洋地殻', '大陸地殻', '堆積物', '海水', '大気', '鉱床'];
        const where = (sym: string) => { const v = m.reservoirs[sym]; if (!v) return '—'; const tot = v.slice(1, 7).reduce((a, b) => a + b, 0); if (tot <= 0) return '—';
          return v.slice(1, 7).map((x, i) => [x / tot, RES[i + 1]] as [number, string]).filter(([f]) => f >= 0.005).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([f, r]) => `${r} ${pct(f)}`).join('・'); };
        const JA: Record<string, string> = { Na: 'ナトリウム', Cl: '塩素', Ca: 'カルシウム', C: '炭素', N: '窒素', S: '硫黄', Cu: '銅', Au: '金' };
        return `${row('元素の総量の誤差（118元素の最大）', `${num(m.error, 2)}`, 'minerals')}
      ${row('鉱床の数（斑岩銅 / 熱水 / 漂砂 / 蒸発岩 / ボーキサイト）', m.counts.join(' / '), 'minerals')}
      ${Object.keys(JA).map(k => row(`${JA[k]}のある場所（マントル以外）`, where(k), 'minerals')).join('')}`; })() : ''}
      ${this.lastState?.erosionStats ? (() => { const e = this.lastState!.erosionStats;
        return `${row('侵食の速さ（陸の平均 / 最大）', `${fixed(e.meanLandRate * 1000, 4)} / ${fixed(e.maxRate * 1000, 3)} mm/年`, 'erosion')}
      ${row('侵食の量（川 / 氷河）', `${fixed((e.riverVolumeRate ?? 0) / 1e9, 2)} / ${fixed((e.glacierVolumeRate ?? 0) / 1e9, 2)} km³/年（現在の地球：川が海へ運ぶ土砂 約7 km³/年）`, 'erosion')}
      ${row('削った岩 / たまった岩（湖へ）', `${num(e.budget.eroded, 3)} / ${num(e.budget.deposited, 3)}（${num(e.budget.lake, 3)}） m³`, 'erosion')}`; })() : ''}
      ${this.lastState?.oceanStats ? (() => { const o = this.lastState!.oceanStats;
        return o.active ? `${row('風成循環の流線関数（最大 / 最小）', `${fixed(o.gyreMax, 1)} / ${fixed(o.gyreMin, 1)} Sv`, 'modeCurrent')}
      ${row('海の南北の熱輸送（25°N / 25°S、混合層の分）', `${fixed(o.heatNorth, 3)} / ${fixed(o.heatSouth, 3)} PW`, 'modeCurrent')}
      ${row('塩分（最小 / 平均 / 最大）', `${fixed(o.salinityMin, 1)} / ${fixed(o.salinityMean, 2)} / ${fixed(o.salinityMax, 1)} psu`, 'modeSalinity')}
      ${row('Stommel の式の反復 / 残差 / 輸送の制限', `${o.iterations} 回 / ${o.residual.toExponential(1)} / ${fixed(o.transportLimit, 2)}`, 'modeCurrent')}` : row('海流', '未計算（液体の海が無い）', 'modeCurrent'); })() : ''}
      ${row('表層', d.molten ? 'マグマオーシャン' : '固体地殻', 'solidusTemperature')}
      <details class="life-card"><summary>🧬 化学進化（Phase 2-1）</summary>${lifeCardExpert(this.lifeStats, row)}</details>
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
    const lam = this.globalPanel.querySelector('#lifeLambda') as HTMLSelectElement | null;
    if (lam) lam.onchange = () => this.h.lifeLambda(Number(lam.value));
    const lc = this.globalPanel.querySelector('.life-card') as HTMLDetailsElement | null;
    if (lc) { lc.open = this.lifeOpen; lc.ontoggle = () => { this.lifeOpen = lc.open; }; }
  }
  private lifeOpen = false;
  /** 生命エンジンの統計（4回に1回届くので最後の値を持っておく） */
  private lifeStats: SimState['lifeStats'];
  private oxygen: SimState['oxygen'];
  private land: import('../query/tectonics-query').TectonicsGlobal | null = null;
  /** Phase 2-10：陸と大陸の指標（地形が変わったときに届く） */
  setLand(g: import('../query/tectonics-query').TectonicsGlobal) { this.land = g; }
  private lifeSel = 4;

  /** 地点の化学（ワーカーから届いたら差し込む） */
  showLifePoint(cell: number, info: PointChem | null) {
    if (info || this.lifeInfo?.cell !== cell) this.lifeInfo = { cell, info };
    const el = this.pointPanel.querySelector('#pLife');
    if (el) { el.innerHTML = this.lifeHtml(cell); this.bindLifeButtons(el as HTMLElement); }
  }
  private bindLifeButtons(el: HTMLElement) {
    const info = this.lifeInfo?.info;
    const mic = el.querySelector('[data-lo=micro]') as HTMLElement | null, tree = el.querySelector('[data-lo=tree]') as HTMLElement | null;
    if (mic && info) mic.onclick = () => openMicro(info.life.lineages, (this.pointPanel.querySelector('h3, .place b') as HTMLElement | null)?.textContent ?? 'この場所', () => this.h.lifeTree());
    if (tree) tree.onclick = () => { void this.h.lifeTree().then(t => openTree(t ?? [])); };
  }
  private lifeInfo: { cell: number; info: PointChem | null } | null = null;
  private lifeHtml(cell: number) { return this.lifeInfo?.cell === cell ? lifePointHtml(this.lifeInfo.info, this.expert) : ''; }

  showPoint(sample: CellSample, record: WorldlineRecord, extra?: PointExtra, open = true) {
    if (!open && this.pointPanel.classList.contains('hidden')) return;
    if (open) this.closeOthers(this.pointPanel);
    if (!this.expert) return this.showPlace(sample, extra);
    this.pointPanel.classList.remove('compact');
    const q = (x: Quantity<number>, f: (v: number) => string) => x.value === null ? `<b class="muted">${x.phase ? '🚧 じゅんび中 <em>' + escapeHtml(x.phase) + '</em>' : '—'}</b>` : `<b>${f(x.value)}</b>`;
    const row = (label: string, html: string) => `<div class="row"><span>${label}</span>${html}</div>`;
    const ox = sample.rockOxides.value ?? {};
    const pending = (Object.entries(sample) as [string, Quantity<unknown>][]).filter(([, v]) => v && typeof v === 'object' && 'value' in v && v.value === null && v.phase);
    const LABEL: Record<string, string> = { current: '海流', seawaterDensity: '海水の密度', riverDischarge: '川の流量', lakeDepth: '湖の深さ', glacier: '氷河', cloud: '雲量', soilMoisture: '土壌の水分', plateId: 'プレートID', surfaceTemperature: '地表温度', airTemperature: '気温', pressure: '気圧', humidity: '湿度', wind: '風向・風速', precipitation: '降水量', groundwater: '地下水量', seaTemperature: '海水温', salinity: '塩分濃度', snowIce: '氷雪量', albedo: '反射率', minerals: '鉱床の有望度', fossilFuels: '化石燃料', sediment: '堆積物量', crustThickness: '地殻の厚さ' };
    this.pointPanel.innerHTML = `
      <div class="point-head"><h3>📍 ${latlon(sample.lat, sample.lon)}</h3>${helpButton('place')}<button class="x" id="pClose">✕</button></div>
      ${row('標高', q(sample.elevation as Quantity<number>, metres))}
      ${row('地殻', `<b>${escapeHtml(sample.crustType.value ?? '—')}</b>`)}
      ${row('地殻の厚さ / 密度', `<b>${sample.crustThickness.value === null ? '—' : km(sample.crustThickness.value)} / ${num(sample.crustDensity.value ?? 0, 4)} kg/m³</b>`)}
      ${row('岩石の主成分', `<b>SiO₂ ${fixed(ox.SiO2 ?? 0)}%・Al₂O₃ ${fixed(ox.Al2O3 ?? 0)}%・FeO ${fixed(ox.FeO ?? 0)}%・MgO ${fixed(ox.MgO ?? 0)}%</b>`)}
      ${row('地表温度', q(sample.surfaceTemperature as Quantity<number>, v => `${fixed(v, 1)} K（${fixed(v - 273.15, 1)}℃）`))}
      ${extra ? row('日射量（瞬間）', `<b>${fixed(extra.insolation, 0)} W/m²</b>`) : ''}
      ${row('反射率', q(sample.albedo as Quantity<number>, v => fixed(v, 3)))}
      ${row('気温（地上）', q(sample.airTemperature as Quantity<number>, v => `${fixed(v - 273.15, 1)}℃`))}
      ${row('気圧（海面更正）', q(sample.pressure as Quantity<number>, v => `${fixed(v / 100, 1)} hPa`))}
      ${row('風', sample.wind.value ? `<b>${fixed(sample.wind.value.speed, 1)} m/s（${dirWordsDeg(sample.wind.value.direction)}の風）</b>` : '<b>—</b>')}
      ${row('相対湿度 / 雲量', `${q(sample.humidity as Quantity<number>, v => `${fixed(v, 0)}%`)} ${q(sample.cloud as Quantity<number>, v => pct(v))}`)}
      ${row('降水量', q(sample.precipitation as Quantity<number>, v => `${num(v, 3)} mm/年`))}
      ${(sample.waterDepth.value ?? 0) > 0 ? `${row('海水温 / 塩分', `${q(sample.seaTemperature as Quantity<number>, v => `${fixed(v - 273.15, 1)}℃`)} ${q(sample.salinity as Quantity<number>, v => `${fixed(v, 2)} psu`)}`)}
      ${row('海流', sample.current.value ? `<b>${fixed(sample.current.value.speed * 100, 1)} cm/s（${dirWordsDeg(sample.current.value.direction)}へ）</b>` : '<b>—</b>')}
      ${row('海水の密度', q(sample.seawaterDensity as Quantity<number>, v => `${fixed(v, 2)} kg/m³`))}` : `${row('堆積物の厚さ', q(sample.sediment as Quantity<number>, v => `${fixed(v, 0)} m`))}
      ${extra?.deposits?.length ? extra.deposits.map(d => row(`⛏️ ${d.name}`, `<b>${depositMetals(d)}</b><small>　深さ ${fixed(d.depth / 1000, 2)} km・${ageWords(this.lastState?.simTime ?? 0, d.formed)}にでき始めた</small>`)).join('') : ''}
      ${sample.minerals.value ? row('鉱床の有望度（銅・金すず・塩・アルミ）', `<b>${RESOURCE_KEYS.map(k => fixed(sample.minerals.value![k], 2)).join(' / ')}</b>`) : ''}
      ${row('土壌の水分 / 地下水', `${q(sample.soilMoisture as Quantity<number>, v => `${fixed(v, 0)} mm`)} ${q(sample.groundwater as Quantity<number>, v => `${fixed(v, 0)} mm`)}`)}
      ${row('積雪（水当量）/ 氷河の厚さ', `${q(sample.snowIce as Quantity<number>, v => `${fixed(v, 0)} mm`)} ${q(sample.glacier as Quantity<number>, v => `${fixed(v, 0)} m`)}`)}
      ${row('川の流量 / 湖の深さ', `${q(sample.riverDischarge as Quantity<number>, v => `${num(v, 3)} m³/s`)} ${q(sample.lakeDepth as Quantity<number>, v => `${fixed(v, 1)} m`)}`)}`}
      ${(sample.waterDepth.value ?? 0) > 0 ? row('海氷', q(sample.snowIce as Quantity<number>, v => `${fixed(v, 2)} m`)) : ''}
      ${extra && (sample.waterDepth.value ?? 0) > 0 ? row('平衡潮汐（理論値）', `<b>${extra.tide >= 0 ? '+' : ''}${fixed(extra.tide, 2)} m</b>`) : ''}
      ${row('水深', q(sample.waterDepth as Quantity<number>, v => v > 0 ? metres(v) : '陸（0 m）'))}
      ${row('傾斜（セル間）', q(sample.slope as Quantity<number>, v => `${fixed(v, 2)}°`))}
      ${row('表層', `<b>${escapeHtml(sample.surfaceState.value ?? '')}</b>`)}
      ${row('プレート', `<b>${sample.plateId.value === null ? 'なし' : '#' + sample.plateId.value}${extra?.velocity ? `　${fixed(Math.hypot(extra.velocity.east, extra.velocity.north) * 100, 1)} cm/年（${dirWords(extra.velocity)}）` : ''}</b>`)}
      ${row('岩石の種類 / 地殻の年齢', `<b>${escapeHtml(sample.rockType.value ?? '—')} / ${(sample.continentality.value ?? 0) < 0.5 ? num((sample.crustAge.value ?? 0) / 1e6, 3) + ' Myr' : '大陸'}</b>`)}
      ${row('火山の活動度 / 地震モーメント率', `<b>${fixed(sample.volcanism.value ?? 0, 2)} / ${num(sample.seismicity.value ?? 0, 2)} N·m/年</b>`)}
      ${row('セル / チャンク', `<b>#${sample.id} / #${sample.chunkId}　${num((sample.area.value ?? 0) / 1e6, 3)} km²</b>`)}
      <div id="pLife">${this.lifeHtml(sample.id)}</div>
      <details><summary>🚧 まだ計算していない量（${pending.length}）</summary>${pending.map(([k, v]) => row(LABEL[k] ?? k, `<b class="muted">${escapeHtml(v.phase!)}</b>`)).join('')}</details>
      <details><summary>過去の変化</summary><p class="note">保存されたスナップショット：${record.snapshots.map(s => `${num(s.time, 4)} 年`).join('、')}。地点ごとの推移グラフは Phase 1-10（歴史保存）で表示します。</p></details>
      <button class="primary wide" id="pDescend">⬇️ ここへ降りる</button>
      <button class="wide" id="pRegion">🔍 くわしい地形を見る</button>`;
    this.pointPanel.classList.remove('hidden');
    (this.pointPanel.querySelector('#pClose') as HTMLElement).onclick = () => { this.pointPanel.classList.add('hidden'); this.h.closePoint(); };
    (this.pointPanel.querySelector('#pDescend') as HTMLElement).onclick = () => this.h.descend();
    (this.pointPanel.querySelector('#pRegion') as HTMLElement).onclick = () => this.h.region();
    const pl = this.pointPanel.querySelector('#pLife') as HTMLElement | null; if (pl) this.bindLifeButtons(pl);
  }

  /** かんたん表示：数値は出さず、その場所の様子だけをやさしい言葉で伝える */
  private showPlace(sample: CellSample, extra?: PointExtra) {
    const depth = sample.waterDepth.value ?? 0, elev = sample.elevation.value ?? 0, k = sample.continentality.value ?? 0;
    const [icon, name, line] = sample.surfaceState.value === '融解' ? ['🔥', 'マグマの海', 'どろどろに溶けた岩が広がっています']
      : depth > 2500 ? ['🌊', '深い海', `深さはおよそ ${(depth / 1000).toFixed(1)} km`]
      : depth > 0 ? ['🐚', '浅い海', '陸の近くの、浅い海です']
      : elev > 1200 ? ['⛰️', '高い大地', '海より高く盛り上がった陸です']
      : k > 0.5 ? ['🏜️', '岩と砂の大地', 'まだ草も木もない、むき出しの陸です'] : ['🪨', '黒い岩の島', '海の底と同じ、重い岩でできた陸です'];
    this.pointPanel.classList.add('compact');
    this.pointPanel.innerHTML = `
      <div class="place"><span class="place-icon">${icon}</span><div><b>${name}</b><small>${line}</small></div>${helpButton('place')}<button class="x" id="pClose" aria-label="閉じる">✕</button></div>
      <div class="place-now">${placeNow(sample, extra)}</div>
      <div id="pLife">${this.lifeHtml(sample.id)}</div>
      <button class="primary wide" id="pDescend">⬇️ ここへ降りる</button>
      <button class="wide" id="pRegion">🔍 くわしい地形を見る</button>`;
    this.pointPanel.classList.remove('hidden');
    (this.pointPanel.querySelector('#pClose') as HTMLElement).onclick = () => { this.pointPanel.classList.add('hidden'); this.h.closePoint(); };
    (this.pointPanel.querySelector('#pDescend') as HTMLElement).onclick = () => this.h.descend();
    (this.pointPanel.querySelector('#pRegion') as HTMLElement).onclick = () => this.h.region();
    const pl = this.pointPanel.querySelector('#pLife') as HTMLElement | null; if (pl) this.bindLifeButtons(pl);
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
    if (text === null) this.setLoadingCancel(null);
  }
  /** 読み込みの中止ボタン。onCancel が null なら隠す（中止できない段階・読み込み以外） */
  setLoadingCancel(onCancel: (() => void) | null) {
    const btn = this.loading.querySelector('#loadingCancel') as HTMLButtonElement | null;
    if (!btn) return;
    btn.classList.toggle('hidden', !onCancel);
    btn.onclick = onCancel ? () => { btn.disabled = true; onCancel(); } : null;
    if (onCancel) btn.disabled = false;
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
  /** 観察モード・高速計算モードの帯。buttons は [文字, 押したとき] */
  setModeBanner(html: string | null, buttons: [string, () => void][] = []) {
    this.modeBanner.classList.toggle('hidden', html === null);
    this.modeBanner.innerHTML = html === null ? '' : `<div>${html}</div><div class="mode-banner-buttons">${buttons.map((b, i) => `<button data-mb="${i}">${b[0]}</button>`).join('')}</div>`;
    this.modeBanner.querySelectorAll<HTMLButtonElement>('[data-mb]').forEach(b => b.onclick = () => buttons[+b.dataset.mb!][1]());
    this.root.classList.toggle('observing', html !== null && html.includes('👀'));
  }
  setDisplay(d: DisplaySettings) { this.display = d; }
}

function placeNow(sample: CellSample, extra?: PointExtra) {
  const t = sample.surfaceTemperature.value;
  const ice = sample.snowIce.value ?? 0;
  const parts: string[] = [];
  if (extra?.velocity) parts.push(`🧩 大地が年に約${fixed(Math.hypot(extra.velocity.east, extra.velocity.north) * 100, 0)} cm ${dirWords(extra.velocity)}へ動いています`);
  if ((sample.volcanism.value ?? 0) > 0.6) parts.push('🌋 火山が活発');
  if ((sample.seismicity.value ?? 0) > 1e18) parts.push('📳 地震が多い');
  const rain = sample.precipitation.value, wd = sample.wind.value;
  const mineral = sample.minerals.value;
  const deps = extra?.deposits ?? [];
  for (const d of deps.slice(0, 2)) parts.push(`⛏️ ${d.name}（${depositMetals(d)}）${d.depth > 50 ? `が地下 ${d.depth >= 1000 ? fixed(d.depth / 1000, 1) + ' km' : Math.round(d.depth) + ' m'} に` : 'が地表に'}あります`);
  if (mineral && !deps.length) for (const k of RESOURCE_KEYS) if (mineral[k] >= 0.5) parts.push(`⛏️ ${RESOURCE_NAMES[k].split('（')[0]}の鉱床ができやすい`);
  const land = (sample.waterDepth.value ?? 0) <= 0;
  if (land && (sample.glacier.value ?? 0) > 1) parts.push(`🏔️ 氷河（厚さ約${Math.round(sample.glacier.value ?? 0)} m）`);
  else if (land && (sample.snowIce.value ?? 0) > 5) parts.push('⛄ 雪が積もっています');
  if (land && (sample.lakeDepth.value ?? 0) > 0.3) parts.push('🏞️ 湖があります');
  if (land && (sample.riverDischarge.value ?? 0) > 300) parts.push(`🌊 大きな川（1秒に約${Math.round(sample.riverDischarge.value ?? 0).toLocaleString()} トン）`);
  if (rain !== null) parts.push(rain < 250 ? '🏜️ 雨がほとんど降らない' : rain < 600 ? '🌤️ 雨が少なめ' : rain < 1800 ? '🌦️ ほどよく雨が降る' : '🌧️ とても雨が多い');
  if (wd && wd.speed > 0.5) parts.push(`🌬️ ${dirWordsDeg(wd.direction)}から${wd.speed > 8 ? '強い' : wd.speed > 3 ? '' : 'そよ'}風`);
  if (t !== null) parts.push(`🌡️ ${Math.round(t - 273.15)}℃ ${t < 263 ? 'こおる寒さ' : t < 283 ? 'すずしい' : t < 300 ? 'あたたかい' : t < 320 ? '暑い' : 'とても暑い'}`);
  if (extra) parts.push(extra.insolation > 0 ? '☀️ いまは昼' : '🌙 いまは夜');
  if (!land && ice > 0.05) parts.push('🧊 海がこおっています');
  const cur = sample.current.value;
  if (!land && cur && cur.speed > 0.02) parts.push(`🌊 海の水が${dirWordsDeg(cur.direction)}へ流れています`);
  return parts.map(p => `<span>${p}</span>`).join('');
}
function speedLabel(id: string) { return ({ x1: '×1', x10: '×10', x100: '×100', x1000: '×1000', day: '🚀 1日/秒', year: '📅 1年/秒', kyr: '🌋 1万年/秒', myr: '🗺️ 100万年/秒' } as Record<string, string>)[id] ?? id; }
function yearWords(y: number) { return y >= 1e8 ? `${fixed(y / 1e8, 2)}億年` : y >= 1e4 ? `${Math.floor(y / 1e4).toLocaleString()}万年` : `${y.toLocaleString()}年`; }
function countAbove(a: ArrayLike<number>, v: number) { let k = 0; for (let i = 0; i < a.length; i++) if (a[i] > v) k++; return k; }
function dirWords(v: { east: number; north: number }) {
  const ang = (Math.atan2(v.east, v.north) * 180 / Math.PI + 360) % 360;
  return ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(ang / 45) % 8];
}
const DISASTER_KINDS = ['earthquake', 'tsunami', 'eruption', 'flood', 'drought', 'impact', 'cyclone', 'storm', 'cooling', 'warming', 'iceAgeStart', 'iceAgeEnd', 'seaRise', 'seaFall'];
function disasterIcon(k: string) { return ({ earthquake: '📳', tsunami: '🌊', eruption: '🌋', flood: '🌧️', drought: '🏜️', impact: '☄️', cyclone: '🌀', storm: '⛈️', cooling: '🥶', warming: '🥵', iceAgeStart: '🧊', iceAgeEnd: '🌤️', seaRise: '🌊', seaFall: '🏖️' } as Record<string, string>)[k] ?? '⚠️'; }
function disasterWords(e: HistoryEvent) {
  const d = (e.detail ?? {}) as Record<string, number | null>;
  switch (e.kind) {
    case 'earthquake': return `📳 地震 M${(e.magnitude ?? 0).toFixed(1)}`;
    case 'tsunami': return `🌊 津波（海岸で最大 約${d.maxHeight} m）`;
    case 'eruption': return `🌋 大きな噴火（VEI ${e.magnitude}）`;
    case 'flood': return `🌧️ 洪水（川の水がふだんの ${e.magnitude} 倍）`;
    case 'drought': return `🏜️ 干ばつ（約${d.areaMillionKm2}00万 km²）`;
    case 'impact': return `☄️ 天体の衝突（直径 ${e.magnitude} km${d.craterKm ? `、クレーター ${d.craterKm} km` : ''}）`;
    case 'cyclone': return `🌀 強い熱帯低気圧が上陸（カテゴリー${e.magnitude}、風速 約${d.wind} m/秒）`;
    case 'storm': return `⛈️ 暴風雨（低気圧が急に発達）`;
    case 'cooling': return `🥶 大規模な寒冷化（${e.magnitude} ℃、原因：${e.cause}）`;
    case 'warming': return `🥵 大規模な温暖化（+${e.magnitude} ℃、原因：${e.cause}）`;
    case 'iceAgeStart': return `🧊 氷河期のはじまり（陸の氷 ${e.magnitude}×10¹⁸ kg）`;
    case 'iceAgeEnd': return `🌤️ 氷河期のおわり`;
    case 'seaRise': return `🌊 海面が上がった（+${e.magnitude} m）`;
    case 'seaFall': return `🏖️ 海面が下がった（${e.magnitude} m）`;
    default: return e.kind;
  }
}
function co2Words(c: { co2Ppm: number; co2Mass: number; co2Initial: number }) {
  const r = c.co2Mass / Math.max(1, c.co2Initial);
  const trend = r > 1.05 ? '（はじめより増えた ⬆️）' : r < 0.95 ? '（はじめより減った ⬇️）' : '';
  return c.co2Ppm >= 1e4 ? `空気の ${(c.co2Ppm / 1e4).toFixed(0)}%${trend}` : `100万分の ${Math.round(c.co2Ppm).toLocaleString()}${trend}`;
}
function dirWordsDeg(deg: number) { return ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(((deg % 360) + 360) % 360 / 45) % 8]; }
function rateWords(r: number) { return r >= 86400 * 2 ? `1秒で約${Math.round(r / 86400)}日` : r >= 3600 ? `1秒で約${Math.round(r / 3600)}時間` : `×${Math.round(r)}`; }

function terraceLabel(step: number, expert: boolean) { return step === 0 ? 'なし' : expert ? `${step} m` : step <= 200 ? 'こまかい' : step <= 500 ? 'ふつう' : '大きい'; }
function detailLabel(v: number) { return v === 0 ? 'なし' : v < 0.6 ? 'すこし' : v < 1.1 ? 'ふつう' : 'たくさん'; }

const METAL_JA: Record<string, string> = { Cu: '銅', Mo: 'モリブデン', Au: '金', Ag: '銀', Zn: '亜鉛', Fe: '鉄', S: '硫黄', Sn: 'すず', Na: 'ナトリウム', Cl: '塩素', K: 'カリウム', Ca: 'カルシウム', Al: 'アルミ' };
/** 鉱床の金属の量を、多い順に2つまで「銅 12万トン・金 30トン」のように */
export function depositMetals(d: DepositAtPoint) {
  return Object.entries(d.masses).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => `${METAL_JA[k] ?? k} ${tonWords(v)}`).join('・');
}
export function tonWords(kg: number) {
  const t = kg / 1000;
  if (t >= 1e12) return `${fixed(t / 1e12, 1)}兆トン`;
  if (t >= 1e8) return `${fixed(t / 1e8, 1)}億トン`;
  if (t >= 1e4) return `${fixed(t / 1e4, 1)}万トン`;
  if (t >= 1) return `${Math.round(t)}トン`;
  return `${Math.round(kg)} kg`;
}
function ageWords(now: number, then: number) {
  const a = Math.max(0, now - then);
  return a >= 1e8 ? `${fixed(a / 1e8, 1)}億年前` : a >= 1e4 ? `${fixed(a / 1e4, 0)}万年前` : `${Math.round(a)}年前`;
}
