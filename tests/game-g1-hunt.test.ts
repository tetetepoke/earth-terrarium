// Phase G1：狩り → 解体 → 火 → 調理 → 食事を、画面のボタンと同じ「できること」（actions()）だけで最後まで通す。
// 主人公はしゃがんで獲物に近づき（遠くは歩く・走る）、届いたら投げ、外れた・刺さった槍は拾いに行く。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';
import { recipeById } from '../src/game/inventory';
import type { Animal } from '../src/game/ecology';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const DT = 0.05;

/** 画面の操作をまねて獲物を狩る。倒したら true。throws／hits を数える */
function hunt(g: Game, prey: Animal, maxSec = 240) {
  let throws = 0, hits = 0;
  g.targetUid = prey.uid;
  for (let t = 0; t < maxSec / DT && prey.state !== 'dead'; t++) {
    const acts = g.actions();
    const atk = acts.find(a => a.id === 'attack' && !a.disabled);
    if (atk && (g.inv.count('spear') || g.inv.count('stone'))) { const hp = prey.hp; atk.run(); throws++; if (prey.hp < hp) hits++; continue; }
    const pick = acts.find(a => a.id === 'pick');
    if (pick && !g.inv.count('spear')) { pick.run(); continue; }
    const goal = g.inv.count('spear') ? prey : g.thrown.find(o => o.item === 'spear');
    if (!goal) break;
    const d = Math.hypot(goal.x - g.player.x, goal.z - g.player.z);
    const speed = g.inv.count('spear') ? (d > 50 ? 5.2 : d > 28 ? 1.6 : 0.9) : 5.2;
    g.player.crouch = speed < 1; g.player.running = speed > 2; g.player.moving = true;
    g.player.facing = Math.atan2(goal.x - g.player.x, goal.z - g.player.z);
    g.player.x += Math.sin(g.player.facing) * speed * DT; g.player.z += Math.cos(g.player.facing) * speed * DT;
    g.player.y = g.region.heightAt(g.player.x, g.player.z);
    g.step(DT);
  }
  g.player.moving = false; g.player.crouch = false;
  return { killed: prey.state === 'dead', throws, hits };
}
const nearest = (g: Game, sp: string) => g.eco.living(sp).sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z))[0];

describe('G1 狩り', () => {
  it('ウサギは1〜2回、シカは2〜3回ほどの命中で狩れる（石槍・しゃがんで近づく）', () => {
    const res: Record<string, { kills: number; hits: number; throws: number }> = {};
    for (const sp of ['blueduiker', 'bushbuck']) {
      res[sp] = { kills: 0, hits: 0, throws: 0 };
      for (let k = 0; k < 6; k++) {
        const g = new Game(env, regionFromBuffers(env, H, WR), 100 + k);
        g.inv.add('spear'); g.equip('spear');
        const r = hunt(g, nearest(g, sp));
        if (r.killed) { res[sp].kills++; res[sp].hits += r.hits; res[sp].throws += r.throws; }
      }
    }
    // G3-1：この土地（アフリカ区の雨の多い高地）ではウサギの役はブルーダイカー（5 kg）、シカの役はブッシュバック（40 kg）
    expect(res.blueduiker.kills).toBe(6);
    expect(res.blueduiker.hits / res.blueduiker.kills).toBeLessThanOrEqual(2);
    expect(res.bushbuck.kills).toBeGreaterThanOrEqual(5);
    const per = res.bushbuck.hits / res.bushbuck.kills;
    expect(per).toBeGreaterThanOrEqual(2); expect(per).toBeLessThanOrEqual(3);
    expect(res.bushbuck.throws / res.bushbuck.kills).toBeLessThanOrEqual(5);
  });
  it('近づくと自動で捕捉し、届かないときは「あと何 m」を出す。投げた槍は拾える', () => {
    const g = new Game(env, regionFromBuffers(env, H, WR), 3);
    g.inv.add('spear'); g.equip('spear');
    const deer = nearest(g, 'bushbuck');
    g.player.x = deer.x - 22; g.player.z = deer.z; g.player.facing = Math.PI / 2;
    expect(g.target()?.uid).toBe(deer.uid);
    expect(g.actions().find(a => a.id === 'attack')!.disabled).toMatch(/あと\d+ m/);
    g.player.x = deer.x - 10;
    const a = g.actions().find(x => x.id === 'attack' && !x.disabled)!; expect(a.label).toContain('投げる');
    a.run();
    expect(g.inv.count('spear')).toBe(0);
    const s = g.thrown.find(o => o.item === 'spear')!; g.player.x = s.x + 1; g.player.z = s.z;
    g.actions().find(x => x.id === 'pick')!.run();
    expect(g.inv.count('spear')).toBe(1); expect(g.held()).toBe('spear');
  });
  it('命中すると動物がよろけ、出来事（命中・しとめた）が描画に伝わる', () => {
    const g = new Game(env, regionFromBuffers(env, H, WR), 5);
    g.inv.add('spear'); g.equip('spear');
    const deer = nearest(g, 'bushbuck'); g.player.x = deer.x - 1.8; g.player.z = deer.z;
    g.actions().find(x => x.id === 'attack')!.run();
    expect(g.huntEvents.some(e => e.type === 'hit')).toBe(true);
    expect((deer.stunUntil ?? 0) > g.now).toBe(true);
  });
  it('初心者の流れ：狩る → 解体（肉・皮・骨）→ 炉 → 火 → 焼く → 食べる を、ボタンと同じ操作だけで', () => {
    const g = new Game(env, regionFromBuffers(env, H, WR), 11);
    g.weather.raining = false;
    // 道具と炉の材料は持っている状態から（採集と製作は別のテストで確認）
    for (const [id, n] of [['spear', 1], ['flake', 1], ['hand_drill', 1], ['stone', 3], ['dry_grass', 2], ['dry_branch', 4]] as const) g.inv.add(id, n);
    g.equip('spear');
    const deer = nearest(g, 'bushbuck');
    const r = hunt(g, deer);
    expect(r.killed).toBe(true);
    // 亡がらへ近づくと「解体する」
    g.player.x = deer.x + 1; g.player.z = deer.z;
    const cut = g.actions().find(a => a.id === 'butcher')!;
    expect(cut.disabled).toBeUndefined(); cut.run();
    expect(g.inv.count('raw_meat')).toBeGreaterThan(0); expect(g.inv.count('hide')).toBe(1); expect(g.inv.count('bone')).toBeGreaterThan(0);
    // 炉を作って火をおこす（何回か試す）
    g.craft(recipeById('campfire')!);
    const fire = g.fires[0]; g.player.x = fire.x + 1; g.player.z = fire.z;
    for (let i = 0; i < 20 && !fire.lit; i++) { g.body.stamina = 100; g.actions().find(a => a.id === 'ignite')!.run(); }
    expect(fire.lit).toBe(true);
    g.actions().find(a => a.id === 'cook')!.run();
    for (let i = 0; i < 20 * 20 && fire.cooked < 1; i++) g.step(DT);
    g.actions().find(a => a.id === 'take')!.run();
    expect(g.inv.count('cooked_meat')).toBe(1);
    g.body.kcal = 900;
    const eat = g.actions().find(a => a.id === 'eat')!; expect(eat.label).toContain('焼いた肉'); eat.run();
    expect(g.body.kcal).toBeGreaterThan(1150);
  });
});
