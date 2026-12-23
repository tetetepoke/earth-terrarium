// Phase G1 のゲームの状態と操作（Three.js と DOM を使わない）。描画（src/game/view.ts）はこれを読むだけ。
// 時間：実時間 1 秒 = ゲーム内 1 分（1日 = 24 分）。眠っている間は 1 秒 = 30 分。
import { nodeAtlasId } from './zukan';
import { ITEMS, RECIPES, type ItemId, type Recipe } from './data';
import type { Gait } from './movement';
import { MapState } from './map';
import { PeopleSim } from './people-sim';
import { TALK_R, gift, invite, meet, remember, talk, type Job, type Person } from './people';
import { CROPS, LEGACY_CROP, DEFAULT_VILLAGE_NAME, VILLAGE_R, cleanVillageName, cropStage, growCrop, villageStats, type Crop, type CropKind, type Village } from './village';
import { spendStamina, stepStamina, type StaminaMode } from './stamina';
import { Body, type Activity } from './survival';
import { Inventory } from './inventory';
import { DIG, FELL_REGROW_DAYS as FELL_DAYS, nodePlant, NODES_VERSION, type Region, type EnvSnapshot, type ResourceNode } from './world';
import { Ecology, type Animal, type EcoEvent } from './ecology';
import { speciesById, plantSuitability } from './catalog';
import { ALL_GOALS, checkGoals } from './goals';
import { cared, confess, confessBlock, marry, moveIn } from './romance';
import { CAPTURE_LASSO_M, PEN, TRAP, capturable, trapHour, fodderDays, fodderFor, penDay, stepKept, tameLabel, weakEnough } from './livestock';
import { Weather } from './weather';
import { mulberry, hashStr } from './rng';
import { cookNutrition, eraIndex, methodById, resolveDish, type EraId } from './cooking';
import { BUILDS, isDwelling, type BuildKind, type Nutrition, type Slot } from './data';
import { EARTH_WORK, JOB_CHUNK_MIN, LEVEL_FREE, levelMinutes, makeJob, planLevel, SOIL_M3, workJob, type LevelJob, type LevelPlan } from './terraform';
import { LOG, findHouse, isHouse, packLog, restY, settle, shelterAt, unpackLogs, closest, spanAt, type Log } from './logs';

export const GAME_MIN_PER_SEC = 1, SLEEP_MIN_PER_SEC = 30;

export interface Campfire { id: number; x: number; z: number; lit: boolean; fuel: number; cooking: { done: number }[]; cooked: number }
export interface Placed { id: number; kind: Exclude<BuildKind, 'campfire'>; x: number; z: number; rot?: number; items?: [ItemId, number][]; crop?: Crop }
/** 建てる前の半透明の見本：建てる物・向き・主人公からの距離 */
export interface Ghost { recipe: string; rot: number; dist: number; /** 建てる前に下を自動で整地する（G2-10） */ level?: boolean }
/** 整地の見本：広さ（3・5・10・20 m か自由）と、おすすめの高さからの段（50 cm ずつ） */
export interface LevelGhost { size: number | 'free'; w: number; d: number; off: number }
export interface Thrown { item: ItemId; x: number; z: number }
/** 画面右に出す「いまできること」。disabled があるときは押せず、理由を表示する */
export interface GameAction { id: string; icon: string; label: string; note?: string; disabled?: string; at?: { x: number; z: number; h: number }; run: () => void }
/** 道具スロットに並ぶ物（持っていれば表示） */
/** 狩りの出来事（描画・効果音用）。描画側が取り出して空にする */
export interface HuntEvent { type: 'throw' | 'hit' | 'miss' | 'kill' | 'thrust'; uid?: number; x: number; z: number; damage?: number }
/** 投げる距離 m（石槍・石）と、自動で狙いを定める距離 */
export const THROW_RANGE: Partial<Record<ItemId, number>> = { spear: 18, stone: 12 };
export const LOCK_RANGE = 24, LOCK_KEEP = 32;
export const HOTBAR: ItemId[] = ['flake', 'stone_axe', 'spear', 'stone', 'cord', 'log', 'log_short', 'dig_stick', 'stone_shovel', 'hand_drill', 'bark_container'];
export { isDwelling } from './data';
/** 丸太を置く前の見本：持っている丸太・主人公からの距離・向き（主人公の向きから）・傾き */
export interface LogGhost { item: 'log' | 'log_short'; dist: number; rot: number; pitch: number }
/** 木を切り倒した出来事（描画が倒れる木を見せる） */
export interface FellEvent { x: number; z: number; dir: number; h: number }
/** 切り倒せる木（植物の形） */
export const FELLABLE = new Set(['tree', 'fruit_tree', 'palm']);

export class Game {
  region: Region;
  body = new Body();
  inv = new Inventory();
  eco: Ecology;
  weather: Weather;
  fires: Campfire[] = [];
  /** 地図（家・目印・探索した範囲） */
  map!: MapState;
  /** 自分の集落（まだ無ければ null） */
  village: Village | null = null;
  private seedNum = 1;
  /** この世界に暮らす人（仲間・住民） */
  people!: PeopleSim;
  /** 話しかけたとき（main.ts で会話の画面を開く） */
  onTalk?: (p: Person) => void;
  private revealAt = { x: 0, z: 0 };
  placed: Placed[] = [];
  /** 置いた丸太（G2-8）。変えるたびに logsVer を増やす（描画・家の判定の作り直しの合図） */
  logs: Log[] = [];
  logsVer = 0;
  logGhost: LogGhost | null = null;
  /** 整地（G2-10）：見本と、進めている作業 */
  levelGhost: LevelGhost | null = null;
  levelJobs: LevelJob[] = [];
  fellEvents: FellEvent[] = [];
  thrown: Thrown[] = [];
  player = { x: 0, z: 0, y: 0, facing: 0, crouch: false, running: false, moving: false, swimming: false, grade: 0, gait: 'idle' as Gait, speed: 0 };
  /** このフレームのスタミナの増減（＋回復・−消費）。ゲージを出す・隠すのに使う */
  staminaDelta = 0;
  /** 主人公の動作（描画のアニメーション用）：名前と残り秒数 */
  anim = { name: '', t: 0 };
  private ecoCell = '';
  sleeping = false;
  busyUntil = 0;           // 作業中（ゲーム内の分）
  log: string[] = [];
  logCount = 0;
  rnd: () => number;
  lives = 1;
  /** 手に持っている道具（null は素手） */
  equipped: ItemId | null = null;
  /** 自動で捕捉した獲物 */
  targetUid = 0;
  huntEvents: HuntEvent[] = [];
  /** いまの時代（調理方法・作れる物が増えていく）。G1 は石器時代から */
  era: EraId = 'stone';
  /** 作った料理の、持っている分の平均の栄養（同じ料理でも調理方法で変わるため） */
  dishFood: Partial<Record<ItemId, { n: Nutrition; c: number }>> = {};
  /** 身につけている物（右手は equipped） */
  gear: Partial<Record<Slot, ItemId>> = {};
  /** 道具の傷み：いま使っている1本が何回使われたか（耐久性に達すると壊れる） */
  wear: Partial<Record<ItemId, number>> = {};
  /** 作ったことのある料理 */
  knownDishes: ItemId[] = ['cooked_meat'];
  /** やることの達成（goals.ts）。一度達成したら残る */
  achieved = new Set<string>();
  private goalT = 0;
  /** 始めて（読み込んで）最初の確認は、すでにできていることを静かに記録するだけ */
  private goalsPrimed = false;
  /** 出来事で分かる達成（料理した・収穫した）を記録する */
  mark(id: string) { if (this.achieved.has(id)) return; this.achieved.add(id); const x = ALL_GOALS.find(q => q.id === id); if (x) this.say(`✅ やること達成：${x.title}`); }
  /** 図鑑に登録した共通ID（見かけた動物・近づいた植物や岩・手に入れた物） */
  discovered = new Set<string>();
  /** 新しく登録された項目（画面の知らせ用。表示側が取り出す） */
  newlyFound: string[] = [];
  private discoverAcc = 0;
  discover(atlasId: string) { if (this.discovered.has(atlasId)) return false; this.discovered.add(atlasId); this.newlyFound.push(atlasId); return true; }
  /** 周りを見て図鑑に登録する（動物は20 m、植物・岩は6 m、持ち物はすべて） */
  scanDiscoveries() {
    const { x, z } = this.player;
    for (const a of this.eco.animals) if (Math.hypot(a.x - x, a.z - z) < 20) this.discover(a.sp.atlasId);
    for (const n of this.region.nodesNear(x, z, 6)) if (Math.hypot(n.x - x, n.z - z) < 6 + n.r) { const id = nodeAtlasId(n); if (id) this.discover(id); }
    for (const [id] of this.inv.items) this.discover(ITEMS[id].atlasId);
  }
  /** 料理の画面を開く（描画側が設定する） */
  onOpenCooking?: () => void;
  private nextId = 1;
  private lastDay = 1;

  constructor(readonly env: EnvSnapshot, region: Region, seed = 1) {
    this.region = region;
    this.map = new MapState(region.extent);
    this.eco = new Ecology(this.region, seed);
    this.people = new PeopleSim(this, seed);
    this.weather = new Weather(env);
    this.rnd = mulberry(hashStr(env.seed) ^ seed);
    this.seedNum = seed;
    this.placePlayer();
  }

