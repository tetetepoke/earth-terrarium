// Phase G1 のゲームの状態と操作（Three.js と DOM を使わない）。描画（src/game/view.ts）はこれを読むだけ。
// 時間：実時間 1 秒 = ゲーム内 1 分（1日 = 24 分）。眠っている間は 1 秒 = 30 分。
import { ITEMS, RECIPES, type ItemId, type Recipe } from './data';
import { Body, type Activity } from './survival';
import { Inventory } from './inventory';
import type { Region, EnvSnapshot, ResourceNode } from './world';
import { Ecology, type Animal, type EcoEvent } from './ecology';
import { Weather } from './weather';
import { mulberry, hashStr } from './rng';

export const GAME_MIN_PER_SEC = 1, SLEEP_MIN_PER_SEC = 30;

export interface Campfire { id: number; x: number; z: number; lit: boolean; fuel: number; cooking: { done: number }[]; cooked: number }
export interface Placed { id: number; kind: 'bed' | 'shelter'; x: number; z: number }
export interface Thrown { item: ItemId; x: number; z: number }

export class Game {
  region: Region;
  body = new Body();
  inv = new Inventory();
  eco: Ecology;
  weather: Weather;
  fires: Campfire[] = [];
  placed: Placed[] = [];
  thrown: Thrown[] = [];
  player = { x: 0, z: 0, y: 0, facing: 0, crouch: false, running: false, moving: false, swimming: false };
  /** 主人公の動作（描画のアニメーション用）：名前と残り秒数 */
  anim = { name: '', t: 0 };
  private ecoCell = '';
  sleeping = false;
  busyUntil = 0;           // 作業中（ゲーム内の分）
  log: string[] = [];
  logCount = 0;
  rnd: () => number;
  lives = 1;
  private nextId = 1;
  private lastDay = 1;

  constructor(readonly env: EnvSnapshot, region: Region, seed = 1) {
    this.region = region;
    this.eco = new Ecology(this.region, seed);
    this.weather = new Weather(env);
    this.rnd = mulberry(hashStr(env.seed) ^ seed);
    this.placePlayer();
  }

  private placePlayer() {
    const s = this.region.spawn;
    Object.assign(this.player, { x: s.x, z: s.z, y: this.region.heightAt(s.x, s.z), facing: this.region.spawnFacing });
    this.eco.ensureAround(s.x, s.z, s);
  }
  act(name: string, t: number) { this.anim = { name, t }; }

  get now() { return this.weather.minutes; }
  say(msg: string) { this.logCount++; this.log.push(msg); if (this.log.length > 40) this.log.shift(); }

