// 動物（Phase G1）。Three.js と DOM を使わない。
// - 数には限りがある：最初の数は種の生息密度の代表値から決め、増えるのはロジスティック式の出生だけ（無限に湧かない）
// - 狩られた・捕食された個体はいなくなり、地域の数が減る。0 になればその種はいなくなる
// - 人に気づく距離は、しゃがむ・背後から・草を食べている最中で短く、走ると長い
// - 警戒：草食は逃げる、イノシシは傷つけられると突進して反撃、オオヤマネコは近づきすぎると威嚇・攻撃する
import { SPECIES, speciesById, type SpeciesDef } from './data';
import type { Region } from './world';
import { mulberry } from './rng';

export type AnimalState = 'graze' | 'wander' | 'alert' | 'flee' | 'charge' | 'dead';
export interface Animal {
  uid: number; sp: SpeciesDef; x: number; z: number; heading: number; speed: number;
  hp: number; state: AnimalState; timer: number; angryUntil: number; attackCd: number; deadAt: number;
  butchered: boolean;
  /** 命中してよろける間（ゲーム内の分＝起きている間は実時間の秒） */
  stunUntil?: number;
  /** 最後に命中した時刻（描画の反応用） */
  hitAt?: number;
}
export interface PlayerView { x: number; z: number; crouch: boolean; running: boolean; alive: boolean; facing: number }
export interface EcoEvent { type: 'attack' | 'born' | 'predation' | 'decay'; uid: number; damage?: number; sp: string }

/** 動物の数を管理する区画 m（初めて近づいた区画にだけ、その区画の頭数を置く）。生息に適した割合は区画の約35%とみなす */
export const CELL = 1000, HABITAT = 0.35;
export const MAX_PER_CELL = 10;
/** 主人公からこれより遠い動物は計算を止める（数は残る） */
export const ACTIVE_RADIUS = 700;
/** 逃げる速さ＝実在の全力の速さ×この係数（全力で逃げ続けると狩りにならないため。ゲーム用の近似） */
export const FLEE_FACTOR = 0.55;
/** 逃げるのをやめて振り返る距離＝気づく距離×この係数＋8 m */
export const FLEE_STOP = 1.3;

export class Ecology {
  animals: Animal[] = [];
  carrying = new Map<string, number>(); // 種ごとの環境収容力（訪れた区画の最初の頭数×1.25）
  visited = new Set<string>();
  private uid = 1;
  private rnd: () => number;
  private dayAcc = 0;
  history: { day: number; counts: Record<string, number> }[] = [];

  constructor(private region: Region, seed = 1) {
    this.rnd = mulberry(seed);
  }

