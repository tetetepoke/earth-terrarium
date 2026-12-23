/**
 * Visual Phase 1 の画面（地球を主役にした操作）。
 * - 視点の段階のはしご（宇宙 → 大陸 → 地域 → 風景 → 生息地 → 顕微鏡）
 * - 表示モードの7つの入り口（通常・気候・地質・海洋・生命・鉱物・地球の歴史）と、その中の地図
 * - 画面下のタイムライン（経過年数・再生・一時停止・速さ・重要な出来事・保存した過去）
 * - 大きな出来事の通知
 * 計算はしない。もとの HUD のボタン（data-mode・data-speed）を押して、既存の処理をそのまま使う。
 */
import type { HistoryEvent } from '../sim/history';
import { ZOOM_STAGES } from '../render/zoom-stages';
import { escapeHtml } from './format';

export interface VisualHandlers {
  flyStage(stage: number): void;
  openMicroscope(): void;
  openSection(): void;
  history(): void;
  events(): HistoryEvent[];
  simTime(): number;
  zoomStep(factor: number): void;
  atlas(): void;
}

interface Group { id: string; icon: string; label: string; modes: string[]; note: string }
/** 7つの表示モード。modes は HUD の地図（data-mode）の id。最初のものが入り口の地図 */
const GROUPS: Group[] = [
  { id: 'normal', icon: '🌍', label: '通常', modes: ['normal'], note: '岩・海・雲・氷・雪の見た目（すべて計算した量から）' },
  { id: 'climate', icon: '🌡️', label: '気候', modes: ['temperature', 'rain', 'wind', 'insolation', 'pressure', 'water'], note: '気温・雨・風・日ざし・気圧・川と湖' },
  { id: 'geology', icon: '🌋', label: '地質', modes: ['plates', 'tectonics', 'landform', 'geology', 'elevation', 'crust', 'erosion', 'disasters', 'crustAge', 'rock', 'thickness', 'slope', 'chunks'], note: 'プレートの動き・沈み込みと還流・火山と地震・高さ・岩・侵食と堆積・災害' },
  { id: 'ocean', icon: '🌊', label: '海洋', modes: ['current', 'depth', 'salinity', 'deepO2', 'nitrate'], note: '海流・水深・塩分・深い海の酸素・硝酸' },
  { id: 'life', icon: '🦠', label: '生命', modes: ['biomass', 'photo', 'o2flux', 'aerobe', 'origin', 'organics', 'reactions', 'protocells', 'oxygen', 'iron', 'uv', 'molecules'], note: '生命の分布・酸素を使う生命・生命誕生の候補・有機物・化学反応' },
  { id: 'minerals', icon: '💎', label: '鉱物', modes: ['resources', 'bif'], note: '鉱床（宝石の印）・酸化鉄の地層' },
  { id: 'history', icon: '📜', label: '歴史', modes: [], note: '保存した地球の歴史・出来事' },
  { id: 'atlas', icon: '🐾', label: '図鑑', modes: [], note: '動物図鑑・食べ物図鑑（いまの地球で暮らせる所・育つ所）' }
];

/** タイムラインに印をつける出来事（科学エンジンが記録したものだけ） */
const MARK: Record<string, { icon: string; label: string }> = {
  replicator: { icon: '🟢', label: '最初の自己複製系' }, metabolism: { icon: '🧫', label: '新しい代謝が広がった' }, massExtinction: { icon: '💀', label: '大量絶滅' },
  extinction: { icon: '🪦', label: 'すべての生命が絶滅' }, oxygenation: { icon: '🫧', label: '酸素が増えた' }, deoxygenation: { icon: '🌫️', label: '酸素が減った' },
  snowball: { icon: '❄️', label: '全球凍結' }, thaw: { icon: '🌤️', label: '全球凍結の終わり' }, impact: { icon: '☄️', label: '天体の衝突' },
  eruption: { icon: '🌋', label: '大きな噴火' }, iceAgeStart: { icon: '🧊', label: '氷河期のはじまり' }, iceAgeEnd: { icon: '🌤️', label: '氷河期の終わり' }, generated: { icon: '✨', label: '惑星の誕生' }
};

const fy = (y: number) => y >= 1e8 ? `${(y / 1e8).toFixed(y >= 1e9 ? 1 : 2)}億年` : y >= 1e4 ? `${(y / 1e4).toFixed(y >= 1e6 ? 0 : 1)}万年` : y >= 1 ? `${Math.floor(y).toLocaleString()}年` : `${Math.round(y * 365)}日`;

export class VisualUI {
  private el: HTMLElement;
  group = 'normal';
  stage = 1;
  private bannerTimer = 0;
  private lastTrack = 0;

