// 図鑑の画面と、地球への表示（統合版）。動物図鑑・食べ物図鑑を、いま計算している地球とつなぐ。
// 地球の状態は host を通して読むだけ。ここで置く印・模型は表示だけで、計算にも保存にも入らない。
import * as THREE from 'three';
import './atlas.css';
import { escapeHtml } from '../ui/format';
import { ENTRIES, catsOf, entryById, foodsFrom, usedIn, type Entry } from './entries';
import { airBlock, spread, suits, O2_MIN, type Air, type CellEnv } from './habitat';
import { entryModel } from './models';
import type { FaunaSource } from '../render/ground-fauna';

export interface AtlasHost {
  /** セルの数・場所・環境・空気。惑星が無い、またはまだ計算が届いていないときは null */
  planet(): { cells: number; centers: ArrayLike<number>; env(c: number): CellEnv; air: Air; /** 生まれたばかりで、気温と雨の分布がまだできていない */ young: boolean } | null;
  show(h: { cells: number[]; scores: number[] } | null): void;
  /** セルの地面へ降りて、図鑑の動物を出す */
  land(cell: number): void;
  hideFauna(): void;
  /** いま降りている場所に合うものの図鑑を開く */
  openHere(): void;
  /** 地球全体が見える所へ。cell があればそこを正面に */
  look(cell?: number): void;
  pause(on: boolean): void;
  /** 気候のできた現在の地球を開く */
  ready(): void;
  root: HTMLElement;
}
interface Survey { cells: number[]; scores: number[]; share: number; base: string; why: string | null }

const $ = <T extends HTMLElement>(el: ParentNode, s: string) => el.querySelector(s) as T;
const DIET: Record<string, string> = { grazer: '草を食べる', browser: '木の葉や芽を食べる', frugivore: '果実や種を食べる', omnivore: '植物も動物も食べる雑食', carnivore: 'ほかの動物を食べる肉食', insectivore: '虫を食べる', filter: '水中の小さな生き物をこして食べる', nectar: '花のみつを吸う', herbivore: '植物を食べる', detritivore: '落ち葉や死がいを食べる' };
const mass = (k: number) => k >= 1000 ? `${+(k / 1000).toPrecision(2)} t` : k >= 1 ? `${+k.toPrecision(2)} kg` : k >= 0.001 ? `${+(k * 1000).toPrecision(2)} g` : k > 0 ? '1 g より軽い' : '—';
const kPa = (p: number) => p < 10 ? 'ほとんどなし' : `いまの地球の ${p / 21200 >= 0.1 ? Math.round(p / 212) : (p / 212).toFixed(1)}%`;

export class AtlasApp {
  private el: HTMLElement;
  private bar: HTMLElement;
  private tab: Entry['kind'] = 'animal';
  private cat = '';
  private query = '';
  private here: { cell: number; name: string } | null = null;
  private onlyLive = false;
  private stage3d: Stage3D | null = null;
  private seen: IntersectionObserver;
  private surveys = new Map<string, Survey>();
  private detailId: string | null = null;
  /** 地球に出しているもの */
  private shown: string | null = null;
  /** 会いに行く動物と、降りている場所 */
  private want: string | null = null;
  private landed: number | null = null;
  private shownAt = 0;