  /** (x, z) のまわりの区画（3×3）で、まだ動物を置いていない区画に、生息密度ぶんの頭数を置く。 */
  ensureAround(x: number, z: number, avoid?: { x: number; z: number }) {
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const key = `${ci + di},${cj + dj}`;
      if (this.visited.has(key)) continue;
      this.visited.add(key);
      for (const sp of SPECIES) {
        const mean = sp.density * (CELL / 1000) ** 2 * HABITAT * (sp.temperament === 'shy' ? 0.5 + this.region.forest : 1);
        let n = Math.floor(mean) + (this.rnd() < mean % 1 ? 1 : 0);
        n = Math.min(MAX_PER_CELL, n);
        let placed = 0;
        for (let k = 0; k < n; k++) if (this.spawnIn((ci + di) * CELL, (cj + dj) * CELL, sp, avoid)) placed++;
        this.carrying.set(sp.id, (this.carrying.get(sp.id) ?? 0) + placed * 1.25);
      }
    }
  }

  private okAt(x: number, z: number) { return this.region.inBounds(x, z, 200) && !this.region.waterAt(x, z) && this.region.slopeAt(x, z) < 0.8; }

  private spawnIn(x0: number, z0: number, sp: SpeciesDef, avoid?: { x: number; z: number }) {
    for (let t = 0; t < 30; t++) {
      const x = x0 + this.rnd() * CELL, z = z0 + this.rnd() * CELL;
      if (!this.okAt(x, z)) continue;
      if (avoid && Math.hypot(x - avoid.x, z - avoid.z) < 45) continue;
      return this.add(sp, x, z);
    }
    return null;
  }
  private add(sp: SpeciesDef, x: number, z: number) {
    const a: Animal = { uid: this.uid++, sp, x, z, heading: this.rnd() * 6.28, speed: 0, hp: sp.hp, state: 'graze', timer: this.rnd() * 5, angryUntil: 0, attackCd: 0, deadAt: 0, butchered: false };
    this.animals.push(a);
    return a;
  }
  private spawn(sp: SpeciesDef, near: { x: number; z: number }) {
    for (let t = 0; t < 30; t++) {
      const x = near.x + (this.rnd() - 0.5) * 20, z = near.z + (this.rnd() - 0.5) * 20;
      if (this.okAt(x, z)) return this.add(sp, x, z);
    }
    return null;
  }

  // 保存・再開
  save() { return { uid: this.uid, dayAcc: this.dayAcc, visited: [...this.visited], carrying: Object.fromEntries(this.carrying), animals: this.animals.map(a => ({ ...a, sp: a.sp.id })) }; }
  load(s: ReturnType<Ecology['save']>) {
    this.uid = s.uid; this.dayAcc = s.dayAcc; this.visited = new Set(s.visited); this.carrying = new Map(Object.entries(s.carrying));
    this.animals = s.animals.map(a => ({ ...a, sp: speciesById(a.sp) }));
  }

  living(spId?: string) { return this.animals.filter(a => a.state !== 'dead' && (!spId || a.sp.id === spId)); }
  counts() { const c: Record<string, number> = {}; for (const sp of SPECIES) c[sp.id] = this.living(sp.id).length; return c; }

  /** 人に気づく距離。 */
  detectRange(a: Animal, p: PlayerView, night: boolean) {
    let r = a.sp.alert;
    if (p.crouch) r *= 0.3;
    if (p.running) r *= 1.4;
    if (night) r *= 0.7;
    if (a.state === 'graze') r *= 0.7;
    // 背後（動物の向きから 120° 以上）にいると気づきにくい
    const toP = Math.atan2(p.z - a.z, p.x - a.x);
    const diff = Math.abs(((toP - a.heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (diff > Math.PI * 2 / 3) r *= 0.6; // diff は動物の正面からのずれ
    return r;
  }

  /** dt 秒（実時間）・dtMin 分（ゲーム内）だけ進める。now はゲーム内の時刻（分）。 */
  update(dt: number, dtMin: number, now: number, p: PlayerView, night: boolean): EcoEvent[] {
    const ev: EcoEvent[] = [];
    for (const a of this.animals) {
      if (a.state === 'dead') continue;
      if (Math.abs(a.x - p.x) > ACTIVE_RADIUS || Math.abs(a.z - p.z) > ACTIVE_RADIUS) continue;
      const dx = p.x - a.x, dz = p.z - a.z, d = Math.hypot(dx, dz);
      const sees = p.alive && d < this.detectRange(a, p, night);
      const hurtRatio = a.hp / a.sp.hp;
      a.attackCd = Math.max(0, a.attackCd - dt);
      const angry = now < a.angryUntil;
      // 状態の決定
      if (angry && p.alive && (a.sp.temperament !== 'shy')) a.state = 'charge';
      else if (sees) {
        if (a.sp.temperament === 'predator' && d < 5) { a.state = 'charge'; a.angryUntil = now + 6; }
        else a.state = a.sp.temperament === 'predator' && d > 12 ? 'alert' : 'flee';
      } else if (a.state === 'flee' && d < a.sp.alert * FLEE_STOP + 8) a.state = 'flee';
      else if (a.state === 'flee') { a.state = 'alert'; a.timer = 4 + this.rnd() * 4; } // 立ち止まって振り返る
      else if (a.state === 'alert' && a.sp.temperament === 'shy') { a.timer -= dt; if (a.timer <= 0) { a.state = 'graze'; a.timer = 3 + this.rnd() * 5; } }
      else if (a.state === 'alert' || a.state === 'charge') { a.state = 'wander'; a.timer = 3; }
      // 行動
      let target = 0;
      const stunned = (a.stunUntil ?? 0) > now;
      if (stunned) { target = 0; a.speed *= 0.5; }
      else if (a.state === 'flee') { a.heading = turn(a.heading, Math.atan2(-dz, -dx), dt * 4); target = a.sp.run * FLEE_FACTOR * (0.45 + 0.55 * hurtRatio); }
      else if (a.state === 'charge') {
        a.heading = turn(a.heading, Math.atan2(dz, dx), dt * 5); target = a.sp.run * 0.75;
        if (d < 1.5 && a.attackCd <= 0 && a.sp.attack) { a.attackCd = 1.6; ev.push({ type: 'attack', uid: a.uid, damage: a.sp.attack * (0.6 + this.rnd() * 0.6), sp: a.sp.id }); }
        if (d < 1.2) target = 0;
      } else if (a.state === 'alert') { a.heading = turn(a.heading, Math.atan2(dz, dx), dt * 3); target = 0; }
      else {
        a.timer -= dt;
        if (a.timer <= 0) {
          a.state = this.rnd() < 0.55 ? 'graze' : 'wander';
          a.timer = 3 + this.rnd() * 8;
          if (a.state === 'wander') a.heading += (this.rnd() - 0.5) * 2.4;
        }
        target = a.state === 'wander' ? a.sp.walk : 0;
      }
      a.speed += (target - a.speed) * Math.min(1, dt * 3);
      // 移動（水と地域の縁を避ける）
      const nx = a.x + Math.cos(a.heading) * a.speed * dt, nz = a.z + Math.sin(a.heading) * a.speed * dt;
      if (this.okAt(nx, nz)) { a.x = nx; a.z = nz; }
      else { a.heading += Math.PI * (0.6 + this.rnd() * 0.8); a.speed *= 0.3; }
    }
    // 1日ごと：出生（ロジスティック）、捕食、亡がらの分解
    this.dayAcc += dtMin / 1440;
    while (this.dayAcc >= 1) {
      this.dayAcc -= 1;
      ev.push(...this.daily(now));
    }
    return ev;
  }

  daily(now: number): EcoEvent[] {
    const ev: EcoEvent[] = [];
    const c = this.counts();
    for (const sp of SPECIES) {
      const n = c[sp.id], K = this.carrying.get(sp.id) ?? 1;
      if (n < 2) continue; // 1頭以下では増えない
      const expected = n * sp.birthsPerYear / 365 * Math.max(0, 1 - n / K);
      if (this.rnd() < expected) {
        const parent = this.living(sp.id)[Math.floor(this.rnd() * n)];
        const kid = this.spawn(sp, parent);
        if (kid) ev.push({ type: 'born', uid: kid.uid, sp: sp.id });
      }
    }
    // オオヤマネコはウサギを狩る（1頭あたり2日に1回ほど）
    for (const lynx of this.living('lynx')) {
      const prey = this.living('rabbit').filter(r => Math.hypot(r.x - lynx.x, r.z - lynx.z) < 1500);
      if (prey.length && this.rnd() < 0.5) {
        const r = prey[Math.floor(this.rnd() * prey.length)];
        r.state = 'dead'; r.hp = 0; r.deadAt = now; r.butchered = true; // 食べられた（肉は残らない）
        ev.push({ type: 'predation', uid: r.uid, sp: 'rabbit' });
      }
    }
    // 亡がら：ゲーム内2日で分解されて消える
    this.animals = this.animals.filter(a => {
      if (a.state === 'dead' && (a.butchered || now - a.deadAt > 2 * 1440)) { ev.push({ type: 'decay', uid: a.uid, sp: a.sp.id }); return false; }
      return true;
    });
    this.history.push({ day: this.history.length + 1, counts: this.counts() });
    return ev;
  }

  /** 攻撃を当てる。倒したら true。 */
  damage(a: Animal, amount: number, now: number) {
    if (a.state === 'dead') return false;
    a.hp -= amount;
    a.hitAt = now;
    if (a.hp <= 0) { a.hp = 0; a.state = 'dead'; a.speed = 0; a.deadAt = now; return true; }
    a.stunUntil = now + 1.2; // よろける
    if (a.sp.temperament !== 'shy') a.angryUntil = now + 20; else a.state = 'flee';
    return false;
  }

  nearest(x: number, z: number, maxD: number, filter: (a: Animal) => boolean) {
    let best: Animal | null = null, bd = maxD;
    for (const a of this.animals) { if (!filter(a)) continue; const d = Math.hypot(a.x - x, a.z - z); if (d < bd) { bd = d; best = a; } }
    return best;
  }
}

function turn(h: number, target: number, k: number) {
  let d = ((target - h + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  return h + Math.max(-k, Math.min(k, d));
}
export { speciesById };
