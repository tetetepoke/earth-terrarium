// Phase G1（先行プレイ版）：ゲームの状態だけのテスト（描画なし）。科学エンジンには触れない。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { Body } from '../src/game/survival';
import { RECIPES, SPECIES, ITEMS } from '../src/game/data';
import { recipeById } from '../src/game/inventory';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);
const walkTo = (g: Game, x: number, z: number) => { g.player.x = x; g.player.z = z; g.player.y = g.region.heightAt(x, z); };

describe('G1 環境スナップショットと地域', () => {
  it('スナップショットは科学エンジンのプリセットから作られ、自然発生でないことを明記している', () => {
    expect(env.preset.id).toBe('modern');
    expect(env.note).toContain('自然に発生した結果ではない');
    expect(env.surfaceTemperatureC).toBeGreaterThan(5);
  });
  it('フィールドは科学エンジンの地域の地形（generateRegion）そのもの：海・川・陸がある', () => {
    expect((env as any).region.source).toContain('generateRegion');
    const g = newGame(); const r = g.region;
    let sea = 0, river = 0; for (const v of r.waterRock) { if ((v & 3) === 1) sea++; if ((v & 3) === 3) river++; }
    expect(sea).toBeGreaterThan(1000); expect(river).toBeGreaterThan(100);
    // 格子の点では、読み込んだ高さが科学エンジンの値（0.25 m 単位）と一致する
    expect(r.heightAt(0, 0)).toBeCloseTo(r.gridHeight(r.half, r.half), 5);
  });
  it('降り立つ場所は川（真水）のそばの乾いた陸で、まわりに木・石・繊維がある', () => {
    const g = newGame(); const { region } = g;
    expect(region.waterAt(region.spawn.x, region.spawn.z)).toBeNull();
    expect(region.nearWater(region.spawn.x, region.spawn.z, region.step * 1.3)).toBe('river');
    const kinds = new Set(region.nodesNear(region.spawn.x, region.spawn.z, 400).map(n => n.kind));
    for (const k of ['tree', 'bush', 'nettle', 'grass', 'stone', 'flint']) expect(kinds.has(k as never), k).toBe(true);
  });
  it('同じ種なら同じ資源の配置になる（区画ごとに必要な時だけ作る）', () => {
    const a = newGame(), b = newGame();
    const na = a.region.nodesNear(100, 100, 300), nb = b.region.nodesNear(100, 100, 300);
    expect(na.length).toBe(nb.length); expect(na[3]?.x).toBe(nb[3]?.x);
  });
  it('保存して再開すると、位置・持ち物・体・動物が戻る', () => {
    const g = newGame(); g.inv.add('stone', 3); g.player.x += 20; g.body.kcal = 900;
    const n = g.region.nodesNear(g.player.x, g.player.z, 200).find(o => o.kind === 'bush')!; g.gather(n);
    const data = JSON.parse(JSON.stringify(g.save()));
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.player.x).toBe(g.player.x); expect(h.inv.count('stone')).toBe(3); expect(h.body.kcal).toBeCloseTo(g.body.kcal, 5);
    expect(h.eco.animals.length).toBe(g.eco.animals.length);
    expect(h.region.nodesNear(n.x, n.z, 1).find(o => o.id === n.id)!.stock.berries).toBe(n.stock.berries);
  });
});

describe('G1 体', () => {
  it('食べなければエネルギーが減り、やがて飢えで体力を失う', () => {
    const b = new Body();
    const env0 = { airC: 24, wet: false, fireHeat: 0, bed: false, shelter: false, hide: false };
    for (let i = 0; i < 1440; i++) { b.step(1, 'rest', env0); b.water = 2; }
    expect(b.kcal).toBeLessThan(200);
    for (let i = 0; i < 1440 * 6 && b.alive; i++) { b.step(1, 'rest', env0); b.water = 2; }
    expect(b.alive).toBe(false); expect(b.cause).toBe('飢え');
  });
  it('寒い夜に雨にぬれると体温が下がり、焚き火のそばなら保たれる', () => {
    const cold = new Body(), warm = new Body();
    for (let i = 0; i < 240; i++) {
      cold.step(1, 'rest', { airC: 9, wet: true, fireHeat: 0, bed: false, shelter: false, hide: false });
      warm.step(1, 'rest', { airC: 9, wet: false, fireHeat: 0.8, bed: false, shelter: false, hide: false });
    }
    expect(cold.temp).toBeLessThan(35.5);
    expect(warm.temp).toBeGreaterThan(36);
  });
  it('眠ると疲労が回復する（寝床と小屋で早い）', () => {
    const a = new Body(), b = new Body(); a.fatigue = b.fatigue = 80;
    const base = { airC: 20, wet: false, fireHeat: 0, hide: false };
    for (let i = 0; i < 240; i++) { a.step(1, 'sleep', { ...base, bed: false, shelter: false }); b.step(1, 'sleep', { ...base, bed: true, shelter: true }); }
    expect(a.fatigue).toBeLessThan(80); expect(b.fatigue).toBeLessThan(a.fatigue);
  });
});

