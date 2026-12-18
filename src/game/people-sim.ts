// 人の暮らしと行動（G2-3）。Three.js と DOM を使わない。Game から毎フレーム呼ばれる。
// 人は自分で考えて動く：眠い→眠る、空腹→持ち物を食べる・集落の物置から取る・茂みで採る、
// 仲間→あなたについて行く（狩りを手伝う）／待つ、住民→仕事（採集・畑仕事・狩り）か自由に暮らす。
// 取る物は世界の資源（木や茂みの残り・生きている動物・物置）から。無から作らない。
import type { Game, Placed } from './game';
import { nodePlant, type ResourceNode } from './world';
import type { Animal } from './ecology';
import { BUILDS, ITEMS, RECIPES, isDwelling, type BuildKind, type ItemId } from './data';
import { DISHES } from './cooking';
import { CROPS, type CropKind } from './village';
import { PEN, fodderDays, fodderFor } from './livestock';
import { addAffection, bondDay, npcRomanceDay, type BondStage, type RomanceEvent } from './romance';
import { NAMES_F, NAMES_M, bagAdd, bagCount, bagRemove, bagSize, befriend, eatFromBag, foodKcal, learn, peopleForCell, relOf, remember, skillOf, stepNeeds, PCELL, PEOPLE_ACTIVE, type Person, type Skill } from './people';
import { mulberry } from './rng';

const WALK = 1.4;
const DAY = 1440;

/** 生で食べられる食べ物が残っている植物（植物カタログのどの種でも） */
const w_anim = (p: Person, now: number) => { const w = p as PersonWork; w.anim = 'PickUp'; w.animUntil = now + 1.2; };
const hasFood = (n: ResourceNode) => Object.entries(n.stock).some(([k, v]) => v >= 1 && ITEMS[k]?.category === 'food' && !ITEMS[k].food?.rawRisk);

export class PeopleSim {
  people: Person[] = [];
  visited = new Set<string>();
  private nextId = 1;
  private houseT = 0;
  private rnd: () => number;
  /** 起きたこと（画面に出す） */
  events: string[] = [];
  constructor(private g: Game, private seed: number) { this.rnd = mulberry(seed * 7 + 3); }