  constructor(private root: HTMLElement, private h: VisualHandlers) {
    document.body.classList.add('vis');
    this.el = document.createElement('div');
    this.el.className = 'vis-layer';
    this.el.innerHTML = `
      <div class="vis-stage" id="visStage"></div>
      <div class="vis-ladder" id="visLadder">
        <button class="vz" data-z="in" aria-label="近づく">＋</button>
        ${ZOOM_STAGES.slice().reverse().map(z => `<button class="vs" data-stage="${z.id}" aria-label="${z.label}"><span>${z.icon}</span><small>${z.short}</small></button>`).join('')}
        <button class="vz" data-z="out" aria-label="遠ざかる">－</button>
      </div>
      <button class="vis-section hidden" id="visSection">🔎 この場所の内部</button>
      <div class="vis-sub" id="visSub"></div>
      <nav class="vis-dock" id="visDock">${GROUPS.map(g => `<button data-group="${g.id}" class="${g.id === 'normal' ? 'on' : ''}"><span>${g.icon}</span><small>${g.label}</small></button>`).join('')}</nav>
      <div class="vis-timeline" id="visTimeline">
        <button class="vt-play" id="vtPlay" aria-label="再生・一時停止">⏸</button>
        <button class="vt-speed" id="vtSpeed" aria-label="速さ">×1000</button>
        <div class="vt-main">
          <div class="vt-time"><b id="vtYears">0年</b><small id="vtNote">計算をはじめてから</small></div>
          <div class="vt-track" id="vtTrack"><i class="vt-fill" id="vtFill"></i></div>
        </div>
        <button class="vt-hist" id="vtHist" aria-label="地球の歴史（保存した過去）">📜</button>
      </div>
      <div class="vt-speeds hidden" id="vtSpeeds"></div>
      <div class="vt-pop hidden" id="vtPop"></div>
      <div class="vis-banner hidden" id="visBanner"></div>`;
    root.appendChild(this.el);
    const $ = (id: string) => this.el.querySelector('#' + id) as HTMLElement;
    this.el.querySelectorAll<HTMLButtonElement>('[data-stage]').forEach(b => b.onclick = () => {
      const s = Number(b.dataset.stage);
      if (s === 6) h.openMicroscope(); else h.flyStage(s);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-z]').forEach(b => b.onclick = () => h.zoomStep(b.dataset.z === 'in' ? 0.45 : 2.2));
    this.el.querySelectorAll<HTMLButtonElement>('[data-group]').forEach(b => b.onclick = () => this.selectGroup(b.dataset.group!));
    $('visSection').onclick = () => h.openSection();
    $('vtHist').onclick = () => h.history();
    $('vtPlay').onclick = () => (this.root.querySelector('#tPlay') as HTMLElement | null)?.click();
    $('vtSpeed').onclick = () => this.toggleSpeeds();
    $('visBanner').onclick = () => $('visBanner').classList.add('hidden');
    this.setStage(1);
  }

  /** もとの HUD のボタン */
  private hudButton(sel: string) { return this.root.querySelector(sel) as HTMLButtonElement | null; }

  private selectGroup(id: string) {
    const g = GROUPS.find(x => x.id === id)!;
    if (id === 'history') { this.h.history(); return; }
    if (id === 'atlas') { this.h.atlas(); return; }
    this.group = id;
    this.el.querySelectorAll('[data-group]').forEach(b => b.classList.toggle('on', (b as HTMLElement).dataset.group === id));
    const expert = document.body.classList.contains('expert');
    const avail = g.modes.filter(m => { const b = this.hudButton(`.modes [data-mode="${m}"]`); return b && (expert || !b.classList.contains('expert-only')); });
    const sub = this.el.querySelector('#visSub') as HTMLElement;
    sub.innerHTML = avail.length > 1 ? avail.map(m => `<button data-sub="${m}">${escapeHtml(this.hudButton(`.modes [data-mode="${m}"]`)!.textContent ?? m)}</button>`).join('') : '';
    sub.querySelectorAll<HTMLButtonElement>('[data-sub]').forEach(b => b.onclick = () => this.pickMode(b.dataset.sub!));
    if (avail[0]) this.pickMode(avail[0]);
  }

  private pickMode(m: string) {
    this.hudButton(`.modes [data-mode="${m}"]`)?.click();
    this.el.querySelectorAll('[data-sub]').forEach(b => b.classList.toggle('on', (b as HTMLElement).dataset.sub === m));
  }

  setStage(stage: number) {
    this.stage = stage;
    const z = ZOOM_STAGES[stage - 1];
    this.el.querySelectorAll('[data-stage]').forEach(b => b.classList.toggle('on', Number((b as HTMLElement).dataset.stage) === stage));
    const note = stage >= 3 ? '<small>大きな地形は科学エンジンの計算、細かな起伏・岩は描画用の補完（シードから決まる）</small>' : stage === 2 ? '<small>雲・海氷・雪は計算した量</small>' : '';
    (this.el.querySelector('#visStage') as HTMLElement).innerHTML = `<b>${z.icon} ${z.label}</b>${note}`;
    document.body.dataset.stage = String(stage);
  }

  /** 選んだ地点があるときだけ「内部を見る」を出す */
  setSelected(on: boolean) { (this.el.querySelector('#visSection') as HTMLElement).classList.toggle('hidden', !on); }

  private toggleSpeeds() {
    const box = this.el.querySelector('#vtSpeeds') as HTMLElement;
    if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
    const btns = [...this.root.querySelectorAll<HTMLButtonElement>('#speeds [data-speed]')];
    box.innerHTML = `<p>時間の進む速さ（1秒あたり）</p>` + btns.map(b => `<button data-sp="${b.dataset.speed}" class="${b.classList.contains('on') ? 'on' : ''}">${escapeHtml(b.textContent ?? '')}</button>`).join('') + '<p class="note">🌋 1万年/秒・🗺️ 100万年/秒では大陸が動き、生命が進化します</p>';
    box.querySelectorAll<HTMLButtonElement>('[data-sp]').forEach(b => b.onclick = () => { (this.root.querySelector(`#speeds [data-speed="${b.dataset.sp}"]`) as HTMLElement | null)?.click(); box.classList.add('hidden'); });
    box.classList.remove('hidden');
  }

  /** 時計とタイムライン（約4回/秒） */
  updateTime(simTime: number, speedId: string | null, actualRate: number) {
    (this.el.querySelector('#vtYears') as HTMLElement).textContent = fy(simTime);
    (this.el.querySelector('#vtPlay') as HTMLElement).textContent = speedId ? '⏸' : '▶';
    const sb = this.root.querySelector(`#speeds [data-speed="${speedId}"]`);
    (this.el.querySelector('#vtSpeed') as HTMLElement).textContent = speedId ? (sb?.textContent ?? speedId).replace(/^\S+\s/, '') : '停止中';
    (this.el.querySelector('#vtNote') as HTMLElement).textContent = speedId ? `計算をはじめてから・実際の速さ ${fy(actualRate / 31557600)}/秒` : '計算をはじめてから・⏸ 止まっています';
    if (performance.now() - this.lastTrack > 2000) { this.lastTrack = performance.now(); this.renderTrack(simTime); }
  }

  /** 出来事の印（記録された出来事だけ。時間は対数の目盛り：最初の数年から何億年までを1本に） */
  private renderTrack(now: number) {
    const track = this.el.querySelector('#vtTrack') as HTMLElement;
    const ev = this.h.events().filter(e => MARK[e.kind] && (e.kind !== 'eruption' || (e.magnitude ?? 0) >= 6));
    const pos = (t: number) => now <= 1 ? 0 : Math.log10(1 + Math.max(0, t)) / Math.log10(1 + now);
    // 同じ種類が近くに重なるときは1つにまとめる
    const shown: { e: HistoryEvent; x: number }[] = [];
    for (const e of ev) { const x = pos(e.time); if (!shown.some(s => s.e.kind === e.kind && Math.abs(s.x - x) < 0.015)) shown.push({ e, x }); }
    track.innerHTML = `<i class="vt-fill" style="width:100%"></i>` + shown.slice(-60).map((s, i) => `<button class="vt-mark" data-i="${i}" style="left:${(s.x * 100).toFixed(2)}%" title="${escapeHtml(MARK[s.e.kind].label)}">${MARK[s.e.kind].icon}</button>`).join('');
    const list = shown.slice(-60);
    track.querySelectorAll<HTMLButtonElement>('.vt-mark').forEach(b => b.onclick = ev2 => { ev2.stopPropagation(); this.showEvent(list[Number(b.dataset.i)].e); });
  }

  private showEvent(e: HistoryEvent) {
    const pop = this.el.querySelector('#vtPop') as HTMLElement;
    const m = MARK[e.kind];
    pop.innerHTML = `<b>${m.icon} ${escapeHtml(m.label)}</b><small>計算をはじめてから ${fy(e.time)}</small><p>${escapeHtml(e.cause)}</p>
      <div class="row2"><button id="vpHist">📜 この時代の保存を見る</button><button id="vpX">閉じる</button></div>
      <p class="note">過去の地球は、保存した地点（または保存した地点からの計算し直し）でだけ見られます。保存していない過去を作ることはしません。</p>`;
    pop.classList.remove('hidden');
    (pop.querySelector('#vpHist') as HTMLElement).onclick = () => { pop.classList.add('hidden'); this.h.history(); };
    (pop.querySelector('#vpX') as HTMLElement).onclick = () => pop.classList.add('hidden');
  }

  /** 大きな出来事の通知（科学エンジンが記録した出来事のときだけ呼ぶ） */
  banner(icon: string, title: string, body: string, ms = 9000) {
    const b = this.el.querySelector('#visBanner') as HTMLElement;
    b.innerHTML = `<span class="vb-icon">${icon}</span><div><b>${escapeHtml(title)}</b><p>${escapeHtml(body)}</p></div>`;
    b.classList.remove('hidden');
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => b.classList.add('hidden'), ms);
  }
}
