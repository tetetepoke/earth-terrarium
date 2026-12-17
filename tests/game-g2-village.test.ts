// G2-2：集落・畑・作業台のテスト（描画なし）。食べ物や資材が無から増えないことも確かめる。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { RECIPES } from '../src/game/data';
import { CROPS, growCrop, tempFactor, villageStage, cleanVillageName, VILLAGE_R, type Crop } from '../src/game/village';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = () => new Game(env, regionFromBuffers(env, H, WR), 1);
type G = { placeStructure(k: string, x: number, z: number, r: number): void };
const put = (g: Game, kind: string, dx = 1.5, dz = 0) => { (g as unknown as G).placeStructure(kind, g.player.x + dx, g.player.z + dz, 0); return g.placed[g.placed.length - 1]; };

describe('畑の育ち方', () => {
  it('気温：5 ℃以下と 38 ℃以上は育たない、15〜28 ℃がいちばん', () => {
    expect(tempFactor(0)).toBe(0); expect(tempFactor(10)).toBeCloseTo(0.5); expect(tempFactor(20)).toBe(1); expect(tempFactor(33)).toBeCloseTo(0.5); expect(tempFactor(40)).toBe(0);
  });
  it('暖かく湿っていれば、ベリーは約3日で実る', () => {
    const c: Crop = { kind: 'berry', growth: 0, moist: 1 };
    for (let m = 0; m < 3 * 1440; m += 10) growCrop(c, 10, 20, true);
    expect(c.growth).toBe(1);
  });
  it('雨が降らず水もやらないと、乾いてほとんど育たない', () => {
    const wet: Crop = { kind: 'berry', growth: 0, moist: 1 }, dry: Crop = { kind: 'berry', growth: 0, moist: 1 };
    for (let m = 0; m < 3 * 1440; m += 10) { growCrop(wet, 10, 20, m % 1440 < 60); growCrop(dry, 10, 20, false); }
    expect(dry.moist).toBe(0); expect(dry.growth).toBeLessThan(0.75); expect(wet.growth).toBe(1);
  });
  it('寒いと育たない', () => {
    const c: Crop = { kind: 'walnut', growth: 0, moist: 1 };
    for (let m = 0; m < 5 * 1440; m += 10) growCrop(c, 10, 2, true);
    expect(c.growth).toBe(0);
  });
});

describe('畑と作業台（ゲームの中）', () => {
  it('畑と作業台のレシピがあり、建てるには素材を使う', () => {
    expect(RECIPES.find(r => r.id === 'farm')).toMatchObject({ place: true });
    expect(RECIPES.find(r => r.id === 'workbench')).toMatchObject({ place: true });
  });
  it('植える：種の分だけ持ち物から減り、足りなければ植えられない', () => {
    const g = newGame(), f = put(g, 'farm');
    g.inv.add('berries', 3);
    expect(g.plant(f, 'berry')).toBe(false); expect(g.inv.count('berries')).toBe(3);
    g.inv.add('berries', 4);
    expect(g.plant(f, 'berry')).toBe(true); expect(g.inv.count('berries')).toBe(7 - CROPS.berry.seedN); expect(f.crop?.kind).toBe('berry');
    expect(g.plant(f, 'berry')).toBe(false);   // もう植えてある
  });
  it('育ちきるまで収穫できず、育つと決まった数だけ取れて畑は空に戻る', () => {
    const g = newGame(), f = put(g, 'farm');
    g.inv.add('berries', 5); g.plant(f, 'berry');
    expect(g.harvest(f)).toBe(0);
    f.crop!.growth = 1;
    const before = g.inv.count('berries');
    expect(g.harvest(f)).toBe(CROPS.berry.yieldN);
    expect(g.inv.count('berries')).toBe(before + CROPS.berry.yieldN); expect(f.crop).toBeUndefined();
    expect(g.harvest(f)).toBe(0);   // 二度は取れない
  });
  it('ゲームの時間が進むと畑が育つ（眠っている間も）', () => {
    const g = newGame(), f = put(g, 'farm');
    g.inv.add('wild_yam', 1); expect(g.plant(f, 'yam')).toBe(true);
    const g0 = f.crop!.growth;
    g.step(0, 600, 'rest');
    expect(f.crop!.growth).toBeGreaterThanOrEqual(g0);
  });
  it('作業台の近くで道具を作ると時間が6割になる', () => {
    const r = RECIPES.find(x => x.id === 'cord')!;
    const a = newGame(); for (const [k, n] of Object.entries(r.need)) a.inv.add(k as never, (n as number) * 2);
    const t0 = a.now; a.craft(r); const plain = a.now - t0;
    const b = newGame(); put(b, 'workbench'); for (const [k, n] of Object.entries(r.need)) b.inv.add(k as never, (n as number) * 2);
    const t1 = b.now; b.craft(r); const bench = b.now - t1;
    expect(bench).toBe(Math.max(1, Math.round(plain * 0.6)));
  });
});

