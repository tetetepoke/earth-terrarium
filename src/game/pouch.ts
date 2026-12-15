// ポーチ（持ち物の画面）：カテゴリー別のグリッド、選んだ物の大きな3Dプレビュー（指で回せる）、名前・説明・用途・性能・栄養、
// 装備する／外す・食べる・捨てる・つくる。開いている間はゲームの時間を止める（main.ts）。
import { CATEGORIES, ITEMS, RECIPES, type Category, type ItemId, type Recipe } from './data';
import { HOTBAR, type Game } from './game';
import type { Atlas } from './atlas';
import { PouchStage } from './pouch-stage';
import { CARRY_KG } from './inventory';

type Tab = Category | 'craft';
const PLACE_ICON: Record<string, string> = { campfire: '🔥', bed: '🍂', shelter: '🛖' };
const PLACE_NAME: Record<string, string> = { campfire: '炉（焚き火）', bed: '寝床', shelter: '小屋' };
const EMPTY_HINT: Record<Tab, string> = {
  weapon: '「つくる」で石槍や石斧を作ると、ここに入る', tool: '「つくる」で石の刃や火きり棒を作ると、ここに入る',
  food: '木の実を摘んだり、狩りで肉を手に入れると、ここに入る', dish: '焚き火で肉を焼くと、ここに入る',
  material: '石・枝・草などを拾うと、ここに入る', armor: '獲物を解体して毛皮を手に入れると、ここに入る', craft: '',
};
const $ = (id: string) => document.getElementById(id)!;

export class Pouch {
  open = false;
  tab: Tab = 'weapon';
  sel: string | null = null;      // ItemId か レシピ id
  stage: PouchStage;
  private onClose?: () => void;

  constructor(private game: Game, private atlas: Atlas) {
    this.stage = new PouchStage(atlas);
    $('phView').append(this.stage.canvas);
    $('phClose').onclick = () => this.hide();
    $('phTabs').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.tab = b.dataset.tab as Tab; this.sel = null; this.render(); });
    $('phGrid').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.sel = b.dataset.id!; this.render(); });
    $('phBtns').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return; this.act(b.dataset.act!); });
    addEventListener('resize', () => this.layout());
  }

  show(onClose?: () => void) {
    this.open = true; this.onClose = onClose;
    $('pouch').hidden = false;
    // 最初は持っている物があるカテゴリーを開く
    if (this.tab !== 'craft' && !this.items(this.tab).length) this.tab = (CATEGORIES.find(c => this.items(c.id).length)?.id ?? 'weapon');
    this.render(); this.layout();
  }
  hide() { this.open = false; $('pouch').hidden = true; this.onClose?.(); }
  toggle(onClose?: () => void) { if (this.open) this.hide(); else this.show(onClose); }

  private items(cat: Category): ItemId[] {
    return this.game.inv.list().map(([id]) => id).filter(id => ITEMS[id].category === cat);
  }
  private layout() { const v = $('phView'); this.stage.resize(v.clientWidth, v.clientHeight); }

  private async iconInto(el: HTMLElement, atlasId: string) {
    const r = await this.stage.icon(atlasId);
    const img = el.querySelector('img') as HTMLImageElement | null;
    if (img) img.src = r.url;
    el.classList.toggle('ph', r.placeholder);
  }

  render() {
    const g = this.game;
    const craftable = RECIPES.filter(r => !g.inv.missing(r).length).length;
    $('phTabs').innerHTML = [...CATEGORIES.map(c => ({ id: c.id as Tab, icon: c.icon, name: c.name, n: this.items(c.id).length })), { id: 'craft' as Tab, icon: '🛠️', name: 'つくる', n: craftable }]
      .map(t => `<button data-tab="${t.id}" class="${this.tab === t.id ? 'on' : ''} ${t.n ? '' : 'none'}"><span>${t.icon}</span><small>${t.name}</small>${t.id === 'craft' && t.n ? `<b>${t.n}</b>` : ''}</button>`).join('');
    $('phMass').textContent = `${g.inv.mass().toFixed(1)} / ${CARRY_KG} kg`;
    const grid = $('phGrid');
    if (this.tab === 'craft') {
      grid.innerHTML = RECIPES.map(r => {
        const ok = !g.inv.missing(r).length;
        const icon = PLACE_ICON[r.out] ?? '';
        return `<button data-id="${r.id}" class="cell ${ok ? '' : 'dim'} ${this.sel === r.id ? 'sel' : ''}">${icon ? `<span class="em">${icon}</span>` : '<img alt="">'}${ok ? '<i class="ok">✓</i>' : ''}${r.n > 1 ? `<i class="n">×${r.n}</i>` : ''}</button>`;
      }).join('');
      RECIPES.forEach((r, i) => { if (!PLACE_ICON[r.out]) void this.iconInto(grid.children[i] as HTMLElement, ITEMS[r.out as ItemId].atlasId); });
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
      const f = it.food;
      rows.push(bar('🔥 カロリー', f.kcal, 400, `${f.kcal} kcal`, 'kcal'));
      rows.push(bar('💪 たんぱく質', f.protein, 60, `${f.protein} g`));
      rows.push(bar('🧈 脂質', f.fat, 25, `${f.fat} g`));
      rows.push(bar('🍚 炭水化物', f.carb, 30, `${f.carb} g`));
      rows.push(bar('🍊 ビタミンC', f.vitC, 30, `${f.vitC} mg`));
      if (f.water) rows.push(bar('💧 水分', f.water, 1, `${f.water} L`));
      if (f.rawRisk) rows.push(`<div class="warn">⚠️ ${Math.round(f.rawRisk * 100)}% ほどの確率でおなかをこわす（${id === 'raw_meat' ? '焼くと安全' : '生水'}）</div>`);
    }
    if (id === 'hide') rows.push('<div class="st"><span>🌡️ 効果</span><em>寒さ・雨で体温が下がりにくい</em></div>');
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
    if (it.food) b.push(`<button data-act="eat" class="main">${it.food.kcal ? '😋 食べる' : '💧 飲む'}</button>`);
    b.push('<button data-act="drop">🗑️ 1つ捨てる</button>');
    btns.innerHTML = b.join('');
  }

  private renderRecipe(r: Recipe) {
    const g = this.game, info = $('phInfo'), btns = $('phBtns');
    const placed = !!PLACE_ICON[r.out];
    if (placed) { $('phView').dataset.em = PLACE_ICON[r.out]; this.stage.clear(); }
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
      if (a === 'eat') g.eat(id);
      if (a === 'drop') g.drop(id);
    }
    this.render();
  }

  frame(dt: number) { if (this.open) this.stage.frame(dt); }
}