  constructor(private host: AtlasHost) {
    this.el = document.createElement('section');
    this.el.className = 'atlas hidden';
    this.el.setAttribute('role', 'dialog'); this.el.setAttribute('aria-label', '図鑑');
    this.el.innerHTML = `
      <header class="at-head"><h2>図鑑</h2>
        <div class="at-tabs" role="tablist"><button data-tab="animal" role="tab">🐾 動物</button><button data-tab="food" role="tab">🍎 食べ物</button></div>
        <button class="at-x" data-close aria-label="図鑑を閉じる">✕</button></header>
      <div class="at-planet" id="atPlanet"></div>
      <div class="at-tools"><input type="search" id="atQ" placeholder="名前でさがす" autocomplete="off" enterkeyhint="search"><button id="atLive" aria-pressed="false"></button></div>
      <div class="at-cats" id="atCats"></div>
      <div class="at-grid" id="atGrid"></div>
      <div class="at-detail hidden" id="atDetail"></div>`;
    this.bar = document.createElement('div');
    this.bar.className = 'at-bar hidden';
    host.root.append(this.bar, this.el);
    $(this.el, '[data-close]').onclick = () => this.close();
    this.el.querySelectorAll<HTMLElement>('[data-tab]').forEach(b => b.onclick = () => { this.tab = b.dataset.tab as Entry['kind']; this.cat = ''; this.render(); });
    const q = $<HTMLInputElement>(this.el, '#atQ');
    q.oninput = () => { this.query = q.value.trim(); this.renderGrid(); };
    $(this.el, '#atLive').onclick = () => { this.onlyLive = !this.onlyLive; this.render(); };
    this.seen = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { this.seen.unobserve(e.target); this.thumb(e.target as HTMLCanvasElement); } }, { root: $(this.el, '#atGrid'), rootMargin: '200px' });
    window.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape' && this.isOpen) { if (this.detailId) this.closeDetail(); else this.close(); } });
  }

  get isOpen() { return !this.el.classList.contains('hidden'); }

  open(o: { here?: { cell: number; name: string } | null; id?: string } = {}) {
    this.here = o.here ?? null;
    if (this.here) { this.cat = ''; this.query = ''; $<HTMLInputElement>(this.el, '#atQ').value = ''; }
    this.surveys.clear();
    this.el.classList.remove('hidden');
    document.body.classList.add('atlas-open');
    this.host.pause(true);
    if (o.id) this.tab = entryById(o.id)?.kind ?? this.tab;
    this.render();
    if (o.id) this.detail(o.id); else this.closeDetail();
  }
  close() {
    this.closeDetail();
    this.el.classList.add('hidden');
    document.body.classList.remove('atlas-open');
    this.host.pause(false);
  }

  // ---------- いまの地球で調べる ----------
  private survey(e: Entry): Survey | null {
    if (!e.need) return null;
    const hit = this.surveys.get(e.id); if (hit) return hit;
    const p = this.host.planet(); if (!p) return null;
    const n = e.need, cells: number[] = [], scores: number[] = [], air = airBlock(n.breath, p.air);
    // 割合は、海の種と川・海の両方にすむ種は海、そのほかは陸の広さに対して数える
    const inSea = n.kind === 'sea' || (n.kind === 'river' && n.seaToo);
    let base = 0;
    for (let c = 0; c < p.cells; c++) {
      const v = p.env(c), sea = v.depthM > 0;
      if (sea === inSea) base++;
      if (air) continue;
      const s = suits(n, v);
      if (s > 0) { cells.push(c); scores.push(s); }
    }
    const inBase = n.kind === 'river' && n.seaToo ? cells.filter(c => p.env(c).depthM > 0).length : cells.length;
    const why = air === 'o2' ? `空気の酸素が足りません（${kPa(p.air.pO2)}）` : air === 'co2' ? '空気の二酸化炭素が多すぎます'
      : cells.length ? null : base === 0 ? (n.kind === 'sea' ? '海がありません' : '陸がありません') : n.kind === 'sea' ? '水温や深さの合う海がありません' : '気温や雨の量の合う陸がありません';
    const r: Survey = { cells, scores, share: base ? inBase / base : 0, base: inSea ? '海' : '陸', why };
    this.surveys.set(e.id, r);
    return r;
  }
  private scoreHere(e: Entry) {
    const p = this.here && this.host.planet();
    return !p || !e.need || airBlock(e.need.breath, p.air) ? 0 : suits(e.need, p.env(this.here!.cell));
  }

  // ---------- 一覧 ----------
  private render() {
    this.el.querySelectorAll<HTMLElement>('[data-tab]').forEach(b => { const on = b.dataset.tab === this.tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    this.renderPlanet();
    const live = $(this.el, '#atLive'); live.classList.toggle('on', this.onlyLive); live.setAttribute('aria-pressed', String(this.onlyLive));
    live.textContent = this.tab === 'animal' ? '暮らせるものだけ' : '育つものだけ';
    live.classList.toggle('hidden', !!this.here);
    const cats = ['', ...catsOf(this.tab)];
    const box = $(this.el, '#atCats');
    box.innerHTML = cats.map(c => `<button data-cat="${c}" class="${c === this.cat ? 'on' : ''}">${c || 'すべて'}</button>`).join('');
    box.querySelectorAll<HTMLElement>('button').forEach(b => b.onclick = () => { this.cat = b.dataset.cat!; this.render(); });
    this.renderGrid();
  }

  /** いまの地球の空気で、図鑑の生き物が暮らせるかどうか */
  private renderPlanet() {
    const box = $(this.el, '#atPlanet'), p = this.host.planet(), word = this.tab === 'animal' ? '動物' : '食べ物';
    if (!p) { box.innerHTML = '<p>地球の計算がまだ届いていません。少し待ってから開き直してください。</p>'; return; }
    if (this.here) {
      const n = ENTRIES.filter(e => e.kind === this.tab && this.scoreHere(e) > 0).length, v = p.env(this.here.cell);
      const c = v.depthM > 0 ? `水温 ${v.tempC.toFixed(0)}℃・深さ ${Math.round(v.depthM).toLocaleString()} m` : `気温 ${v.tempC.toFixed(0)}℃・${v.precipMm === null ? '雨はまだ計算されていません' : `雨 ${Math.round(v.precipMm).toLocaleString()} mm/年`}・標高 ${Math.round(v.elevM).toLocaleString()} m`;
      box.innerHTML = `<p><b>📍 ${escapeHtml(this.here.name)}</b>に合う${word}：${n}種<br><small>${c}</small></p><button id="atAllPlaces">場所をはずす</button>`;
      $(box, '#atAllPlaces').onclick = () => { this.here = null; this.render(); };
      return;
    }
    const o2 = p.air.pO2 < O2_MIN.land, co2 = p.air.pCO2 > 5000;
    if (o2 || co2 || p.young) {
      box.innerHTML = `<p>${o2 || co2 ? `<b>この地球の空気では、陸の動物は息ができません。</b><br><small>酸素：${kPa(p.air.pO2)}${co2 ? '・二酸化炭素が多すぎます' : ''}</small>` : '<b>この地球は生まれたばかりで、気温や雨の分布がまだありません。</b><br><small>時間を1年ほど進めると、暮らせる所ができてきます。</small>'}</p><button id="atReady">気候のできた地球をひらく</button>`;
      $(box, '#atReady').onclick = () => { this.close(); this.host.ready(); };
    } else {
      box.innerHTML = `<p>いまの地球の気温・雨・海・空気から、${this.tab === 'animal' ? '暮らせる所' : '育つ所・とれる所'}を調べます。</p>${this.tab === 'animal' ? '<button class="go" id="atMeet">🧍 降りて会う</button>' : ''}`;
      const m = box.querySelector('#atMeet') as HTMLElement | null; if (m) m.onclick = () => this.meetAny();
    }
  }

  private renderGrid() {
    const grid = $(this.el, '#atGrid');
    const kata = (s: string) => s.toLowerCase().replace(/[ぁ-ん]/g, c => String.fromCharCode(c.charCodeAt(0) + 96));
    const q = kata(this.query);
    let list = ENTRIES.filter(e => e.kind === this.tab && (!this.cat || e.cat === this.cat) && (!q || kata(e.name + ' ' + (e.animal?.sci ?? '') + ' ' + e.cat).includes(q)));
    if (this.here) list = list.map(e => [e, this.scoreHere(e)] as const).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).map(x => x[0]);
    else if (this.onlyLive) list = list.filter(e => this.survey(e)?.cells.length);
    this.seen.disconnect();
    grid.scrollTop = 0;
    if (!list.length) { grid.innerHTML = `<p class="at-empty">${this.here ? 'この場所に合うものは、図鑑の中にはありません。' : this.query ? `「${escapeHtml(this.query)}」は見つかりません。` : 'いまの地球には、条件の合うものがありません。'}</p>`; return; }
    grid.innerHTML = list.map(e => { const s = this.survey(e); return `<button class="at-card" data-id="${e.id}"><canvas width="176" height="176" data-id="${e.id}"></canvas><b>${escapeHtml(e.name)}</b>${s ? `<i class="${s.cells.length ? 'ok' : 'no'}">${s.cells.length ? `${s.base}の ${pct(s.share)}` : 'いまは無理'}</i>` : `<i>${escapeHtml(e.cat)}</i>`}</button>`; }).join('');
    grid.querySelectorAll<HTMLElement>('.at-card').forEach(b => b.onclick = () => this.detail(b.dataset.id!));
    grid.querySelectorAll('canvas').forEach(c => this.seen.observe(c));
  }

  private s3() { return this.stage3d ??= new Stage3D(); }
  private thumb(c: HTMLCanvasElement) { const e = entryById(c.dataset.id!); if (e) this.s3().thumb(e, c); }

  // ---------- くわしく ----------
  private detail(id: string) {
    const e = entryById(id); if (!e) return;
    this.detailId = id;
    const s = this.survey(e), a = e.animal, d = e.detail;
    const row = (k: string, v?: string | null) => v ? `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>` : '';
    const chips = (title: string, list: (Entry | undefined)[]) => { const l = list.filter(Boolean) as Entry[]; return l.length ? `<h4>${title}</h4><div class="at-chips">${l.map(x => `<button data-go="${x.id}">${x.icon} ${escapeHtml(x.name)}</button>`).join('')}</div>` : ''; };
    const verb = e.kind === 'animal' ? '暮らせる' : e.fromAnimal ? 'もとの動物が暮らせる' : e.need?.kind === 'sea' ? 'とれる' : '育つ';
    const box = $(this.el, '#atDetail');
    const animalOf = e.fromAnimal ? entryById(e.fromAnimal) : undefined;
    box.innerHTML = `<div class="at-view"><canvas id="atView"></canvas><button class="at-back" data-back aria-label="一覧にもどる">←</button><small id="atSimple" class="hidden">簡単な形の仮モデル</small></div>
      <div class="at-info"><h3>${escapeHtml(e.name)}</h3><p class="at-sub">${a ? `<i>${escapeHtml(a.sci)}</i>${d?.family ? `・${escapeHtml([d.order, d.family].filter(Boolean).join(' '))}` : ''}` : escapeHtml(e.cat)}</p>
      ${e.note ? `<p>${escapeHtml(e.note)}</p>` : ''}
      ${e.need ? `<div class="at-now ${s?.cells.length ? 'ok' : ''}"><p>${!s ? '地球の計算を待っています' : s.cells.length ? `いまの地球で${verb}所は、<b>${s.base}の ${pct(s.share)}</b>` : `いまの地球に${verb}所はありません。${escapeHtml(s.why ?? '')}`}</p>${s?.cells.length ? `<div class="at-acts">${a && meetable(e) ? '<button class="go" data-meet>🧍 降りて会う</button>' : ''}<button data-show>🗺️ 場所を見る</button></div>` : ''}</div>` : ''}
      <dl>${a ? row('すみか', d?.habitat ?? a.habitat.text.replace(/（[^）]*地上には置かない）/, '')) + row('食べ物', d?.diet ?? DIET[a.diet]) + row('体重', `約 ${mass(a.massKg)}`) + row('寿命', d?.lifespan) : row('エネルギー', e.energy)}${e.need ? row(e.kind === 'animal' ? '合う環境' : '合う環境', needText(e)) : ''}</dl>
      ${chips('とれる食べ物', a ? foodsFrom(e.id) : [])}${chips('もとの動物', [animalOf])}${chips('材料', (e.madeOf ?? []).map(entryById))}${chips('これを使う食べ物', e.kind === 'food' ? usedIn(e.id) : [])}
      ${d?.sources?.length ? `<details><summary>出典（${d.sources.length}）</summary>${d.sources.map(u => /^https?:/i.test(u) ? `<a href="${escapeHtml(u)}" target="_blank" rel="noopener">${escapeHtml(u.replace(/^https?:\/\//i, ''))}</a>` : escapeHtml(u)).join('')}</details>` : ''}
      <p class="at-fine">数値はおよその値です。「${verb}所」は気温・雨・標高・水深・空気だけで調べた目安で、エサや大陸のちがいは考えていません。</p></div>`;
    box.classList.remove('hidden'); box.scrollTop = 0; $(box, '.at-info').scrollTop = 0;
    $(box, '[data-back]').onclick = () => this.closeDetail();
    const b = box.querySelector('[data-show]') as HTMLElement | null; if (b) b.onclick = () => this.showOne(e);
    const mt = box.querySelector('[data-meet]') as HTMLElement | null; if (mt) mt.onclick = () => this.meet(e);
    box.querySelectorAll<HTMLElement>('[data-go]').forEach(x => x.onclick = () => this.detail(x.dataset.go!));
    void this.s3().view(e, $<HTMLCanvasElement>(box, '#atView')).then(simple => { if (this.detailId === id) $(box, '#atSimple').classList.toggle('hidden', !simple); });
  }
  private closeDetail() { this.detailId = null; this.stage3d?.stop(); const b = $(this.el, '#atDetail'); b.classList.add('hidden'); b.innerHTML = ''; }

  // ---------- 地球で見る（宇宙からは場所の色だけ。動物は地面に降りてから） ----------
  private showOne(e: Entry) {
    const p = this.host.planet(), s = this.survey(e); if (!p || !s?.cells.length) return;
    this.shown = e.id;
    this.close();
    this.host.look(spread(s.cells, s.scores, p.centers, 1, 1)[0]);
    this.host.show({ cells: s.cells, scores: s.scores });
    this.renderBar();
  }
  /** その動物が暮らせる場所へ降りる */
  private meet(e: Entry) {
    const p = this.host.planet(), s = this.survey(e); if (!p || !s?.cells.length) return;
    this.want = e.id;
    this.close(); this.clear();
    this.host.land(spread(s.cells, s.scores, p.centers, 1, 1)[0]);
  }
  /** 会える動物の種類が多い陸へ降りる */
  private meetAny() {
    const p = this.host.planet(); if (!p) return;
    const n = new Uint16Array(p.cells);
    for (const e of ENTRIES) if (e.animal && meetable(e)) for (const c of this.survey(e)?.cells ?? []) if (p.env(c).depthM <= 0) n[c]++;
    const cells = Array.from(n.keys()).filter(c => n[c] > 0); if (!cells.length) return;
    const top = cells.reduce((m, c) => Math.max(m, n[c]), 0);
    this.want = null;
    this.close(); this.clear();
    this.host.land(spread(cells, cells.map(c => n[c] / top), p.centers, 1, 1)[0]);
  }

  /** 地面に降りたときに会う動物 */
  readonly fauna: FaunaSource = {
    at: cell => {
      const p = this.host.planet(); if (!p) return [];
      const v = p.env(cell);
      const list = ENTRIES.filter(e => e.animal && meetable(e) && !airBlock(e.need!.breath, p.air) && suits(e.need!, v) > 0)
        .map(e => ({ id: e.id, sea: v.depthM > 0, fly: e.animal!.move === 'fly', size: THREE.MathUtils.clamp(0.075 * e.heightM ** 0.33, 0.026, 0.14) }));
      // 会いに来た動物は、3匹に1匹くらいにする
      const w = list.find(a => a.id === this.want);
      return w ? [...list, ...Array(Math.ceil(list.length / 2)).fill(w)] : list;
    },
    first: () => this.want,
    model: id => entryModel(entryById(id)!)
  };
  /** 地面に降りた・地面から離れた */
  setLanded(cell: number | null) { if (cell === this.landed) return; this.landed = cell; this.renderBar(); }

  private renderBar() {
    const b = this.bar, e = this.shown ? entryById(this.shown) : null;
    let title = '', sub = '', off = () => this.clear();
    if (this.landed !== null) {
      const n = new Set(this.fauna.at(this.landed).map(a => a.id)).size;
      title = n ? `🐾 ここで暮らせる動物たち` : '🐾 ここで暮らせる動物はいません'; sub = n ? '動物を押すと、図鑑が開きます' : '別の場所に降りてみてください';
      off = () => { this.landed = null; this.host.hideFauna(); this.renderBar(); };
    } else if (e) {
      const s = this.survey(e); title = `${e.icon} ${escapeHtml(e.name)}`; sub = s?.cells.length ? `${s.base}の ${pct(s.share)}・緑ほどよく合う場所` : escapeHtml(s?.why ?? '');
    }
    b.classList.toggle('hidden', !title);
    document.body.classList.toggle('atlas-shown', !!title);
    if (!title) return;
    b.innerHTML = `<div><b>${title}</b><small>${sub}</small></div><button data-a="open">図鑑</button><button data-a="off" aria-label="表示を消す">✕</button>`;
    $(b, '[data-a=open]').onclick = () => this.landed !== null ? this.host.openHere() : this.open(e ? { id: e.id } : {});
    $(b, '[data-a=off]').onclick = off;
  }
  clear() { this.shown = null; this.host.show(null); this.renderBar(); }

  /** 地球の計算が進んだとき（約2回/秒）：3秒ごとに調べ直す */
  tick() {
    if (!this.shown || this.isOpen || performance.now() - this.shownAt < 3000 || !this.host.planet()) return;
    this.shownAt = performance.now();
    this.surveys.clear();
    const s = this.survey(entryById(this.shown)!);
    this.host.show({ cells: s?.cells ?? [], scores: s?.scores ?? [] });
    this.renderBar();
  }
  /** 惑星が変わった：前の惑星の印を消す */
  reset() { this.surveys.clear(); this.want = null; this.landed = null; this.clear(); }
  /** 自動テスト用：いまの地球で、項目ごとに合うセルの数 */
  counts() { this.surveys.clear(); return Object.fromEntries(ENTRIES.filter(e => e.need).map(e => [e.name, this.survey(e)?.cells.length ?? -1])); }
}

