// ポーチ（持ち物の画面）：カテゴリー別のグリッド、選んだ物の大きな3Dプレビュー（指で回せる）、名前・説明・用途・性能・栄養、
// 装備する／外す・食べる・捨てる・つくる。開いている間はゲームの時間を止める（main.ts）。
import { BUILDS, CATEGORIES, ITEMS, RECIPES, SLOTS, type BuildKind, type Category, type ItemId, type Recipe, type Slot } from './data';
import { HOTBAR, isDwelling, type Game, type Placed } from './game';
import { ZCATS, zukanEntries, type ZCat } from './zukan';
import type { Atlas } from './atlas';
import { PouchStage } from './pouch-stage';
import { ALL_GOALS, GOALS, nextIn } from './goals';
import { CARRY_KG } from './inventory';
import { buildMesh } from './structures';
import { CROPS, JOBS, cropStage, villageStage, DEFAULT_VILLAGE_NAME } from './village';
import { JOB_ICON, JOB_LABEL, moodIcon, topNeed } from './people';
import { DISHES, ERAS, INGREDIENTS, MAX_SLOTS, METHODS, cookNutrition, eraIndex, methodById, resolveDish } from './cooking';

export type Screen = 'pouch' | 'goals' | 'rest' | 'map' | 'village' | 'cook' | 'craft' | 'equip' | 'build' | 'zukan' | 'store';
/** 左の列の画面（完成したものだけ並べる） */
const SCREENS: { id: Screen; icon: string; name: string }[] = [
  { id: 'pouch', icon: '🎒', name: '持ち物' },
  { id: 'rest', icon: '🛏️', name: '休む・家' },
  { id: 'goals', icon: '📜', name: 'やること' },
  { id: 'map', icon: '🗺️', name: '地図' },
  { id: 'village', icon: '🏘️', name: '集落・仲間' },
  { id: 'cook', icon: '🍖', name: '料理' },
  { id: 'craft', icon: '🛠️', name: '製作' },
  { id: 'equip', icon: '🧥', name: '装備' },
  { id: 'build', icon: '🏠', name: '建築' },
  { id: 'zukan', icon: '📖', name: '図鑑' },
];

type Tab = Category | 'craft';
/** 装備の空いている部位に、その部位の原始的な装備を影絵で出す（文字を読まなくても何を着る所か分かる） */
const SLOT_SILHOUETTE: Record<Slot, string> = { head: 'G1-A001', body: 'G1-A002', legs: 'G1-A004', feet: 'G1-A006', rhand: 'G1-T001', lhand: 'G1-A007' };
const PLACE_ICON: Record<string, string> = Object.fromEntries(Object.entries(BUILDS).map(([k, b]) => [k, b.icon]));
const PLACE_NAME: Record<string, string> = Object.fromEntries(Object.entries(BUILDS).map(([k, b]) => [k, b.name]));
const EMPTY_HINT: Record<Tab, string> = {
  weapon: '「つくる」で石槍や石斧を作ると、ここに入る', tool: '「つくる」で石の刃や火きり棒を作ると、ここに入る',
  food: '木の実を摘んだり、狩りで肉を手に入れると、ここに入る', dish: '焚き火で肉を焼くと、ここに入る',
  material: '石・枝・草などを拾うと、ここに入る', armor: '獲物を解体して毛皮を手に入れると、ここに入る', craft: '',
};
const $ = (id: string) => document.getElementById(id)!;
const esc = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);

export class Pouch {
  open = false;
  tab: Tab = 'weapon';
  sel: string | null = null;      // ItemId か レシピ id
  stage: PouchStage;
  screen: Screen = 'pouch';
  /** 全画面の地図（main.ts で作って渡す） */
  mapView: { open(): void; resize(): void } | null = null;
  private onClose?: () => void;
  // 料理
  method = 'grill';
  slots: ItemId[] = [];

