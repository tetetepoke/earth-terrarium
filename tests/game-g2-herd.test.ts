// G2-5 農業（植物カタログの作物）・G2-6 牧畜のテスト（描画なし）。食べ物・動物が無から増えないことも確かめる。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { CROPS, growCrop, type Crop } from '../src/game/village';
import { PEN, capturable, fodderFor, penDay, weakEnough } from '../src/game/livestock';
import { speciesById } from '../src/game/catalog';
import { PCELL, type Person } from '../src/game/people';
import type { Animal } from '../src/game/ecology';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);
type G = { placeStructure(k: string, x: number, z: number, r: number): void };
const put = (g: Game, kind: string, dx = 1.5, dz = 0) => { (g as unknown as G).placeStructure(kind, g.player.x + dx, g.player.z + dz, 0); return g.placed[g.placed.length - 1]; };
const step = (g: Game, secs: number, dt = 0.1) => { for (let t = 0; t < secs; t += dt) g.step(dt); };
/** 野生の動物を1頭、主人公の前に連れてきて弱らせる */
function weakAnimal(g: Game, sp: string): Animal {
  const a = g.eco.living(sp)[0]; a.x = g.player.x + 1.5; a.z = g.player.z; a.hp = a.sp.hp * 0.5; return a;
}

describe('農業（植物カタログの作物）', () => {
  it('作物は植物カタログの crop から作る。この土地で育つ物だけ植えられる', () => {
    expect(Object.keys(CROPS)).toEqual(expect.arrayContaining(['berry', 'walnut', 'fig', 'yam', 'amaranth', 'enset', 'nettle']));
    const g = newGame(), f = put(g, 'farm');
    expect(g.cropSuit('walnut', f.x, f.z)).toBe(0);           // クルミはこの気候で育たない
    expect(g.cropSuit('yam', f.x, f.z)).toBeGreaterThan(0);
    g.inv.add('walnut', 3);
    expect(g.plant(f, 'walnut')).toBe(false); expect(g.inv.count('walnut')).toBe(3);
    g.inv.add('amaranth', 2);
    expect(g.plant(f, 'amaranth')).toBe(true); expect(g.inv.count('amaranth')).toBe(0);
    // 植える候補：持っている物と、この土地で育つ物（クルミは「育たない」と出る）
    const acts = g.actions().filter(a => a.id.startsWith('plant_'));
    void acts;
  });
  it('気候が合わない（climate=0）と育たず、ぎりぎり（0.2）だとゆっくり育つ', () => {
    const a: Crop = { kind: 'amaranth', growth: 0, moist: 1 }, b: Crop = { kind: 'amaranth', growth: 0, moist: 1 }, c: Crop = { kind: 'amaranth', growth: 0, moist: 1 };
    for (let m = 0; m < 1440; m += 10) { growCrop(a, 10, 22, true, 1); growCrop(b, 10, 22, true, 0.2); growCrop(c, 10, 22, true, 0); }
    expect(c.growth).toBe(0); expect(b.growth).toBeLessThan(a.growth); expect(b.growth).toBeGreaterThan(0);
  });
  it('収穫できるのは植えた物の決まった数（ヤム1個 → 4個）。畑は空に戻る', () => {
    const g = newGame(), f = put(g, 'farm');
    g.inv.add('wild_yam', 1); expect(g.plant(f, 'yam')).toBe(true);
    f.crop!.growth = 1;
    expect(g.harvest(f)).toBe(CROPS.yam.yieldN); expect(g.inv.count('wild_yam')).toBe(4); expect(f.crop).toBeUndefined();
  });
});

