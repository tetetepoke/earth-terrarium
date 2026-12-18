// 牧畜（G2-6）。描画・DOM なし（テストできる計算だけ）。
// - 動物の種類ごとのプログラムは書かない。捕まえられるか・何を食べるか・どれだけ増えるかは動物カタログ（tame・diet・birthsPerYear・class）から
// - 無から増やさない：囲いの動物は、囲いに入れたえさを毎日食べる。えさが無い日が3日続くと逃げる。子は出生率どおりにしか生まれない。
//   卵は、えさを食べた鳥がたまに産むだけ
// - 人になれる（tame）：えさをもらうたびに少しずつ上がる。囲いで生まれた子は親より人になれている（世代を重ねて家畜になっていく）
import type { Animal } from './ecology';
import { ITEMS, type ItemId } from './data';
import type { SpeciesDef } from './catalog';

/** 囲い：半径 m・入れられる頭数 */
export const PEN = { r: 3.2, capacity: 6 };
/** 捕まえられる体の大きさの上限 kg（ひもで引いて歩ける大きさの目安） */
export const CAPTURE_MAX_KG = 120;
/** ひもを手に持って投げて捕まえられる距離 m（輪にしたひもを投げる） */
export const CAPTURE_LASSO_M = 5;
/**
 * わな（くくりわな）：ひもの輪を獣道に仕掛ける。1時間ごとに、まわり 120 m にいる、捕まえられる 60 kg 以下の野生の動物
 * 1頭あたり 4% の確率でかかる（合わせて 1時間 40% まで。ゲーム用の近似）。かかった動物は 2日たつと抜けて逃げる
 */
export const TRAP = { r: 120, maxKg: 60, perAnimalHour: 0.04, maxHour: 0.4, escapeMin: 2 * 1440 };
/** 鳥が1日に卵を産む確率（えさを食べた日。野生に近い鳥の産卵の目安。ゲーム用の近似） */
export const EGG_PER_DAY = 0.3;
/** 飼われて増えるときの出生の倍率（えさが十分で捕食者がいない分。ゲーム用の近似） */
export const CAPTIVE_BIRTH = 1.5;
/**
 * ゲームの時間に合わせる倍率（畑の作物の日数を実際より短くしているのと同じ考え方）。
 * ゲームの1日は約24分なので、実際の出生率のままだと子が生まれるまで何時間も遊ぶ必要がある。2026-12-18
 */
export const BREED_GAME_SPEED = 10;

export interface Kept {
  /** 入れている囲いの建物ID（null は連れて歩いている） */
  pen: number | null;
  /** 人になれている度合い 0〜1（0.8 以上で「家畜」） */
  tame: number;
  /** えさを食べられなかった日数 */
  hunger: number;
  /** 何世代目か（捕まえた個体が 1） */
  gen: number;
}

const PLANT_FOODS = () => Object.values(ITEMS).filter(it => it.category === 'food' && it.id !== 'water_bark' && it.id !== 'raw_meat' && it.id !== 'egg').map(it => it.id);
/** その種が食べるえさ（食性から。順に好む） */
export function fodderFor(sp: SpeciesDef): ItemId[] {
  switch (sp.diet) {
    case 'grazer': return ['dry_grass', 'leaves', 'amaranth'];
    case 'browser': case 'herbivore': return ['leaves', 'amaranth', 'dry_grass', ...PLANT_FOODS()];
    case 'frugivore': return [...PLANT_FOODS(), 'leaves'];
    case 'omnivore': return [...PLANT_FOODS(), 'leaves', 'dry_grass'];
    default: return [];
  }
}
/** 1日に食べるえさの数（体重から。1個＝ひとつかみ） */
export const dailyFodder = (sp: SpeciesDef) => sp.massKg >= 150 ? 3 : sp.massKg >= 40 ? 2 : 1;