  constructor(private game: Game, private atlas: Atlas) {
    this.stage = new PouchStage(atlas);
    $('phView').append(this.stage.canvas);
    document.querySelectorAll<HTMLElement>('#pouch .phClose').forEach(b => b.onclick = () => this.hide());
    $('phRail').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.go(b.dataset.scr as Screen); });
    $('ckIngr').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || b.classList.contains('dim')) return; if (this.slots.length < MAX_SLOTS) this.slots.push(b.dataset.id as ItemId); this.renderCook(); });
    $('ckSlots').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || b.dataset.i === undefined) return; this.slots.splice(Number(b.dataset.i), 1); this.renderCook(); });
    $('ckClear').onclick = () => { this.slots = []; this.renderCook(); };
    $('ckMethods').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; const m = methodById(b.dataset.id!)!; if (eraIndex(m.era) > eraIndex(this.game.era)) { this.game.say(`🔒 ${m.name}は${ERAS.find(x => x.id === m.era)!.name}から`); return; } this.method = m.id; this.renderCook(); });
    $('ckBook').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; const d = DISHES.find(x => x.id === b.dataset.id)!; this.slots = []; for (const [k, n] of Object.entries(d.ingredients) as [ItemId, number][]) for (let i = 0; i < n; i++) this.slots.push(k); this.method = d.methods[0]; this.renderCook(); });
    $('ckBtns').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return; const dish = this.game.cookDish(this.slots, this.method); if (dish) { this.known.add(dish); const left = this.slots.every(id => this.game.inv.count(id) >= this.slots.filter(x => x === id).length); if (!left) this.slots = []; } this.renderCook(); });
    $('phTabs').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.tab = b.dataset.tab as Tab; this.sel = null; this.render(); });
    $('phGrid').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.sel = b.dataset.id!; this.render(); });
    $('phBtns').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return; this.act(b.dataset.act!); });
    addEventListener('resize', () => this.layout());
  }

  /** 作ったことのある料理（「知っている料理」で明るく表示） */
  get known() { return { has: (id: ItemId) => this.game.knownDishes.includes(id), add: (_: ItemId) => {} }; }

  go(scr: Screen) {
    this.screen = scr;
    $('phRail').innerHTML = SCREENS.concat(scr === 'store' ? [{ id: 'store', icon: '📦', name: '物置' }] : []).map(x => `<button data-scr="${x.id}" class="${x.id === scr ? 'on' : ''}"><span>${x.icon}</span><small>${x.name}</small></button>`).join('');
    $('scrPouch').hidden = scr !== 'pouch'; $('scrCook').hidden = scr !== 'cook'; $('scrCraft').hidden = scr !== 'craft'; $('scrEquip').hidden = scr !== 'equip'; $('scrBuild').hidden = scr !== 'build'; $('scrStore').hidden = scr !== 'store'; $('scrZukan').hidden = scr !== 'zukan'; $('scrMap').hidden = scr !== 'map'; $('scrVillage').hidden = scr !== 'village'; $('scrRest').hidden = scr !== 'rest'; $('scrGoals').hidden = scr !== 'goals';
    // 3D表示の置き場所を、開いた画面に移す
    this.viewEl().append(this.stage.canvas);
    this.stage.clear();
    if (scr === 'pouch') this.render(); else if (scr === 'cook') this.renderCook(); else if (scr === 'craft') this.renderCraft(); else if (scr === 'equip') this.renderEquip(); else if (scr === 'build') this.renderBuild(); else if (scr === 'zukan') this.renderZukan(); else if (scr === 'map') this.mapView?.open(); else if (scr === 'village') this.renderVillage(); else if (scr === 'rest') this.renderRest(); else if (scr === 'goals') this.renderGoals(); else this.renderStore();
    this.railBadges();
    this.layout();
  }

  show(onClose?: () => void, scr: Screen = 'pouch') {
    this.open = true; this.onClose = onClose;
    $('pouch').hidden = false;
    if (scr !== 'pouch') { this.go(scr); return; }
    this.screen = 'pouch';
    // 最初は持っている物があるカテゴリーを開く
    if (this.tab !== 'craft' && !this.items(this.tab).length) this.tab = (CATEGORIES.find(c => this.items(c.id).length)?.id ?? 'weapon');
    this.go('pouch');
  }
  hide() { this.open = false; $('pouch').hidden = true; this.onClose?.(); }
  toggle(onClose?: () => void) { if (this.open) this.hide(); else this.show(onClose); }
  openCooking(onClose?: () => void) { this.show(onClose, 'cook'); }

  private items(cat: Category): ItemId[] {
    return this.game.inv.list().map(([id]) => id).filter(id => ITEMS[id].category === cat);
  }
  private viewEl() { return $(this.screen === 'cook' ? 'ckView' : this.screen === 'craft' ? 'crView' : this.screen === 'equip' ? 'eqView' : this.screen === 'build' ? 'buView' : this.screen === 'zukan' ? 'zkView' : 'phView'); }
  private layout() { const v = this.viewEl(); this.stage.resize(v.clientWidth, v.clientHeight); if (this.screen === 'map') this.mapView?.resize(); }
  private railBadges() { const n = RECIPES.filter(r => !r.place && !this.game.inv.missing(r).length).length; const b = $('phRail').querySelector('[data-scr="craft"]'); if (b) { b.querySelector('b')?.remove(); if (n) b.insertAdjacentHTML('beforeend', `<b>${n}</b>`); } }

  /** 建物の3D画像（フィールドと同じ形）を、ほかの持ち物と同じ光・角度で描いて入れる */
  private async buildIconInto(el: HTMLElement, kind: BuildKind) {
    const r = await this.stage.iconOf('build:' + kind, () => buildMesh(kind));
    let img = el.querySelector('img'); if (!img) { el.querySelector('.em')?.remove(); img = document.createElement('img'); img.alt = ''; el.prepend(img); }
    img.src = r.url;
  }
  private async iconInto(el: HTMLElement, atlasId: string) {
    const r = await this.stage.icon(atlasId);
    const img = el.querySelector('img') as HTMLImageElement | null;
    if (img) img.src = r.url;
    el.classList.toggle('ph', r.placeholder);
  }

  render() {
    const g = this.game;
    const craftable = RECIPES.filter(r => !g.inv.missing(r).length).length;
    void craftable; if (this.tab === 'craft') this.tab = 'weapon';
    $('phTabs').innerHTML = CATEGORIES.map(c => ({ id: c.id as Tab, icon: c.icon, name: c.name, n: this.items(c.id).length }))
      .map(t => `<button data-tab="${t.id}" class="${this.tab === t.id ? 'on' : ''} ${t.n ? '' : 'none'}"><span>${t.icon}</span><small>${t.name}</small>${t.id === 'craft' && t.n ? `<b>${t.n}</b>` : ''}</button>`).join('');
    $('phMass').textContent = `${g.inv.mass().toFixed(1)} kg${g.inv.mass() > CARRY_KG ? '（重い）' : ''}`;
    const grid = $('phGrid');
    if ((this.tab as Tab) === 'craft') {
      grid.innerHTML = RECIPES.map(r => {
        const ok = !g.inv.missing(r).length;
        const icon = PLACE_ICON[r.out] ?? '';
        return `<button data-id="${r.id}" class="cell ${ok ? '' : 'dim'} ${this.sel === r.id ? 'sel' : ''}">${icon ? `<span class="em">${icon}</span>` : '<img alt="">'}${ok ? '<i class="ok">✓</i>' : ''}${r.n > 1 ? `<i class="n">×${r.n}</i>` : ''}</button>`;
      }).join('');
      RECIPES.forEach((r, i) => { if (PLACE_ICON[r.out]) void this.buildIconInto(grid.children[i] as HTMLElement, r.out as BuildKind); else void this.iconInto(grid.children[i] as HTMLElement, ITEMS[r.out as ItemId].atlasId); });
      if (!this.sel) this.sel = RECIPES.find(r => !g.inv.missing(r).length)?.id ?? RECIPES[0].id;
    } else {
      const list = this.items(this.tab);
      const held = g.held();
      grid.innerHTML = list.length ? list.map(id => `<button data-id="${id}" class="cell ${held === id ? 'eq' : ''} ${this.sel === id ? 'sel' : ''}"><img alt="${ITEMS[id].name}">${g.inv.count(id) > 1 ? `<i class="n">×${g.inv.count(id)}</i>` : ''}${held === id ? '<i class="eqb">装備中</i>' : ''}</button>`).join('')
        : `<p class="empty">${CATEGORIES.find(c => c.id === this.tab)!.icon} まだ何もない<br><small>${EMPTY_HINT[this.tab]}</small></p>`;
      list.forEach((id, i) => void this.iconInto(grid.children[i] as HTMLElement, ITEMS[id].atlasId));
      if (!this.sel || !list.includes(this.sel as ItemId)) this.sel = list[0] ?? null;
    }
    this.renderDetail();
  }

  private renderDetail() {
    const g = this.game, info = $('phInfo'), btns = $('phBtns');
    if (!this.sel) { info.innerHTML = ''; btns.innerHTML = ''; $('phView').classList.add('blank'); return; }
    $('phView').classList.remove('blank');
    if (this.tab === 'craft') {
      const r = RECIPES.find(x => x.id === this.sel)!;
      this.renderRecipe(r);
      return;
    }
    const id = this.sel as ItemId, it = ITEMS[id];
    $('phView').dataset.em = '';
    void this.stage.show(it.atlasId);
    const placeholder = this.atlas.entries[it.atlasId]?.status !== 'official';
    const rows: string[] = [];
    const bar = (label: string, v: number, max: number, text: string, cls = '') => `<div class="st ${cls}"><span>${label}</span><i><b style="width:${Math.min(100, v / max * 100)}%"></b></i><em>${text}</em></div>`;
    if (it.tool) {
      rows.push(bar('⚔️ 攻撃力', it.tool.damage, 30, String(it.tool.damage)));
      rows.push(bar('📏 届く', it.tool.reach, 2.5, `${it.tool.reach} m`));
    }
    const thr = id === 'spear' ? 18 : id === 'stone' ? 12 : 0;
    if (thr) rows.push(bar('🎯 投げる', thr, 18, `${thr} m`));
    if (it.food) {
      const f = g.foodOf(id)!;
      rows.push(bar('🔥 カロリー', f.kcal, 400, `${Math.round(f.kcal)} kcal`, 'kcal'));
      const r1 = (v: number) => Math.round(v * 10) / 10;
      rows.push(bar('💪 たんぱく質', f.protein, 60, `${r1(f.protein)} g`));
      rows.push(bar('🧈 脂質', f.fat, 25, `${r1(f.fat)} g`));
      rows.push(bar('🍚 炭水化物', f.carb, 30, `${r1(f.carb)} g`));
      rows.push(bar('🍊 ビタミンC', f.vitC, 30, `${r1(f.vitC)} mg`));
      if (f.water) rows.push(bar('💧 水分', f.water, 1, `${r1(f.water)} L`));
      if (f.rawRisk) rows.push(`<div class="warn">⚠️ ${Math.round(f.rawRisk * 100)}% ほどの確率でおなかをこわす（${id === 'raw_meat' ? '焼くと安全' : '生水'}）</div>`);
    }
    if (it.wear) { rows.push(bar('🌡️ 保温', it.wear.insulation, 0.4, `+${Math.round(it.wear.insulation / 0.9 * 100)}%`)); rows.push(bar('🛡️ 防御', it.wear.defense, 5, `+${it.wear.defense}`)); }
    const dl = g.durabilityLeft(id); if (dl !== null) rows.push(bar('🔧 耐久', dl, 1, `のこり ${Math.round(dl * it.durability!)} / ${it.durability} 回`));
    rows.push(`<div class="st"><span>⚖️ 重さ</span><em>${it.massKg} kg</em></div>`);
    const uses = RECIPES.filter(r => r.need[id] || r.tools?.includes(id));
    info.innerHTML = `<h3>${it.name}${placeholder ? '<small class="phl">仮モデル</small>' : ''}</h3>
      <p class="desc">${it.note}</p>
      ${it.use ? `<p class="use"><b>使い方</b>${it.use}${it.cond ? `<br><small>条件：${it.cond}</small>` : ''}</p>` : ''}
      ${rows.join('')}
      ${uses.length ? `<div class="uses"><span>🛠️ 材料になる</span>${uses.map(r => `<em>${PLACE_ICON[r.out] ?? ITEMS[r.out as ItemId].icon} ${PLACE_NAME[r.out] ?? ITEMS[r.out as ItemId].name}</em>`).join('')}</div>` : ''}`;
    const held = g.held() === id;
    const b: string[] = [];
    if (HOTBAR.includes(id)) b.push(`<button data-act="equip" class="main">${held ? '✊ 外す' : `${it.icon} 装備する`}</button>`);
    if (it.wear) { const on = g.worn(it.wear.slot) === id; b.push(`<button data-act="wear" class="main">${on ? '外す' : `${it.icon} 身につける`}</button>`); }
    if (it.food) b.push(`<button data-act="eat" class="main">${it.food.kcal ? '😋 食べる' : '💧 飲む'}</button>`);
    b.push('<button data-act="drop">🗑️ 1つ捨てる</button>');
    btns.innerHTML = b.join('');
  }

  private renderRecipe(r: Recipe) {
    const g = this.game, info = $('phInfo'), btns = $('phBtns');
    const placed = !!PLACE_ICON[r.out];
    if (placed) { $('phView').dataset.em = ''; this.stage.showObject('build:' + r.out, () => buildMesh(r.out as BuildKind)); }
    else { $('phView').dataset.em = ''; void this.stage.show(ITEMS[r.out as ItemId].atlasId); }
    const name = placed ? PLACE_NAME[r.out] : ITEMS[r.out as ItemId].name;
    const chips = Object.entries(r.need).map(([k, n]) => { const have = g.inv.count(k as ItemId); return `<em class="${have >= n! ? 'ok' : 'no'}">${ITEMS[k as ItemId].icon} ${ITEMS[k as ItemId].name} ${have}/${n}</em>`; });
    const tools = (r.tools ?? []).map(t => `<em class="${g.inv.count(t) ? 'ok' : 'no'}">${ITEMS[t].icon} ${ITEMS[t].name}（道具・なくならない）</em>`);
    const it = placed ? null : ITEMS[r.out as ItemId];
    info.innerHTML = `<h3>${name}${r.n > 1 ? ` ×${r.n}` : ''}</h3><p class="desc">${r.note}${placed ? '（目の前に置く）' : ''}</p>
      <div class="need"><span>必要な物</span>${[...chips, ...tools].join('')}</div><div class="st"><span>⏱️ 時間</span><em>${r.minutes} 分</em></div>
      ${it?.use ? `<p class="use"><b>使い方</b>${it.use}</p>` : ''}`;
    const miss = g.inv.missing(r);
    btns.innerHTML = `<button data-act="craft" class="main" ${miss.length ? 'disabled' : ''}>🛠️ つくる</button>`;
  }

  private act(a: string) {
    const g = this.game;
    if (a === 'craft') {
      const r = RECIPES.find(x => x.id === this.sel)!;
      if (g.craft(r)) { if (r.place) { this.hide(); return; } this.tab = ITEMS[r.out as ItemId].category; this.sel = r.out; }
    } else {
      const id = this.sel as ItemId;
      if (a === 'equip') g.equip(g.held() === id ? null : id);
      if (a === 'wear') { const sl = ITEMS[id].wear!.slot; if (g.worn(sl) === id) g.unwear(sl); else g.wearItem(id); }
      if (a === 'eat') g.eat(id);
      if (a === 'drop') g.drop(id);
    }
    this.render();
  }

  // ---------- 建築 ----------
  buildSel = 'campfire';
  private buWired = false;
  renderBuild() {
    const g = this.game;
    if (!this.buWired) {
      this.buWired = true;
      $('buList').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.buildSel = b.dataset.id!; this.renderBuild(); });
      $('buBtns').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return; g.beginBuild(this.buildSel); this.hide(); });
    }
    const list = RECIPES.filter(r => r.place);
    $('buList').innerHTML = list.map(r => { const miss = g.inv.missing(r).length; return `<button data-id="${r.id}" class="cell ${miss ? 'dim' : ''} ${this.buildSel === r.id ? 'sel' : ''}" aria-label="${BUILDS[r.out as BuildKind].name}"><img alt="">${miss ? `<i class="miss">−${miss}</i>` : '<i class="ok">✓</i>'}</button>`; }).join('');
    list.forEach((x, i) => void this.buildIconInto($('buList').children[i] as HTMLElement, x.out as BuildKind));
    const r = list.find(x => x.id === this.buildSel) ?? list[0], bd = BUILDS[r.out as BuildKind];
    const rows: { id: ItemId; need: number; tool: boolean }[] = [...(Object.entries(r.need) as [ItemId, number][]).map(([id, n]) => ({ id, need: n, tool: false })), ...(r.tools ?? []).map(id => ({ id, need: 1, tool: true }))];
    $('buNeed').innerHTML = rows.map(x => { const have = g.inv.count(x.id), ok = have >= x.need; return `<div class="need ${ok ? '' : 'no'}"><div class="pic"><img alt="${ITEMS[x.id].icon}"></div><div><b>${ITEMS[x.id].name}${x.tool ? '<span class="tl">道具・なくならない</span>' : ''}</b><span class="cnt">${have} / ${x.need}</span>${ok ? '' : `<small>📍 ${ITEMS[x.id].source ?? '「製作」で作る'}</small>`}</div></div>`; }).join('');
    rows.forEach((x, i) => { const el = $('buNeed').children[i]?.querySelector('.pic') as HTMLElement; if (el) void this.stage.icon(ITEMS[x.id].atlasId).then(res => { const img = el.querySelector('img'); if (img) img.src = res.url; }); });
    $('buView').dataset.em = ''; this.stage.showObject('build:' + r.out, () => buildMesh(r.out as BuildKind));
    const count = r.out === 'campfire' ? g.fires.length : g.placed.filter(p => p.kind === r.out).length;
    $('buInfo').innerHTML = `<h3>${bd.icon} ${bd.name}</h3><p>${bd.note}</p><p>📐 大きさ ${bd.w} × ${bd.d} m・置ける傾き（高さの差）${bd.maxRise} m まで${bd.solid ? '・通れない' : ''}</p><p>⏱️ ${r.minutes} 分　🏠 建てた数 ${count}</p><p style="opacity:.8">「配置する」を押すと、目の前に半透明の見本が出る。歩いて場所を決め、⟲⟳で向き、⬆⬇で距離。緑なら建てられる。</p>`;
    const miss = g.inv.missing(r);
    $('buBtns').innerHTML = `<button ${miss.length ? 'disabled' : ''}>${miss.length ? `素材が ${miss.length} 種類たりない` : '📐 配置する'}</button>`;
  }

  // ---------- 図鑑 ----------
  zkCat: ZCat = 'animal';
  zkSel = '';
  /** 図鑑で開いて見た項目（「NEW」印を消す。セーブには入れない） */
  private zkSeen = new Set<string>();
  private zkWired = false;
  renderZukan() {
    const g = this.game, all = zukanEntries(g.eco.local.filter(s => s.huntable || g.discovered.has(s.atlasId)), g.region.localPlants);
    if (!this.zkWired) {
      this.zkWired = true;
      $('zkTabs').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.zkCat = b.dataset.cat as ZCat; this.zkSel = ''; this.renderZukan(); });
      $('zkGrid').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.zkSel = b.dataset.id!; this.renderZukan(); });
      $('zkIn').addEventListener('click', () => this.stage.zoomBy(0.8));
      $('zkOut').addEventListener('click', () => this.stage.zoomBy(1.25));
    }
    const found = all.filter(e => g.discovered.has(e.atlasId)).length;
    $('zkCount').textContent = `📖 ${found} / ${all.length}`;
    $('zkTabs').innerHTML = ZCATS.map(c => { const list = all.filter(e => e.cat === c.id); return `<button data-cat="${c.id}" class="${this.zkCat === c.id ? 'on' : ''}" aria-label="${c.name}">${c.icon}<small>${list.filter(e => g.discovered.has(e.atlasId)).length}/${list.length}</small></button>`; }).join('');
    const list = all.filter(e => e.cat === this.zkCat);
    if (!list.some(e => e.atlasId === this.zkSel)) this.zkSel = (list.find(e => g.discovered.has(e.atlasId)) ?? list[0])?.atlasId ?? '';
    $('zkGrid').innerHTML = list.map(e => { const known = g.discovered.has(e.atlasId); const isNew = known && !this.zkSeen.has(e.atlasId); return `<button data-id="${e.atlasId}" class="cell ${known ? '' : 'unk'} ${this.zkSel === e.atlasId ? 'sel' : ''}" aria-label="${known ? e.name : '未発見'}"><img alt="">${isNew ? '<i class="new">NEW</i>' : ''}</button>`; }).join('');
    list.forEach((e, i) => void this.iconInto($('zkGrid').children[i] as HTMLElement, e.atlasId));
    const e = list.find(x => x.atlasId === this.zkSel);
    if (!e) { $('zkInfo').innerHTML = ''; this.stage.clear(); return; }
    const known = g.discovered.has(e.atlasId), entry = this.stage.entry(e.atlasId);
    if (known) { this.zkSeen.add(e.atlasId); void this.stage.show(e.atlasId); }
    else this.stage.clear();
    $('zkInfo').innerHTML = known
      ? `<h3>${e.name}<span class="tag ${entry?.status === 'official' ? 'off' : ''}">${entry?.status === 'official' ? '図鑑の正式モデル' : entry?.status === 'candidate' && entry.model ? '制作室のモデル（レビュー待ち）' : '仮モデル'}</span></h3><small style="opacity:.6">図鑑ID ${e.atlasId}</small>
        <dl><dt>🏞️ すむ所・とれる所</dt><dd>${e.habitat}</dd><dt>🔎 特徴</dt><dd>${e.features}</dd><dt>🛠️ 使い道</dt><dd>${e.uses}</dd>${e.nutrition ? `<dt>🍽️ 栄養</dt><dd>${e.nutrition}</dd>` : ''}</dl>`
      : `<h3>？？？</h3><p style="opacity:.85">まだ見つけていない。<br>ヒント：${e.how}と図鑑に登録される。</p>`;
  }

  // ---------- 物置 ----------
  box: Placed | null = null;
  private stWired = false;
  openStorage(box: Placed, onClose?: () => void) { this.box = box; this.show(onClose, 'store'); }
  // ---------- 集落 ----------
  renderVillage() {
    const g = this.game, v = g.village, el = $('vgBody');
    if (!v) {
      const why = g.map.home ? '' : '先に小屋を建てるか、地図で「ここを家に」して家を決めよう';
      el.className = 'vg-body vg-new';
      const step = (ok: boolean, t: string) => `<li class="${ok ? 'ok' : ''}">${ok ? '✅' : '⬜'} ${t}${ok ? '<b>済み</b>' : ''}</li>`;
      const shelters = g.placed.filter(p => isDwelling(p.kind)).length;
      el.innerHTML = `<div class="vgCard"><div class="vgBig">⛺</div><h3>自分の集落をつくる</h3>
        <ol class="vgSteps">${step(shelters > 0, `🛖 簡易住居を建てる（建築 → 簡易住居：枝8・落ち葉6・ひも2・石の刃）か、丸太で家を作る${shelters > 1 ? `　${shelters}軒` : ''}`)}${step(!!g.map.home, '🏠 家を決める（最初の簡易住居が自動で家になる）')}${step(false, '✏️ 下で名前を付けて「集落をつくる」を押す')}</ol>
        <p>家のまわり（半径 45 m）が集落になります。建物・畑・物置の在庫をまとめて見られます。仲間が住むと仕事を任せられ、集落が育ちます。</p>
        <label>集落の名前 <input id="vgNameIn" maxlength="16" value="${DEFAULT_VILLAGE_NAME}"></label>
        <button id="vgFound" class="big" ${why ? 'disabled' : ''}>🏘️ 集落をつくる</button>${why ? `<small class="why">${why}</small>` : ''}</div>`;
      el.insertAdjacentHTML('beforeend', `<div class="vgCol">${this.peopleList()}</div>`);
      $('vgFound').onclick = () => { const err = g.foundVillage(($('vgNameIn') as HTMLInputElement).value); if (err) g.say(err); this.renderVillage(); };
      $('vgName').textContent = '';
      return;
    }
    const info = g.villageInfo()!, res = g.people.residents(), pop = 1 + res.length, st = villageStage(pop, info.nBuild);
    $('vgName').textContent = `${st.icon} ${v.name}`;
    el.className = 'vg-body';
    const kinds = Object.keys(BUILDS) as BuildKind[];
    const days = g.villageDays(), hs = g.people.housing();
    const stock = info.stock.slice(0, 15).map(([id, n]) => `<div class="cell" title="${ITEMS[id].name}"><img alt=""><b>${n}</b></div>`).join('');
    el.innerHTML = `
      <div class="vgCol vgSum">
        <div class="vgBig">${st.icon}</div>
        <div class="vgTitle"><b id="vgShowName">${esc(v.name)}</b><button id="vgRename" aria-label="名前を変える">✏️</button></div>
        <div class="vgStage">${st.name}</div>
        <div class="vgStat"><span>👤</span><b>${pop}</b><small>人（あなた${res.length ? `と住民${res.length}人` : ''}）</small></div>
        <div class="vgStat"><span>🏠</span><b>${info.nBuild}</b><small>建物</small></div>
        <div class="vgStat"><span>🛏️</span><b>${hs.housed}/${res.length}</b><small>住む所（空き ${Math.max(0, hs.beds - hs.housed)}）</small></div>
        <div class="vgStat"><span>⭕</span><b>${v.r}</b><small>m（家から）</small></div>
        ${st.next ? `<div class="vgNext">次は ${st.next.icon} ${st.next.name}：${[st.next.needPop ? `仲間 あと${st.next.needPop}人` : '', st.next.needBuilds ? `建物 あと${st.next.needBuilds}` : ''].filter(Boolean).join('・')}</div>` : ''}
      </div>
      <div class="vgCol">
        <h4>🏗️ 建物</h4>
        <div class="vgBuilds">${kinds.map(k => `<div class="${info.builds[k] ? '' : 'none'}"><span>${BUILDS[k].icon}</span><b>${info.builds[k] ?? 0}</b><small>${BUILDS[k].name.replace(/（.*）/, '')}</small></div>`).join('')}</div>
        <h4>🌱 畑</h4>
        ${info.farms.length ? info.farms.map(f => f.crop ? `<div class="vgFarm"><span>${CROPS[f.crop.kind].icon}</span><i><u style="width:${Math.round(f.crop.growth * 100)}%"></u></i><small>${cropStage(f.crop)}${f.crop.moist <= 0.15 ? '・💧乾いている' : ''}</small></div>` : `<div class="vgFarm empty"><span>🟫</span><small>何も植えていない</small></div>`).join('') : '<p class="vgEmpty">畑はまだ無い（建築 → 畑）</p>'}
      </div>
      <div class="vgCol">
        <h4>📦 物置の在庫 <small>🍖 ${Math.round(info.kcal).toLocaleString()} kcal（${pop}人で 約${days < 1 ? days.toFixed(1) : Math.floor(days)}日分）${days < 2 && res.length ? ' ⚠️' : ''}</small></h4>
        <div class="grid vgStock">${stock || '<p class="vgEmpty">集落の物置は空（物置にしまった物だけを数える）</p>'}</div>
      </div>
      <div class="vgCol">
        <h4>🧑‍🌾 仕事</h4>
        <div class="vgJobs">${JOBS.map(j => { const who = res.filter(r => r.job === j.id); const ready = true; return `<div class="${who.length ? 'on' : ''}" title="${j.note}"><span>${j.icon}</span>${j.name}<b>${ready ? who.length + '人' : '準備中'}</b><small>${who.map(r => esc(r.name)).join('・')}</small></div>`; }).join('')}</div>
        <small class="why">住民に話しかけて、仕事を頼めます</small>
        ${this.peopleList()}
      </div>`;
    info.stock.slice(0, 15).forEach(([id], i) => void this.iconInto($('vgBody').querySelectorAll('.vgStock .cell')[i] as HTMLElement, ITEMS[id].atlasId));
    $('vgRename').onclick = () => {
      const t = $('vgShowName'); t.outerHTML = `<input id="vgNameIn" maxlength="16" value="${esc(v.name)}"><button id="vgNameOk">OK</button>`;
      ($('vgNameIn') as HTMLInputElement).focus();
      $('vgNameOk').onclick = () => { const err = g.renameVillage(($('vgNameIn') as HTMLInputElement).value); if (err) g.say(err); this.renderVillage(); };
    };
  }

  /** 出会った人の一覧（気分・信頼・役目・距離・欲求） */
  private peopleList() {
    const g = this.game, P = g.player, met = g.people.people.filter(p => p.met && p.alive);
    if (!met.length) return '<h4>👥 出会った人</h4><p class="vgEmpty">まだだれにも会っていない。地図の外へ歩くと、旅の人に出会うことがある</p>';
    const order = { resident: 0, follow: 1, wait: 2, wild: 3 } as const;
    return `<h4>👥 出会った人 <small>${met.length}人</small></h4><div class="vgPeople">${met.sort((a, b) => order[a.role] - order[b.role] || b.trust - a.trust).map(p => {
      const need = topNeed(p), d = Math.hypot(p.x - P.x, p.z - P.z);
      const role = p.role === 'resident' ? (p.job ? JOB_ICON[p.job] + ' ' + JOB_LABEL[p.job] : '🏡 住民') : p.role === 'follow' ? '🚶 同行' : p.role === 'wait' ? '✋ 待機' : '🌿 旅の人';
      const love = p.bond ? `・${p.bond.stage === 'married' ? '💍' : p.bond.stage === 'living' ? '🏠' : '💕'}${esc(g.people.partnerName(p) ?? '')}` : '';
      return `<div><span class="f">${moodIcon(p)}</span><b>${esc(p.name)}</b><small>${role}・${d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1) + ' km'}${need ? '・' + need.icon : ''}${love}</small><i title="信頼"><u style="width:${Math.round(p.trust)}%"></u></i></div>`; }).join('')}</div>${this.coupleList()}`;
  }
  /** 交際・同居・結婚している2人（G2-7） */
  private coupleList() {
    const cs = this.game.people.couples(); if (!cs.length) return '';
    const L = { dating: '💕 交際中', living: '🏠 いっしょに暮らす', married: '💍 結婚' } as const;
    return `<h4>💞 カップル <small>${cs.length}組</small></h4><div class="vgPeople">${cs.map(c => `<div><span class="f">${L[c.stage].slice(0, 2)}</span><b>${esc(c.a.name)} と ${c.b === 'player' ? 'あなた' : esc(c.b.name)}</b><small>${L[c.stage].slice(3)}</small></div>`).join('')}</div>`;
  }

  /** 休む・家（2026-12-18）：眠る（自動でセーブ）・家に戻る・セーブする。まちがえて押さないようメニューの中に置く */
  renderRest() {
    const g = this.game, el = $('rsBody'), sb = g.sleepBlock();
    const hh = Math.floor(g.weather.hour), mm = Math.floor((g.weather.hour % 1) * 60);
    const fmt = (d: number) => d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1) + ' km';
    const fmin = (m: number) => m < 60 ? m + '分' : (m / 60).toFixed(1) + '時間';
    const card = (act: string, icon: string, title: string, note: string, block: string | null) =>
      `<button class="rsCard" data-act="${act}" ${block ? 'disabled' : ''}><span>${icon}</span><b>${title}</b><small>${esc(block ?? note)}</small></button>`;
    const dests = g.destinations();
    const rows = dests.map(d => {
      const t = g.tripTo(d.x, d.z), blk = g.goBlock(d.x, d.z);
      return `<div class="rsDest ${d.home ? 'home' : ''}"><span>${d.icon}</span><div class="t"><b>${esc(d.label)}</b><small>${fmt(t.d)}・歩いて約${fmin(t.min)}</small></div>
        <button data-go="${d.key}" ${blk ? 'disabled' : ''}>${blk ? esc(blk) : '戻る'}</button>${!d.home && d.placedId !== undefined ? `<button data-home="${d.placedId}" class="sub">ここを家に</button>` : ''}</div>`;
    }).join('');
    el.innerHTML = `<div class="rsInfo">🕒 ${g.weather.day}日目 ${hh}:${String(mm).padStart(2, '0')}${g.weather.night ? '（夜）' : ''}・😪 疲れ ${Math.round(g.body.fatigue)}・❤️ 体力 ${Math.round(g.body.hp)}</div>
      <div class="rsCards">
        ${card('sleep', '💤', g.onBed() ? '寝床で眠る' : '眠る', `${g.onBed() ? 'よく休める' : '地面で眠る（寝床の上だとよく休める）'}。眠るとき自動でセーブする`, sb)}
        ${card('save', '💾', 'セーブする', 'いまの続きを、このブラウザに保存する', null)}
      </div>
      <h4 class="rsH">🏠 戻る（歩いたぶん時間が進み、おなかもすく）</h4>
      ${rows || '<p class="vgEmpty">戻れる所がまだない。簡易住居を建てると、最初の1軒が家になる</p>'}`;
    el.onclick = e => {
      const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null; if (!b || b.disabled) return;
      if (b.dataset.act === 'sleep') { if (g.sleep()) this.hide(); else this.renderRest(); return; }
      if (b.dataset.act === 'save') { this.onSave?.(); g.say('💾 セーブした'); this.renderRest(); return; }
      if (b.dataset.home) { g.makeHome(Number(b.dataset.home)); this.onSave?.(); this.renderRest(); return; }
      const d = dests.find(x => x.key === b.dataset.go);
      if (d) { if (g.goTo(d.x, d.z, d.label)) this.hide(); else this.renderRest(); }
    };
  }
  /** やること（goals.ts）：分野ごとに、達成 ✅ と次の一歩 */
  renderGoals() {
    const g = this.game, done = ALL_GOALS.filter(x => g.achieved.has(x.id)).length;
    $('glCount').textContent = `${done} / ${ALL_GOALS.length}`;
    $('glBody').innerHTML = GOALS.map(gr => {
      const next = nextIn(g, gr), n = gr.goals.filter(x => g.achieved.has(x.id)).length;
      return `<section class="glCard"><h4>${gr.icon} ${gr.name}<small>${n}/${gr.goals.length}</small></h4><ul>${gr.goals.map(x => {
        const ok = g.achieved.has(x.id), isNext = x === next;
        return `<li class="${ok ? 'ok' : isNext ? 'next' : ''}"><span>${ok ? '✅' : isNext ? '👉' : '⬜'}</span><div><b>${esc(x.title)}</b>${isNext ? `<small>${esc(x.hint)}</small>` : ''}</div></li>`;
      }).join('')}</ul>${next ? '' : '<p class="glAll">ぜんぶ達成！</p>'}</section>`;
    }).join('');
  }
  /** セーブする（main.ts が入れる） */
  onSave?: () => void;

  renderStore() {
    const g = this.game, box = this.box; if (!box) return;
    if (!this.stWired) {
      this.stWired = true;
      $('stInv').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || !this.box) return; g.storeItem(this.box, b.dataset.id as ItemId); this.renderStore(); });
      $('stBox').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || !this.box) return; g.takeItem(this.box, b.dataset.id as ItemId); this.renderStore(); });
    }
    const inv = g.inv.list(), stored = box.items ?? [];
    const cell = (id: ItemId, n: number) => `<button data-id="${id}" class="cell" aria-label="${ITEMS[id].name}"><img alt="${ITEMS[id].icon}"><i class="n">×${n}</i></button>`;
    $('stInv').innerHTML = inv.map(([id, n]) => cell(id, n)).join('') || '<p class="empty">何も持っていない</p>';
    $('stBox').innerHTML = stored.map(([id, n]) => cell(id, n)).join('') || '<p class="empty">空っぽ</p>';
    inv.forEach(([id], i) => void this.iconInto($('stInv').children[i] as HTMLElement, ITEMS[id].atlasId));
    stored.forEach(([id], i) => void this.iconInto($('stBox').children[i] as HTMLElement, ITEMS[id].atlasId));
  }

  // ---------- 装備 ----------
  eqSlot: Slot = 'body';
  private eqWired = false;
  renderEquip() {
    const g = this.game;
    if (!this.eqWired) {
      this.eqWired = true;
      const pick = (e: Event) => { const b = (e.target as HTMLElement).closest('button'); if (!b?.dataset.slot) return; this.eqSlot = b.dataset.slot as Slot; this.renderEquip(); };
      $('eqLeft').addEventListener('click', pick); $('eqRight').addEventListener('click', pick);
      $('eqPick').addEventListener('click', e => {
        const b = (e.target as HTMLElement).closest('button'); if (!b) return;
        if (b.dataset.wear) { const id = b.dataset.wear as ItemId; if (this.eqSlot === 'rhand') g.equip(id); else g.wearItem(id); }
        else if (b.dataset.off) g.unwear(this.eqSlot);
        else if (b.dataset.make) { this.craftSel = b.dataset.make; this.go('craft'); return; }
        this.renderEquip();
      });
    }
    const worn = Object.fromEntries(SLOTS.map(s => [s.id, g.worn(s.id)])) as Record<Slot, ItemId | null>;
    const slotBtn = (s: typeof SLOTS[number]) => { const id = worn[s.id]; return `<button data-slot="${s.id}" class="${this.eqSlot === s.id ? 'on' : ''} ${id ? 'worn' : ''}">${id ? '<img alt="">' : '<img class="sil" alt="">'}<small>${s.name}${id ? '' : '（なし）'}</small></button>`; };
    $('eqLeft').innerHTML = SLOTS.filter(s => ['head', 'body', 'legs', 'feet'].includes(s.id)).map(slotBtn).join('');
    $('eqRight').innerHTML = SLOTS.filter(s => ['rhand', 'lhand'].includes(s.id)).map(slotBtn).join('');
    for (const col of ['eqLeft', 'eqRight']) for (const b of Array.from($(col).children) as HTMLElement[]) { const sl = b.dataset.slot as Slot, id = worn[sl]; void this.iconInto(b, id ? ITEMS[id].atlasId : SLOT_SILHOUETTE[sl]); }
    // 体温と防御
    const ins = g.insulation(), def = g.defense();
    $('eqStats').innerHTML = `<span title="保温（服の暖かさ）">🧣 ${Math.round(ins / 0.9 * 100)}%</span><span title="防御（動物の攻撃のけがを減らす）">🛡️ ${def}<small>（けが −${Math.round(Math.min(0.6, def * 0.06) * 100)}%）</small></span><span title="体温 / 気温">🧍 ${g.body.temp.toFixed(1)}℃ <small>/ 🌳 ${g.weather.airTemp(g.player.y).toFixed(0)}℃</small></span>`;
    void this.stage.showHero(worn);
    // 選んだ部位に身につけられる物
    const slot = SLOTS.find(s => s.id === this.eqSlot)!;
    const cands = this.eqSlot === 'rhand' ? HOTBAR.filter(id => g.inv.count(id) > 0) : (Object.keys(ITEMS) as ItemId[]).filter(id => ITEMS[id].wear?.slot === this.eqSlot && g.inv.count(id) > 0);
    const recipes = RECIPES.filter(r => !r.place && (this.eqSlot === 'rhand' ? HOTBAR.includes(r.out as ItemId) : ITEMS[r.out as ItemId]?.wear?.slot === this.eqSlot) && g.inv.count(r.out as ItemId) < 1);
    const eff = (id: ItemId) => { const w = ITEMS[id].wear, t = ITEMS[id].tool; return w ? `🌡️ 保温 +${Math.round(w.insulation / 0.9 * 100)}%　🛡️ 防御 +${w.defense}` : t ? `⚔️ 攻撃力 ${t.damage}　📏 ${t.reach} m` : ''; };
    $('eqPick').innerHTML = `<h4>${slot.icon} ${slot.name}</h4>`
      + cands.map(id => `<button class="opt ${worn[this.eqSlot] === id ? 'on' : ''}" data-wear="${id}"><img alt="${ITEMS[id].icon}"><span><b>${ITEMS[id].name}${worn[this.eqSlot] === id ? '（身につけている）' : ''}</b><small>${eff(id)}</small></span></button>`).join('')
      + (worn[this.eqSlot] ? '<button class="off" data-off="1">外す</button>' : '')
      + (!cands.length ? '<p>まだ持っていない。</p>' : '')
      + recipes.slice(0, 3).map(r => { const miss = g.inv.missing(r).length; return `<button class="make ${miss ? 'lack' : ''}" data-make="${r.id}">🛠️ ${ITEMS[r.out as ItemId].name}を作る${miss ? `<small>素材が ${miss} 種類たりない</small>` : ''}</button>`; }).join('<div style="height:6px"></div>');
    cands.forEach((id, i) => { const el = $('eqPick').querySelectorAll('.opt')[i] as HTMLElement; if (el) void this.stage.icon(ITEMS[id].atlasId).then(r => { const img = el.querySelector('img'); if (img) img.src = r.url; }); });
  }

  // ---------- 製作 ----------
  craftSel = 'flake';
  private wired = false;
  renderCraft() {
    const g = this.game;
    if (!this.wired) {
      this.wired = true;
      $('crList').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.craftSel = b.dataset.id!; this.renderCraft(); });
      $('crBtns').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return; const r = RECIPES.find(x => x.id === this.craftSel)!; if (g.craft(r) && r.place) { this.hide(); return; } this.renderCraft(); this.railBadges(); });
    }
    // 作れる物を先に
    const list = RECIPES.filter(x => !x.place).sort((a, b) => Number(!!g.inv.missing(a).length) - Number(!!g.inv.missing(b).length));
    $('crList').innerHTML = list.map(r => {
      const miss = g.inv.missing(r).length, icon = PLACE_ICON[r.out];
      return `<button data-id="${r.id}" class="cell ${miss ? 'dim' : ''} ${this.craftSel === r.id ? 'sel' : ''}" aria-label="${icon ? PLACE_NAME[r.out] : ITEMS[r.out as ItemId].name}">${icon ? `<span class="em">${icon}</span>` : '<img alt="">'}${miss ? `<i class="miss">−${miss}</i>` : '<i class="ok">✓</i>'}${r.n > 1 ? `<i class="n">×${r.n}</i>` : ''}</button>`;
    }).join('');
    list.forEach((r, i) => { if (!PLACE_ICON[r.out]) void this.iconInto($('crList').children[i] as HTMLElement, ITEMS[r.out as ItemId].atlasId); });
    const r = list.find(x => x.id === this.craftSel) ?? list[0];
    // 必要な素材（足りない物は赤い枠と、手に入る場所）
    const rows: { id: ItemId; need: number; tool: boolean }[] = [...(Object.entries(r.need) as [ItemId, number][]).map(([id, n]) => ({ id, need: n, tool: false })), ...(r.tools ?? []).map(id => ({ id, need: 1, tool: true }))];
    $('crNeed').innerHTML = rows.map(x => { const have = g.inv.count(x.id), ok = have >= x.need; return `<div class="need ${ok ? '' : 'no'}"><div class="pic"><img alt="${ITEMS[x.id].icon}"></div><div><b>${ITEMS[x.id].name}${x.tool ? '<span class="tl">道具・なくならない</span>' : ''}</b><span class="cnt">${have} / ${x.need}</span>${ok ? '' : `<small>📍 ${ITEMS[x.id].source ?? '「製作」で作る'}</small>`}</div></div>`; }).join('');
    rows.forEach((x, i) => { const el = $('crNeed').children[i]?.querySelector('.pic') as HTMLElement; if (el) void this.stage.icon(ITEMS[x.id].atlasId).then(res => { const img = el.querySelector('img'); if (img) img.src = res.url; }); });
    // 完成品
    const placed = !!PLACE_ICON[r.out];
    if (placed) { $('crView').dataset.em = ''; this.stage.showObject('build:' + r.out, () => buildMesh(r.out as BuildKind)); } else { $('crView').dataset.em = ''; void this.stage.show(ITEMS[r.out as ItemId].atlasId); }
    const it = placed ? null : ITEMS[r.out as ItemId];
    const bar = (label: string, v: number, max: number, text: string) => `<div class="st"><span>${label}</span><i><b style="width:${Math.min(100, v / max * 100)}%"></b></i><em>${text}</em></div>`;
    const stats: string[] = [];
    if (it?.tool) { stats.push(bar('⚔️ 攻撃力', it.tool.damage, 30, String(it.tool.damage))); stats.push(bar('📏 届く', it.tool.reach, 2.5, `${it.tool.reach} m`)); }
    if (r.out === 'spear') stats.push(bar('🎯 投げる', 18, 18, '18 m'));
    if (it?.durability) stats.push(bar('🔧 耐久性', it.durability, 60, `${it.durability} 回`));
    if (it) stats.push(`<div class="st"><span>⚖️ 重さ</span><i><b style="width:${Math.min(100, it.massKg / 1.5 * 100)}%"></b></i><em>${it.massKg} kg</em></div>`);
    stats.push(`<div class="st"><span>⏱️ 時間</span><i><b style="width:${Math.min(100, r.minutes / 30 * 100)}%"></b></i><em>${r.minutes} 分</em></div>`);
    $('crInfo').innerHTML = `<h3>${placed ? PLACE_NAME[r.out] : it!.name}${r.n > 1 ? ` ×${r.n}` : ''}</h3>${stats.join('')}<p class="use">${it?.use ?? r.note}${placed ? '（目の前に置く）' : ''}</p>`;
    const miss = g.inv.missing(r);
    $('crBtns').innerHTML = `<button ${miss.length ? 'disabled' : ''}>${miss.length ? `素材が ${miss.length} 種類たりない` : '🛠️ つくる'}</button>`;
  }

  // ---------- 料理 ----------
  renderCook() {
    const g = this.game;
    const era = ERAS.find(e => e.id === g.era)!;
    $('ckEra').textContent = `${era.icon} ${era.name}`;
    const fire = g.litFireNear();
    $('ckFire').textContent = fire ? '🔥 焚き火のそば' : '🔥 焚き火がない（そばで料理できる）';
    $('ckFire').classList.toggle('ok', !!fire);
    // 左：食材（選んだ分は数から引いて表示）
    const used = (id: ItemId) => this.slots.filter(x => x === id).length;
    // 持っている食材を先に。持っていない物は、この土地で取れる物（肉と、この土地の植物の食材）だけを並べる
    const here = new Set<string>(['raw_meat', 'berries', 'walnut'].filter(id => id === 'raw_meat' || g.region.localPlants.some(p => p.parts.some(x => x.item === id))));
    for (const p of g.region.localPlants) for (const x of p.parts) here.add(x.item);
    const ingr = INGREDIENTS.filter(id => g.inv.count(id) > 0).concat(INGREDIENTS.filter(id => g.inv.count(id) <= 0 && here.has(id)));
    $('ckIngr').innerHTML = ingr.map(id => { const left = g.inv.count(id) - used(id); return `<button data-id="${id}" class="cell ${left > 0 ? '' : 'dim'}" aria-label="${ITEMS[id].name}"><img alt="${ITEMS[id].icon}"><i class="n">×${Math.max(0, left)}</i></button>`; }).join('');
    ingr.forEach((id, i) => void this.iconInto($('ckIngr').children[i] as HTMLElement, ITEMS[id].atlasId));
    // 中央：調理のしかた（時代で増える）と調理台
    $('ckMethods').innerHTML = METHODS.map(m => { const lock = eraIndex(m.era) > eraIndex(g.era); return `<button data-id="${m.id}" class="${this.method === m.id ? 'on' : ''} ${lock ? 'lock' : ''}"><span>${lock ? '🔒' : m.icon}</span><small>${m.name}</small></button>`; }).join('');
    const slotHtml: string[] = [];
    for (let i = 0; i < MAX_SLOTS; i++) { const id = this.slots[i]; slotHtml.push(id ? `<button class="cell" data-i="${i}" aria-label="${ITEMS[id].name}"><img alt="${ITEMS[id].icon}"></button>` : '<button class="cell empty">＋</button>'); }
    $('ckSlots').innerHTML = slotHtml.join('');
    this.slots.forEach((id, i) => void this.iconInto($('ckSlots').children[i] as HTMLElement, ITEMS[id].atlasId));
    $('ckBook').innerHTML = DISHES.map(d => `<button data-id="${d.id}" class="cell ${this.known.has(d.id) ? '' : 'unknown'}" aria-label="${ITEMS[d.id].name}"><img alt="${ITEMS[d.id].icon}"></button>`).join('');
    DISHES.forEach((d, i) => void this.iconInto($('ckBook').children[i] as HTMLElement, ITEMS[d.id].atlasId));
    // 右：できる料理と栄養（生の合計 → 調理後）
    const m = methodById(this.method)!;
    const res = resolveDish(this.slots, this.method);
    const info = $('ckInfo'), btn = $('ckBtns');
    if (!res) {
      $('ckView').dataset.em = ''; this.stage.showObject('build:campfire', () => buildMesh('campfire'));
      info.innerHTML = `<h3>${m.icon} ${m.name}</h3><p>${m.note}</p><p class="prob">左の食材をタップして調理台にのせる</p>`;
      btn.innerHTML = '<button disabled>🔥 料理する</button>'; return;
    }
    $('ckView').dataset.em = '';
    void this.stage.show(ITEMS[res.dish].atlasId);
    const raw = cookNutrition(this.slots, { ...m, kcal: 1, fat: 1, vitC: 1, water: 1 });
    const n = cookNutrition(this.slots, m);
    const row = (label: string, a: number, b: number, max: number, unit: string) => `<div class="st"><span>${label}</span><i><b style="width:${Math.min(100, b / max * 100)}%"></b><u style="left:0;width:${Math.min(100, a / max * 100)}%"></u></i><em>${fmt(b)} ${unit} <small>${b === a ? '' : b > a ? `↑${fmt(b - a)}` : `↓${fmt(a - b)}`}</small></em></div>`;
    const risk = this.slots.some(id => ITEMS[id].food?.rawRisk);
    const prob = g.cookProblem(this.slots, this.method);
    info.innerHTML = `<h3>${ITEMS[res.dish].name}<span class="badge ${res.named ? '' : 'mix'}">${res.named ? '料理' : 'ごちゃまぜ'}</span></h3>
      <p>${m.icon} ${m.name}・${m.minutes} 分${m.consume ? `・${ITEMS[m.consume].name}を1本使う` : ''}${m.tool ? `・道具：${ITEMS[m.tool].name}` : ''}</p>
      ${row('🔥 カロリー', raw.kcal, n.kcal, 800, 'kcal')}${row('💪 たんぱく質', raw.protein, n.protein, 120, 'g')}${row('🧈 脂質', raw.fat, n.fat, 50, 'g')}
      ${row('🍚 炭水化物', raw.carb, n.carb, 40, 'g')}${row('🍊 ビタミンC', raw.vitC, n.vitC, 40, 'mg')}${row('💧 水分', raw.water, n.water, 0.5, 'L')}
      ${risk ? '<p>✅ 火を通すので、生のときの食あたりの危険がなくなる</p>' : ''}
      <p style="opacity:.75;font-size:11px">白い線は生のときの量。${m.note}</p>
      ${prob ? `<p class="prob">⚠️ ${prob}</p>` : ''}`;
    btn.innerHTML = `<button ${prob ? 'disabled' : ''}>🔥 料理する</button>`;
  }

  frame(dt: number) { if (this.open) this.stage.frame(dt); }
}

const fmt = (v: number) => (Math.abs(v) >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toString();