describe('G1 一連の操作：採集 → 製作 → 狩猟 → 火 → 調理 → 食事 → 睡眠', () => {
  it('最後まで通して遊べる', () => {
    const g = newGame(3);
    const visit = (kind: string, times: number) => {
      const nodes = g.region.nodesNear(g.player.x, g.player.z, 400).filter(n => n.kind === kind).sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z));
      for (let i = 0; i < times; i++) { const n = nodes[i % nodes.length]; walkTo(g, n.x + 0.5, n.z); g.gather(n); }
    };
    expect(g.inv.list().length).toBe(0); // 何も持たずに降り立つ
    visit('flint', 2); visit('stone', 5); visit('nettle', 4); visit('tree', 6); visit('grass', 2); visit('bush', 2);
    if (g.inv.count('dry_grass') < 2) { g.weather.raining = false; visit('grass', 3); }
    for (const id of ['flake', 'cord', 'cord', 'cord', 'hand_drill', 'spear', 'axe', 'campfire', 'bed']) {
      const r = recipeById(id)!; const ok = g.craft(r);
      expect(ok, `${id}: ${g.inv.missing(r).join(',')}`).toBe(true);
    }
    expect(g.inv.count('spear')).toBe(1);
    expect(g.fires.length).toBe(1); expect(g.placed.some(p => p.kind === 'bed')).toBe(true);
    // 狩り：シカの近くで槍を突く
    const deer = g.eco.living('deer')[0];
    const before = g.eco.living('deer').length;
    for (let i = 0; i < 6 && deer.state !== 'dead'; i++) {
      walkTo(g, deer.x - Math.sin(0) * 1.5, deer.z - 1.5); g.player.facing = 0; g.attack();
    }
    expect(deer.state).toBe('dead');
    expect(g.eco.living('deer').length).toBe(before - 1); // 数が減る
    walkTo(g, deer.x + 0.5, deer.z); g.butcher(deer);
    expect(g.inv.count('raw_meat')).toBeGreaterThan(0);
    // 火：炉のそばで火をおこす（乾いた日）
    const fire = g.fires[0]; walkTo(g, fire.x + 1, fire.z); g.weather.raining = false;
    for (let i = 0; i < 20 && !fire.lit; i++) { g.body.stamina = 100; g.ignite(fire); }
    expect(fire.lit).toBe(true);
    g.cook(fire); g.step(20);
    expect(fire.cooked).toBe(1);
    g.takeCooked(fire);
    const kcal = g.body.kcal; g.eat('cooked_meat');
    expect(g.body.kcal).toBeGreaterThan(kcal);
    // 寝床で眠り、朝をむかえる
    const bed = g.placed.find(p => p.kind === 'bed')!; walkTo(g, bed.x, bed.z);
    g.body.fatigue = 70; g.body.kcal = 2000; g.body.water = 2.5; g.sleep();
    expect(g.sleeping).toBe(true);
    const day0 = g.weather.day;
    for (let i = 0; i < 200 && g.sleeping; i++) { fire.fuel = 200; g.step(1); }
    expect(g.sleeping).toBe(false);
    expect(g.body.alive).toBe(true);
    expect(g.body.fatigue).toBeLessThan(10);
    expect(g.weather.day).toBeGreaterThanOrEqual(day0);
  });
  it('動物は無限に湧かない：狩りつくすと増えない', () => {
    const g = newGame(5);
    for (const a of g.eco.living('boar')) g.eco.damage(a, 999, g.now);
    const before = g.eco.animals.length;
    for (let d = 0; d < 30; d++) g.eco.daily(g.now);
    expect(g.eco.living('boar').length).toBe(0);
    // 同じ場所に居続けても新しい区画は増えない（無限に湧かない）
    g.step(1); expect(g.eco.animals.length).toBeLessThanOrEqual(before + 30);
    const deer = g.eco.living('deer').length;
    for (let d = 0; d < 60; d++) g.eco.daily(g.now);
    expect(g.eco.living('deer').length).toBeLessThanOrEqual(g.eco.carrying.get('deer')!);
    expect(deer).toBeGreaterThan(0);
  });
  it('しゃがむと気づかれにくく、走ると気づかれやすい', () => {
    const g = newGame(); const a = g.eco.living('deer')[0];
    const p = { x: a.x + 10, z: a.z, crouch: false, running: false, alive: true, facing: 0 };
    const walk = g.eco.detectRange(a, p, false), crouch = g.eco.detectRange(a, { ...p, crouch: true }, false), run = g.eco.detectRange(a, { ...p, running: true }, false);
    expect(crouch).toBeLessThan(walk); expect(run).toBeGreaterThan(walk);
  });
  it('死んでも同じ世界で再スタートできる', () => {
    const g = newGame(); const fires = g.fires;
    g.body.hurt(1000); expect(g.body.alive).toBe(false);
    g.restart(); expect(g.body.alive).toBe(true); expect(g.fires).toBe(fires); expect(g.lives).toBe(2);
  });
  it('同じ種なら動物の配置と動きが同じになる（再現性）', () => {
    const a = newGame(7), b = newGame(7);
    for (let i = 0; i < 300; i++) { a.step(0.1); b.step(0.1); }
    expect(a.eco.animals.length).toBe(b.eco.animals.length);
    expect(a.eco.animals.map(x => x.x.toFixed(6))).toEqual(b.eco.animals.map(x => x.x.toFixed(6)));
  });
  it('体の変化は描画の速さ（1フレームの長さ）にほとんどよらない', () => {
    const a = newGame(), b = newGame();
    for (let i = 0; i < 60; i++) a.step(1);
    for (let i = 0; i < 600; i++) b.step(0.1);
    expect(Math.abs(a.body.kcal - b.body.kcal)).toBeLessThan(2);
    expect(Math.abs(a.body.water - b.body.water)).toBeLessThan(0.01);
    expect(Math.abs(a.body.temp - b.body.temp)).toBeLessThan(0.05);
  });
  it('収支：出生は環境収容力を超えず、捕食でウサギが減り、採った資源は増えない石と再生する植物に分かれる', () => {
    const g = newGame(9);
    const K = g.eco.carrying.get('rabbit')!;
    const r0 = g.eco.living('rabbit').length;
    let born = 0, eaten = 0;
    for (let d = 0; d < 120; d++) for (const e of g.eco.daily(g.now)) { if (e.type === 'born' && e.sp === 'rabbit') born++; if (e.type === 'predation') eaten++; }
    expect(g.eco.living('rabbit').length).toBe(r0 + born - eaten);
    expect(g.eco.living('rabbit').length).toBeLessThanOrEqual(Math.ceil(K));
    if (g.eco.living('lynx').length) expect(eaten).toBeGreaterThan(0);
    const stone = g.region.nodesNear(g.player.x, g.player.z, 300).find(n => n.kind === 'stone')!;
    const bush = g.region.nodesNear(g.player.x, g.player.z, 300).find(n => n.kind === 'bush')!;
    stone.stock.stone = 0; bush.stock.berries = 0; g.region.regrow(3);
    expect(stone.stock.stone).toBe(0); expect(bush.stock.berries).toBeGreaterThan(0);
  });
  it('死んで再スタートしても、採った資源と減った動物はそのまま', () => {
    const g = newGame(); const n = g.region.nodesNear(g.player.x, g.player.z, 200).find(o => o.kind === 'flint')!;
    n.stock.flint = 0; const deer = g.eco.living('deer')[0]; g.eco.damage(deer, 999, g.now);
    const living = g.eco.living('deer').length;
    g.body.hurt(1000); g.restart();
    expect(g.region.nodesNear(n.x, n.z, 1).find(o => o.id === n.id)!.stock.flint).toBe(0);
    expect(g.eco.living('deer').length).toBe(living);
  });
  it('データ：作り方の材料はすべて実在の持ち物、動物は図鑑のIDを持つ', () => {
    for (const r of RECIPES) for (const k of Object.keys(r.need)) expect(ITEMS[k as keyof typeof ITEMS]).toBeTruthy();
    for (const s of SPECIES) expect(s.atlasId).toMatch(/^A\d{5}$/);
  });
});
