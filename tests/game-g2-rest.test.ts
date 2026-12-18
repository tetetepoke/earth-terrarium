// 2026-12-18：眠るはメニューから・眠ると自動でセーブ・家に戻る のテスト（描画なし）
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { PCELL } from '../src/game/people';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);
type G = { placeStructure(k: string, x: number, z: number, r: number): void };

describe('眠る・家に戻る', () => {
  it('眠るはフィールドのボタンに出ない（メニューから）。眠ると onSleep（自動セーブ）が呼ばれる', () => {
    const g = newGame(); g.body.fatigue = 80;
    expect(g.actions().some(a => a.id === 'sleep')).toBe(false);
    let saved = 0; g.onSleep = () => saved++;
    expect(g.sleepBlock()).toBeNull();
    expect(g.sleep()).toBe(true); expect(g.sleeping).toBe(true); expect(saved).toBe(1);
    const h = newGame(); h.body.fatigue = 5; h.weather.minutes = 12 * 60;
    expect(h.sleepBlock()).toContain('まだ眠くない'); expect(h.sleep()).toBe(false);
  });
  it('家に戻る：家が無いとできない。遠くからだと、歩いたぶん時間が進み、おなかがすき、家の前に着く。ついて来ている仲間もいっしょ', () => {
    const g = newGame();
    expect(g.goHomeBlock()).toContain('家がまだない');
    (g as unknown as G).placeStructure('shelter', g.player.x + 4, g.player.z, 0);
    expect(g.map.home).toBeTruthy();
    expect(g.goHomeBlock()).toContain('もうすぐ近く');
    for (let k = 0; k < 40 && !g.people.living().length; k++) g.people.ensureAround(g.player.x + k * PCELL, g.player.z);
    const q = g.people.living()[0];
    // 1.2 km 離れる
    g.player.x += 1200; q.x = g.player.x + 1; q.z = g.player.z; q.role = 'follow';
    const t = g.homeTrip()!, min0 = g.weather.minutes, kcal0 = g.body.kcal;
    expect(g.goHomeBlock()).toBeNull();
    expect(g.goHome()).toBe(true);
    expect(Math.hypot(g.player.x - g.map.home!.x, g.player.z - g.map.home!.z)).toBeLessThan(4);
    expect(g.weather.minutes - min0).toBeGreaterThanOrEqual(t.min - 1);
    expect(g.body.kcal).toBeLessThan(kcal0);
    expect(Math.hypot(q.x - g.player.x, q.z - g.player.z)).toBeLessThan(3);
  });
  it('襲ってくる動物が近くにいると家に戻れない', () => {
    const g = newGame();
    (g as unknown as G).placeStructure('shelter', g.player.x + 4, g.player.z, 0);
    g.player.x += 500;
    const a = g.eco.living('leopard')[0] ?? g.eco.living()[0];
    a.x = g.player.x + 10; a.z = g.player.z; a.angryUntil = g.now + 60;
    expect(g.goHomeBlock()).toContain('襲ってくる');
  });
  it('家が複数あるとき：家のほかの小屋・寝床・集落の中心へも戻れる。家を選び直せる', () => {
    const g = newGame(), P = g.player;
    (g as unknown as G).placeStructure('shelter', P.x + 4, P.z, 0);
    (g as unknown as G).placeStructure('shelter', P.x + 400, P.z + 60, 0);
    g.foundVillage('里');
    const ds = g.destinations();
    expect(ds[0].home).toBe(true);
    const second = ds.find(d => d.label.startsWith('簡易住居'))!;
    expect(second).toBeTruthy(); expect(ds.some(d => d.key === 'village')).toBe(true);
    // 家の近くにいても、別の小屋へは戻れる
    expect(g.goBlock(ds[0].x, ds[0].z)).toContain('もうすぐ近く');
    expect(g.goBlock(second.x, second.z)).toBeNull();
    expect(g.goTo(second.x, second.z, second.label)).toBe(true);
    expect(Math.hypot(P.x - second.x, P.z - second.z)).toBeLessThan(4);
    // ここを家に
    expect(g.makeHome(second.placedId!)).toBe(true); expect(g.map.home?.placedId).toBe(second.placedId);
    expect(g.destinations()[0].placedId).toBe(second.placedId);
  });
});
