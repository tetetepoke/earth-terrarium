// Phase G1（先行プレイ版）：ゲームの状態だけのテスト（描画なし）。科学エンジンには触れない。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { Body } from '../src/game/survival';
import { RECIPES, SPECIES, ITEMS } from '../src/game/data';
import { recipeById } from '../src/game/inventory';
import type { EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const walkTo = (g: Game, x: number, z: number) => { g.player.x = x; g.player.z = z; g.player.y = g.region.heightAt(x, z); };

describe('G1 環境スナップショットと地域', () => {
  it('スナップショットは科学エンジンのプリセットから作られ、自然発生でないことを明記している', () => {
    expect(env.preset.id).toBe('modern');
    expect(env.note).toContain('自然に発生した結果ではない');
    expect(env.surfaceTemperatureC).toBeGreaterThan(5);
  });
  it('地域：降り立つ場所は乾いた陸で、水・石・フリント・木・繊維がある', () => {
    const g = new Game(env);
    const { region } = g;
    expect(region.waterAt(region.spawn.x, region.spawn.z)).toBeNull();
    const kinds = new Set(region.nodes.map(n => n.kind));
    for (const k of ['tree', 'bush', 'nettle', 'grass', 'stone', 'flint']) expect(kinds.has(k as never)).toBe(true);
    let water = 0; for (const w of region.water) if (w) water++;
    expect(water).toBeGreaterThan(20);
  });
  it('同じ種なら同じ地域になる', () => {
    const a = new Game(env), b = new Game(env);
    expect(a.region.nodes.length).toBe(b.region.nodes.length);
    expect(a.region.height[500]).toBe(b.region.height[500]);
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
    const g = new Game(env, 3);
    const visit = (kind: string, times: number) => {
      const nodes = g.region.nodes.filter(n => n.kind === kind).sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z));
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
    const g = new Game(env, 5);
    for (const a of g.eco.living('boar')) g.eco.damage(a, 999, g.now);
    for (let d = 0; d < 30; d++) g.eco.daily(g.now);
    expect(g.eco.living('boar').length).toBe(0);
    const deer = g.eco.living('deer').length;
    for (let d = 0; d < 60; d++) g.eco.daily(g.now);
    expect(g.eco.living('deer').length).toBeLessThanOrEqual(g.eco.carrying.get('deer')!);
    expect(deer).toBeGreaterThan(0);
  });
  it('しゃがむと気づかれにくく、走ると気づかれやすい', () => {
    const g = new Game(env); const a = g.eco.living('deer')[0];
    const p = { x: a.x + 10, z: a.z, crouch: false, running: false, alive: true, facing: 0 };
    const walk = g.eco.detectRange(a, p, false), crouch = g.eco.detectRange(a, { ...p, crouch: true }, false), run = g.eco.detectRange(a, { ...p, running: true }, false);
    expect(crouch).toBeLessThan(walk); expect(run).toBeGreaterThan(walk);
  });
  it('死んでも同じ世界で再スタートできる', () => {
    const g = new Game(env); const fires = g.fires;
    g.body.hurt(1000); expect(g.body.alive).toBe(false);
    g.restart(); expect(g.body.alive).toBe(true); expect(g.fires).toBe(fires); expect(g.lives).toBe(2);
  });
  it('データ：作り方の材料はすべて実在の持ち物、動物は図鑑のIDを持つ', () => {
    for (const r of RECIPES) for (const k of Object.keys(r.need)) expect(ITEMS[k as keyof typeof ITEMS]).toBeTruthy();
    for (const s of SPECIES) expect(s.atlasId).toMatch(/^A\d{5}$/);
  });
});