describe('牧畜', () => {
  it('捕まえられる種はカタログの値から（人になれる・120 kg 以下・えさで飼える食性）', () => {
    expect(capturable(speciesById('bushpig')!)).toBe(true);
    expect(capturable(speciesById('guineafowl')!)).toBe(true);
    expect(capturable(speciesById('elephant')!)).toBe(false);   // 大きすぎる
    expect(capturable(speciesById('leopard')!)).toBe(false);    // 人になれない肉食
    expect(capturable(speciesById('pangolin')!)).toBe(false);   // アリを食べる（えさで飼えない）
    expect(fodderFor(speciesById('bushbuck')!)).toContain('leaves');
  });
  it('弱った動物を、ひもで捕まえる → 連れて歩く → 囲いに入れる。野生の数・狩りの対象から外れる', () => {
    const g = newGame(), a = weakAnimal(g, 'bushpig');
    const wild0 = g.eco.living('bushpig').length;
    expect(weakEnough(a, g.now)).toBe(true);
    g.targetUid = a.uid;
    expect(g.actions().find(x => x.id === 'capture')?.disabled).toBeTruthy();   // ひもが無い
    g.inv.add('cord', 1);
    const cap = g.actions().find(x => x.id === 'capture')!; expect(cap.disabled).toBeFalsy(); cap.run();
    expect(a.kept).toBeTruthy(); expect(g.inv.count('cord')).toBe(0);
    expect(g.eco.living('bushpig').length).toBe(wild0 - 1);
    // 連れて歩く：主人公が歩くと後ろについてくる
    g.player.x += 20; step(g, 15);
    expect(Math.hypot(a.x - g.player.x, a.z - g.player.z)).toBeLessThan(5);
    expect(g.target()?.uid).not.toBe(a.uid);
    // 囲いに入れる
    const pen = put(g, 'pen', 4, 0); g.player.x = pen.x - 2; g.player.z = pen.z;
    const pin = g.actions().find(x => x.id === 'penin')!; pin.run();
    expect(a.kept!.pen).toBe(pen.id);
    step(g, 30);
    expect(Math.hypot(a.x - pen.x, a.z - pen.z)).toBeLessThanOrEqual(PEN.r);
  });
  it('えさ：毎日えさを食べてなれていく。えさが3日無いと逃げる（無から食べ物は出ない）', () => {
    const g = newGame(), pen = put(g, 'pen', 4, 0);
    const a = weakAnimal(g, 'bushbuck'); a.kept = { pen: pen.id, tame: 0.1, hunger: 0, gen: 1 };
    pen.items = [['leaves', 4]];
    const ev1 = penDay([pen], g.eco.animals, () => 0.5, () => null);
    expect(ev1.some(e => e.type === 'ate')).toBe(true); expect(pen.items).toEqual([['leaves', 2]]);   // 40 kg なので1日2個
    expect(a.kept!.tame).toBeCloseTo(0.13);
    penDay([pen], g.eco.animals, () => 0.5, () => null);
    expect(pen.items).toEqual([]);
    for (let d = 0; d < 3; d++) penDay([pen], g.eco.animals, () => 0.5, () => null);
    expect(a.kept).toBeUndefined();   // 逃げた
    expect(g.eco.living('bushbuck')).toContain(a);
  });
  it('えさを食べた同じ種が2頭いると、出生率どおりに子が生まれ、子は親よりなれている。鳥は卵を産む', () => {
    const g = newGame(), pen = put(g, 'pen', 4, 0);
    const birds = g.eco.living('guineafowl').slice(0, 2);
    for (const b of birds) b.kept = { pen: pen.id, tame: 0.4, hunger: 0, gen: 1 };
    pen.items = [['amaranth', 9999]];
    let born = 0, eggs = 0;
    for (let d = 0; d < 200; d++) for (const e of penDay([pen], g.eco.animals, g.rnd, (sp, x, z) => g.eco.spawnAt(sp, x, z))) { if (e.type === 'born') born++; if (e.type === 'egg') eggs++; }
    const inPen = g.kept(pen.id);
    expect(born).toBeGreaterThan(0); expect(inPen.length).toBe(2 + born); expect(inPen.length).toBeLessThanOrEqual(PEN.capacity);
    const kid = inPen.find(a => a.kept!.gen > 1)!; expect(kid.kept!.tame).toBeGreaterThan(0.4);
    expect(eggs).toBeGreaterThan(20);
    expect(pen.items!.find(x => x[0] === 'egg')![1]).toBe(eggs);
  });
  it('卵を集める・1頭解体する（肉が取れ、囲いの数が減る）', () => {
    const g = newGame(), pen = put(g, 'pen', 4, 0);
    for (const b of g.eco.living('bushpig').slice(0, 2)) { b.kept = { pen: pen.id, tame: 0.5, hunger: 0, gen: 1 }; b.x = pen.x; b.z = pen.z; }
    pen.items = [['egg', 3]];
    g.player.x = pen.x - 2; g.player.z = pen.z;
    g.actions().find(x => x.id === 'eggs')!.run(); expect(g.inv.count('egg')).toBe(3);
    g.inv.add('flake', 1);
    g.actions().find(x => x.id === 'slaughter')!.run();
    expect(g.kept(pen.id).length).toBe(1); expect(g.inv.count('raw_meat')).toBeGreaterThan(0);
  });
  it('飼っている動物はセーブして再開すると戻る', () => {
    const g = newGame(), pen = put(g, 'pen', 4, 0), a = weakAnimal(g, 'bushpig');
    a.kept = { pen: pen.id, tame: 0.6, hunger: 1, gen: 2 };
    const h = newGame(); expect(h.load(JSON.parse(JSON.stringify(g.save())))).toBe(true);
    const b = h.eco.animals.find(x => x.uid === a.uid)!; expect(b.kept).toEqual(a.kept);
  });
  it('牧畜の係：物置のえさを囲いに入れ、卵を物置に運ぶ（物置のえさが減った分だけ）', () => {
    const g = newGame();
    for (let k = 0; k < 40 && !g.people.living().length; k++) g.people.ensureAround(g.player.x + k * PCELL, g.player.z);
    const p: Person = g.people.living()[0]; p.x = g.player.x + 2; p.z = g.player.z; p.homeX = p.x; p.homeZ = p.z; p.role = 'follow';
    put(g, 'shelter', 6); g.foundVillage('里'); const box = put(g, 'storage', -3, 3); const pen = put(g, 'pen', 4, -8);
    for (const b of g.eco.living('bushbuck').slice(0, 2)) { b.kept = { pen: pen.id, tame: 0.3, hunger: 0, gen: 1 }; b.x = pen.x; b.z = pen.z; }
    box.items = [['leaves', 20]]; pen.items = [['egg', 2]];
    g.command(p, 'resident', 'herd'); p.kcal = 2400;
    step(g, 90, 0.2);
    const inPen = pen.items!.find(x => x[0] === 'leaves')?.[1] ?? 0, inBox = box.items!.find(x => x[0] === 'leaves')?.[1] ?? 0;
    expect(inPen).toBeGreaterThan(0); expect(inPen + inBox).toBe(20);
    expect(pen.items!.find(x => x[0] === 'egg')).toBeUndefined();
    expect((box.items!.find(x => x[0] === 'egg')?.[1] ?? 0) + (p.bag.find(x => x[0] === 'egg')?.[1] ?? 0)).toBe(2);
  });
});