export interface TrapLike { id: number; x: number; z: number }
/** 1時間ぶん：わなに動物がかかる。かかった動物は trapped にわなの ID が入り、わなの所で動けなくなる */
export function trapHour(traps: TrapLike[], animals: Animal[], now: number, rnd: () => number): { trap: number; uid: number; sp: string }[] {
  const out: { trap: number; uid: number; sp: string }[] = [];
  for (const a of animals) if (a.trapped !== undefined && now - (a.trappedAt ?? now) >= TRAP.escapeMin) { a.trapped = undefined; a.state = 'flee'; a.timer = 5; }   // 2日たつと抜けて逃げる
  for (const t of traps) {
    if (animals.some(a => a.trapped === t.id && a.state !== 'dead')) continue;
    const near = animals.filter(a => a.state !== 'dead' && !a.kept && a.trapped === undefined && capturable(a.sp) && a.sp.massKg <= TRAP.maxKg && Math.hypot(a.x - t.x, a.z - t.z) <= TRAP.r);
    if (!near.length || rnd() >= Math.min(TRAP.maxHour, near.length * TRAP.perAnimalHour)) continue;
    const a = near[Math.floor(rnd() * near.length)];
    a.trapped = t.id; a.trappedAt = now; a.x = t.x + 0.4; a.z = t.z; a.state = 'graze'; a.speed = 0;
    out.push({ trap: t.id, uid: a.uid, sp: a.sp.id });
  }
  return out;
}

/** 捕まえられる種か（人になれる見込みがあり、ひもで引ける大きさで、えさで飼える食性） */
export function capturable(sp: SpeciesDef) {
  return sp.tame > 0 && sp.huntable && sp.massKg <= CAPTURE_MAX_KG && fodderFor(sp).length > 0;
}
/** いま捕まえられる状態か（弱っている・よろけている、または、しゃがんでそっと近づき、まだ気づかれていない） */
export function weakEnough(a: Animal, now: number, sneaking = false) {
  if (a.state === 'dead' || a.kept) return false;
  return (a.stunUntil ?? 0) > now || a.hp <= a.sp.hp * 0.6 || (sneaking && (a.state === 'graze' || a.state === 'wander'));
}
export function tameLabel(t: number) { return t >= 0.8 ? '家畜（よくなれている）' : t >= 0.5 ? '人になれてきた' : t >= 0.25 ? '少しなれた' : 'まだ警戒している'; }

export interface PenLike { id: number; x: number; z: number; items?: [ItemId, number][] }
export interface PenEvent { type: 'ate' | 'hungry' | 'escaped' | 'born' | 'egg'; uid: number; pen: number; sp: string }

function take(pen: PenLike, ids: ItemId[], n: number) {
  let got = 0;
  for (const id of ids) {
    const e = pen.items?.find(x => x[0] === id); if (!e) continue;
    const t = Math.min(e[1], n - got); e[1] -= t; got += t;
    if (got >= n) break;
  }
  if (pen.items) pen.items = pen.items.filter(x => x[1] > 0);
  return got;
}
function put(pen: PenLike, id: ItemId, n: number) { pen.items = pen.items ?? []; const e = pen.items.find(x => x[0] === id); if (e) e[1] += n; else pen.items.push([id, n]); }

/** 囲いのえさが、入っている動物の何日分あるか */
export function fodderDays(pen: PenLike, animals: Animal[]) {
  const inPen = animals.filter(a => a.kept?.pen === pen.id && a.state !== 'dead');
  if (!inPen.length) return Infinity;
  let need = 0, have = 0;
  const ok = new Set<ItemId>();
  for (const a of inPen) { need += dailyFodder(a.sp); for (const id of fodderFor(a.sp)) ok.add(id); }
  for (const [id, n] of pen.items ?? []) if (ok.has(id)) have += n;
  return have / need;
}

/**
 * 1日ぶん：えさ・人なれ・卵・逃げる・子が生まれる。
 * spawn は子を置く（ecology に足す）関数。rnd は乱数。
 */