  // ---------- まわりの判定 ----------
  fireHeatAt(x: number, z: number) {
    let h = 0; for (const f of this.fires) if (f.lit) h = Math.max(h, 1 - Math.hypot(f.x - x, f.z - z) / 6);
    return Math.max(0, h);
  }
  near<T extends { x: number; z: number }>(list: T[], r: number) {
    let best: T | null = null, bd = r;
    for (const o of list) { const d = Math.hypot(o.x - this.player.x, o.z - this.player.z); if (d < bd) { bd = d; best = o; } }
    return best;
  }
  underShelter() { return !!this.placed.find(p => p.kind === 'shelter' && Math.hypot(p.x - this.player.x, p.z - this.player.z) < 2.2); }
  onBed() { return !!this.placed.find(p => p.kind === 'bed' && Math.hypot(p.x - this.player.x, p.z - this.player.z) < 1.6); }
  nearNode(r = 2.2): ResourceNode | null {
    let best: ResourceNode | null = null, bd = r;
    for (const n of this.region.nodesNear(this.player.x, this.player.z, r + 2)) {
      if (n.kind === 'boulder' || !Object.values(n.stock).some(v => v >= 1)) continue;
      const d = Math.hypot(n.x - this.player.x, n.z - this.player.z) - n.r;
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  nearCarcass(): Animal | null { return this.eco.nearest(this.player.x, this.player.z, 2.5, a => a.state === 'dead' && !a.butchered); }

  /** いま「アクション」ボタンでできること（優先順）。 */
  context(): { label: string; run: () => void } | null {
    if (!this.body.alive || this.sleeping) return null;
    const t = this.thrown.find(o => Math.hypot(o.x - this.player.x, o.z - this.player.z) < 1.8);
    if (t) return { label: `${ITEMS[t.item].icon} 拾う`, run: () => this.pickThrown(t) };
    const carcass = this.nearCarcass();
    if (carcass) return { label: `🔪 ${carcass.sp.name}を解体`, run: () => this.butcher(carcass) };
    const fire = this.near(this.fires, 2.2);
    if (fire) {
      if (!fire.lit) return { label: '🔥 火をおこす', run: () => this.ignite(fire) };
      if (fire.cooked > 0) return { label: '🍖 焼けた肉を取る', run: () => this.takeCooked(fire) };
      if (this.inv.count('raw_meat') > 0) return { label: '🥩 肉を焼く', run: () => this.cook(fire) };
      if (this.inv.count('dry_branch') > 0 && fire.fuel < 180) return { label: '🪵 たきぎをくべる', run: () => this.feed(fire) };
    }
    const water = this.region.nearWater(this.player.x, this.player.z, 3);
    if (water === 'sea') return { label: '🌊 海の水（塩辛い）', run: () => this.say('海の水は塩分が多く、飲むとかえってのどが渇く。川か湖の真水を探そう') };
    if (water) {
      if (this.inv.count('bark_container') > 0) return { label: '💧 水を飲む・汲む', run: () => this.drinkHere(true) };
      return { label: '💧 水を飲む', run: () => this.drinkHere(false) };
    }
    const node = this.nearNode();
    if (node) return { label: `✋ ${nodeLabel(node)}`, run: () => this.gather(node) };
    if (this.body.fatigue > 25 || this.weather.night) return { label: '💤 眠る', run: () => this.sleep() };
    return null;
  }

  // ---------- 行動 ----------
  private work(minutes: number) { this.busyUntil = this.now + minutes; this.step(0, minutes, 'work'); }

  gather(n: ResourceNode) {
    const got: string[] = [];
    const take = (k: ItemId, max: number) => {
      const have = Math.floor(n.stock[k] ?? 0); if (have < 1) return;
      const want = Math.min(have, max);
      const added = this.inv.add(k, want);
      if (added > 0) { n.stock[k] -= added; got.push(`${ITEMS[k].icon}${ITEMS[k].name}×${added}`); }
    };
    const axe = this.inv.count('stone_axe') > 0;
    switch (n.kind) {
      case 'tree': case 'walnut_tree':
        take('dry_branch', axe ? 3 : 1); take('branch', axe ? 2 : 1); take('leaves', 3); if (n.kind === 'walnut_tree') take('walnut', 3);
        if (this.inv.hasBlade()) take('bark', 1);
        break;
      case 'bush': take('berries', 3); take('branch', 1); break;
      case 'nettle': take('fiber', 3); break;
      case 'grass': take('dry_grass', this.weather.raining ? 0 : 3); if (this.weather.raining) this.say('雨で草がぬれていて、火口に使える枯れ草が取れない'); break;
      case 'stone': take('stone', 1); break;
      case 'flint': take('flint', 1); break;
    }
    this.act(n.kind === 'tree' || n.kind === 'walnut_tree' ? (this.inv.count('stone_axe') ? 'Swing' : 'PickUp') : 'PickUp', 1.3);
    if (got.length) this.say(`${got.join('・')} を手に入れた`);
    else if (this.inv.mass() > 24) this.say('荷物が重くてこれ以上持てない');
    else if (n.kind === 'tree' && !this.inv.hasBlade() && (n.stock.bark ?? 0) >= 1) this.say('樹皮をはぐには刃物が必要');
    this.work(2);
  }

  craft(r: Recipe): boolean {
    const miss = this.inv.missing(r);
    if (miss.length) { this.say(`足りない：${miss.join('、')}`); return false; }
    this.inv.craft(r);
    this.act('Swing', 1.6);
    const ahead = { x: this.player.x + Math.sin(this.player.facing) * 1.6, z: this.player.z + Math.cos(this.player.facing) * 1.6 };
    if (r.out === 'campfire') this.fires.push({ id: this.nextId++, ...ahead, lit: false, fuel: 120, cooking: [], cooked: 0 });
    else if (r.out === 'bed' || r.out === 'shelter') this.placed.push({ id: this.nextId++, kind: r.out, ...ahead });
    const name = r.out === 'campfire' ? '炉' : r.out === 'bed' ? '寝床' : r.out === 'shelter' ? '小屋' : ITEMS[r.out as ItemId].name;
    this.say(`${name}を作った（${r.minutes}分）`);
    this.work(r.minutes);
    return true;
  }

  ignite(f: Campfire) {
    if (this.inv.count('hand_drill') < 1) { this.say('火をおこすには火きり棒が必要（持ち物 → つくる）'); return false; }
    if (f.fuel <= 0) { if (!this.inv.remove('dry_grass')) { this.say('火口の枯れ草が必要'); return false; } f.fuel = 30; }
    const wet = this.weather.raining && !this.underShelter();
    const chance = (wet ? 0.12 : 0.55) * (this.body.stamina > 30 ? 1 : 0.5);
    this.body.stamina = Math.max(0, this.body.stamina - 25);
    this.act('Swing', 1.6);
    this.work(4);
    if (this.rnd() < chance) { f.lit = true; this.say('🔥 火がついた！ 寒さをしのぎ、肉を焼ける'); return true; }
    this.say(wet ? '雨で火種がしけって、火がつかない…（小屋の中なら少しつきやすい）' : '煙は出たが火にならなかった。もう一度'); return false;
  }
  feed(f: Campfire) { if (this.inv.remove('dry_branch')) { f.fuel += 40; this.say('たきぎをくべた'); this.work(1); } }
  cook(f: Campfire) { if (this.inv.remove('raw_meat')) { f.cooking.push({ done: this.now + 15 }); this.say('肉を火にかけた（15分で焼ける）'); this.work(1); } }
  takeCooked(f: Campfire) { const k = this.inv.add('cooked_meat', f.cooked); f.cooked -= k; if (k) this.say(`🍖 焼いた肉×${k} を取った`); }

  drinkHere(fill: boolean) {
    this.act('Eat', 1.4);
    const sick = this.body.drink(0.5, 0.05, this.rnd());
    this.say(sick ? '水を飲んだ…が、おなかをこわした（生水には細菌がいることがある）' : '💧 水を飲んだ');
    if (fill && this.inv.remove('bark_container')) { this.inv.add('water_bark'); this.say('入れ物に水を汲んだ'); }
    this.work(1);
  }

  eat(id: ItemId) {
    const f = ITEMS[id].food; if (!f || !this.inv.remove(id)) return;
    this.act('Eat', 1.6);
    const sick = this.body.eat(f, this.rnd());
    if (id === 'water_bark') this.inv.add('bark_container');
    this.say(sick ? `${ITEMS[id].name}を食べたが、おなかをこわした…（生肉は焼くと安全）` : `${ITEMS[id].icon} ${ITEMS[id].name}を${f.kcal ? '食べた' : '飲んだ'}（${f.kcal} kcal）`);
    this.work(id === 'water_bark' ? 1 : 3);
  }

  butcher(a: Animal) {
    if (!this.inv.hasBlade()) { this.say('解体には石の刃などの刃物が必要'); return; }
    const got: string[] = [];
    for (const [k, n] of Object.entries(a.sp.yields) as [ItemId, number][]) { const added = this.inv.add(k, n); if (added) got.push(`${ITEMS[k].icon}×${added}`); }
    a.butchered = true;
    this.act('Swing', 1.8);
    this.say(`${a.sp.name}を解体した：${got.join(' ')}`);
    this.work(20);
  }

  pickThrown(t: Thrown) { this.act('PickUp', 1.2); if (this.inv.add(t.item)) { this.thrown = this.thrown.filter(o => o !== t); this.say(`${ITEMS[t.item].name}を拾った`); } }

  /** 攻撃：槍・石は届かない距離なら投げる。 */
  attack(): string {
    if (!this.body.alive || this.sleeping) return '';
    const p = this.player;
    const fwd = { x: Math.sin(p.facing), z: Math.cos(p.facing) };
    const inFront = (a: Animal) => { if (a.state === 'dead') return false; const dx = a.x - p.x, dz = a.z - p.z, d = Math.hypot(dx, dz) || 1; return (dx * fwd.x + dz * fwd.z) / d > 0.7; };
    const weapon = this.inv.bestWeapon();
    const reach = weapon ? ITEMS[weapon].tool!.reach : 0.7;
    const melee = this.eco.nearest(p.x, p.z, reach + 0.9, inFront);
    this.body.stamina = Math.max(0, this.body.stamina - 6);
    this.act('Swing', 0.8);
    if (melee) {
      const dmg = weapon ? ITEMS[weapon].tool!.damage : 2;
      const killed = this.eco.damage(melee, dmg, this.now);
      return this.say2(killed ? `${melee.sp.name}をしとめた！ 近づいて解体しよう` : `${melee.sp.name}に当たった`);
    }
    // 投げる：槍（遠くまで・強い）か石（ウサギくらいなら倒せる）
    const throwable: ItemId | null = this.inv.count('spear') ? 'spear' : this.inv.count('stone') ? 'stone' : null;
    if (!throwable) return this.say2('空振り');
    const range = throwable === 'spear' ? 16 : 11;
    const target = this.eco.nearest(p.x, p.z, range, inFront);
    this.inv.remove(throwable);
    let land = { x: p.x + fwd.x * range * 0.7, z: p.z + fwd.z * range * 0.7 };
    let msg = `${ITEMS[throwable].name}を投げた…外れた`;
    if (target) {
      const d = Math.hypot(target.x - p.x, target.z - p.z);
      const hit = Math.max(0.15, Math.min(0.95, 1 - d / range)) * (target.speed > 2 ? 0.55 : 1);
      land = { x: target.x, z: target.z };
      if (this.rnd() < hit) {
        const dmg = throwable === 'spear' ? 30 : 8;
        const killed = this.eco.damage(target, dmg, this.now);
        msg = killed ? `${ITEMS[throwable].name}が命中、${target.sp.name}をしとめた！` : `${ITEMS[throwable].name}が${target.sp.name}に命中！`;
      }
    }
    if (this.region.waterAt(land.x, land.z)) msg += '（水に落ちて流された）';
    else this.thrown.push({ item: throwable, ...land });
    return this.say2(msg);
  }
  private say2(m: string) { this.say(m); return m; }

  sleep() {
    if (this.body.fatigue < 15 && !this.weather.night) { this.say('まだ眠くない'); return; }
    this.sleeping = true; this.say(this.onBed() ? '💤 寝床で眠った' : '💤 地面で眠った（寝床があるとよく休める）');
  }
  wake(reason: string) { if (this.sleeping) { this.sleeping = false; this.say(reason); } }

  restart() {
    const env = this.env;
    const keep = { eco: this.eco, region: this.region, weather: this.weather, fires: this.fires, placed: this.placed };
    void env;
    this.body = new Body(); this.inv = new Inventory(); this.sleeping = false; this.thrown = [];
    this.region = keep.region; this.eco = keep.eco; this.weather = keep.weather;
    this.lives++;
    this.placePlayer();
    this.say(`${this.lives}人目の人間として、同じ地球に降り立った（世界はそのまま続いている）`);
  }

  // ---------- 時間 ----------
  /** 実時間 dt 秒ぶん進める（描画のたびに呼ぶ）。extraMin は作業などで進める分。 */
  step(dt: number, extraMin = 0, forced?: Activity): EcoEvent[] {
    if (!this.body.alive) return [];
    const rate = this.sleeping ? SLEEP_MIN_PER_SEC : GAME_MIN_PER_SEC;
    const dtMin = dt * rate + extraMin;
    if (dtMin <= 0) return [];
    this.weather.advance(dtMin);
    const shelter = this.underShelter();
    const wet = this.weather.raining && !shelter || this.player.swimming;
    const act: Activity = forced ?? (this.sleeping ? 'sleep' : this.player.swimming ? 'run' : !this.player.moving ? 'rest' : this.player.running ? 'run' : this.player.crouch ? 'crouch' : 'walk');
    // 体は1分ずつ（長い作業・睡眠でも安定するように）
    const env = () => ({ airC: this.weather.airTemp(this.player.y), wet, fireHeat: this.fireHeatAt(this.player.x, this.player.z), bed: this.onBed(), shelter, hide: this.inv.count('hide') > 0 });
    for (let left = dtMin; left > 0 && this.body.alive; left -= 1) this.body.step(Math.min(1, left), act, env());
    // 火
    for (const f of this.fires) {
      if (!f.lit) continue;
      const covered = this.placed.some(p => p.kind === 'shelter' && Math.hypot(p.x - f.x, p.z - f.z) < 2.6);
      const rainy = this.weather.raining && !covered;
      f.fuel -= dtMin * (rainy ? 1.8 : 1);
      if (rainy && this.rnd() < 0.002 * dtMin) { f.lit = false; this.say('雨で火が消えた'); }
      if (f.fuel <= 0) { f.lit = false; f.fuel = 0; this.say('火が燃えつきた（枯れ草で、またおこせる）'); }
      for (const c of [...f.cooking]) if (this.now >= c.done) { f.cooking.splice(f.cooking.indexOf(c), 1); f.cooked++; this.say('🍖 肉が焼けた'); }
    }
    // 植物の再生
    const day = this.weather.day;
    if (day !== this.lastDay) { this.region.regrow(day - this.lastDay); this.lastDay = day; this.say(`☀️ ${day}日目の朝をむかえた`); }
    // 動物：初めて近づいた区画に、その区画の頭数を置く
    const cell = `${Math.floor(this.player.x / 1000)},${Math.floor(this.player.z / 1000)}`;
    if (cell !== this.ecoCell) { this.ecoCell = cell; this.eco.ensureAround(this.player.x, this.player.z, this.player); }
    const ev = this.eco.update(this.sleeping ? Math.min(dt, 0.05) : dt, dtMin, this.now,
      { x: this.player.x, z: this.player.z, crouch: this.player.crouch, running: this.player.running, alive: this.body.alive, facing: this.player.facing }, this.weather.night);
    for (const e of ev) {
      if (e.type === 'attack' && e.damage) { this.body.hurt(e.damage); this.wake('攻撃されて目が覚めた！'); this.say(`${e.sp === 'boar' ? 'イノシシ' : 'オオヤマネコ'}に攻撃された！`); }
    }
    // 眠りの終わり：疲れが取れて朝になったら、または寒さ・飢え・渇き
    if (this.sleeping) {
      if (this.body.fatigue <= 2 && !this.weather.night) this.wake('☀️ よく眠れた');
      else if (this.body.temp < 35.2) this.wake('寒くて目が覚めた…火が必要だ');
      else if (this.body.water < 0.2 || this.body.kcal < 50) this.wake('のどの渇き・空腹で目が覚めた');
    }
    if (!this.body.alive) this.say(`☠️ ${this.body.cause}で命を落とした`);
    return ev;
  }

  recipes() { return RECIPES; }

  // ---------- 保存・再開（遊びの進み具合だけ。地球のシミュレーションのデータは保存しない） ----------
  save() {
    return {
      v: 1, envCell: this.env.cell, seed: this.env.seed, savedAt: Date.now(),
      body: { ...this.body, nutr: { ...this.body.nutr } }, inv: [...this.inv.items.entries()],
      player: { ...this.player }, weather: { minutes: this.weather.minutes, raining: this.weather.raining },
      fires: this.fires, placed: this.placed, thrown: this.thrown, lives: this.lives, nextId: this.nextId, lastDay: this.lastDay,
      eco: this.eco.save(), stocks: this.region.changedStocks(),
    };
  }
  load(s: ReturnType<Game['save']>) {
    if (s.v !== 1 || s.envCell !== this.env.cell || s.seed !== this.env.seed) return false;
    Object.assign(this.body, s.body); this.body.nutr = { ...s.body.nutr };
    this.inv.items = new Map(s.inv);
    Object.assign(this.player, s.player, { moving: false, running: false });
    this.weather.minutes = s.weather.minutes; this.weather.raining = s.weather.raining;
    this.fires = s.fires; this.placed = s.placed; this.thrown = s.thrown; this.lives = s.lives; this.nextId = s.nextId; this.lastDay = s.lastDay;
    this.eco.load(s.eco); this.region.restoreStocks(s.stocks);
    this.ecoCell = '';
    this.say('前回の続きから再開した');
    return true;
  }
}

export function nodeLabel(n: ResourceNode) {
  return { tree: '枝・葉を集める', walnut_tree: 'クルミ・枝を集める', bush: '木の実を摘む', nettle: '繊維を取る（イラクサ）', grass: '枯れ草を刈る', stone: '石を拾う', flint: 'チャートを拾う', boulder: '' }[n.kind];
}
