// 人の暮らしと行動（G2-3）。Three.js と DOM を使わない。Game から毎フレーム呼ばれる。
// 人は自分で考えて動く：眠い→眠る、空腹→持ち物を食べる・集落の物置から取る・茂みで採る、
// 仲間→あなたについて行く（狩りを手伝う）／待つ、住民→仕事（採集・畑仕事・狩り）か自由に暮らす。
// 取る物は世界の資源（木や茂みの残り・生きている動物・物置）から。無から作らない。
import type { Game, Placed } from './game';
import type { ResourceNode } from './world';
import type { Animal } from './ecology';
import { ITEMS, type ItemId } from './data';
import { CROPS, type CropKind } from './village';
import { bagAdd, bagCount, bagRemove, bagSize, eatFromBag, foodKcal, peopleForCell, remember, stepNeeds, PCELL, PEOPLE_ACTIVE, type Person } from './people';
import { mulberry } from './rng';

const WALK = 1.4;
const DAY = 1440;

export class PeopleSim {
  people: Person[] = [];
  visited = new Set<string>();
  private nextId = 1;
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
      this.nextId += ps.length; this.people.push(...ps);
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
        const n = this.findNode(p.homeX, p.homeZ, 120, n => (n.stock.berries ?? 0) >= 1 || (n.stock.walnut ?? 0) >= 1);
        if (n) { this.take(p, n); eatFromBag(p); }
      }
    }
  }

  // ---------- 考える ----------
  private decide(p: Person) {
    const g = this.g, P = g.player;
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
      const n = this.findNode(p.x, p.z, 150, n => (n.stock.berries ?? 0) >= 1 || (n.stock.walnut ?? 0) >= 1);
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
    if (p.job === 'gather') {
      const n = this.findNode(v.x, v.z, v.r + 90, n => ['branch', 'dry_branch', 'fiber', 'dry_grass', 'stone', 'flint', 'berries', 'walnut'].some(k => (n.stock[k] ?? 0) >= 1));
      if (n) { p.doing = 'work'; this.goto(p, n.x, n.z, 1.8); w.node = n.id; return; }
    } else if (p.job === 'farm') {
      const farms = g.placed.filter(f => f.kind === 'farm' && Math.hypot(f.x - v.x, f.z - v.z) <= v.r);
      const ripe = farms.find(f => f.crop && f.crop.growth >= 1);
      const dry = farms.find(f => f.crop && f.crop.growth < 1 && f.crop.moist < 0.4);
      const empty = farms.find(f => !f.crop);
      const box = this.nearestStorage(p);
      const seed = (Object.keys(CROPS) as CropKind[]).find(k => bagCount(p, CROPS[k].seed) >= CROPS[k].seedN || (box?.items ?? []).some(([id, n]) => id === CROPS[k].seed && n >= CROPS[k].seedN));
      const water = bagCount(p, 'water_bark') > 0 || (box?.items ?? []).some(([id]) => id === 'water_bark');
      const f = ripe ?? (dry && water ? dry : undefined) ?? (empty && seed ? empty : undefined);
      if (f) { p.doing = 'work'; this.goto(p, f.x, f.z, 2.2); w.farm = f.id; return; }
    } else if (p.job === 'hunt') {
      // しとめた獲物があれば先に解体しに行く
      const dead = g.eco.animals.find(a => a.uid === w.prey && a.state === 'dead' && !a.butchered);
      if (dead) { p.doing = 'hunt'; this.goto(p, dead.x, dead.z, 1.5); return; }
      // 集落から 400 m 以内の生きているシカ・ウサギ
      const prey = g.eco.animals.find(a => a.uid === w.prey && a.state !== 'dead')
        ?? g.eco.living().filter(a => (a.sp.id === 'deer' || a.sp.id === 'rabbit') && Math.hypot(a.x - v.x, a.z - v.z) < 400).sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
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
        const keep = 2; let n = 0;
        for (const [id, k] of [...p.bag]) { const put = foodKcal(id) > 0 ? Math.max(0, k - keep) : k; if (put > 0 && bagRemove(p, id, put)) { const e = box.items.find(x => x[0] === id); if (e) e[1] += put; else box.items.push([id, put]); n += put; } }
        if (n && Math.hypot(p.x - g.player.x, p.z - g.player.z) < 60) this.events.push(`📦 ${p.name}が物置に ${n} 個しまった`);
      }
      p.doing = 'idle'; p.tx = undefined;
    } else if (p.doing === 'work' && w.farm !== undefined) {
      const f = g.placed.find(x => x.id === w.farm); w.farm = undefined;
      if (f) this.farmWork(p, f);
      p.doing = 'idle'; p.tx = undefined;
    } else if (p.doing === 'hunt') {
      this.huntStep(p);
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
      if (this.rnd() < 0.22 + p.traits.brave * 0.25) g.eco.damage(a, 40 + this.rnd() * 30, g.now);
      else if (a.state !== 'flee' && a.sp.temperament === 'shy') a.state = 'flee';
    }
    this.goto(p, a.x, a.z, 10);
  }

  private farmWork(p: Person, f: Placed) {
    const g = this.g, box = this.nearestStorage(p);
    const fromBox = (id: ItemId, n: number) => { const e = box?.items?.find(x => x[0] === id); if (!e || e[1] < n) return false; e[1] -= n; if (!e[1]) box!.items = box!.items!.filter(x => x[1] > 0); bagAdd(p, id, n); return true; };
    const c = f.crop;
    if (c && c.growth >= 1) {
      const cr = CROPS[c.kind], n = c.left ?? cr.yieldN; bagAdd(p, cr.seed, n); f.crop = undefined;
      if (Math.hypot(p.x - g.player.x, p.z - g.player.z) < 80) this.events.push(`${cr.icon} ${p.name}が${cr.name}を ${n} 個収穫した`);
    } else if (c && c.moist < 0.4) {
      if (bagCount(p, 'water_bark') || fromBox('water_bark', 1)) { bagRemove(p, 'water_bark', 1); c.moist = 1; }
    } else if (!c) {
      const k = (Object.keys(CROPS) as CropKind[]).find(k => bagCount(p, CROPS[k].seed) >= CROPS[k].seedN || fromBox(CROPS[k].seed, CROPS[k].seedN));
      if (k && bagRemove(p, CROPS[k].seed, CROPS[k].seedN)) f.crop = { kind: k, growth: 0, moist: g.weather.raining ? 1 : 0.6 };
    }
    (p as PersonWork).anim = 'PickUp'; (p as PersonWork).animUntil = g.now + 1.4;
  }

  /** 資源から取る（木・茂み・石の残りが減る。プレイヤーと同じ資源） */
  private take(p: Person, n: ResourceNode, work = false) {
    const pick = (k: ItemId, max: number) => { const have = Math.floor(n.stock[k] ?? 0); const t = Math.min(have, max); if (t > 0) { n.stock[k] -= t; bagAdd(p, k, t); } };
    switch (n.kind) {
      case 'bush': pick('berries', 3); if (work) pick('branch', 1); break;
      case 'walnut_tree': pick('walnut', 3); if (work) { pick('dry_branch', 1); pick('branch', 1); } break;
      case 'tree': if (work) { pick('dry_branch', 1); pick('branch', 1); } break;
      case 'nettle': pick('fiber', 2); break;
      case 'grass': if (!this.g.weather.raining) pick('dry_grass', 2); break;
      case 'stone': pick('stone', 1); break;
      case 'flint': pick('flint', 1); break;
    }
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
interface PersonWork extends Person { node?: string | number; box?: number; farm?: number; prey?: number; near?: number; moving?: boolean; anim?: string; animUntil?: number; throwCd?: number }
function pick(p: PersonWork): Person {
  const { node, box, farm, prey, near, moving, anim, animUntil, throwCd, ...rest } = p;
  void node; void box; void farm; void prey; void near; void moving; void anim; void animUntil; void throwCd;
  return rest;
}
export type { PersonWork };