export function penDay(pens: PenLike[], animals: Animal[], rnd: () => number, spawn: (sp: SpeciesDef, x: number, z: number) => Animal | null): PenEvent[] {
  const ev: PenEvent[] = [];
  for (const pen of pens) {
    const inPen = animals.filter(a => a.kept?.pen === pen.id && a.state !== 'dead');
    const fed: Animal[] = [];
    for (const a of inPen) {
      const k = a.kept!, need = dailyFodder(a.sp);
      if (take(pen, fodderFor(a.sp), need) >= need) {
        k.hunger = 0; k.tame = Math.min(1, k.tame + 0.03); fed.push(a); ev.push({ type: 'ate', uid: a.uid, pen: pen.id, sp: a.sp.id });
        if (a.sp.cls === 'bird' && rnd() < EGG_PER_DAY) { put(pen, 'egg', 1); ev.push({ type: 'egg', uid: a.uid, pen: pen.id, sp: a.sp.id }); }
      } else {
        k.hunger++;
        ev.push({ type: 'hungry', uid: a.uid, pen: pen.id, sp: a.sp.id });
        // 3日えさが無いと、柵のすき間から逃げる（よくなれた家畜は5日）
        if (k.hunger >= (k.tame >= 0.8 ? 5 : 3)) {
          a.kept = undefined; a.state = 'flee'; a.x = pen.x + PEN.r + 2; a.z = pen.z; a.timer = 5;
          ev.push({ type: 'escaped', uid: a.uid, pen: pen.id, sp: a.sp.id });
        }
      }
    }
    // 子：えさを食べた同じ種が2頭以上いて、囲いに空きがあるとき。出生率は種の値どおり（飼われている分だけ少し多い）
    const bySp = new Map<SpeciesDef, Animal[]>();
    for (const a of fed) { if (!bySp.has(a.sp)) bySp.set(a.sp, []); bySp.get(a.sp)!.push(a); }
    let count = animals.filter(a => a.kept?.pen === pen.id && a.state !== 'dead').length;
    for (const [sp, list] of bySp) {
      if (list.length < 2 || count >= PEN.capacity) continue;
      if (rnd() < list.length / 2 * sp.birthsPerYear / 365 * CAPTIVE_BIRTH * BREED_GAME_SPEED) {
        const kid = spawn(sp, pen.x + (rnd() - 0.5) * 2, pen.z + (rnd() - 0.5) * 2);
        if (kid) {
          const t = list.reduce((s, a) => s + a.kept!.tame, 0) / list.length, gen = Math.max(...list.map(a => a.kept!.gen));
          kid.kept = { pen: pen.id, tame: Math.min(1, t + 0.1), hunger: 0, gen: gen + 1 };
          count++;
          ev.push({ type: 'born', uid: kid.uid, pen: pen.id, sp: sp.id });
        }
      }
    }
  }
  return ev;
}

/** 飼っている動物の動き：連れて歩く動物はあなたの後ろへ、囲いの動物は囲いの中を歩く */
export function stepKept(animals: Animal[], pens: PenLike[], player: { x: number; z: number; facing: number }, dt: number, rnd: () => number) {
  for (const a of animals) {
    const k = a.kept; if (!k || a.state === 'dead') continue;
    let tx: number, tz: number, sp: number;
    if (k.pen === null) {
      tx = player.x - Math.sin(player.facing) * 2.5; tz = player.z - Math.cos(player.facing) * 2.5;
      const d = Math.hypot(tx - a.x, tz - a.z); sp = d > 30 ? 8 : d > 4 ? 3 : d > 1 ? 1.2 : 0;
      if (d > 60) { a.x = tx; a.z = tz; }
    } else {
      const pen = pens.find(p => p.id === k.pen);
      if (!pen) { k.pen = null; continue; }
      a.timer -= dt;
      if (a.timer <= 0 || a.tx === undefined) { const r = rnd() * (PEN.r - 0.8), t = rnd() * Math.PI * 2; a.tx = pen.x + Math.cos(t) * r; a.tz = pen.z + Math.sin(t) * r; a.timer = 3 + rnd() * 6; }
      tx = a.tx; tz = a.tz!; sp = Math.min(0.6, a.sp.walk);
    }
    const dx = tx - a.x, dz = tz - a.z, d = Math.hypot(dx, dz);
    if (d > 0.3 && sp > 0) { const s = Math.min(d, sp * dt); a.x += dx / d * s; a.z += dz / d * s; a.heading = Math.atan2(dz, dx); a.speed = sp; a.state = 'wander'; }
    else { a.speed = 0; a.state = 'graze'; }
  }
}