/** 降りたときに姿が見える動物か（深い海の種は、海の上からは見えない） */
const meetable = (e: Entry) => !!e.need && !(e.need.kind === 'sea' && e.need.depthM[0] > 0);
const pct = (x: number) => x >= 0.095 ? `${Math.round(x * 100)}%` : x >= 0.001 ? `${(x * 100).toFixed(1)}%` : 'ごく一部';
function needText(e: Entry) {
  const n = e.need!, r = ([a, b]: [number, number], u: string) => `${a}〜${b}${u}`;
  if (n.kind === 'sea') return [n.tempC ? `水温 ${r(n.tempC, '℃')}` : null, n.depthM[1] >= 9000 ? (n.depthM[0] ? `深さ ${n.depthM[0]} m より深い海` : '海') : `深さ ${r(n.depthM, ' m')}の海`].filter(Boolean).join('・');
  const coast = n.kind === 'land' && !!n.coastOnly, p = n.precipMm, rain = p[0] <= 0 ? (p[1] >= 9000 ? null : `雨 ${p[1]} mm/年まで`) : p[1] >= 9000 ? `雨 ${p[0]} mm/年より多い` : `雨 ${r(p, ' mm/年')}`;
  return [n.kind === 'river' ? (n.seaToo ? '川・湖と海' : '川・湖') : coast ? '海辺' : null, `年の気温 ${r(n.tempC, '℃')}`, rain, coast ? null : `標高 ${n.elevMaxM.toLocaleString()} m まで`].filter(Boolean).join('・');
}