  private placePlayer() {
    const s = this.region.spawn;
    Object.assign(this.player, { x: s.x, z: s.z, y: this.region.heightAt(s.x, s.z), facing: this.region.spawnFacing });
    this.eco.ensureAround(s.x, s.z, s);
    this.map?.reveal(s.x, s.z); this.revealAt = { x: s.x, z: s.z };
    this.people?.ensureAround(s.x, s.z);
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
  underShelter() { return !!this.placed.find(p => p.kind === 'shelter' && Math.hypot(p.x - this.player.x, p.z - this.player.z) < 1.8) || this.houseAt(this.player.x, this.player.z); }
  private houseCache = new Map<string, boolean>();
  private houseCacheVer = -1;
  /** (x, z) が丸太（や掘った穴）の壁と屋根で守られた家の中か（0.5 m ごとに覚えておく） */
  houseAt(x: number, z: number): boolean {
    if (!this.logs.length) return false;
    if (this.houseCacheVer !== this.logsVer) { this.houseCache.clear(); this.houseCacheVer = this.logsVer; }
    const k = `${Math.round(x * 2)},${Math.round(z * 2)}`;
    let v = this.houseCache.get(k);
    if (v === undefined) { v = isHouse(shelterAt(this.logs, this.ground, Math.round(x * 2) / 2, Math.round(z * 2) / 2)); this.houseCache.set(k, v); if (this.houseCache.size > 4000) this.houseCache.clear(); }
    return v;
  }
  /** 地面の高さ（丸太の計算に渡す） */
  readonly ground = (x: number, z: number) => this.region.heightAt(x, z);
  onBed() { return !!this.placed.find(p => p.kind === 'bed' && Math.hypot(p.x - this.player.x, p.z - this.player.z) < 1.6); }
  nearNode(r = 2.2): ResourceNode | null {
    let best: ResourceNode | null = null, bd = r;
    for (const n of this.region.nodesNear(this.player.x, this.player.z, r + 2)) {
      if (n.kind === 'boulder' || n.felled || (!Object.values(n.stock).some(v => v >= 1) && !(FELLABLE.has(n.kind) && this.held() === 'stone_axe'))) continue;
      const d = Math.hypot(n.x - this.player.x, n.z - this.player.z) - n.r;
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  nearCarcass(): Animal | null { return this.eco.nearest(this.player.x, this.player.z, 3, a => a.state === 'dead' && !a.butchered); }

  /** 道具を手に持つ（null で素手）。 */
  equip(id: ItemId | null) {
    if (id && this.inv.count(id) < 1) return;
    this.equipped = id;
    this.say(id ? `${ITEMS[id].icon} ${ITEMS[id].name}を手に持った` : '✊ 素手になった');
  }
  /** 手に持っている道具（持ち物から無くなっていたら素手） */
  held(): ItemId | null { return this.equipped && this.inv.count(this.equipped) > 0 ? this.equipped : null; }

  /** 捕捉中の動物（生きていて、近くにいるもの）。いなければ近くで正面に近いものを自動で捕捉する */
  target(): Animal | null {
    const p = this.player;
    let t = this.eco.animals.find(a => a.uid === this.targetUid) ?? null;
    if (t && (t.state === 'dead' || t.kept || Math.hypot(t.x - p.x, t.z - p.z) > (t.hp < t.sp.hp ? LOCK_KEEP * 1.6 : LOCK_KEEP))) t = null; // 傷ついた獲物は遠くまで追える
    if (!t) {
      let best: Animal | null = null, score = Infinity;
      for (const a of this.eco.animals) {
        if (a.state === 'dead' || a.kept) continue;
        const dx = a.x - p.x, dz = a.z - p.z, d = Math.hypot(dx, dz);
        if (d > LOCK_RANGE) continue;
        const ang = Math.abs(((Math.atan2(dx, dz) - p.facing + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        const sc = d * (1 + ang * 0.6); // 近くて正面に近いほど優先
        if (sc < score) { score = sc; best = a; }
      }
      t = best;
    }
    this.targetUid = t?.uid ?? 0;
    return t;
  }
  /** 手に持った道具で、その距離の獲物に何ができるか */
  reachFor(d: number): { kind: 'melee' | 'throw' | 'none'; range: number } {
    const h = this.held();
    const melee = (h && ITEMS[h].tool ? ITEMS[h].tool!.reach : 0.7) + 0.9;
    if (d <= melee && h !== 'stone') return { kind: 'melee', range: melee };
    const tr = h ? THROW_RANGE[h] : undefined;
    if (tr && d <= tr) return { kind: 'throw', range: tr };
    return { kind: 'none', range: tr ?? melee };
  }

  /** いま「アクション」ボタンでできること（近い物・手に持った道具から自動で決める。先頭がいちばん大きいボタン） */
  actions(): GameAction[] {
    const out: GameAction[] = [];
    if (!this.body.alive || this.sleeping) return out;
    const p = this.player, h = this.held();
    const at = (x: number, z: number, h2 = 1.2) => ({ x, z, h: h2 });
    const t = this.thrown.find(o => Math.hypot(o.x - p.x, o.z - p.z) < 2.5);
    if (t) out.push({ id: 'pick', icon: ITEMS[t.item].icon, label: `${ITEMS[t.item].name}を拾う`, at: at(t.x, t.z, 0.5), run: () => this.pickThrown(t) });
    const carcass = this.nearCarcass();
    if (carcass) out.push(this.inv.hasBlade()
      ? { id: 'butcher', icon: '🔪', label: `${carcass.sp.name}を解体する`, note: '肉・毛皮・骨が取れる', at: at(carcass.x, carcass.z, 0.8), run: () => this.butcher(carcass) }
      : { id: 'butcher', icon: '🔪', label: `${carcass.sp.name}を解体する`, disabled: '石の刃が必要（チャートを石でたたいて作る）', at: at(carcass.x, carcass.z, 0.8), run: () => this.butcher(carcass) });
    // 動物：近づくと自動で捕捉。手に持った道具で届けば攻撃（突く／投げる）、届かなければ近づくよう案内
    const prey = this.target();
    if (prey) {
      const d = Math.hypot(prey.x - p.x, prey.z - p.z);
      const r = this.reachFor(d);
      const mark = at(prey.x, prey.z, prey.sp.heightM * 1.5 + 0.3);
      // 牧畜：ひもを手に持つと、輪にしたひもを投げて捕まえられる（5 m まで）。持っていなくても、すぐそば（2.6 m）なら捕まえられる。
      // 捕まえられるのは、弱った・よろけた動物か、しゃがんで近づいてまだ気づかれていない動物。わなを仕掛けて待つこともできる
      const lasso = h === 'cord', capR = lasso ? CAPTURE_LASSO_M : 2.6;
      if (capturable(prey.sp) && (lasso || this.inv.count('cord'))) {
        if (d <= capR && weakEnough(prey, this.now, p.crouch)) out.push({ id: 'capture', icon: '➰', label: lasso ? `ひもを投げて${prey.sp.name}を捕まえる` : `ひもで${prey.sp.name}を捕まえる`, note: '囲いに連れて行って飼う', at: mark, run: () => this.capture(prey) });
        else if (d <= 12) out.push({ id: 'capture', icon: '➰', label: `${prey.sp.name}を捕まえる`, disabled: weakEnough(prey, this.now, p.crouch) ? `あと${Math.ceil(d - capR)} m 近づく` : 'しゃがんで後ろから近づくか、石を当てて弱らせる。わなを仕掛けて待つのも手', at: mark, run: () => {} });
      }
      else if (capturable(prey.sp) && d <= 2.6 && weakEnough(prey, this.now, p.crouch)) out.push({ id: 'capture', icon: '➰', label: `${prey.sp.name}を捕まえる`, disabled: 'ひもが要る（繊維3本で作る）', at: mark, run: () => {} });
      if (lasso) { /* ひもを持っているときは攻撃しない */ }
      else if (r.kind === 'melee') out.push({ id: 'attack', icon: h ? ITEMS[h].icon : '✊', label: `${prey.sp.name}を${h === 'spear' ? '槍で突く' : h ? `${ITEMS[h].name}でたたく` : '素手でたたく'}`, at: mark, run: () => this.attack(prey) });
      else if (r.kind === 'throw') out.push({ id: 'attack', icon: ITEMS[h!].icon, label: `${prey.sp.name}に${h === 'spear' ? '槍' : '石'}を投げる`, note: '自動でねらう・近いほど当たる', at: mark, run: () => this.attack(prey) });
      else if (h !== 'spear' && this.inv.count('spear')) out.push({ id: 'equip', icon: '🔱', label: '石槍を手に持つ', note: `${prey.sp.name}がいる`, at: mark, run: () => this.equip('spear') });
      else if (!h && this.inv.count('stone')) out.push({ id: 'equip', icon: '🪨', label: '石を手に持つ（投げられる）', note: `${prey.sp.name}がいる`, at: mark, run: () => this.equip('stone') });
      else if (h === 'spear' || h === 'stone') out.push({ id: 'attack', icon: ITEMS[h].icon, label: `${prey.sp.name}に届かない`, disabled: `あと${Math.ceil(d - r.range)} m 近づく（しゃがむと気づかれにくい）`, at: mark, run: () => {} });
    }
    const fire = this.near(this.fires, 2.2);
    if (fire) {
      const fat = at(fire.x, fire.z, 0.9);
      if (!fire.lit) out.push(this.inv.count('hand_drill')
        ? { id: 'ignite', icon: '🔥', label: '火きり棒で火をおこす', note: this.weather.raining && !this.underShelter() ? '雨だとつきにくい' : '何回か試すとつく', at: fat, run: () => this.ignite(fire) }
        : { id: 'ignite', icon: '🔥', label: '火をおこす', disabled: '火きり棒が必要（枯れ枝2本・石の刃で作る）', at: fat, run: () => this.ignite(fire) });
      if (fire.lit) out.push({ id: 'cookmenu', icon: '🍖', label: '料理する', note: '食材を組み合わせる', at: fat, run: () => this.onOpenCooking?.() });
      if (fire.cooked > 0) out.push({ id: 'take', icon: '🍖', label: '焼けた肉を取る', at: fat, run: () => this.takeCooked(fire) });
      if (fire.lit && this.inv.count('raw_meat') > 0) out.push({ id: 'cook', icon: '🥩', label: '肉を焼く', note: '15分で焼ける・焼くと安全', at: fat, run: () => this.cook(fire) });
      if (fire.lit && this.inv.count('dry_branch') > 0 && fire.fuel < 180) out.push({ id: 'feed', icon: '🪵', label: 'たきぎをくべる', note: `あと約${Math.round(fire.fuel)}分燃える`, at: fat, run: () => this.feed(fire) });
    }
    const trap = this.near(this.placed.filter(o => o.kind === 'trap'), 2.2);
    if (trap) {
      const tat = at(trap.x, trap.z, 0.6), caught = this.eco.animals.find(a => a.trapped === trap.id && a.state !== 'dead');
      if (caught) {
        out.push({ id: 'trapTake', icon: '🪤', label: `わなの${caught.sp.name}を連れて帰る`, note: 'わなのひもをかけて連れて歩く（囲いに入れて飼う）', at: tat, run: () => this.takeFromTrap(caught) });
        if (this.inv.hasBlade()) out.push({ id: 'trapButcher', icon: '🔪', label: `わなの${caught.sp.name}を解体する`, at: tat, run: () => { caught.trapped = undefined; caught.state = 'dead'; caught.hp = 0; caught.deadAt = this.now; this.butcher(caught); } });
      } else out.push({ id: 'trapInfo', icon: '🪤', label: 'わなを仕掛けてある', disabled: `まわり ${TRAP.r} m を通る動物がときどきかかる（${TRAP.maxKg} kg まで）`, at: tat, run: () => {} });
    }
    const pen = this.near(this.placed.filter(o => o.kind === 'pen'), PEN.r + 1.2);
    if (pen) out.push(...this.penActions(pen, at(pen.x, pen.z, 1.4)));
    const box = this.near(this.placed.filter(o => o.kind === 'storage'), 2);
    if (box) out.push({ id: 'storage', icon: '📦', label: '物置を開く', note: `${box.items?.reduce((a, b) => a + b[1], 0) ?? 0} 個しまってある`, at: at(box.x, box.z, 1.1), run: () => this.onOpenStorage?.(box) });
    // 人：近くにいれば話しかけられる
    const person = this.people.nearest(p.x, p.z, TALK_R);
    if (person) out.push({ id: 'talk', icon: '💬', label: person.met ? `${person.name}と話す` : '話しかける', note: person.met ? undefined : '知らない人がいる', at: at(person.x, person.z, 1.9), run: () => { meet(person, this.weather.day); this.onTalk?.(person); } });
    const farm = this.near(this.placed.filter(o => o.kind === 'farm'), 2.6);
    if (farm) {
      const fat = at(farm.x, farm.z, 0.6), c = farm.crop;
      if (!c) {
        // 植えられる作物：持っている種（食材）の作物と、この土地で育つ作物（植物カタログから。種類ごとの処理は書かない）
        const ks = (Object.keys(CROPS) as CropKind[]).filter(k => this.inv.count(CROPS[k].seed) > 0 || this.cropSuit(k, farm.x, farm.z) > 0)
          .sort((a, b) => Number(this.inv.count(CROPS[b].seed) >= CROPS[b].seedN) - Number(this.inv.count(CROPS[a].seed) >= CROPS[a].seedN));
        for (const k of ks.slice(0, 4)) {
          const cr = CROPS[k], have = this.inv.count(cr.seed), suit = this.cropSuit(k, farm.x, farm.z);
          out.push(suit <= 0
            ? { id: 'plant_' + k, icon: cr.icon, label: `${cr.name}を植える`, disabled: 'この土地の気候では育たない', at: fat, run: () => {} }
            : have >= cr.seedN
              ? { id: 'plant_' + k, icon: cr.icon, label: `${cr.name}を植える`, note: cr.note, at: fat, run: () => this.plant(farm, k) }
              : { id: 'plant_' + k, icon: cr.icon, label: `${cr.name}を植える`, disabled: `${ITEMS[cr.seed].name}が${cr.seedN}個いる（あと${cr.seedN - have}個）`, at: fat, run: () => {} });
        }
      } else if (c.growth >= 1) out.push({ id: 'harvest', icon: CROPS[c.kind].icon, label: `${CROPS[c.kind].name}を収穫する`, note: `${c.left ?? CROPS[c.kind].yieldN}個`, at: fat, run: () => this.harvest(farm) });
      else {
        if (c.moist < 0.5 && this.inv.count('water_bark')) out.push({ id: 'water', icon: '💧', label: '畑に水をやる', note: '入れ物の水を使う', at: fat, run: () => this.waterFarm(farm) });
        out.push({ id: 'farminfo', icon: CROPS[c.kind].icon, label: `${CROPS[c.kind].name}：${cropStage(c)}（${Math.round(c.growth * 100)}%）`, disabled: c.moist <= 0.15 ? '土が乾いて育たない。雨か水やり' : this.weather.airTemp(this.region.heightAt(farm.x, farm.z)) <= 5 ? '寒くて育たない（5 ℃以上で育つ）' : '育つのを待つ', at: fat, run: () => {} });
      }
    }
    const water = this.region.nearWater(p.x, p.z, 3);
    if (water === 'sea') out.push({ id: 'sea', icon: '🌊', label: '海の水', disabled: '塩辛くて飲めない。川か湖の水を探そう', run: () => this.say('海の水は塩分が多く、飲むとかえってのどが渇く。川か湖の真水を探そう') });
    else if (water) {
      out.push({ id: 'drink', icon: '💧', label: '水を飲む', note: '生水は少しおなかをこわすことがある', run: () => this.drinkHere(false) });
      if (this.inv.count('bark_container')) out.push({ id: 'fill', icon: '🥣', label: '入れ物に水を汲む', run: () => this.drinkHere(true) });
    }
    // 掘る・埋める（掘り棒を手に持つ）：前の 1 m 四方
    if (h === 'stone_shovel') out.push({ id: 'level', icon: '⛰️', label: '整地する', note: '3×3〜20×20 m を水平に', run: () => this.beginLevel() });
    if (h === 'dig_stick' || h === 'stone_shovel') {
      const t = this.digTarget(), cur = this.region.digAt(t.x, t.z), mk = at(t.x, t.z, 0.4);
      const dp = this.digProblem(t.x, t.z, -1), fp = this.digProblem(t.x, t.z, 1);
      out.push(dp ? { id: 'dig', icon: '⛏️', label: '掘る', disabled: dp, at: mk, run: () => {} } : { id: 'dig', icon: '⛏️', label: '掘る', note: `土が取れる（${this.digRelLabel(t.x, t.z)}${this.canalHint(t.x, t.z)}）`, at: mk, run: () => this.digHere(-1) });
      if (this.inv.count('soil')) out.push(fp ? { id: 'fill', icon: '🟤', label: '土で埋める・盛る', disabled: fp, at: mk, run: () => {} } : { id: 'fill', icon: '🟤', label: cur < 0 ? '土で埋める' : '土を盛る', note: `土 ${this.inv.count('soil')}`, at: mk, run: () => this.digHere(1) });
    }
    // 整地の続き・建ててある建物の下の整地（G2-10）
    const job = this.nearJob();
    if (job) {
      const left = job.cells.length;
      out.push({ id: 'levelGo', icon: '⛰️', label: '整地を続ける', note: `残り ${left}/${job.total} ます（3時間まで・${EARTH_WORK[this.earthTool()].name}）`, at: at(job.x, job.z, 0.5), run: () => this.workLevel(job) });
      out.push({ id: 'levelStop', icon: '✋', label: '整地をやめる', note: job.then ? '建てる予定の材料は返る' : 'ここまでの整地は残る', run: () => this.stopJob(job) });
    } else if (h === 'stone_shovel' || h === 'dig_stick') {
      const o = this.placed.find(q => q.kind !== 'cabin' && q.kind !== 'fence' && q.kind !== 'trap' && Math.hypot(q.x - p.x, q.z - p.z) < Math.hypot(BUILDS[q.kind].w, BUILDS[q.kind].d) / 2 + 2.5 && !this.isLevelUnder(q));
      if (o) { const lp = this.buildLevelPlan(o.kind, o.x, o.z, o.rot ?? 0, o.id), why = this.levelProblem(lp); out.push(why ? { id: 'fixLevel', icon: '⛰️', label: `${BUILDS[o.kind].name}の下を水平に`, disabled: why, run: () => {} } : { id: 'fixLevel', icon: '⛰️', label: `${BUILDS[o.kind].name}の下を水平に`, note: this.planInfo(lp).text, at: at(o.x, o.z, 1.2), run: () => this.fixUnder(o) }); }
    }
    // 丸太：手に持っていれば置く。近くの丸太は拾える
    if (h === 'log' || h === 'log_short') out.push({ id: 'placeLog', icon: '🪵', label: `${ITEMS[h].name}を置く`, note: '向き・傾きを決めて1本ずつ', run: () => this.beginLog(h as 'log' | 'log_short') });
    const lg = this.nearLog();
    if (lg) out.push({ id: 'pickLog', icon: '🪵', label: `${lg.len > 2 ? '丸太' : '短い丸太'}を拾う`, note: '上に載った丸太は落ちる', at: at(lg.x, lg.z, lg.y - this.player.y + 0.5), run: () => this.pickLog(lg) });
    const node = this.nearNode();
    if (node) {
      const tree = node.kind === 'tree' || node.kind === 'fruit_tree';
      const mark = at(node.x, node.z, tree ? 3 : 0.9);
      if (FELLABLE.has(node.kind) && h === 'stone_axe') { const f = this.fellInfo(node); out.push({ id: 'fell', icon: '🪓', label: '木を切り倒す', note: `丸太${f.logs}本・約${f.min}分`, at: mark, run: () => this.fell(node) }); }
      if (tree && h === 'stone_axe') out.push({ id: 'gather', icon: '🪓', label: '石斧で枝を切る', note: '枝・枯れ枝が多く取れる', at: mark, run: () => this.gather(node) });
      else out.push({ id: 'gather', icon: nodeIcon(node), label: nodeLabel(node), note: tree && this.inv.count('stone_axe') ? '石斧を手に持つと多く取れる' : tree && !this.inv.hasBlade() ? '石の刃があれば樹皮もはげる' : undefined, at: mark, run: () => this.gather(node) });
    }
    // 食べる：おなかがすいていて、食べ物を持っていれば
    if (this.body.kcal < 1600) {
      // 料理 → 生で食べられる食材 → 水 → 生では危ない物（生肉・野生のヤムなど）の順。同じ順なら kcal の多い物から
      const rank = (id: ItemId) => ITEMS[id].category === 'dish' ? 0 : id === 'water_bark' ? 2 : ITEMS[id].food?.rawRisk ? 3 : 1;
      const food = [...this.inv.items.keys()].filter(id => ITEMS[id]?.food && this.inv.count(id) > 0 && (id !== 'water_bark' || this.body.water < 2))
        .sort((a, b) => rank(a) - rank(b) || (this.foodOf(b)?.kcal ?? 0) - (this.foodOf(a)?.kcal ?? 0))[0];
      if (food) out.push({ id: 'eat', icon: ITEMS[food].icon, label: `${ITEMS[food].name}を${food === 'water_bark' ? '飲む' : '食べる'}`, note: food === 'raw_meat' ? '生肉はおなかをこわすことがある' : ITEMS[food].food?.rawRisk ? '生ではおなかをこわすことがある。焼くと安全' : `${Math.round(this.foodOf(food)!.kcal)} kcal`, run: () => this.eat(food) });
    }
    // 眠る・家に戻るは、まちがえて押さないよう、メニュー（ポーチの「休む・家」）から（2026-12-18 ユーザーの要望）
    // 押せる物を先に
    return [...out.filter(a => !a.disabled), ...out.filter(a => a.disabled)];
  }
  /** 互換：いちばん上のできること */
  context(): { label: string; run: () => void } | null { const a = this.actions().find(x => !x.disabled); return a ? { label: `${a.icon} ${a.label}`, run: a.run } : null; }

  /** はじめての人向けの「次にやること」（持ち物と体の状態から） */
  hint(): string {
    const b = this.body, inv = this.inv;
    if (!b.alive) return '';
    const dead = this.eco.animals.find(a => a.state === 'dead' && !a.butchered && Math.hypot(a.x - this.player.x, a.z - this.player.z) < 40);
    if (dead) return this.inv.hasBlade() ? `🔪 倒した${dead.sp.name}に近づいて「解体する」` : `🔪 倒した${dead.sp.name}を解体するには石の刃が必要`;
    if (!this.inv.count('spear') && this.thrown.some(t => t.item === 'spear')) return '🔱 投げた石槍を拾いに行こう（地面の目印）';
    if (this.litFireNear() && (inv.count('raw_meat') || inv.count('berries') || inv.count('walnut'))) return '🍖 焚き火のそばで「料理する」：食材を組み合わせてみよう';
    if (b.water < 0.8) return '💧 のどが渇いた。川の水を飲もう（川の岸でアクション）';
    if (b.kcal < 600) return '🍖 おなかがすいた。木の実を摘むか、焼いた肉を食べよう';
    if (b.temp < 35.6) return '🥶 体が冷えている。焚き火のそばへ行こう';
    // 集落：家（簡易住居）があってまだ集落が無ければ、作り方を出す（集落の画面に手順と「済み」）
    if (this.map.home && !this.village) return '🏘️ ポーチの「集落・仲間」で名前を付けて、集落をつくろう';
    if (!inv.count('flake') && !inv.count('stone_axe') && !inv.count('spear')) {
      if (!inv.count('flint')) return '🔷 青い石「チャート」を探して拾おう（川原に多い）';
      if (!inv.count('stone')) return '🪨 灰色の石を拾おう（チャートをたたく道具）';
      return '🛠️ 「製作」で石の刃を作ろう（チャートを石でたたく）';
    }
    if (!inv.count('cord') && !inv.count('spear') && inv.count('fiber') < 3) return '🌿 イラクサ（細長い草）から繊維を取ろう → ひもになる';
    if (!inv.count('spear')) return '🛠️ 「製作」で石槍を作ろう（生木の枝・石の刃・ひも）';
    if (!this.fires.length) return '🔥 🏠「建築」で焚き火を作ろう（石3・枯れ草2・枯れ枝3）';
    if (!this.fires.some(f => f.lit)) return inv.count('hand_drill') ? '🔥 炉のそばで火をおこそう' : '🛠️ 火きり棒を作ろう（枯れ枝2・石の刃）';
    if (!inv.count('raw_meat') && !inv.count('cooked_meat')) return '🦌 槍を持って、しゃがんで動物に近づこう（自動でねらう）';
    if (inv.count('raw_meat')) return '🥩 焚き火で肉を焼こう';
    if (inv.count('hide') && !this.worn('body') && inv.count('cord') >= 2) return '🧥 「製作」で毛皮の上着を作ろう（夜の寒さに強くなる）';
    if (this.weather.night && !this.placed.some(p => p.kind === 'bed')) return '🍂 🏠「建築」で寝床を作って眠ろう（落ち葉5・生木の枝2）';
    return '';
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
    const axe = this.equipped === 'stone_axe' && this.inv.count('stone_axe') > 0;
    const plant = nodePlant(n), woody = n.kind === 'tree' || n.kind === 'fruit_tree';
    let wet = false, needBlade = false;
    // 植物の取れる部分はカタログのデータ（parts）どおり。種類ごとの処理は書かない
    if (plant) for (const p of plant.parts) {
      if (p.dry && this.weather.raining) { if ((n.stock[p.item] ?? 0) >= 1) wet = true; continue; }
      if (p.blade && !this.inv.hasBlade()) { if ((n.stock[p.item] ?? 0) >= 1) needBlade = true; continue; }
      take(p.item, axe && p.axe ? p.axe : p.take);
    }
    else if (n.kind === 'stone' || n.kind === 'flint') take(n.kind, 1);
    if (wet) this.say('雨で草がぬれていて、火口に使える枯れ草が取れない');
    this.act(woody ? (axe ? 'Swing' : 'PickUp') : 'PickUp', 1.3);
    const barkBefore = this.inv.count('bark');
    if (axe && woody && got.length) this.useTool('stone_axe');
    if (this.inv.count('bark') > barkBefore && !axe) this.useTool(this.inv.count('flake') ? 'flake' : 'stone_axe');
    if (got.length) this.say(`${got.join('・')} を手に入れた`);
    else if (needBlade) this.say(n.kind === 'palm' ? '根茎を切り出すには刃物が必要' : '樹皮をはぐには刃物が必要');
    this.work(2);
  }

  craft(r: Recipe, at?: { x: number; z: number; rot: number }): boolean {
    const miss = this.inv.missing(r);
    if (miss.length) { this.say(`足りない：${miss.join('、')}`); return false; }
    this.inv.craft(r);
    this.act('Swing', 1.6);
    if (!r.place && HOTBAR.includes(r.out as ItemId) && r.out !== 'stone' && r.out !== 'cord') this.equipped = r.out as ItemId;
    if (!r.place && ITEMS[r.out as ItemId].wear && !this.worn(ITEMS[r.out as ItemId].wear!.slot)) this.gear[ITEMS[r.out as ItemId].wear!.slot] = r.out as ItemId;
    const ahead = { x: this.player.x + Math.sin(this.player.facing) * 1.6, z: this.player.z + Math.cos(this.player.facing) * 1.6 };
    if (r.place) this.placeStructure(r.out as BuildKind, at?.x ?? ahead.x, at?.z ?? ahead.z, at?.rot ?? this.player.facing);
    const name = r.place ? BUILDS[r.out as BuildKind].name : ITEMS[r.out as ItemId].name;
    // 作業台の近く（4 m 以内）で道具などを作ると早い（建物は除く）
    const bench = !r.place && this.placed.some(o => o.kind === 'workbench' && Math.hypot(o.x - this.player.x, o.z - this.player.z) < 4);
    const minutes = bench ? Math.max(1, Math.round(r.minutes * 0.6)) : r.minutes;
    this.say(`${name}を作った（${minutes}分${bench ? '・作業台で早くできた' : ''}）`);
    this.work(minutes);
    return true;
  }

  // ---------- 畑 ----------
  /** その場所の年の気候で、その作物の植物が育つか（0〜1） */
  cropSuit(k: CropKind, x: number, z: number) { const cr = CROPS[k]; return cr ? plantSuitability(cr.plant, this.region.climateAt(x, z)) : 0; }
  plant(f: Placed, k: CropKind) {
    const cr = CROPS[k];
    if (!cr || f.crop || this.inv.count(cr.seed) < cr.seedN) return false;
    if (this.cropSuit(k, f.x, f.z) <= 0) { this.say(`${cr.name}はこの土地の気候では育たない`); return false; }
    this.inv.remove(cr.seed, cr.seedN);
    f.crop = { kind: k, growth: 0, moist: this.weather.raining ? 1 : 0.6 };
    this.act('Swing', 1.4); this.say(`${cr.icon} ${cr.name}を植えた（雨か水やりで育つ）`); this.work(10);
    return true;
  }
  waterFarm(f: Placed) { if (!f.crop || !this.inv.remove('water_bark')) return; f.crop.moist = 1; this.say('💧 畑に水をやった'); this.work(2); }
  harvest(f: Placed) {
    const c = f.crop; if (!c || c.growth < 1) return 0;
    const cr = CROPS[c.kind], all = c.left ?? cr.yieldN, got = this.inv.add(cr.seed, all);
    if (got < all) { c.left = all - got; this.say(`荷物がいっぱいで ${got} 個しか持てない（残り ${c.left} 個は畑に残した）`); if (got) this.work(5); return got; }
    f.crop = undefined; this.act('Swing', 1.2); this.say(`${cr.icon} ${cr.name}を ${got} 個収穫した`); this.work(15); this.mark('harvest');
    return got;
  }

  // ---------- 牧畜（G2-6） ----------
  pens() { return this.placed.filter(p => p.kind === 'pen'); }
  /** わなにかかった動物を連れて歩く（わなのひもを使うので、ひもは減らない） */
  takeFromTrap(a: Animal) {
    if (a.trapped === undefined) return false;
    a.trapped = undefined; a.kept = { pen: null, tame: a.sp.tame, hunger: 0, gen: 1 }; a.state = 'graze'; a.speed = 0;
    this.act('PickUp', 1.2); this.say(`🪤 わなの${a.sp.name}を連れて帰る。囲いに入れよう`); this.work(5);
    return true;
  }
  private trapClock = -1;
  /** 1時間ごとに、わなに動物がかかるか調べる（眠っている間の分もまとめて） */
  private trapsTick() {
    const hour = Math.floor(this.now / 60);
    if (this.trapClock < 0) { this.trapClock = hour; return; }
    const traps = this.placed.filter(p => p.kind === 'trap');
    for (let h = this.trapClock + 1; h <= hour && h <= this.trapClock + 48; h++) for (const e of trapHour(traps, this.eco.animals, h * 60, this.rnd)) {
      const t = traps.find(x => x.id === e.trap)!;
      if (Math.hypot(t.x - this.player.x, t.z - this.player.z) < 600) this.say(`🪤 わなに${speciesById(e.sp)?.name ?? '動物'}がかかった`);
      else this.say(`🪤 どこかのわなに${speciesById(e.sp)?.name ?? '動物'}がかかったようだ`);
    }
    this.trapClock = hour;
  }
  /** 連れて歩いている動物 */
  following() { return this.eco.animals.filter(a => a.kept && a.kept.pen === null && a.state !== 'dead'); }
  kept(penId?: number) { return this.eco.animals.filter(a => a.kept && a.state !== 'dead' && (penId === undefined || a.kept.pen === penId)); }
  capture(a: Animal) {
    if (!capturable(a.sp) || !weakEnough(a, this.now, this.player.crouch) || !this.inv.remove('cord')) return false;
    if (this.equipped === 'cord' && !this.inv.count('cord')) this.equipped = null;
    a.kept = { pen: null, tame: a.sp.tame, hunger: 0, gen: 1 }; a.state = 'graze'; a.speed = 0; a.angryUntil = 0;
    if (this.targetUid === a.uid) this.targetUid = 0;
    this.act('PickUp', 1.2); this.say(`➰ ${a.sp.name}を捕まえた。囲いに連れて行こう（「囲い」は建築でつくる）`); this.work(5);
    return true;
  }
  private penActions(pen: Placed, mark: { x: number; z: number; h: number }): GameAction[] {
    const out: GameAction[] = [], inPen = this.kept(pen.id), fol = this.following();
    if (fol.length) out.push(inPen.length + fol.length <= PEN.capacity
      ? { id: 'penin', icon: '🐐', label: `${fol.map(a => a.sp.name).join('・')}を囲いに入れる`, at: mark, run: () => { for (const a of fol) { a.kept!.pen = pen.id; a.tx = undefined; } this.say(`🐐 囲いに入れた（えさを入れておくと食べて、なれていく）`); } }
      : { id: 'penin', icon: '🐐', label: '囲いに入れる', disabled: `囲いがいっぱい（${PEN.capacity}頭まで）`, at: mark, run: () => {} });
    if (inPen.length) {
      const want = new Set<ItemId>(inPen.flatMap(a => fodderFor(a.sp)));
      const give = [...this.inv.items.keys()].filter(id => want.has(id) && this.inv.count(id) > 0).sort((a, b) => this.inv.count(b) - this.inv.count(a))[0];
      const days = fodderDays(pen, this.eco.animals);
      if (give) out.push({ id: 'fodder', icon: ITEMS[give].icon, label: `えさを入れる（${ITEMS[give].name}×${Math.min(10, this.inv.count(give))}）`, note: `いま約${days === Infinity ? 0 : days.toFixed(1)}日分`, at: mark, run: () => this.feedPen(pen, give) });
      const eggs = pen.items?.find(x => x[0] === 'egg')?.[1] ?? 0;
      if (eggs) out.push({ id: 'eggs', icon: '🥚', label: `卵を集める（${eggs}個）`, at: mark, run: () => this.collectEggs(pen) });
      const meat = [...inPen].sort((a, b) => b.sp.massKg - a.sp.massKg)[0];
      if (inPen.length >= 2) out.push(this.inv.hasBlade()
        ? { id: 'slaughter', icon: '🔪', label: `${meat.sp.name}を1頭解体する`, note: `肉${meat.sp.yields.raw_meat ?? 0}切れ（囲いの数が減る）`, at: mark, run: () => this.slaughter(meat) }
        : { id: 'slaughter', icon: '🔪', label: `${meat.sp.name}を解体する`, disabled: '石の刃が必要', at: mark, run: () => {} });
      out.push({ id: 'peninfo', icon: '🐐', label: `囲い：${penSummary(inPen)}`, disabled: days < 1 ? 'えさが足りない（3日続くと逃げる）' : `えさ 約${days.toFixed(1)}日分・${tameLabel(inPen.reduce((s, a) => s + a.kept!.tame, 0) / inPen.length)}`, at: mark, run: () => {} });
    }
    return out;
  }
  feedPen(pen: Placed, id: ItemId) {
    const n = Math.min(10, this.inv.count(id)); if (!n || !this.inv.remove(id, n)) return 0;
    pen.items = pen.items ?? []; const e = pen.items.find(x => x[0] === id); if (e) e[1] += n; else pen.items.push([id, n]);
    this.say(`${ITEMS[id].icon} 囲いにえさを入れた（${ITEMS[id].name}×${n}）`); this.work(3);
    return n;
  }
  collectEggs(pen: Placed) {
    const e = pen.items?.find(x => x[0] === 'egg'); if (!e) return 0;
    const got = this.inv.add('egg', e[1]); e[1] -= got; pen.items = pen.items!.filter(x => x[1] > 0);
    this.say(`🥚 卵を ${got} 個集めた`); this.work(2); return got;
  }
  slaughter(a: Animal) {
    if (!a.kept || !this.inv.hasBlade()) return false;
    a.kept = undefined; a.state = 'dead'; a.hp = 0; a.deadAt = this.now;
    this.butcher(a);
    return true;
  }
  private penDaily() {
    const ev = penDay(this.pens(), this.eco.animals, this.rnd, (sp, x, z) => this.eco.spawnAt(sp, x, z));
    const near = (id: number) => { const p = this.placed.find(x => x.id === id); return !!p && Math.hypot(p.x - this.player.x, p.z - this.player.z) < 400; };
    for (const e of ev) {
      const name = speciesById(e.sp)?.name ?? '動物';
      if (e.type === 'born') this.say(`🐣 囲いで${name}の子が生まれた`);
      if (e.type === 'escaped') this.say(`💨 えさが無く、${name}が囲いから逃げた`);
      if (e.type === 'egg' && near(e.pen)) this.discover(ITEMS.egg.atlasId);
    }
    const hungry = ev.filter(e => e.type === 'hungry').length;
    if (hungry) this.say(`⚠️ 囲いの動物 ${hungry} 頭がえさを食べられなかった（えさを入れよう）`);
  }

  // ---------- 人 ----------
  talkTo(q: Person) {
    meet(q, this.weather.day); const d = talk(q, this.weather.day); this.work(5);
    if (d > 0) cared(q, this.weather.day, 2 + q.traits.social * 2);   // 1日に一度：話すと「好き」が育つ（仲良しになってから）
    return d;
  }
  giftTo(q: Person, id: ItemId) {
    if (!this.inv.remove(id)) return null;
    const d = gift(q, id, this.weather.day); if (d > 0) cared(q, this.weather.day, d / 2);
    return d;
  }
  // ---------- 恋愛・家族（G2-7） ----------
  /** あなたの家が集落の中の小屋か（いっしょに暮らすのに要る） */
  homeInVillage() {
    const h = this.map.home, v = this.village; if (!h || !v) return false;
    const b = this.placed.find(p => p.id === h.placedId);
    return !!b && isDwelling(b.kind) && Math.hypot(b.x - v.x, b.z - v.z) <= v.r;
  }
  confessTo(q: Person) {
    const r = confess(q, this.weather.day, this.rnd);
    if (r.ok) { this.say(`💕 ${q.name}と付き合い始めた`); remember(q, { day: this.weather.day, kind: 'love', note: 'あなたと付き合い始めた', trust: 5 }); }
    else if (!confessBlock(q)) remember(q, { day: this.weather.day, kind: 'love', note: '気持ちを伝えられた', trust: 0 });
    return r;
  }
  moveInWith(q: Person) {
    const r = moveIn(q, this.weather.day, this.homeInVillage());
    if (r.ok) {
      if (q.role === 'wild') q.role = 'follow';   // 旅の人も、いっしょに暮らすなら集落の住民になる
      if (q.role !== 'resident') this.command(q, 'resident', q.job);
      this.people.assignHomes();
      this.say(`🏠 ${q.name}とあなたの家でいっしょに暮らし始めた`); remember(q, { day: this.weather.day, kind: 'love', note: 'あなたといっしょに暮らし始めた', trust: 5 });
    }
    return r;
  }
  proposeTo(q: Person) {
    const r = marry(q, this.weather.day);
    if (r.ok) {
      this.say(`💍 ${q.name}と結婚した！集落のみんなが祝ってくれた`); remember(q, { day: this.weather.day, kind: 'love', note: 'あなたと結婚した', trust: 10 });
      for (const p of this.people.residents()) if (p !== q) p.mood = Math.min(1, p.mood + 0.2);
    }
    return r;
  }
  private romanceDaily() {
    for (const e of this.people.romanceDay(this.weather.day)) {
      const a = this.people.get(e.a)?.name ?? '', b = e.b === 'player' ? 'あなた' : this.people.get(e.b)?.name ?? '';
      this.say(e.type === 'breakup' ? `💔 ${a}が「しばらく距離をおきたい」と言って、あなたとの交際を終えた` : e.type === 'dating' ? `💕 ${a}と${b}が付き合い始めた` : e.type === 'living' ? `🏠 ${a}と${b}がいっしょに暮らし始めた` : `💍 ${a}と${b}が結婚した。集落のみんなで祝った`);
    }
  }
  inviteP(q: Person) { const r = invite(q, this.weather.day, this.rnd); if (r.ok) this.say(`🤝 ${q.name}が仲間になった！`); return r; }
  /** 仲間への頼みごと：ついて来て／ここで待って／集落に住んで（仕事つき） */
  command(q: Person, role: 'follow' | 'wait' | 'resident', job: Job = null): string | null {
    if (q.role === 'wild') return 'まだ仲間ではない';
    if (role === 'resident') {
      if (!this.village) return '先に集落をつくろう（ポーチ → 集落）';
      if (q.role !== 'resident') remember(q, { day: this.weather.day, kind: 'joined', note: `${this.village.name}に住みはじめた`, trust: 0 });
      q.homeX = this.village.x + Math.sin(q.id) * 6; q.homeZ = this.village.z + Math.cos(q.id) * 6;
    }
    if (role === 'wait') { q.homeX = q.x; q.homeZ = q.z; }
    q.role = role; q.job = role === 'resident' ? job : null; q.doing = 'idle'; q.think = 0;
    return null;
  }

  // ---------- 集落 ----------
  /** 集落をつくる（家が必要）。名前は 1〜16 文字 */
  foundVillage(name = DEFAULT_VILLAGE_NAME): string | null {
    const h = this.map.home; if (!h) return '先に家（小屋）を決めよう';
    const n = cleanVillageName(name); if (!n) return '名前は1〜16文字';
    this.village = { name: n, x: h.x, z: h.z, r: VILLAGE_R, founded: this.now };
    this.say(`🏘️ 「${n}」をつくった`); return null;
  }
  renameVillage(name: string): string | null { if (!this.village) return '集落がまだ無い'; const n = cleanVillageName(name); if (!n) return '名前は1〜16文字'; this.village.name = n; return null; }
  /** 集落の物置の食べ物で、あなたと住民が何日食べられるか（1人1日 2000 kcal） */
  villageDays() { const i = this.villageInfo(); return i ? i.kcal / (2000 * (1 + this.people.residents().length)) : 0; }
  villageInfo() { return this.village ? villageStats(this.village, this.placed, this.fires, id => this.foodOf(id)?.kcal ?? 0) : null; }

  ignite(f: Campfire) {
    if (this.inv.count('hand_drill') < 1) { this.say('火をおこすには火きり棒が必要（持ち物 → つくる）'); return false; }
    if (f.fuel <= 0) { if (!this.inv.remove('dry_grass')) { this.say('火口の枯れ草が必要'); return false; } f.fuel = 30; }
    const wet = this.weather.raining && !this.underShelter();
    const chance = (wet ? 0.12 : 0.55) * (this.body.stamina > 30 ? 1 : 0.5);
    spendStamina(this.body, 25);
    this.act('Swing', 1.6);
    this.useTool('hand_drill');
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

  /** 食べ物の1個ぶんの栄養（作った料理は方法による違いを反映した平均） */
  foodOf(id: ItemId): (Nutrition & { rawRisk?: number }) | undefined { return this.dishFood[id]?.n ?? ITEMS[id].food; }

  eat(id: ItemId) {
    const f = this.foodOf(id); if (!f || !this.inv.remove(id)) return;
    const df = this.dishFood[id]; if (df) { df.c--; if (df.c <= 0 || this.inv.count(id) <= 0) delete this.dishFood[id]; }
    this.act('Eat', 1.6);
    const sick = this.body.eat(f, this.rnd());
    if (id === 'water_bark') this.inv.add('bark_container');
    this.say(sick ? `${ITEMS[id].name}を食べたが、おなかをこわした…（焼けば安全に食べられる）` : `${ITEMS[id].icon} ${ITEMS[id].name}を${f.kcal ? '食べた' : '飲んだ'}（${Math.round(f.kcal)} kcal）`);
    this.work(id === 'water_bark' ? 1 : 3);
  }

  butcher(a: Animal) {
    if (!this.inv.hasBlade()) { this.say('解体には石の刃などの刃物が必要'); return; }
    const got: string[] = [];
    for (const [k, n] of Object.entries(a.sp.yields) as [ItemId, number][]) { const added = this.inv.add(k, n); if (added) got.push(`${ITEMS[k].icon}×${added}`); }
    a.butchered = true;
    this.act('Swing', 1.8);
    this.useTool(this.inv.count('flake') ? 'flake' : this.inv.count('stone_axe') ? 'stone_axe' : 'spear', 2);
    this.say(`${a.sp.name}を解体した：${got.join(' ')}`);
    this.work(20);
  }

  // ---------- 掘る・埋める（G2-8） ----------
  private pitTip = false;
  private canalMsg = false;
  /** 掘る所：主人公の前 1.1 m のますの中心 */
  digTarget() { const p = this.player, x = p.x + Math.sin(p.facing) * 1.1, z = p.z + Math.cos(p.facing) * 1.1; return { x: Math.floor(x) + 0.5, z: Math.floor(z) + 0.5 }; }
  /** (x, z) から r m 以内に水路の水があるか */
  nearCanal(x: number, z: number, r: number) {
    for (let j = Math.floor(z - r); j <= Math.floor(z + r); j++) for (let i = Math.floor(x - r); i <= Math.floor(x + r); i++)
      if (this.region.canal.has(this.region.digKey(i, j)) && Math.hypot(i + 0.5 - x, j + 0.5 - z) <= r + 0.7) return true;
    return false;
  }
  /** 川・湖のそばのますなら、水が入るまであと何 m 掘るか（入っていれば「水が入っている」） */
  canalHint(x: number, z: number) {
    const r = this.region;
    if (r.canal.has(r.digKey(Math.floor(x), Math.floor(z)))) return '・💧水が入っている';
    const sf = r.waterNearCell(x, z); if (sf === null) return '';
    const need = r.heightAt(x, z) - sf + 0.06;
    return need > 0 ? `・川の水面まであと${need.toFixed(1)} m` : '';
  }
  /** 掘る所の床が、足もとより何 m 高い／低いか（床をそろえる目安） */
  digRelLabel(x: number, z: number) {
    const dz = this.region.heightAt(x, z) - this.region.heightAt(this.player.x, this.player.z);
    return Math.abs(dz) < 0.05 ? '足もとと同じ高さ' : `足もとより${dz > 0 ? '+' : '−'}${Math.abs(dz).toFixed(1)} m`;
  }
  /** ここを掘れる（dir=-1）・埋められる（+1）か。だめなら理由 */
  digProblem(x: number, z: number, dir: -1 | 1): string | null {
    const r = this.region, cur = r.digAt(x, z);
    if (!r.inBounds(x, z, 300)) return '地域の端';
    if (r.naturalWaterAt(x, z)) return '川・湖・海の中は掘れない（ふちまで掘ると水が入る）';
    if (dir < 0 && cur <= -DIG.maxDown + 1e-6) return `これより深くは掘れない（${DIG.maxDown} m）`;
    if (dir > 0 && cur >= DIG.maxUp - 1e-6) return `これより高くは盛れない（${DIG.maxUp} m）`;
    if (dir > 0 && !this.inv.count('soil')) return '土が要る（掘ると取れる）';
    for (const n of r.nodesNear(x, z, 3)) if (n.r && !n.felled && Math.hypot(n.x - x, n.z - z) < n.r * n.scale + 0.9) return n.kind === 'boulder' ? '岩がじゃま' : '木の根がじゃま（切り倒すと掘れる）';
    for (const o of this.placed) { if (o.kind === 'cabin') continue; const b = BUILDS[o.kind]; if (Math.hypot(o.x - x, o.z - z) < Math.hypot(b.w, b.d) / 2 + 0.8) return `${b.name}のそばは掘れない`; }
    for (const f of this.fires) if (Math.hypot(f.x - x, f.z - z) < 1.5) return '焚き火のそばは掘れない';
    return null;
  }
  /** 前のますを掘る（土が1つ取れる）・土で埋める */
  digHere(dir: -1 | 1) {
    const t = this.digTarget(), err = this.digProblem(t.x, t.z, dir);
    if (err) { this.say(err); return false; }
    const feet = this.region.heightAt(this.player.x, this.player.z);
    if (!this.region.digCell(t.x, t.z, dir)) return false;
    if (dir < 0) this.inv.add('soil'); else this.inv.remove('soil');
    const tool = this.held() === 'stone_shovel' ? 'stone_shovel' : 'dig_stick';
    this.useTool(tool);
    spendStamina(this.body, 8);
    this.act('Swing', 1.4);
    // 置いた丸太は下の地面に合わせて載せ直す。穴に屋根をかけた所は家になる
    if (this.logs.length && settle(this.logs, this.ground)) this.logsVer++;
    this.logsVer++;
    this.updateHouses(t.x, t.z);
    // 床は 50 cm 刻みの水平。足もと（穴の底など）と同じ高さになったら知らせる（となりと平らにつながった）
    const fl = this.region.heightAt(t.x, t.z);
    if (Math.abs(fl - feet) < 0.05 && this.region.dig.has(this.region.digKey(Math.floor(t.x), Math.floor(t.z)))) this.say('⛏️ 足もとと同じ高さになった（床が平らにつながった）');
    const wet = this.region.canal.has(this.region.digKey(Math.floor(t.x), Math.floor(t.z)));
    if (!wet && dir < 0) { const h2 = this.canalHint(t.x, t.z); if (h2) this.say(`⛏️ 川のそば：${h2.slice(1)}（水面より深く掘ると水が入る）`); }
    if (wet && !this.canalMsg) { this.canalMsg = true; this.say('💧 川の水が流れ込んだ！ 水路の水は飲めて、そばの畑はいつもしめる（掘った穴がつながる間、水が広がる）'); }
    const d = this.region.digAt(t.x, t.z);
    if (dir < 0 && d <= -1.5 && !this.logs.length && !this.pitTip) { this.pitTip = true; this.say('💡 穴の上に丸太を渡して屋根をかけると、家になる（丸太は穴より長く）'); }
    this.work(tool === 'stone_shovel' ? (dir < 0 ? 4 : 3) : (dir < 0 ? 6 : 4));
    return true;
  }

  // ---------- 整地（G2-10） ----------
  /** 整地に使う道具（持っている中で早い物） */
  earthTool(): string { return this.inv.count('stone_shovel') ? 'stone_shovel' : this.inv.count('dig_stick') ? 'dig_stick' : 'hand'; }
  /** ます (i, j) を整地してよいか。'' は「さわらない（外周）」、文字は理由（できない） */
  levelCheck(i: number, j: number, inner: boolean, keep?: number): string | null {
    const r = this.region, x = i + 0.5, z = j + 0.5;
    const no = (why: string) => inner ? why : '';
    if (!r.inBounds(x, z, 300)) return no('地域の端');
    if (r.naturalWaterAt(x, z)) return no('川・湖の中');
    for (const n of r.nodesNear(x, z, 3)) if (n.r && !n.felled && Math.abs(n.x - x) < 0.5 + n.r * n.scale * 0.6 && Math.abs(n.z - z) < 0.5 + n.r * n.scale * 0.6) return no(n.kind === 'boulder' ? '岩がある' : '木がある（切り倒すと整地できる）');
    for (const o of this.placed) {
      if (o.id === keep || o.kind === 'cabin') continue;
      const b = BUILDS[o.kind], rr = Math.hypot(b.w, b.d) / 2 + 0.2;
      if (Math.abs(o.x - x) < 0.5 + rr && Math.abs(o.z - z) < 0.5 + rr) return no(`${b.name}がある`);
    }
    for (const f of this.fires) if (Math.abs(f.x - x) < 1.2 && Math.abs(f.z - z) < 1.2) return no('焚き火がある');
    return null;
  }
  beginLevel() { this.ghost = null; this.logGhost = null; this.levelGhost = { size: 5, w: 5, d: 5, off: 0 }; }
  cancelLevel() { this.levelGhost = null; }
  setLevelSize(size: number | 'free') { const g = this.levelGhost; if (!g) return; g.size = size; if (size !== 'free') { g.w = g.d = size; } g.off = 0; }
  resizeLevel(dw: number, dd: number) { const g = this.levelGhost; if (!g) return; g.size = 'free'; g.w = Math.max(LEVEL_FREE.min, Math.min(LEVEL_FREE.max, g.w + dw)); g.d = Math.max(LEVEL_FREE.min, Math.min(LEVEL_FREE.max, g.d + dd)); }
  private planCache: { key: string; plan: LevelPlan } | null = null;
  /** 整地の見本の計画（主人公の前に、広さ w×d） */
  levelPlan(): LevelPlan | null {
    const g = this.levelGhost; if (!g) return null;
    const p = this.player, ahead = Math.max(g.w, g.d) / 2 + 1;
    const cx = p.x + Math.sin(p.facing) * ahead, cz = p.z + Math.cos(p.facing) * ahead;
    const x0 = Math.round(cx - g.w / 2), z0 = Math.round(cz - g.d / 2);
    return this.cachedPlan(`L${x0},${z0},${g.w},${g.d},${g.off}`, () => {
      const base = planLevel(this.region, x0, z0, g.w, g.d, (i, j, inn) => this.levelCheck(i, j, inn));
      return g.off ? planLevel(this.region, x0, z0, g.w, g.d, (i, j, inn) => this.levelCheck(i, j, inn), base.auto + g.off * 0.5) : base;
    });
  }
  private cachedPlan(key: string, make: () => LevelPlan) {
    key += `|${this.region.digVer}|${this.placed.length}|${this.region.felled.size}`;
    if (this.planCache?.key !== key) this.planCache = { key, plan: make() };
    return this.planCache.plan;
  }
  /** 計画の説明（削る・盛る・土・時間） */
  planInfo(p: LevelPlan, tool = this.earthTool()) {
    const min = levelMinutes(p, tool), soil = this.inv.count('soil');
    const t = (min >= 90 ? `約${(min / 60).toFixed(1)}時間` : `約${min}分`) + (tool === 'hand' ? '（素手・シャベルなら4倍早い）' : '');
    const s = p.soilNet >= 0 ? `余る土 +${p.soilNet}` : `土が ${-p.soilNet} 要る（持っている ${soil}）`;
    return { min, text: `削る ${p.cutM3.toFixed(1)} m³・盛る ${p.fillM3.toFixed(1)} m³・${s}・${t}`, short: p.soilNet < 0 && soil < -p.soilNet ? `土があと ${-p.soilNet - soil} 要る` : '' };
  }
  /** 整地の見本の、確定できない理由 */
  levelProblem(p: LevelPlan | null): string | null {
    if (!p) return null;
    if (p.blocked.length) return `整地できない所がある（${p.blocked[0].why}）`;
    if (!p.cells.length) return 'もう平ら';
    const need = -p.soilNet - this.inv.count('soil');
    if (need > 0) return `土があと ${need} 要る（ほかの所を掘ると取れる）`;
    return null;
  }
  /** 整地を始める（確定）。一度に 3 時間まで進め、残りは「整地を続ける」 */
  confirmLevel(): boolean {
    const p = this.levelPlan(), err = this.levelProblem(p);
    if (err || !p) { if (err) this.say(err); return false; }
    const job = makeJob(this.nextId++, p, p.x0 + p.w / 2, p.z0 + p.d / 2);
    this.levelJobs.push(job); this.levelGhost = null;
    this.say(`⛰️ ${p.w}×${p.d} m の整地を始めた（${this.planInfo(p).text}）`);
    this.workLevel(job);
    return true;
  }
  /** 作業を進める（最大 3 時間）。終わったら建てる・知らせる */
  workLevel(job: LevelJob, maxMin = JOB_CHUNK_MIN) {
    // 体が限界のときは作業しない（3 時間続けて働くと、水分・空腹・疲れが大きく進む。2026-12-24）
    const b = this.body, tired = b.water < 0.6 ? '水分' : b.kcal < 300 ? '空腹' : b.fatigue > 85 ? '疲れ' : null;
    if (tired) { this.say(`⛰️ ${tired}が限界に近いので整地を止めた。水を飲み・食べ・休んでから「整地を続ける」`); return; }
    const tool = this.earthTool();
    const res = workJob(this.region, job, maxMin, tool, this.inv.count('soil'));
    if (res.soilDelta > 0) this.inv.add('soil', res.soilDelta); else if (res.soilDelta < 0) this.inv.remove('soil', -res.soilDelta);
    if (tool !== 'hand') this.useTool(tool as ItemId, Math.max(1, Math.round(res.used / 30)));
    if (this.logs.length && settle(this.logs, this.ground)) this.logsVer++;
    this.logsVer++;
    this.act('Swing', 1.6);
    if (res.used) this.work(res.used);
    if (res.needSoil) this.say(`⛰️ 盛る土が ${res.needSoil} 足りない。ほかの所を掘って土を集めてから続ける`);
    if (!job.cells.length) {
      this.levelJobs = this.levelJobs.filter(j => j !== job);
      if (job.then) { this.placeStructure(job.then.kind as BuildKind, job.then.x, job.then.z, job.then.rot); this.say(`⛰️ 整地が終わり、${BUILDS[job.then.kind as BuildKind].name}を建てた（床は水平）`); }
      else this.say(job.fix !== undefined ? '⛰️ 建物の下が水平になった' : '⛰️ 整地が終わった（水平になった）');
      this.updateHouses(job.x, job.z);
    } else if (!res.needSoil) this.say(`⛰️ 整地の続きがある（残り ${job.cells.length}/${job.total} ます）。近くで「整地を続ける」`);
  }
  stopJob(job: LevelJob) {
    this.levelJobs = this.levelJobs.filter(j => j !== job);
    if (job.then) { const r = RECIPES.find(x => x.out === job.then!.kind); if (r) for (const [id, n] of Object.entries(r.need) as [ItemId, number][]) this.inv.add(id, n); }
    if (job.acc >= SOIL_M3) this.inv.add('soil', Math.floor(job.acc / SOIL_M3));
    this.say('✋ 整地をやめた（ここまで整地した所はそのまま）');
  }
  /** 近くの進めている整地 */
  nearJob(): LevelJob | null {
    const p = this.player;
    return this.levelJobs.find(j => Math.hypot(j.x - p.x, j.z - p.z) < 18) ?? null;
  }
  /** 建物の下の整地の計画（建物の大きさ＋まわり 1.5 m） */
  buildLevelPlan(kind: BuildKind, x: number, z: number, rot: number, keep?: number): LevelPlan {
    const b = BUILDS[kind], c = Math.abs(Math.cos(rot)), s2 = Math.abs(Math.sin(rot));
    const hw = (b.w * c + b.d * s2) / 2 + 1.5, hd = (b.w * s2 + b.d * c) / 2 + 1.5;
    const x0 = Math.floor(x - hw), z0 = Math.floor(z - hd), w = Math.ceil(x + hw) - x0, d = Math.ceil(z + hd) - z0;
    const fx = (b.w * c + b.d * s2) / 2, fz = (b.w * s2 + b.d * c) / 2;
    // 建物の下（ますが建物にかかる所）は必ず。まわりの 1.5 m は、木・岩・水などでできない所だけ残す
    const foot = (i: number, j: number) => Math.abs(i + 0.5 - x) < fx + 0.5 && Math.abs(j + 0.5 - z) < fz + 0.5;
    const check = (i: number, j: number, inner: boolean) => this.levelCheck(i, j, inner, keep);
    return this.cachedPlan(`B${kind},${x0},${z0},${w},${d},${keep ?? ''}`, () => {
      // 高さは建物の真ん中の地面に合わせる（建物が浮いたり埋まったりしない）
      const t = this.region.heightAt(x, z);
      return planLevel(this.region, x0, z0, w, d, check, t, true, (i, j) => !foot(i, j));
    });
  }
  /** 建物の下が水平か（4 すみと真ん中の高さの差が 5 cm 以内） */
  isLevelUnder(o: Placed) {
    const pts = this.footprint(o.kind, o.x, o.z, o.rot ?? 0), hs = pts.map(q => this.region.heightAt(q.x, q.z));
    return Math.max(...hs) - Math.min(...hs) < 0.05;
  }
  /** 建ててある建物の下を整地する（建物は動かさない） */
  fixUnder(o: Placed) {
    const p = this.buildLevelPlan(o.kind, o.x, o.z, o.rot ?? 0, o.id), err = this.levelProblem(p);
    if (err) { this.say(err); return false; }
    const job = makeJob(this.nextId++, p, o.x, o.z); job.fix = o.id;
    this.levelJobs.push(job);
    this.say(`⛰️ ${BUILDS[o.kind].name}の下を整地する（${this.planInfo(p).text}）`);
    this.workLevel(job);
    return true;
  }

  // ---------- 木を切り倒す・丸太（G2-8） ----------
  /** 倒すのにかかる分と、取れる丸太の数（木の大きさから） */
  fellInfo(n: ResourceNode) {
    const logs = n.kind === 'palm' ? 2 : Math.max(2, Math.min(4, Math.round(1.4 + n.scale * 1.8)));
    return { logs, min: Math.round(25 + 30 * n.scale) };
  }
  fell(n: ResourceNode) {
    if (n.felled || !FELLABLE.has(n.kind)) return;
    if (this.held() !== 'stone_axe') { this.say('木を切り倒すには石斧を手に持つ'); return; }
    const f = this.fellInfo(n), got: string[] = [];
    const add = (id: ItemId, k: number) => { const a = this.inv.add(id, k); if (a) got.push(`${ITEMS[id].icon}${ITEMS[id].name}×${a}`); };
    add('log', f.logs); add('branch', 2 + Math.round(n.scale * 2)); add('dry_branch', 2);
    if (this.inv.hasBlade()) add('bark', 2);
    const p = this.player, dir = Math.atan2(n.x - p.x, n.z - p.z);
    this.fellEvents.push({ x: n.x, z: n.z, dir, h: 6 * n.scale });
    this.region.fell(n, this.weather.day);
    this.act('Swing', 2.2);
    this.useTool('stone_axe', 3);
    this.say(`🪓 木を切り倒した：${got.join('・')}（切り株は${FELL_DAYS}日ほどで若木になって育つ）`);
    this.work(f.min);
  }
  /** 手の届く所の丸太（いちばん近い物） */
  nearLog(r = 2.2): Log | null {
    const p = this.player; let best: Log | null = null, bd = r;
    for (const l of this.logs) {
      if (Math.abs(l.x - p.x) > l.len / 2 + r || Math.abs(l.z - p.z) > l.len / 2 + r) continue;
      const { t, d } = closest(l, p.x, p.z), sp = spanAt(l, t);
      if (sp.lo > p.y + LOG.reachUp) continue;
      if (d < bd) { bd = d; best = l; }
    }
    return best;
  }
  beginLog(item: 'log' | 'log_short') { this.ghost = null; this.logGhost = { item, dist: 2.2, rot: Math.PI / 2, pitch: 0 }; }
  cancelLog() { this.logGhost = null; }
  /** 見本の丸太（置いたらこうなる） */
  ghostLog(): Log | null {
    const g = this.logGhost; if (!g) return null;
    const p = this.player, x = p.x + Math.sin(p.facing) * g.dist, z = p.z + Math.cos(p.facing) * g.dist;
    const l = { id: -1, x, z, yaw: p.facing + g.rot, pitch: g.pitch, len: g.item === 'log' ? LOG.len : LOG.shortLen, r: LOG.r, y: 0 };
    l.y = restY(this.logs, this.ground, l);
    return l;
  }
  /** ここに置けるか。だめなら理由 */
  logProblem(l: Log): string | null {
    const r = this.region, h = l.len / 2, c = Math.cos(l.pitch);
    const ends = [-h, 0, h].map(t => ({ x: l.x + Math.sin(l.yaw) * c * t, z: l.z + Math.cos(l.yaw) * c * t }));
    if (ends.some(q => !r.inBounds(q.x, q.z, 300))) return 'ここには置けない（地域の端）';
    if (ends.some(q => r.waterAt(q.x, q.z))) return '水の上には置けない';
    if (l.y - Math.abs(Math.sin(l.pitch)) * h > this.player.y + LOG.reachUp) return '高すぎて持ち上げられない（下に丸太を積んで足場に）';
    { const { t, d } = closest(l, this.player.x, this.player.z), sp = spanAt(l, t); if (d < l.r + LOG.bodyR && sp.hi > this.player.y - 0.05 && sp.lo < this.player.y + LOG.bodyTop) return '自分の体にぶつかる（少し離れて）'; }
    for (const n of r.nodesNear(l.x, l.z, h + 1.5)) if ((n.kind === 'boulder' || FELLABLE.has(n.kind)) && !n.felled && ends.some(q => Math.hypot(q.x - n.x, q.z - n.z) < n.r * n.scale * 0.8)) return n.kind === 'boulder' ? '岩がじゃま' : '木がじゃま';
    return null;
  }
  /** 見本の場所に丸太を置く。置いたら true */
  placeLog(): boolean {
    const g = this.logGhost, l = this.ghostLog(); if (!g || !l) return false;
    if (!this.putLog(g.item, l)) return false;
    if (this.inv.count(g.item) < 1) { this.logGhost = null; if (this.equipped === g.item) this.equipped = null; }
    return true;
  }
  /** (x, z) に向き yaw・傾き pitch で丸太を置く（下の物に載る）。置いたら true */
  placeLogAt(item: 'log' | 'log_short', x: number, z: number, yaw: number, pitch = 0): boolean {
    const l: Log = { id: -1, x, z, yaw, pitch, len: item === 'log' ? LOG.len : LOG.shortLen, r: LOG.r, y: 0 };
    l.y = restY(this.logs, this.ground, l);
    return this.putLog(item, l);
  }
  private putLog(item: 'log' | 'log_short', l: Log): boolean {
    const err = this.logProblem(l) ?? (this.inv.count(item) < 1 ? `${ITEMS[item].name}を持っていない` : null);
    if (err) { this.say(err); return false; }
    this.inv.remove(item);
    l.id = this.nextId++;
    this.logs.push(l); this.logsVer++;
    this.act('PickUp', 1.4);
    this.work(item === 'log' ? 4 : 2);
    this.updateHouses(l.x, l.z);
    return true;
  }
  pickLog(l: Log) {
    const item = l.len > 2 ? 'log' : 'log_short';
    this.logs = this.logs.filter(o => o !== l);
    this.inv.add(item);
    const fell = settle(this.logs, this.ground);
    this.logsVer++;
    this.act('PickUp', 1.2);
    this.say(`🪵 ${ITEMS[item].name}を拾った${fell ? `（上の丸太${fell}本が落ちた）` : ''}`);
    this.work(2);
    this.updateHouses(l.x, l.z);
  }
  /** 丸太を置く・取るたびに、家ができたか・こわれたかを調べる */
  updateHouses(x: number, z: number) {
    for (const c of this.placed.filter(p => p.kind === 'cabin' && Math.hypot(p.x - x, p.z - z) < 14)) {
      if (isHouse(shelterAt(this.logs, this.ground, c.x, c.z))) continue;
      const near = findHouse(this.logs, this.ground, c.x, c.z, 2);
      if (near) { c.x = near.x; c.z = near.z; if (this.map.home?.placedId === c.id) this.map.setHome(c.x, c.z, c.id); continue; }
      this.placed = this.placed.filter(p => p !== c);
      if (this.map.home?.placedId === c.id) this.map.home = null;
      this.say('🏚️ 丸太の家の壁か屋根がなくなり、家ではなくなった');
    }
    // 屋根になる高さ（1.5 m 以上）の丸太が近くに無ければ、家はできない（調べるのを省く）
    const roofy = this.logs.some(l => Math.hypot(l.x - x, l.z - z) < 7 && spanAt(l, 0).lo >= this.ground(l.x, l.z) + 1.4 && Math.cos(l.pitch) > 0.2);
    const h = roofy ? findHouse(this.logs, this.ground, x, z, 5) : null;
    if (h && !this.placed.some(p => p.kind === 'cabin' && Math.hypot(p.x - h.x, p.z - h.z) < 3.5)) {
      this.placeStructure('cabin', h.x, h.z, 0);
      this.say('🏠 壁と屋根ができて、家になった！（雨・風・寒さをしのげる）');
    }
  }

  // ---------- 建築 ----------
  ghost: Ghost | null = null;
  placeStructure(kind: BuildKind, x: number, z: number, rot: number) {
    if (kind === 'campfire') this.fires.push({ id: this.nextId++, x, z, lit: false, fuel: 120, cooking: [], cooked: 0 });
    else {
      const id = this.nextId++;
      this.placed.push({ id, kind, x, z, rot, ...(kind === 'storage' ? { items: [] } : {}) });
      // 最初に建てた小屋を「家」にする（地図で変えられる）
      if (isDwelling(kind) && !this.map.home) { this.map.setHome(x, z, id); this.say('🏠 ここを家として地図に登録した（地図で変えられる）'); }
    }
  }
  /** 建てる物の足もとの角（向きを入れて） */
  footprint(kind: BuildKind, x: number, z: number, rot: number) {
    const b = BUILDS[kind], c = Math.cos(rot), s = Math.sin(rot), pts: { x: number; z: number }[] = [];
    for (const u of [-0.5, 0, 0.5]) for (const v of [-0.5, 0, 0.5]) { const lx = u * b.w, lz = v * b.d; pts.push({ x: x + lx * c + lz * s, z: z - lx * s + lz * c }); }
    return pts;
  }
  /** ここに建てられるか。だめなら理由（日本語） */
  buildProblem(kind: BuildKind, x: number, z: number, rot: number): string | null {
    const r = this.region, pts = this.footprint(kind, x, z, rot), b = BUILDS[kind];
    if (pts.some(q => !r.inBounds(q.x, q.z, 300))) return 'ここには建てられない（地域の端）';
    if (pts.some(q => r.waterAt(q.x, q.z))) return '水の上には建てられない';
    const hs = pts.map(q => r.heightAt(q.x, q.z));
    if (this.ghost?.level && kind !== 'campfire' && kind !== 'fence' && kind !== 'trap') {
      const lp = this.buildLevelPlan(kind, x, z, rot), why = this.levelProblem(lp);
      if (why && why !== 'もう平ら') return why.startsWith('整地できない') ? `自動整地：${why}` : why;
    } else if (Math.max(...hs) - Math.min(...hs) > b.maxRise) return `傾きが急すぎる（高さの差 ${(Math.max(...hs) - Math.min(...hs)).toFixed(1)} m）`;
    const rad = Math.hypot(b.w, b.d) / 2;
    for (const n of r.nodesNear(x, z, rad + 2)) if (n.r && Math.hypot(n.x - x, n.z - z) < rad * 0.7 + n.r * n.scale) return n.kind === 'boulder' ? '岩がじゃま' : '木がじゃま';
    for (const o of [...this.placed, ...this.fires]) { const k: BuildKind = 'kind' in o ? o.kind : 'campfire'; const rr = Math.hypot(BUILDS[k].w, BUILDS[k].d) / 2; if (Math.hypot(o.x - x, o.z - z) < (rad + rr) * 0.6 && !(k === 'campfire' && kind === 'shelter') && !(k === 'shelter' && kind !== 'shelter' && kind !== 'fence')) return `${BUILDS[k].name}と重なる`; }
    if (Math.hypot(this.player.x - x, this.player.z - z) < (b.solid ? rad + 0.5 : 0.2) && b.solid) return '自分の立っている所には建てられない';
    return null;
  }
  ghostPos(): { x: number; z: number; rot: number } | null {
    if (!this.ghost) return null;
    const p = this.player;
    return { x: p.x + Math.sin(p.facing) * this.ghost.dist, z: p.z + Math.cos(p.facing) * this.ghost.dist, rot: p.facing + this.ghost.rot };
  }
  beginBuild(recipeId: string) {
    const r = RECIPES.find(x => x.id === recipeId); if (!r?.place) return;
    const b = BUILDS[r.out as BuildKind];
    this.ghost = { recipe: recipeId, rot: 0, dist: Math.max(2, Math.hypot(b.w, b.d) / 2 + 1.2), level: !['campfire', 'fence', 'trap'].includes(r.out) };
  }
  cancelBuild() { this.ghost = null; }
  /** 見本の場所に建てる。建てたら true */
  confirmBuild(): boolean {
    const g = this.ghost, at = this.ghostPos(); if (!g || !at) return false;
    const r = RECIPES.find(x => x.id === g.recipe)!;
    const err = this.buildProblem(r.out as BuildKind, at.x, at.z, at.rot) ?? (this.inv.missing(r).length ? `素材が足りない：${this.inv.missing(r).join('、')}` : null);
    if (err) { this.say(err); return false; }
    const kind = r.out as BuildKind;
    if (g.level && kind !== 'campfire' && kind !== 'fence' && kind !== 'trap') {
      const lp = this.buildLevelPlan(kind, at.x, at.z, at.rot);
      if (lp.cells.length) {
        // 自動整地：材料は今使い、整地が終わったら建てる（短ければすぐ）
        this.inv.craft(r);
        const job = makeJob(this.nextId++, lp, at.x, at.z); job.then = { kind, x: at.x, z: at.z, rot: at.rot };
        this.levelJobs.push(job); this.ghost = null;
        this.say(`⛰️ 自動整地：${BUILDS[kind].name}の下を水平にする（${this.planInfo(lp).text}）`);
        this.workLevel(job);
        if (!job.cells.length) this.work(r.minutes);
        return true;
      }
    }
    this.craft(r, at);
    if (this.inv.missing(r).length) this.ghost = null; // 続けて建てられる物（柵など）は見本を残す
    return true;
  }
  /** 物置：しまう・出す */
  storeItem(box: Placed, id: ItemId, n = 1) {
    const k = Math.min(n, this.inv.count(id)); if (k < 1 || !box.items) return;
    this.inv.remove(id, k);
    const e = box.items.find(x => x[0] === id); if (e) e[1] += k; else box.items.push([id, k]);
    if (this.inv.count(id) < 1) { if (this.equipped === id) this.equipped = null; for (const s of Object.keys(this.gear) as Slot[]) if (this.gear[s] === id) delete this.gear[s]; }
  }
  takeItem(box: Placed, id: ItemId, n = 1) {
    const e = box.items?.find(x => x[0] === id); if (!e) return;
    const k = this.inv.add(id, Math.min(n, e[1])); e[1] -= k;
    if (e[1] <= 0) box.items = box.items!.filter(x => x !== e);
  }
  /** 物置の画面を開く（描画側が設定する） */
  onOpenStorage?: (box: Placed) => void;
  /** 柵・物置などの通れない建物（当たり判定用） */
  solids() { return this.placed.filter(p => BUILDS[p.kind].solid); }

  /** 身につけた物（持ち物に無くなった物は外れる） */
  worn(slot: Slot): ItemId | null { if (slot === 'rhand') return this.held(); const id = this.gear[slot]; return id && this.inv.count(id) > 0 ? id : null; }
  wearItem(id: ItemId) {
    const w = ITEMS[id].wear; if (!w || this.inv.count(id) < 1) return;
    this.gear[w.slot] = id; this.say(`${ITEMS[id].icon} ${ITEMS[id].name}を身につけた`);
  }
  unwear(slot: Slot) { if (slot === 'rhand') { this.equipped = null; return; } const id = this.gear[slot]; delete this.gear[slot]; if (id) this.say(`${ITEMS[id].name}を外した`); }
  /** 服の保温の合計（0〜0.9） */
  insulation() { let v = 0; for (const s of ['head', 'body', 'legs', 'feet', 'lhand'] as Slot[]) { const id = this.worn(s); if (id) v += ITEMS[id].wear!.insulation; } return Math.min(0.9, v); }
  /** 服・盾の防御の合計 */
  defense() { let v = 0; for (const s of ['head', 'body', 'legs', 'feet', 'lhand'] as Slot[]) { const id = this.worn(s); if (id) v += ITEMS[id].wear!.defense; } return v; }

  /** 道具を1回使う。耐久性に達したら1本壊れる。壊れたら true */
  useTool(id: ItemId | null, times = 1): boolean {
    if (!id || this.inv.count(id) < 1) return false;
    const max = ITEMS[id].durability; if (!max) return false;
    const w = (this.wear[id] ?? 0) + times;
    if (w >= max) {
      this.inv.remove(id); this.wear[id] = 0;
      if (this.inv.count(id) < 1 && this.equipped === id) this.equipped = null;
      this.say(`💥 ${ITEMS[id].name}が壊れた…（「製作」でまた作れる）`);
      return true;
    }
    this.wear[id] = w; return false;
  }
  /** のこりの耐久（0〜1）。耐久性の無い物は null */
  durabilityLeft(id: ItemId): number | null { const max = ITEMS[id].durability; return max ? 1 - (this.wear[id] ?? 0) / max : null; }

  /** 料理できる場所か（火のついた焚き火のそば） */
  litFireNear(r = 3) { return this.fires.find(f => f.lit && Math.hypot(f.x - this.player.x, f.z - this.player.z) < r) ?? null; }
  /** 料理できるか。できないときは理由（日本語）を返す */
  cookProblem(ingredients: ItemId[], methodId: string): string | null {
    const m = methodById(methodId); if (!m) return '調理方法を選ぶ';
    if (eraIndex(m.era) > eraIndex(this.era)) return `${m.name}は次の時代から`;
    if (!ingredients.length) return '食材を選ぶ';
    if (m.needFire && !this.litFireNear()) return '火のついた焚き火のそばで料理できる';
    const need: Partial<Record<ItemId, number>> = {};
    for (const id of ingredients) need[id] = (need[id] ?? 0) + 1;
    if (m.consume) need[m.consume] = (need[m.consume] ?? 0) + 1;
    for (const [id, n] of Object.entries(need) as [ItemId, number][]) if (this.inv.count(id) < n) return `${ITEMS[id].name}が足りない`;
    if (m.tool && this.inv.count(m.tool) < 1) return `道具の${ITEMS[m.tool].name}が必要`;
    return null;
  }
  /** 料理する。できた料理の ID（できなければ null） */
  cookDish(ingredients: ItemId[], methodId: string): ItemId | null {
    const err = this.cookProblem(ingredients, methodId);
    if (err) { this.say(err); return null; }
    const m = methodById(methodId)!, res = resolveDish(ingredients, methodId)!;
    for (const id of ingredients) this.inv.remove(id);
    if (m.consume) this.inv.remove(m.consume);
    const n = cookNutrition(ingredients, m);
    // 持っている同じ料理と平均する（方法で栄養が変わるため）
    const have = this.inv.count(res.dish), prev = this.dishFood[res.dish]?.n ?? (have ? ITEMS[res.dish].food! : null);
    const avg = prev ? Object.fromEntries(Object.keys(n).map(k => [k, ((prev as any)[k] * have + (n as any)[k]) / (have + 1)])) as unknown as Nutrition : n;
    this.dishFood[res.dish] = { n: avg, c: have + 1 };
    this.inv.add(res.dish);
    if (!this.knownDishes.includes(res.dish)) this.knownDishes.push(res.dish);
    this.mark('cook');
    this.act('Swing', 1.4);
    this.say(`${m.icon} ${ITEMS[res.dish].name}ができた！（${n.kcal} kcal）`);
    this.work(m.minutes);
    return res.dish;
  }

  /** 1つ捨てる（足元に置く。あとで拾える） */
  drop(id: ItemId) {
    if (!this.inv.remove(id)) return;
    const a = Math.random() * Math.PI * 2;
    this.thrown.push({ item: id, x: this.player.x + Math.cos(a) * 0.6, z: this.player.z + Math.sin(a) * 0.6 });
    if (this.inv.count(id) < 1 && this.equipped === id) this.equipped = null;
    for (const k of Object.keys(this.gear) as Slot[]) if (this.gear[k] === id && this.inv.count(id) < 1) delete this.gear[k];
    this.say(`${ITEMS[id].icon} ${ITEMS[id].name}を足元に置いた（拾い直せる）`);
  }

  pickThrown(t: Thrown) { this.act('PickUp', 1.2); if (this.inv.add(t.item)) { this.thrown = this.thrown.filter(o => o !== t); if (!this.held() || t.item === 'spear') this.equipped = t.item; this.say(`${ITEMS[t.item].name}を拾った`); } }

  /** 攻撃：手に持った道具で。届く距離なら突く・たたく、石槍・石は投げる（スマホ向けに自動で狙いを補助する）。 */
  attack(target?: Animal): string {
    if (!this.body.alive || this.sleeping) return '';
    const p = this.player, h = this.held();
    const aim = target && target.state !== 'dead' ? target : this.target();
    if (aim) p.facing = Math.atan2(aim.x - p.x, aim.z - p.z);
    const fwd = { x: Math.sin(p.facing), z: Math.cos(p.facing) };
    const d = aim ? Math.hypot(aim.x - p.x, aim.z - p.z) : Infinity;
    const r = this.reachFor(d);
    spendStamina(this.body, 6);
    this.act('Swing', 0.8);
    if (aim && r.kind === 'melee') {
      const dmg = h && ITEMS[h].tool ? ITEMS[h].tool!.damage : 2;
      const killed = this.eco.damage(aim, dmg, this.now);
      this.useTool(h);
      this.huntEvents.push({ type: killed ? 'kill' : 'hit', uid: aim.uid, x: aim.x, z: aim.z, damage: dmg });
      return this.say2(killed ? `${aim.sp.name}をしとめた！ 近づいて「解体する」` : `${aim.sp.name}に命中！（のこり ${Math.ceil(aim.hp / aim.sp.hp * 100)}%）`);
    }
    if (!(h === 'spear' || h === 'stone')) return this.say2(aim ? '届かない。もっと近づこう' : '空振り');
    // 投げる：狙いの補助として、相手の動きを先読みして投げる。命中率は距離で決まり（6 m まで 98%、遠いほど下がる）、走って逃げる相手は少し当たりにくい
    const range = THROW_RANGE[h]!;
    if (h === 'spear' && this.useTool('spear')) return this.say2('槍を投げようとしたら折れてしまった');
    this.inv.remove(h);
    this.huntEvents.push({ type: 'throw', x: p.x, z: p.z });
    let land = { x: p.x + fwd.x * range * 0.6, z: p.z + fwd.z * range * 0.6 };
    let msg = `${ITEMS[h].name}を投げた…外れた（拾いに行こう）`;
    if (aim && d <= range) {
      const flight = d / 20;
      const lead = { x: aim.x + Math.cos(aim.heading) * aim.speed * flight, z: aim.z + Math.sin(aim.heading) * aim.speed * flight };
      const hit = Math.max(0.6, Math.min(0.98, 0.98 - Math.max(0, d - 6) * 0.025)) * (aim.speed > 3 ? 0.85 : 1);
      if (this.rnd() < hit) {
        const dmg = h === 'spear' ? 30 : 8;
        const killed = this.eco.damage(aim, dmg, this.now);
        land = { x: aim.x + fwd.x * 0.8, z: aim.z + fwd.z * 0.8 };
        this.huntEvents.push({ type: killed ? 'kill' : 'hit', uid: aim.uid, x: aim.x, z: aim.z, damage: dmg });
        msg = killed ? `${ITEMS[h].name}が命中、${aim.sp.name}をしとめた！ 近づいて「解体する」` : `${ITEMS[h].name}が${aim.sp.name}に命中！（のこり ${Math.ceil(aim.hp / aim.sp.hp * 100)}%）`;
      } else {
        land = { x: lead.x + fwd.x * 2.5, z: lead.z + fwd.z * 2.5 };
        this.huntEvents.push({ type: 'miss', uid: aim.uid, x: land.x, z: land.z });
      }
    }
    // 水に落ちたら岸に流れ着く（投げた方向から手前に戻して、最初の陸に置く。なくさない）
    if (this.region.waterAt(land.x, land.z)) {
      const dx = p.x - land.x, dz = p.z - land.z, L = Math.hypot(dx, dz) || 1;
      for (let k = 1; k <= L && this.region.waterAt(land.x, land.z); k++) { land = { x: land.x + dx / L, z: land.z + dz / L }; }
      msg += '（水に落ちて岸に流れ着いた）';
    }
    this.thrown.push({ item: h, ...land });
    if (this.inv.count(h) < 1) this.equipped = null;
    return this.say2(msg);
  }
  private say2(m: string) { this.say(m); return m; }

  /** 眠ったとき（main.ts が自動でセーブする） */
  onSleep?: () => void;
  /** 眠れるか（眠れないときは理由） */
  sleepBlock(): string | null {
    if (this.sleeping) return 'もう眠っている';
    if (this.player.swimming) return '水の中では眠れない';
    if (this.body.fatigue < 15 && !this.weather.night) return 'まだ眠くない（疲れがたまるか、夜になると眠れる）';
    return null;
  }
  sleep() {
    const b = this.sleepBlock(); if (b) { this.say(b); return false; }
    this.sleeping = true; this.say(this.onBed() ? '💤 寝床で眠った' : '💤 地面で眠った（寝床があるとよく休める）');
    this.onSleep?.();
    return true;
  }
  // ---------- 家に戻る（家・小屋・寝床・集落の中心へ歩いて帰る） ----------
  /** 戻れる所：家（🏠）・建てた簡易住居と寝床・集落の中心。近い順ではなく、家を先に */
  destinations(): { key: string; icon: string; label: string; x: number; z: number; placedId?: number; home: boolean }[] {
    const out: ReturnType<Game['destinations']> = [], h = this.map.home;
    if (h) {
      const b = h.placedId !== undefined ? this.placed.find(p => p.id === h.placedId) : undefined;
      out.push({ key: 'home', icon: '🏠', label: `家${b ? `（${BUILDS[b.kind].name}）` : ''}`, x: h.x, z: h.z, placedId: h.placedId, home: true });
    }
    const n: Record<string, number> = {};
    for (const p of this.placed) {
      if ((!isDwelling(p.kind) && p.kind !== 'bed') || p.id === h?.placedId) continue;
      n[p.kind] = (n[p.kind] ?? 0) + 1; out.push({ key: 'p' + p.id, icon: p.kind === 'shelter' ? '🛖' : p.kind === 'cabin' ? '🏠' : '🛏️', label: `${BUILDS[p.kind].name} ${n[p.kind]}`, x: p.x, z: p.z, placedId: p.id, home: false });
    }
    if (this.village) out.push({ key: 'village', icon: '🏘️', label: `${this.village.name}の中心`, x: this.village.x, z: this.village.z, home: false });
    return out;
  }
  /** (x, z) まで歩いて帰る道のり（まっすぐの距離×1.3）と、かかるゲーム内の分（歩く速さ 1.2 m/s） */
  tripTo(x: number, z: number) {
    const d = Math.hypot(x - this.player.x, z - this.player.z);
    return { d, min: Math.ceil(d * 1.3 / 1.2 / 60) };
  }
  homeTrip() { const h = this.map.home; return h ? this.tripTo(h.x, h.z) : null; }
  /** (x, z) へ戻れないときの理由（無ければ null） */
  goBlock(x: number, z: number): string | null {
    if (this.tripTo(x, z).d < 8) return 'もうすぐ近くにいる';
    if (this.sleeping) return '眠っている';
    if (this.player.swimming) return '水から上がってから';
    if (this.eco.animals.some(a => a.state !== 'dead' && !a.kept && (a.angryUntil ?? 0) > this.now && Math.hypot(a.x - this.player.x, a.z - this.player.z) < 40)) return '襲ってくる動物が近くにいる';
    return null;
  }
  goHomeBlock(): string | null { const h = this.map.home; return h ? this.goBlock(h.x, h.z) : '家がまだない（簡易住居を建てると家になる）'; }
  goHome() { const h = this.map.home; if (!h) { this.say('家がまだない（簡易住居を建てると家になる）'); return false; } return this.goTo(h.x, h.z, '家'); }
  /**
   * (x, z) へ歩いて帰る：歩いたのと同じだけ時間が進み、そのあいだ体（空腹・のど・疲れ・体温）も歩いたぶん変わる。
   * ついて来ている仲間と、連れて歩いている動物もいっしょに帰る。途中で倒れたらそこで止まる
   */
  goTo(x: number, z: number, label: string) {
    const b = this.goBlock(x, z); if (b) { this.say(b); return false; }
    const t = this.tripTo(x, z), P = this.player, x0 = P.x, z0 = P.z;
    const ang = Math.atan2(x0 - x, z0 - z), hx = x + Math.sin(ang) * 2.5, hz = z + Math.cos(ang) * 2.5;   // 来た方向の 2.5 m 手前に着く
    for (let m = 0; m < t.min && this.body.alive; m += 10) {
      const k = Math.min(1, (m + 10) / t.min);
      P.x = x0 + (hx - x0) * k; P.z = z0 + (hz - z0) * k; P.y = this.region.heightAt(P.x, P.z);
      this.step(0.001, Math.min(10, t.min - m), 'walk');
    }
    if (!this.body.alive) return false;
    P.x = hx; P.z = hz; P.y = this.region.heightAt(hx, hz); P.facing = ang + Math.PI;
    for (const q of this.people.living()) if (q.role === 'follow') { q.x = hx + 1.5; q.z = hz + 1.2; q.tx = undefined; }
    this.say(`🏠 ${label}に戻った（約${t.min < 60 ? t.min + '分' : (t.min / 60).toFixed(1) + '時間'}歩いた）`);
    return true;
  }
  /** この小屋・寝床を家にする */
  makeHome(placedId: number) {
    const p = this.placed.find(x => x.id === placedId); if (!p) return false;
    this.map.setHome(p.x, p.z, p.id); this.people.assignHomes(); this.say(`🏠 この${BUILDS[p.kind].name}を家にした`); return true;
  }
  wake(reason: string) { if (this.sleeping) { this.sleeping = false; this.say(reason); } }

  restart() {
    const env = this.env;
    const keep = { eco: this.eco, region: this.region, weather: this.weather, fires: this.fires, placed: this.placed };
    void env;
    this.body = new Body(); this.inv = new Inventory(); this.sleeping = false; this.thrown = []; this.equipped = null; this.wear = {}; this.gear = {};
    this.region = keep.region; this.eco = keep.eco; this.weather = keep.weather;
    this.lives++;
    // 新しい人間は、世界の人にとって知らない人（住民は集落で暮らし続ける。ついて来ていた人は集落か自分の野営地へ）
    for (const q of this.people.people) { q.met = false; q.trust = 0; if (q.role === 'follow' || q.role === 'wait') q.role = this.village ? 'resident' : 'wild'; if (q.role === 'resident' && this.village) { q.homeX = this.village.x; q.homeZ = this.village.z; } }
    this.placePlayer();
    this.say(`${this.lives}人目の人間として、同じ地球に降り立った（世界はそのまま続いている）`);
  }

  // ---------- 時間 ----------
  /** 実時間 dt 秒ぶん進める（描画のたびに呼ぶ）。extraMin は作業などで進める分。 */
  step(dt: number, extraMin = 0, forced?: Activity): EcoEvent[] {
    if (!this.body.alive) return [];
    // やることの達成を1秒ごとに調べる
    this.goalT += dt; if (this.goalT >= 1) { this.goalT = 0; const got = checkGoals(this); if (this.goalsPrimed) for (const x of got) this.say(`✅ やること達成：${x.title}`); this.goalsPrimed = true; }
    const rate = this.sleeping ? SLEEP_MIN_PER_SEC : GAME_MIN_PER_SEC;
    const dtMin = dt * rate + extraMin;
    if (dtMin <= 0) return [];
    this.weather.advance(dtMin);
    this.discoverAcc += dt; if (this.discoverAcc > 0.5) { this.discoverAcc = 0; this.scanDiscoveries(); }
    const shelter = this.underShelter();
    const wet = this.weather.raining && !shelter || this.player.swimming;
    const act: Activity = forced ?? (this.sleeping ? 'sleep' : this.player.swimming ? 'run' : !this.player.moving ? 'rest' : this.player.running ? 'run' : this.player.crouch ? 'crouch' : 'walk');
    // 体は1分ずつ（長い作業・睡眠でも安定するように）
    const env = () => ({ airC: this.weather.airTemp(this.player.y), wet, fireHeat: this.fireHeatAt(this.player.x, this.player.z), bed: this.onBed(), shelter, clothing: this.insulation() });
    for (let left = dtMin; left > 0 && this.body.alive; left -= 1) this.body.step(Math.min(1, left), act, env());
    // スタミナ（息）：実時間の秒で進める。作業でまとめて進む分（extraMin）は増やしも減らしもしない
    if (dt > 0) {
      const p = this.player, mode: StaminaMode = this.sleeping ? 'sleep' : p.swimming ? (!p.moving ? 'float' : p.running ? 'swimFast' : 'swim') : !p.moving ? 'rest' : p.running ? 'run' : p.crouch ? 'crouch' : p.gait === 'jog' ? 'jog' : 'walk';
      this.staminaDelta = stepStamina(this.body, dt, { mode, grade: p.moving ? p.grade : 0, loadKg: this.inv.mass(), kcal: this.body.kcal, water: this.body.water, fatigue: this.body.fatigue });
    } else this.staminaDelta = 0;
    // 畑の作物（作業でまとめて進む時間・眠っている時間も含めて育つ）
    // 水路（掘って水をひいたます）から 2 m 以内の畑は、いつも土がしめっている
    if (this.region.canal.size) for (const f of this.placed) if (f.crop && this.nearCanal(f.x, f.z, 2.5)) f.crop.moist = 1;
    for (const f of this.placed) if (f.crop) growCrop(f.crop, dtMin, this.weather.airTemp(this.region.heightAt(f.x, f.z)), this.weather.raining, this.cropSuit(f.crop.kind, f.x, f.z));
    // 探索した範囲：前に記録した所から 40 m 動いたら記録する
    if (Math.hypot(this.player.x - this.revealAt.x, this.player.z - this.revealAt.z) > 40) { this.map.reveal(this.player.x, this.player.z); this.revealAt = { x: this.player.x, z: this.player.z }; }
    // 火
    for (const f of this.fires) {
      if (!f.lit) continue;
      const covered = this.placed.some(p => p.kind === 'shelter' && Math.hypot(p.x - f.x, p.z - f.z) < 2.6) || this.houseAt(f.x, f.z);
      const rainy = this.weather.raining && !covered;
      f.fuel -= dtMin * (rainy ? 1.8 : 1);
      if (rainy && this.rnd() < 0.002 * dtMin) { f.lit = false; this.say('雨で火が消えた'); }
      if (f.fuel <= 0) { f.lit = false; f.fuel = 0; this.say('火が燃えつきた（枯れ草で、またおこせる）'); }
      for (const c of [...f.cooking]) if (this.now >= c.done) { f.cooking.splice(f.cooking.indexOf(c), 1); f.cooked++; this.say('🍖 肉が焼けた'); }
    }
    // 植物の再生
    const day = this.weather.day;
    if (day !== this.lastDay) {
      const passed = Math.max(1, day - this.lastDay);
      this.region.regrow(day - this.lastDay); this.region.regrowFelled(day); this.lastDay = day; this.say(`☀️ ${day}日目の朝をむかえた`);
      for (let i = 0; i < Math.min(passed, 30); i++) this.penDaily();
      this.romanceDaily();
      // 集落の食べ物と住まい（住民がいるとき）
      const res = this.people.residents().length;
      if (this.village && res) {
        const days = this.villageDays();
        if (days < 2) this.say(`⚠️ ${this.village.name}の食べ物が残り約${days.toFixed(1)}日分（物置に食べ物を）`);
        const h = this.people.housing(); if (h.unhoused) this.say(`🏚️ 住む所がない住民が ${h.unhoused} 人いる（寝床・小屋を建てよう）`);
      }
    }
    // 動物：初めて近づいた区画に、その区画の頭数を置く
    const cell = `${Math.floor(this.player.x / 1000)},${Math.floor(this.player.z / 1000)}`;
    if (cell !== this.ecoCell) { this.ecoCell = cell; this.eco.ensureAround(this.player.x, this.player.z, this.player); this.people.ensureAround(this.player.x, this.player.z); }
    // 人の暮らし（眠っている間は移動を止めて時間だけ進める）
    this.people.step(this.sleeping ? 0 : dt, dtMin);
    if (!this.sleeping) this.people.helpHunt(this.target());
    for (const m of this.people.events.splice(0)) this.say(m);
    stepKept(this.eco.animals, this.pens(), this.player, this.sleeping ? Math.min(dt, 0.05) : dt, this.rnd);
    this.trapsTick();
    const ev = this.eco.update(this.sleeping ? Math.min(dt, 0.05) : dt, dtMin, this.now,
      { x: this.player.x, z: this.player.z, crouch: this.player.crouch, running: this.player.running, alive: this.body.alive, facing: this.player.facing,
        sheltered: shelter, fires: this.fires.filter(f => f.lit) }, this.weather.night);
    for (const e of ev) {
      if (e.type === 'warn') this.say(`⚠️ ${speciesById(e.sp)?.name ?? '動物'}の群れのナワバリに入った。すぐ離れないと襲ってくる`);
      if (e.type === 'stalk') this.say(`⚠️ おなかをすかせた${speciesById(e.sp)?.name ?? '動物'}に狙われている！ 家の中か焚き火のそばへ。槍で戦うこともできる`);
      if (e.type === 'attack' && e.damage) { this.body.hurt(e.damage, this.defense()); this.wake('攻撃されて目が覚めた！'); this.say(`${speciesById(e.sp)?.name ?? '動物'}に攻撃された！`); }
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
      map: this.map.save(), village: this.village, people: this.people.save(),
      fires: this.fires, placed: this.placed, logs: this.logs.map(packLog), felled: [...this.region.felled], dig: this.region.digSave(), ramp: this.region.rampSave(), levelJobs: this.levelJobs, thrown: this.thrown, lives: this.lives, nextId: this.nextId, lastDay: this.lastDay,
      eco: this.eco.save(this.player.x, this.player.z), stocks: this.region.changedStocks(), nodesVer: NODES_VERSION, equipped: this.equipped as ItemId | null, wear: this.wear, gear: this.gear, era: this.era as EraId, dishFood: this.dishFood, knownDishes: this.knownDishes, discovered: [...this.discovered], achieved: [...this.achieved],
    };
  }
  load(s: ReturnType<Game['save']>) {
    if (s.v !== 1 || s.envCell !== this.env.cell || s.seed !== this.env.seed) return false;
    Object.assign(this.body, s.body); this.body.nutr = { ...s.body.nutr };
    this.inv.items = new Map(s.inv);
    Object.assign(this.player, s.player, { moving: false, running: false, grade: 0, gait: 'idle' as Gait, speed: 0 });
    this.body.winded = !!this.body.winded && this.body.stamina < 35; this.body.staminaIdle = 99;
    this.weather.minutes = s.weather.minutes; this.weather.raining = s.weather.raining;
    this.fires = s.fires; this.placed = s.placed; this.thrown = s.thrown; this.lives = s.lives; this.nextId = s.nextId; this.lastDay = s.lastDay;
    this.eco.load(s.eco);
    this.eco.afterLoad();
    // 丸太と切り倒した木（G2-8。以前の保存データには無い）
    this.logs = unpackLogs((s as { logs?: unknown }).logs); this.logsVer++;
    this.logGhost = null;
    this.region.restoreFelled((s as { felled?: unknown }).felled);
    this.region.digLoad((s as { dig?: unknown }).dig);
    this.region.rampLoad((s as { ramp?: unknown }).ramp);
    const lj = (s as { levelJobs?: unknown }).levelJobs;
    this.levelJobs = Array.isArray(lj) ? lj.filter((j): j is LevelJob => !!j && typeof j === 'object' && Array.isArray((j as LevelJob).cells) && (j as LevelJob).cells.every(c => Array.isArray(c) && (c.length === 3 || c.length === 7) && c.every(Number.isFinite))) : [];
    this.levelGhost = null;
    // 木・草の決め方が変わった古いセーブ（G3-2 より前）は、採った量を読まない（同じ場所に別の植物が生えるため）
    if ((s as { nodesVer?: number }).nodesVer === NODES_VERSION) this.region.restoreStocks(s.stocks);
    this.equipped = (s as { equipped?: ItemId | null }).equipped ?? null; // 以前の保存データには無い（素手で再開）
    this.era = (s as { era?: EraId }).era ?? 'stone';
    // 身につけた物は確かめてから戻す（知らない物・部位の違う物・持っていない物は外す）
    this.gear = {};
    for (const [slot, id] of Object.entries((s as { gear?: Game['gear'] }).gear ?? {}) as [Slot, ItemId | null][]) {
      const it = id ? ITEMS[id] : undefined;
      if (it?.wear && it.wear.slot === slot && this.inv.count(id!) > 0) this.gear[slot] = id!;
    }
    if (this.equipped && (!ITEMS[this.equipped as ItemId] || this.inv.count(this.equipped as ItemId) < 1)) this.equipped = null;
    const wearIn = (s as { wear?: Record<string, unknown> }).wear ?? {};
    this.wear = Object.fromEntries(Object.entries(wearIn).filter(([k, v]) => ITEMS[k as ItemId] && typeof v === 'number' && Number.isFinite(v) && v >= 0)) as Game['wear'];
    this.dishFood = (s as { dishFood?: Game['dishFood'] }).dishFood ?? {};
    this.knownDishes = (s as { knownDishes?: ItemId[] }).knownDishes ?? ['cooked_meat'];
    this.achieved = new Set((s as { achieved?: string[] }).achieved ?? []);
    // 以前の保存データには図鑑が無い：持ち物から登録し直す（知らせは出さない）
    this.discovered = new Set((s as { discovered?: string[] }).discovered ?? []);
    for (const [id] of this.inv.items) this.discovered.add(ITEMS[id].atlasId);
    this.newlyFound = [];
    this.ecoCell = '';
    // 地図（以前の保存データには無い：小屋があれば最初の小屋を家にし、今いる所から探索を始める）
    this.map = new MapState(this.region.extent);
    this.map.load((s as { map?: unknown }).map);
    if (!this.map.home) { const sh = this.placed.find(p => isDwelling(p.kind)); if (sh) this.map.setHome(sh.x, sh.z, sh.id); }
    // 集落（以前の保存データには無い）。おかしな値は読み飛ばす
    const vv = (s as { village?: Village | null }).village;
    this.village = vv && Number.isFinite(vv.x) && Number.isFinite(vv.z) && cleanVillageName(String(vv.name)) ? { name: cleanVillageName(String(vv.name))!, x: vv.x, z: vv.z, r: Number.isFinite(vv.r) ? vv.r : VILLAGE_R, founded: Number.isFinite(vv.founded) ? vv.founded : 0 } : null;
    for (const p of this.placed) if (p.crop) { if (LEGACY_CROP[p.crop.kind]) p.crop.kind = LEGACY_CROP[p.crop.kind]; if (!(p.crop.kind in CROPS)) p.crop = undefined; }
    // 人（以前の保存データには無い：まわりに暮らす人を種から決め直す）
    this.people = new PeopleSim(this, this.seedNum);
    this.people.load((s as { people?: unknown }).people);
    this.people.ensureAround(this.player.x, this.player.z);
    this.map.reveal(this.player.x, this.player.z); this.revealAt = { x: this.player.x, z: this.player.z };
    this.say('前回の続きから再開した');
    return true;
  }
}

/** 囲いの中の動物（種と数） */
export function penSummary(list: Animal[]) { const m = new Map<string, number>(); for (const a of list) m.set(a.sp.name, (m.get(a.sp.name) ?? 0) + 1); return [...m].map(([k, n]) => `${k}${n}`).join('・') || 'からっぽ'; }
export function nodeIcon(n: ResourceNode) { return nodePlant(n)?.icon ?? { stone: '🪨', flint: '🔷' }[n.kind as string] ?? ''; }
export function nodeLabel(n: ResourceNode) {
  return nodePlant(n)?.label ?? { stone: '石を拾う', flint: 'チャート（青い石）を拾う' }[n.kind as string] ?? '';
}