  /** (x, z) のまわりの区画（3×3）に暮らす人を決める（初めての区画だけ） */
  ensureAround(x: number, z: number) {
    const ci = Math.floor(x / PCELL), cj = Math.floor(z / PCELL), r = this.g.region;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const key = `${ci + di},${cj + dj}`;
      if (this.visited.has(key)) continue;
      this.visited.add(key);
      const ps = peopleForCell(this.seed, ci + di, cj + dj, this.nextId,
        (px, pz) => r.inBounds(px, pz, 400) && !r.waterAt(px, pz) && r.slopeAt(px, pz) < 0.25 && Math.hypot(px - this.g.player.x, pz - this.g.player.z) > 120);
      // 同じ名前の人がいると見分けにくいので、まだ使われていない名前にする（すべて使われていたら番号を付ける）
      for (const q of ps) {
        const used = new Set(this.people.map(x => x.name)); if (!used.has(q.name)) { this.people.push(q); continue; }
        const pool = q.sex === 'f' ? NAMES_F : NAMES_M, free = pool.filter(n => !used.has(n));
        q.name = free.length ? free[(q.id * 7) % free.length] : `${q.name}${[...used].filter(n => n.startsWith(q.name)).length + 1}`;
        this.people.push(q);
      }
      this.nextId += ps.length;
    }
  }
  living() { return this.people.filter(p => p.alive); }
  get(id: number) { return this.people.find(p => p.id === id); }
  /** 集落に住む人 */
  residents() { return this.people.filter(p => p.alive && p.role === 'resident'); }
  nearest(x: number, z: number, r: number) {
    let best: Person | null = null, bd = r;
    for (const p of this.people) { if (!p.alive) continue; const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = p; } }
    return best;
  }

  /** dt＝実時間の秒（移動）、dtMin＝ゲーム内の分（欲求） */
  step(dt: number, dtMin: number) {
    const g = this.g, P = g.player, hour = g.weather.hour;
    this.houseT -= dt + dtMin * 0.05; if (this.houseT <= 0) { this.houseT = 3; this.assignHomes(); }
    if (dtMin > 0) { this.socialize(dtMin); this.together(dtMin); }
    for (const p of this.people) {
      if (!p.alive) continue;
      if (dtMin > 0) stepNeeds(p, dtMin, hour);
      const far = Math.hypot(p.x - P.x, p.z - P.z) > PEOPLE_ACTIVE;
      if (far && p.role !== 'follow') { this.offscreen(p, dtMin); continue; }
      if (p.doing === 'talk') continue;
      p.think -= dt;
      if (p.think <= 0) { p.think = 1.5 + this.rnd() * 2; this.decide(p); }
      this.act(p, dt);
    }
  }

  /** 遠くにいる人：位置は動かさず、食べる・採る だけ進める（まとめて） */
  private offscreen(p: Person, dtMin: number) {
    if (dtMin <= 0) return;
    if (p.kcal < 900) {
      if (!eatFromBag(p)) {
        // 野営地のまわりで食べ物を採る（世界の茂み・クルミの木の残りから）
        const n = this.findNode(p.homeX, p.homeZ, 120, hasFood);
        if (n) { this.take(p, n); eatFromBag(p); }
      }
    }
  }

  // ---------- 考える ----------
  private decide(p: Person) {
    const g = this.g, P = g.player, w = p as PersonWork;
    // 運んでいる途中・仕事に向かっている途中は、着くまで考え直さない（60 秒たっても着かなければやめる）
    if ((p.doing === 'deposit' || p.doing === 'work' || p.doing === 'gather') && p.tx !== undefined && p.role !== 'follow') {
      w.busySince = w.busySince ?? g.now;
      if (g.now - w.busySince < 60) return;
    }
    w.busySince = undefined;
    if (p.doing === 'sleep') { this.goto(p, p.homeX, p.homeZ, 1.5); return; }
    if (p.role === 'follow') {
      if (p.kcal < 700) eatFromBag(p);
      // あなたの斜め後ろ 3 m
      const bx = P.x - Math.sin(P.facing) * 3 + Math.cos(P.facing) * 1.6 * (p.id % 2 ? 1 : -1), bz = P.z - Math.cos(P.facing) * 3 - Math.sin(P.facing) * 1.6 * (p.id % 2 ? 1 : -1);
      p.doing = 'follow'; p.tx = bx; p.tz = bz;
      return;
    }
    if (p.role === 'wait') { p.doing = 'wait'; p.tx = undefined; return; }
    // 空腹
    if (p.kcal < 900) {
      if (eatFromBag(p)) { p.doing = 'eat'; p.tx = undefined; p.think = 3; return; }
      if (p.role === 'resident' && this.takeFoodFromStorage(p)) { eatFromBag(p); p.doing = 'eat'; p.think = 3; return; }
      const n = this.findNode(p.x, p.z, 150, hasFood);
      if (n) { p.doing = 'gather'; this.goto(p, n.x, n.z, 1.8); (p as PersonWork).node = n.id; return; }
    }
    if (p.role === 'resident' && p.job) { this.decideJob(p); return; }
    // 自由：野営地（集落）のまわりを歩く・休む。持ち物が多ければ物置へ
    if (p.role === 'resident' && bagSize(p) > 10) { const box = this.nearestStorage(p); if (box) { p.doing = 'deposit'; this.goto(p, box.x, box.z, 1.6); (p as PersonWork).box = box.id; return; } }
    if (this.rnd() < 0.5) { const a = this.rnd() * 6.28, r = 4 + this.rnd() * (p.role === 'resident' ? 25 : 18); p.doing = 'walk'; this.goto(p, p.homeX + Math.sin(a) * r, p.homeZ + Math.cos(a) * r, 1); }
    else { p.doing = 'idle'; p.tx = undefined; p.think = 3 + this.rnd() * 4; }
  }

  private decideJob(p: Person) {
    const g = this.g, v = g.village, w = p as PersonWork;
    if (!v) { p.job = null; return; }
    // 持ち物がいっぱい → 物置へ
    if (bagSize(p) >= 8 && p.job !== 'farm' || bagSize(p) >= 16) {
      const box = this.nearestStorage(p);
      if (box) { p.doing = 'deposit'; this.goto(p, box.x, box.z, 1.6); w.box = box.id; return; }
    }
    if (p.job === 'cook') { if (this.decideCook(p)) return; }
    else if (p.job === 'build') { if (this.decideBuild(p)) return; }
    else if (p.job === 'gather') {
      const n = this.findNode(v.x, v.z, v.r + 90, n => Object.values(n.stock).some(v => v >= 1));
      if (n) { p.doing = 'work'; this.goto(p, n.x, n.z, 1.8); w.node = n.id; return; }
    } else if (p.job === 'farm') {
      const farms = g.placed.filter(f => f.kind === 'farm' && Math.hypot(f.x - v.x, f.z - v.z) <= v.r);
      const ripe = farms.find(f => f.crop && f.crop.growth >= 1);
      const dry = farms.find(f => f.crop && f.crop.growth < 1 && f.crop.moist < 0.4);
      const empty = farms.find(f => !f.crop);
      const box = this.nearestStorage(p);
      const seed = (Object.keys(CROPS) as CropKind[]).find(k => g.cropSuit(k, v.x, v.z) > 0 && (bagCount(p, CROPS[k].seed) >= CROPS[k].seedN || (box?.items ?? []).some(([id, n]) => id === CROPS[k].seed && n >= CROPS[k].seedN)));
      const water = bagCount(p, 'water_bark') > 0 || (box?.items ?? []).some(([id]) => id === 'water_bark');
      const f = ripe ?? (dry && water ? dry : undefined) ?? (empty && seed ? empty : undefined);
      if (f) { p.doing = 'work'; this.goto(p, f.x, f.z, 2.2); w.farm = f.id; return; }
    } else if (p.job === 'herd') {
      // 牧畜：卵のある囲い、えさが2日分を切った囲い（物置にえさがあるとき）へ
      const pens = g.placed.filter(f => f.kind === 'pen' && Math.hypot(f.x - v.x, f.z - v.z) <= v.r);
      const f = pens.find(f => f.items?.some(x => x[0] === 'egg' && x[1] > 0)) ?? pens.find(f => fodderDays(f, g.eco.animals) < 2 && this.fodderInBox(f).length > 0);
      if (f) { p.doing = 'work'; this.goto(p, f.x, f.z, PEN.r); w.pen = f.id; return; }
    } else if (p.job === 'hunt') {
      // しとめた獲物があれば先に解体しに行く
      const dead = g.eco.animals.find(a => a.uid === w.prey && a.state === 'dead' && !a.butchered);
      if (dead) { p.doing = 'hunt'; this.goto(p, dead.x, dead.z, 1.5); return; }
      // 集落から 400 m 以内の生きているシカ・ウサギ
      const prey = g.eco.animals.find(a => a.uid === w.prey && a.state !== 'dead')
        ?? g.eco.living().filter(a => a.sp.huntable && a.sp.temperament === 'shy' && a.sp.massKg >= 1 && a.sp.massKg <= 300 && Math.hypot(a.x - v.x, a.z - v.z) < 400).sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
      if (prey) { p.doing = 'hunt'; w.prey = prey.uid; this.goto(p, prey.x, prey.z, 10); return; }
    }
    // 仕事が無い：集落の中を歩く
    const a = this.rnd() * 6.28, r = 3 + this.rnd() * v.r * 0.6; p.doing = 'walk'; this.goto(p, v.x + Math.sin(a) * r, v.z + Math.cos(a) * r, 1);
  }

  // ---------- 動く・着いたらする ----------
  private goto(p: Person, x: number, z: number, near: number) { p.tx = x; p.tz = z; (p as PersonWork).near = near; }
  private act(p: Person, dt: number) {
    const g = this.g, w = p as PersonWork, r = g.region;
    if (p.tx === undefined || p.tz === undefined) return;
    const dx = p.tx - p.x, dz = p.tz - p.z, d = Math.hypot(dx, dz), near = w.near ?? 1;
    if (d > near) {
      let sp = WALK;
      if (p.doing === 'follow') sp = d > 40 ? 6 : d > 6 ? 3.6 : d > 3 ? 1.9 : 1.2;
      if (p.doing === 'hunt' && d < 40) sp = 0.9;   // そっと近づく
      if (r.depthAt(p.x, p.z) > 1.1) sp = Math.min(sp, 1.0);
      const s = Math.min(d - near * 0.8, sp * dt), nx = p.x + dx / d * s, nz = p.z + dz / d * s;
      if (r.inBounds(nx, nz, 300)) { p.x = nx; p.z = nz; }
      p.facing = Math.atan2(dx, dz); w.moving = true;
      // 仲間が遠く離れすぎたら（あなたが急に移動したなど）近くへ
      if (p.doing === 'follow' && d > 150) { p.x = p.tx; p.z = p.tz; }
      return;
    }
    w.moving = false;
    // 着いた
    if (p.doing === 'gather' || (p.doing === 'work' && w.node !== undefined)) {
      const n = this.nodeById(w.node); w.node = undefined;
      if (n) { this.take(p, n, p.doing === 'work'); w.anim = 'PickUp'; w.animUntil = g.now + 1.2; }
      p.doing = 'idle'; p.tx = undefined; if (p.kcal < 900) eatFromBag(p);
    } else if (p.doing === 'deposit') {
      const box = g.placed.find(b => b.id === w.box); w.box = undefined;
      if (box?.items) {
        // 自分で食べる分（生でない食べ物を2個）だけ残す。料理の係は作った物を全部しまう
        const keep = p.job === 'cook' ? 0 : 2; let n = 0;
        for (const [id, k] of [...p.bag]) { const put = foodKcal(id) > 0 && !ITEMS[id].food?.rawRisk ? Math.max(0, k - keep) : k; if (put > 0 && bagRemove(p, id, put)) { const e = box.items.find(x => x[0] === id); if (e) e[1] += put; else box.items.push([id, put]); n += put; } }
        if (n && Math.hypot(p.x - g.player.x, p.z - g.player.z) < 60) this.events.push(`📦 ${p.name}が物置に ${n} 個しまった`);
      }
      p.doing = 'idle'; p.tx = undefined;
    } else if (p.doing === 'work' && w.pen !== undefined) {
      const f = g.placed.find(x => x.id === w.pen); w.pen = undefined;
      p.doing = 'idle'; p.tx = undefined;
      if (f) this.herdWork(p, f);   // 卵を持ったら物置へ（herdWork が行き先を決める）
    } else if (p.doing === 'work' && w.farm !== undefined) {
      const f = g.placed.find(x => x.id === w.farm); w.farm = undefined;
      if (f) this.farmWork(p, f);
      p.doing = 'idle'; p.tx = undefined;
    } else if (p.doing === 'hunt') {
      this.huntStep(p);
    } else if (p.doing === 'work' && w.cook) {
      p.doing = 'idle'; p.tx = undefined; this.cookAt(p);   // 作ったら物置へ運ぶ（cookAt が行き先を決める）
    } else if (p.doing === 'work' && w.plan) {
      this.buildAt(p); p.doing = 'idle'; p.tx = undefined;
    } else if (p.doing !== 'follow' && p.doing !== 'sleep') { p.tx = undefined; if (p.doing === 'walk') p.doing = 'idle'; }
  }

  private huntStep(p: Person) {
    const g = this.g, w = p as PersonWork, a = g.eco.animals.find(x => x.uid === w.prey);
    if (!a) { w.prey = undefined; p.doing = 'idle'; p.tx = undefined; return; }
    if (a.state === 'dead') {
      if (!a.butchered && Math.hypot(a.x - p.x, a.z - p.z) < 2.5) {
        for (const [k, n] of Object.entries(a.sp.yields) as [ItemId, number][]) bagAdd(p, k, n);
        a.butchered = true; w.prey = undefined; w.anim = 'Swing'; w.animUntil = g.now + 1.6;
        if (Math.hypot(p.x - g.player.x, p.z - g.player.z) < 80) this.events.push(`🏹 ${p.name}が${a.sp.name}をしとめて解体した`);
        p.doing = 'idle'; p.tx = undefined;
      } else this.goto(p, a.x, a.z, 1.5);
      return;
    }
    // 12 m 以内まで近づけたら投げる（勇敢なほど当たる）。逃げられたら追いかけ直す
    const d = Math.hypot(a.x - p.x, a.z - p.z);
    if (d < 13 && (w.throwCd ?? 0) <= g.now) {
      w.throwCd = g.now + 3; w.anim = 'Swing'; w.animUntil = g.now + 0.8;
      this.practice(p, 'hunt');
      if (this.rnd() < 0.15 + p.traits.brave * 0.15 + skillOf(p, 'hunt') * 0.3) g.eco.damage(a, 40 + this.rnd() * 30, g.now);
      else if (a.state !== 'flee' && a.sp.temperament === 'shy') a.state = 'flee';
    }
    this.goto(p, a.x, a.z, 10);
  }

  /** 物置にある、その囲いの動物が食べるえさ */
  private fodderInBox(pen: Placed) {
    const want = new Set<ItemId>(this.g.eco.animals.filter(a => a.kept?.pen === pen.id && a.state !== 'dead').flatMap(a => fodderFor(a.sp)));
    const v = this.g.village;
    return this.g.placed.filter(b => b.kind === 'storage' && b.items && (!v || Math.hypot(b.x - v.x, b.z - v.z) <= v.r)).flatMap(b => b.items!.filter(x => want.has(x[0]) && x[1] > 0).map(x => ({ box: b, e: x })));
  }
  /** 牧畜：卵を集め（物置へ運ぶ）、物置のえさを囲いに入れる（最大8個）。運んだ分だけ物置から減る */
  private herdWork(p: Person, pen: Placed) {
    this.practice(p, 'herd');
    const g = this.g, egg = pen.items?.find(x => x[0] === 'egg');
    if (egg && egg[1] > 0) { bagAdd(p, 'egg', egg[1]); if (Math.hypot(p.x - g.player.x, p.z - g.player.z) < 80) this.events.push(`🥚 ${p.name}が卵を ${egg[1]} 個集めた`); egg[1] = 0; }
    let moved = 0;
    for (const { box, e } of this.fodderInBox(pen)) {
      const t = Math.min(e[1], 8 - moved); if (t <= 0) break;
      e[1] -= t; box.items = box.items!.filter(x => x[1] > 0); moved += t;
      pen.items = pen.items ?? []; const q = pen.items.find(x => x[0] === e[0]); if (q) q[1] += t; else pen.items.push([e[0], t]);
    }
    pen.items = (pen.items ?? []).filter(x => x[1] > 0);
    if (moved && Math.hypot(p.x - g.player.x, p.z - g.player.z) < 80) this.events.push(`🐐 ${p.name}が囲いにえさを ${moved} 個入れた`);
    w_anim(p, g.now);
    if (bagCount(p, 'egg')) { const box = this.nearestStorage(p); if (box) { p.doing = 'deposit'; this.goto(p, box.x, box.z, 1.6); (p as PersonWork).box = box.id; } }
  }

  private farmWork(p: Person, f: Placed) {
    this.practice(p, 'farm');
    const g = this.g, box = this.nearestStorage(p);
    const fromBox = (id: ItemId, n: number) => { const e = box?.items?.find(x => x[0] === id); if (!e || e[1] < n) return false; e[1] -= n; if (!e[1]) box!.items = box!.items!.filter(x => x[1] > 0); bagAdd(p, id, n); return true; };
    const c = f.crop;
    if (c && c.growth >= 1) {
      const cr = CROPS[c.kind], n = c.left ?? cr.yieldN; bagAdd(p, cr.seed, n); f.crop = undefined;
      if (Math.hypot(p.x - g.player.x, p.z - g.player.z) < 80) this.events.push(`${cr.icon} ${p.name}が${cr.name}を ${n} 個収穫した`);
    } else if (c && c.moist < 0.4) {
      if (bagCount(p, 'water_bark') || fromBox('water_bark', 1)) { bagRemove(p, 'water_bark', 1); c.moist = 1; }
    } else if (!c) {
      const k = (Object.keys(CROPS) as CropKind[]).find(k => g.cropSuit(k, f.x, f.z) > 0 && (bagCount(p, CROPS[k].seed) >= CROPS[k].seedN || fromBox(CROPS[k].seed, CROPS[k].seedN)));
      if (k && bagRemove(p, CROPS[k].seed, CROPS[k].seedN)) f.crop = { kind: k, growth: 0, moist: g.weather.raining ? 1 : 0.6 };
    }
    (p as PersonWork).anim = 'PickUp'; (p as PersonWork).animUntil = g.now + 1.4;
  }

  // ---------- 住まい（G2-4） ----------
  /** 住民に寝る所を割り当てる。小屋は2人、寝床は1人（家の小屋はあなたの分を除いて1人）。集落の中の建物だけ */
  assignHomes() {
    const g = this.g, v = g.village, res = this.residents();
    if (!v) { for (const p of res) p.bedId = undefined; return; }
    const homes = g.placed.filter(b => (isDwelling(b.kind) || b.kind === 'bed') && Math.hypot(b.x - v.x, b.z - v.z) <= v.r);
    const cap = (b: Placed) => (isDwelling(b.kind) ? 2 : 1) - (g.map.home?.placedId === b.id ? 1 : 0);
    const used = new Map<number, number>();
    for (const p of res) { const b = homes.find(h => h.id === p.bedId); if (b && (used.get(b.id) ?? 0) < cap(b)) used.set(b.id, (used.get(b.id) ?? 0) + 1); else p.bedId = undefined; }
    for (const p of this.people) if (p.role !== 'resident') p.bedId = undefined;
    // いっしょに暮らすあなたの相手（G2-7）は、あなたの家（集落の中の小屋）の空いている1人分に住む
    const home = homes.find(h => h.id === g.map.home?.placedId && isDwelling(h.kind));
    for (const p of res) {
      if (!home || p.bond?.with !== 'player' || p.bond.stage === 'dating') continue;
      if (p.bedId !== undefined && p.bedId !== home.id) used.set(p.bedId, (used.get(p.bedId) ?? 1) - 1);
      p.bedId = home.id; used.set(home.id, cap(home)); p.homeX = home.x + 1.2; p.homeZ = home.z + 0.6;
    }
    for (const p of res) {
      if (p.bedId !== undefined) continue;
      // 住民どうしの同居・結婚：相手の住む小屋に空きがあれば同じ所へ
      const mate = typeof p.bond?.with === 'number' && p.bond.stage !== 'dating' ? this.get(p.bond.with) : undefined;
      const mb = mate?.bedId !== undefined ? homes.find(h => h.id === mate.bedId && isDwelling(h.kind)) : undefined;
      if (mb && (used.get(mb.id) ?? 0) < cap(mb)) { p.bedId = mb.id; used.set(mb.id, (used.get(mb.id) ?? 0) + 1); p.homeX = mb.x + Math.sin(p.id) * 1.2; p.homeZ = mb.z + Math.cos(p.id) * 1.2; continue; }
      const b = homes.find(h => (used.get(h.id) ?? 0) < cap(h)); if (!b) continue;
      p.bedId = b.id; used.set(b.id, (used.get(b.id) ?? 0) + 1);
      p.homeX = b.x + Math.sin(p.id) * 1.2; p.homeZ = b.z + Math.cos(p.id) * 1.2;
      remember(p, { day: g.weather.day, kind: 'joined', note: `${b.kind === 'shelter' ? '小屋' : b.kind === 'cabin' ? '丸太の家' : '寝床'}に住めるようになった`, trust: 2 }); p.trust = Math.min(100, p.trust + 2);
    }
  }
  /** 住む所の数（空き・足りない人数） */
  housing() {
    const g = this.g, v = g.village; if (!v) return { beds: 0, housed: 0, unhoused: 0 };
    const homes = g.placed.filter(b => (isDwelling(b.kind) || b.kind === 'bed') && Math.hypot(b.x - v.x, b.z - v.z) <= v.r);
    const beds = homes.reduce((s, b) => s + (isDwelling(b.kind) ? 2 : 1) - (g.map.home?.placedId === b.id ? 1 : 0), 0);
    const res = this.residents(), housed = res.filter(p => p.bedId !== undefined).length;
    return { beds, housed, unhoused: res.length - housed };
  }

  // ---------- 人どうしの仲（G2-4） ----------
  /** 近くにいて手のあいている人どうしは、話して仲良くなり、人恋しさが満たされる。同じ仕事を上手な人のそばですると早く覚える */
  private socialize(dtMin: number) {
    const ps = this.people.filter(p => p.alive && p.role !== 'wild' && p.doing !== 'sleep');
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      if (Math.hypot(a.x - b.x, a.z - b.z) > 6) continue;
      const chat = (a.traits.social + b.traits.social) / 2;
      befriend(a, b, dtMin * 0.02 * (0.5 + chat) * (a.mood + b.mood > -0.5 ? 1 : -0.5));
      a.social = Math.min(100, a.social + dtMin * 0.3); b.social = Math.min(100, b.social + dtMin * 0.3);
      if (a.job && a.job === b.job) { const s = a.job, hi = skillOf(a, s) > skillOf(b, s) ? a : b, lo = hi === a ? b : a; if (skillOf(hi, s) - skillOf(lo, s) > 0.1) learn(lo, s, dtMin * 0.0005); }
    }
  }
  /** いっしょに過ごす：起きていて、あなたの近く（8 m）にいる仲間・住民は、あなたへの「好き」が少しずつ育つ（G2-7） */
  private together(dtMin: number) {
    const P = this.g.player;
    for (const p of this.people) if (p.alive && p.role !== 'wild' && p.doing !== 'sleep' && Math.hypot(p.x - P.x, p.z - P.z) < 8) addAffection(p, dtMin * 0.01 * (0.5 + p.traits.social));
  }
  /** 1日ぶんの恋愛：住民どうし（npcRomanceDay）と、あなたとの関係（気にかけないとさめる） */
  romanceDay(day: number): RomanceEvent[] {
    const ev = npcRomanceDay(this.people, day, this.seed);
    for (const p of this.people) if (p.alive && bondDay(p, day) === 'breakup') { ev.push({ type: 'breakup', a: p.id, b: 'player' }); remember(p, { day, kind: 'love', note: 'あなたと別れた', trust: -5 }); p.trust = Math.max(0, p.trust - 5); }
    for (const e of ev) if (e.type !== 'breakup') for (const id of [e.a, e.b]) { const p = typeof id === 'number' ? this.get(id) : undefined; const q = typeof (id === e.a ? e.b : e.a) === 'number' ? this.get((id === e.a ? e.b : e.a) as number) : undefined; if (p && q) remember(p, { day, kind: 'love', note: `${q.name}と${e.type === 'dating' ? '付き合い始めた' : e.type === 'living' ? 'いっしょに暮らし始めた' : '結婚した'}`, trust: 0 }); }
    if (ev.some(e => e.type === 'living')) this.assignHomes();
    return ev;
  }
  /** 相手（住民どうし、またはあなた）の名前 */
  partnerName(p: Person) { const w = p.bond?.with; return w === undefined ? null : w === 'player' ? 'あなた' : this.get(w)?.name ?? null; }
  couples() {
    const out: { a: Person; b: Person | 'player'; stage: BondStage }[] = [];
    for (const p of this.people) if (p.alive && p.bond) { const w = p.bond.with; if (w === 'player') out.push({ a: p, b: 'player', stage: p.bond.stage }); else if (p.id < w) { const q = this.get(w); if (q?.alive) out.push({ a: p, b: q, stage: p.bond.stage }); } }
    return out;
  }

  /** 仕事をすると腕前が少し上がる（うまくなるほど上がりにくい） */
  private practice(p: Person, s: Skill) { learn(p, s, 0.01 * (1 - skillOf(p, s))); }
  /** いちばん仲の良い人 */
  bestFriend(p: Person) { let best: Person | null = null; for (const q of this.people) if (q !== p && q.alive && relOf(p, q) > 10 && (!best || relOf(p, q) > relOf(p, best))) best = q; return best; }

  // ---------- 料理の係（G2-4） ----------
  private villageFire() { const v = this.g.village; return v ? this.g.fires.filter(f => Math.hypot(f.x - v.x, f.z - v.z) <= v.r).sort((a, b) => Number(b.lit) - Number(a.lit))[0] : undefined; }
  private boxHas(id: ItemId, n = 1) { const v = this.g.village; return this.g.placed.some(b => b.kind === 'storage' && b.items && (!v || Math.hypot(b.x - v.x, b.z - v.z) <= v.r) && (b.items.find(x => x[0] === id)?.[1] ?? 0) >= n); }
  private boxTake(id: ItemId, n = 1) {
    const v = this.g.village;
    for (const b of this.g.placed) {
      if (b.kind !== 'storage' || !b.items || (v && Math.hypot(b.x - v.x, b.z - v.z) > v.r)) continue;
      const e = b.items.find(x => x[0] === id); if (!e || e[1] < n) continue;
      e[1] -= n; if (!e[1]) b.items = b.items.filter(x => x[1] > 0); return true;
    }
    return false;
  }
  private decideCook(p: Person) {
    const fire = this.villageFire(); if (!fire) return false;
    if (!this.boxHas('raw_meat')) return false;
    const canLight = fire.lit || this.boxHas('dry_grass');
    if (!canLight) return false;
    p.doing = 'work'; this.goto(p, fire.x, fire.z, 1.8); (p as PersonWork).cook = fire.id; return true;
  }
  /** 焚き火で、物置の材料から作れるいちばん良い料理を作って物置へ（材料・たきぎは物置から減る） */
  private cookAt(p: Person) {
    const g = this.g, w = p as PersonWork, fire = g.fires.find(f => f.id === w.cook); w.cook = undefined;
    if (!fire) return;
    if (!fire.lit) { if (!this.boxTake('dry_grass')) return; fire.lit = true; fire.fuel = Math.max(fire.fuel, 30); }
    if (fire.fuel < 60 && this.boxTake('dry_branch')) fire.fuel += 40;
    // 材料の多い料理から（直火焼きで作れる名前のある料理）
    const dishes = DISHES.filter(d => d.methods.includes('grill')).sort((a, b) => Object.values(b.ingredients).reduce((s: number, n) => s + (n ?? 0), 0) - Object.values(a.ingredients).reduce((s: number, n) => s + (n ?? 0), 0));
    const d = dishes.find(d => (Object.entries(d.ingredients) as [ItemId, number][]).every(([id, n]) => this.boxHas(id, n)));
    if (!d) return;
    for (const [id, n] of Object.entries(d.ingredients) as [ItemId, number][]) this.boxTake(id, n);
    // うまい人は焦がさない：失敗すると材料は焼けるが「ごちゃまぜ焼き」になる
    const out: ItemId = this.rnd() < 0.6 + skillOf(p, 'cook') * 0.4 ? d.id : 'mixed_grill';
    bagAdd(p, out, 1); this.practice(p, 'cook');
    w.anim = 'Swing'; w.animUntil = g.now + 1.5;
    if (Math.hypot(p.x - g.player.x, p.z - g.player.z) < 60) this.events.push(`🍖 ${p.name}が${ITEMS[out].name}を作った`);
    const box = this.nearestStorage(p); if (box) { p.doing = 'deposit'; this.goto(p, box.x, box.z, 1.6); w.box = box.id; }
  }

  // ---------- 建築の係（G2-4） ----------
  /** 足りない物を建てる：住む所が無い人がいれば寝床→（2人以上なら）小屋、物置が無ければ物置。資材は物置から */
  private decideBuild(p: Person) {
    const g = this.g, v = g.village; if (!v) return false;
    const h = this.housing(), hasBox = g.placed.some(b => b.kind === 'storage' && Math.hypot(b.x - v.x, b.z - v.z) <= v.r);
    const want: BuildKind[] = [];
    if (h.unhoused >= 2) want.push('shelter');
    if (h.unhoused >= 1) want.push('bed');
    if (!hasBox) want.push('storage');
    for (const k of want) {
      const r = RECIPES.find(x => x.out === k); if (!r) continue;
      if (!(Object.entries(r.need) as [ItemId, number][]).every(([id, n]) => this.boxHas(id, n))) continue;
      const spot = this.findSpot(k); if (!spot) continue;
      p.doing = 'work'; this.goto(p, spot.x, spot.z, 2.5); (p as PersonWork).plan = { kind: k, ...spot }; return true;
    }
    return false;
  }
  private findSpot(k: BuildKind) {
    const g = this.g, v = g.village!;
    for (let ring = 6; ring <= v.r - 4; ring += 4) for (let a = 0; a < 12; a++) {
      const an = a / 12 * Math.PI * 2 + ring * 0.37, x = v.x + Math.sin(an) * ring, z = v.z + Math.cos(an) * ring, rot = an + Math.PI;
      if (!g.buildProblem(k, x, z, rot) && !this.people.some(q => Math.hypot(q.x - x, q.z - z) < 1.5 && q.doing === 'work')) return { x, z, rot };
    }
    return null;
  }
  private buildAt(p: Person) {
    const g = this.g, w = p as PersonWork, plan = w.plan!; w.plan = undefined;
    const r = RECIPES.find(x => x.out === plan.kind)!;
    if (g.buildProblem(plan.kind, plan.x, plan.z, plan.rot)) return;
    if (!(Object.entries(r.need) as [ItemId, number][]).every(([id, n]) => this.boxHas(id, n))) return;
    for (const [id, n] of Object.entries(r.need) as [ItemId, number][]) this.boxTake(id, n);
    g.placeStructure(plan.kind, plan.x, plan.z, plan.rot);
    this.practice(p, 'build');
    w.anim = 'Swing'; w.animUntil = g.now + 2;
    this.events.push(`🔨 ${p.name}が${BUILDS[plan.kind].name}を建てた`);
    this.assignHomes();
  }

  /** 資源から取る（木・茂み・石の残りが減る。プレイヤーと同じ資源） */
  private take(p: Person, n: ResourceNode, work = false) {
    // 腕前が上がると一度に多く採れる（最大 2 倍）。採った分だけ資源の残りが減る
    const k2 = work ? 1 + skillOf(p, 'gather') : 1;
    if (work) this.practice(p, 'gather');
    const pick = (k: ItemId, max: number) => { const have = Math.floor(n.stock[k] ?? 0); const t = Math.min(have, Math.round(max * k2)); if (t > 0) { n.stock[k] -= t; bagAdd(p, k, t); } };
    // 植物カタログの取れる部分のとおり。仕事でないときは食べ物と繊維・枯れ草だけ、仕事のときは木材も（刃物の要る部分・雨の日の枯れ草は取らない）
    const plant = nodePlant(n);
    if (plant) { for (const x of plant.parts) if (!x.blade && !(x.dry && this.g.weather.raining) && (work || !x.wood)) pick(x.item, x.wood ? 1 : x.take); }
    else if (n.kind === 'stone' || n.kind === 'flint') pick(n.kind, 1);
  }
  private takeFoodFromStorage(p: Person) {
    const v = this.g.village; if (!v) return false;
    for (const b of this.g.placed) {
      if (b.kind !== 'storage' || !b.items || Math.hypot(b.x - v.x, b.z - v.z) > v.r) continue;
      const e = b.items.filter(([id]) => foodKcal(id) > 0 && !(ITEMS[id].food?.rawRisk)).sort((a, c) => foodKcal(c[0]) - foodKcal(a[0]))[0];
      if (e) { e[1]--; if (!e[1]) b.items = b.items.filter(x => x[1] > 0); bagAdd(p, e[0], 1); return true; }
    }
    return false;
  }
  private nearestStorage(p: Person): Placed | undefined {
    const v = this.g.village;
    return this.g.placed.filter(b => b.kind === 'storage' && (!v || Math.hypot(b.x - v.x, b.z - v.z) <= v.r)).sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
  }
  private findNode(x: number, z: number, r: number, ok: (n: ResourceNode) => boolean) {
    let best: ResourceNode | null = null, bd = r;
    for (const n of this.g.region.nodesNear(x, z, r)) { if (!ok(n)) continue; const d = Math.hypot(n.x - x, n.z - z); if (d < bd) { bd = d; best = n; } }
    return best;
  }
  private nodeById(id?: string | number) { if (id === undefined) return null; const p = this.people; void p; for (const n of this.g.region.nodesNear(this.g.player.x, this.g.player.z, PEOPLE_ACTIVE + 200)) if (n.id === id) return n; return null; }

  /** 仲間が、あなたの狩っている獲物を手伝う（近くにいれば、ときどき投げて当てる） */
  helpHunt(target: Animal | null) {
    if (!target || target.state === 'dead') return;
    const g = this.g;
    for (const p of this.people) {
      if (!p.alive || p.role !== 'follow') continue;
      const w = p as PersonWork, d = Math.hypot(target.x - p.x, target.z - p.z);
      if (d > 18 || (w.throwCd ?? 0) > g.now) continue;
      w.throwCd = g.now + 4; w.anim = 'Swing'; w.animUntil = g.now + 0.8;
      if (this.rnd() < 0.2 + p.traits.brave * 0.3) {
        const killed = g.eco.damage(target, 25 + this.rnd() * 20, g.now);
        this.events.push(`🎯 ${p.name}の投げた石槍が${target.sp.name}に当たった${killed ? '！しとめた' : ''}`);
        if (killed) { p.trust = Math.min(100, p.trust + 4); remember(p, { day: Math.floor(g.now / DAY), kind: 'hunt', note: 'いっしょに狩りをした', trust: 4 }); }
      }
    }
  }

  // ---------- 保存 ----------
  save() { return { v: 1, nextId: this.nextId, visited: [...this.visited], people: this.people.map(p => { const { tx, tz, ...rest } = p as PersonWork; void tx; void tz; return { ...pick(rest), doing: rest.doing === 'talk' ? 'idle' : rest.doing }; }) }; }
  load(s: unknown) {
    const d = s as { v?: number; nextId?: number; visited?: string[]; people?: Person[] } | undefined;
    if (!d || d.v !== 1 || !Array.isArray(d.people)) return;
    this.people = d.people.filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.z) && typeof p.name === 'string').map(p => ({ ...p, think: 1, tx: undefined, tz: undefined, bag: (p.bag ?? []).filter(([id, n]) => ITEMS[id] && n > 0), memories: (p.memories ?? []).slice(-24) }));
    this.visited = new Set(d.visited ?? []);
    this.nextId = Math.max(d.nextId ?? 1, ...this.people.map(p => p.id + 1));
  }
}

/** 保存しない作業中の値 */
interface PersonWork extends Person { node?: string | number; box?: number; farm?: number; prey?: number; near?: number; moving?: boolean; anim?: string; animUntil?: number; throwCd?: number; busySince?: number; cook?: number; pen?: number; plan?: { kind: BuildKind; x: number; z: number; rot: number } }
function pick(p: PersonWork): Person {
  const { node, box, farm, prey, near, moving, anim, animUntil, throwCd, busySince, cook, plan, pen, ...rest } = p;
  void node; void box; void farm; void prey; void near; void moving; void anim; void animUntil; void throwCd; void busySince; void cook; void plan; void pen;
  return rest;
}
export type { PersonWork };