describe('集落', () => {
  it('家が無いと集落はつくれない。名前は1〜16文字', () => {
    const g = newGame();
    expect(g.foundVillage('アーチ村')).toBeTruthy(); expect(g.village).toBeNull();
    put(g, 'shelter', 6);
    expect(g.foundVillage('   ')).toBeTruthy();
    expect(g.foundVillage('アーチ村')).toBeNull();
    expect(g.village).toMatchObject({ name: 'アーチ村', r: VILLAGE_R });
    expect(g.renameVillage('あ'.repeat(17))).toBeTruthy(); expect(g.renameVillage('<b>森の里</b>')).toBeNull(); expect(g.village!.name).toBe('b森の里/b');
    expect(cleanVillageName('')).toBeNull();
  });
  it('在庫は集落の中の物置にある物だけを数える（持ち物・外の物置は数えない）', () => {
    const g = newGame(); put(g, 'shelter', 6); g.foundVillage('里');
    const inBox = put(g, 'storage', 3), outBox = put(g, 'storage', 300);
    inBox.items = [['berries', 10], ['branch', 4]]; outBox.items = [['berries', 99]];
    g.inv.add('walnut', 5);
    const info = g.villageInfo()!;
    expect(Object.fromEntries(info.stock)).toEqual({ berries: 10, branch: 4 });
    expect(info.kcal).toBeCloseTo(450);
    expect(info.builds.storage).toBe(1); expect(info.builds.shelter).toBe(1);
  });
  it('発展の段階：建物が増えると「小さな集落」、その先は仲間が必要', () => {
    expect(villageStage(1, 0).name).toBe('キャンプ');
    expect(villageStage(1, 5).name).toBe('小さな集落');
    const s = villageStage(1, 20); expect(s.name).toBe('小さな集落'); expect(s.next!.needPop).toBe(2);
    expect(villageStage(3, 8).name).toBe('集落');
  });
  it('集落・畑の作物はセーブして再開すると戻る。古いセーブ・おかしな値も読める', () => {
    const g = newGame(); put(g, 'shelter', 6); g.foundVillage('川辺の里');
    const f = put(g, 'farm', -4); g.inv.add('berries', 5); g.plant(f, 'berry'); f.crop!.growth = 0.4;
    const data = JSON.parse(JSON.stringify(g.save()));
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.village).toEqual(g.village);
    expect(h.placed.find(p => p.id === f.id)!.crop).toEqual(f.crop);
    const old = JSON.parse(JSON.stringify(data)); delete old.village;
    const k = newGame(); expect(k.load(old)).toBe(true); expect(k.village).toBeNull();
    const bad = JSON.parse(JSON.stringify(data)); bad.village = { name: '', x: 'a' }; bad.placed.find((p: { id: number }) => p.id === f.id).crop.kind = 'tomato';
    const m = newGame(); expect(m.load(bad)).toBe(true); expect(m.village).toBeNull(); expect(m.placed.find(p => p.id === f.id)!.crop).toBeUndefined();
    // G2-2 のセーブは作物の名前が食材の名前（berries）だった → ベリーの低木（berry）として読む
    const g22 = JSON.parse(JSON.stringify(data)); g22.placed.find((p: { id: number }) => p.id === f.id).crop.kind = 'berries';
    const q = newGame(); expect(q.load(g22)).toBe(true); expect(q.placed.find(p => p.id === f.id)!.crop!.kind).toBe('berry');
  });
});

describe('持ち物の重さ（2026-12-17：上限をなくした）', () => {
  it('重くても持てる（25 kg を超えても拾える）。重さは速さと息にだけ効く', () => {
    const g = newGame();
    expect(g.inv.add('stone', 200)).toBe(200);
    expect(g.inv.mass()).toBeGreaterThan(25);
    expect(g.inv.add('berries', 5)).toBe(5);
  });
});

describe('集落の手順ガイド', () => {
  it('家（簡易住居）があって集落が無いと、集落をつくる案内が出て、作ると消える', () => {
    const g = newGame();
    const P = g.player;
    g.placeStructure('shelter', P.x, P.z + 7, 0);
    expect(g.map.home).toBeTruthy();
    expect(g.hint()).toContain('集落');
    g.foundVillage('テスト村');
    expect(g.hint()).not.toContain('集落・仲間');
  });
});