/** 図鑑の立体表示：WebGL は1つだけ使い、一覧の小さな絵にも、くわしい画面にも写す（iPhone のメモリの節約） */
class Stage3D {
  private r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  private queue: { e: Entry; c: HTMLCanvasElement }[] = [];
  private running = false;
  private yaw = 0.5; private pitch = 0.22; private zoom = 1; private drag = false; private raf = 0; private token = 0;
  constructor() {
    this.r.setPixelRatio(1);
    const key = new THREE.DirectionalLight(0xfff4e0, 2.4); key.position.set(2, 4, 3);
    const rim = new THREE.DirectionalLight(0x9fc8ff, 0.9); rim.position.set(-3, 2, -3);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7ab0, 1.5), key, rim);
  }
  private draw(obj: THREE.Object3D, c: HTMLCanvasElement, yaw: number, pitch: number, zoom: number) {
    const w = c.width, h = c.height; if (!w || !h) return;
    this.r.setSize(w, h, false);
    this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
    const box = obj.userData.box as THREE.Box3 ?? (obj.userData.box = new THREE.Box3().setFromObject(obj));
    const ctr = box.getCenter(new THREE.Vector3()), rad = box.getSize(new THREE.Vector3()).length() / 2;
    const dist = rad / Math.sin(THREE.MathUtils.degToRad(14)) / Math.min(1, w / h) * 0.95 / zoom;
    this.cam.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(dist).add(ctr);
    this.cam.lookAt(ctr);
    this.scene.add(obj);
    this.r.render(this.scene, this.cam);
    this.scene.remove(obj);
    const g = c.getContext('2d')!; g.clearRect(0, 0, w, h); g.drawImage(this.r.domElement, 0, 0, w, h);
  }
  thumb(e: Entry, c: HTMLCanvasElement) { this.queue.push({ e, c }); if (!this.running) void this.run(); }
  private async run() {
    this.running = true;
    while (this.queue.length) {
      const { e, c } = this.queue.shift()!;
      if (!c.isConnected) continue;
      try { this.draw(await entryModel(e), c, 0.55, 0.25, 1); } catch (x) { console.warn('図鑑の絵を描けませんでした', e.id, x); }
      await new Promise(r => setTimeout(r, 0));
    }
    this.running = false;
  }
  async view(e: Entry, c: HTMLCanvasElement): Promise<boolean> {
    const my = ++this.token; cancelAnimationFrame(this.raf);
    this.yaw = 0.5; this.pitch = 0.22; this.zoom = 1;
    const obj = await entryModel(e);
    if (my !== this.token || !c.isConnected) return false;
    const dpr = Math.min(2, devicePixelRatio || 1), size = () => { c.width = Math.round(c.clientWidth * dpr); c.height = Math.round(c.clientHeight * dpr); };
    size();
    const pts = new Map<number, [number, number]>(); let gap = 0;
    c.onpointerdown = ev => { c.setPointerCapture(ev.pointerId); pts.set(ev.pointerId, [ev.clientX, ev.clientY]); this.drag = true; gap = 0; };
    c.onpointermove = ev => {
      const o = pts.get(ev.pointerId); if (!o) return;
      if (pts.size === 1) { this.yaw -= (ev.clientX - o[0]) * 0.01; this.pitch = THREE.MathUtils.clamp(this.pitch + (ev.clientY - o[1]) * 0.008, -0.5, 1.4); }
      pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
      if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (gap) this.zoom = THREE.MathUtils.clamp(this.zoom * d / gap, 0.7, 3); gap = d; }
    };
    c.onpointerup = c.onpointercancel = ev => { pts.delete(ev.pointerId); gap = 0; if (!pts.size) this.drag = false; };
    c.onwheel = ev => { ev.preventDefault(); this.zoom = THREE.MathUtils.clamp(this.zoom * (ev.deltaY < 0 ? 1.1 : 0.9), 0.7, 3); };
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let last = performance.now();
    const loop = (t: number) => {
      if (my !== this.token || !c.isConnected) return;
      this.raf = requestAnimationFrame(loop);
      if (Math.abs(c.width - c.clientWidth * dpr) > 2 || Math.abs(c.height - c.clientHeight * dpr) > 2) size();
      if (!this.drag && !still) this.yaw += Math.min(0.1, (t - last) / 1000) * 0.45;
      last = t; this.draw(obj, c, this.yaw, this.pitch, this.zoom);
    };
    this.raf = requestAnimationFrame(loop);
    return !!obj.userData.simple && e.kind === 'animal';
  }
  stop() { this.token++; cancelAnimationFrame(this.raf); }
}