describe('捕まえ方（2026-12-18 の修正）', () => {
  it('ひもを手に持てる。持つと 5 m まで投げて捕まえられ、攻撃のボタンは出ない', () => {
    const g = newGame(); g.inv.add('cord', 2);
    g.equip('cord'); expect(g.held()).toBe('cord');
    const a = g.eco.living('bushpig')[0]; a.x = g.player.x + 4.5; a.z = g.player.z; a.hp = a.sp.hp * 0.5; g.targetUid = a.uid;
    const acts = g.actions();
    expect(acts.find(x => x.id === 'capture')?.disabled).toBeFalsy();
    expect(acts.some(x => x.id === 'attack')).toBe(false);
    acts.find(x => x.id === 'capture')!.run();
    expect(a.kept).toBeTruthy(); expect(g.inv.count('cord')).toBe(1);
  });
  it('ひもを作っても勝手に手に持たない', async () => {
    const g = newGame(); g.inv.add('fiber', 3); g.equip(null);
    const { RECIPES } = await import('../src/game/data');
    expect(g.craft(RECIPES.find(r => r.id === 'cord')!)).toBe(true); expect(g.inv.count('cord')).toBe(1); expect(g.held()).toBeNull();
  });
  it('わな：近くの捕まえられる動物がかかる → 連れて帰る（ひもは減らない）。2日で抜けて逃げる', async () => {
    const { trapHour, TRAP } = await import('../src/game/livestock');
    const g = newGame(), t = put(g, 'trap', 3, 0);
    const a = g.eco.living('blueduiker')[0]; a.x = t.x + 30; a.z = t.z;
    let caught = null as null | Animal;
    for (let h = 0; h < 200 && !caught; h++) { trapHour([t], g.eco.animals, h * 60, g.rnd); caught = g.eco.animals.find(x => x.trapped === t.id) ?? null; }
    expect(caught).toBeTruthy(); expect(caught!.sp.massKg).toBeLessThanOrEqual(TRAP.maxKg);
    expect(g.eco.living()).not.toContain(caught);
    g.player.x = t.x - 1.5; g.player.z = t.z;
    const cord0 = g.inv.count('cord');
    g.actions().find(x => x.id === 'trapTake')!.run();
    expect(caught!.kept).toBeTruthy(); expect(caught!.trapped).toBeUndefined(); expect(g.inv.count('cord')).toBe(cord0);
    // 抜けて逃げる
    const b = g.eco.living('blueduiker')[0]; b.trapped = t.id; b.trappedAt = 0;
    trapHour([t], g.eco.animals, TRAP.escapeMin + 60, () => 0.99);
    expect(b.trapped).toBeUndefined();
  });
});
