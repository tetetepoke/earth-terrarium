// G2-9（2026-12-19）：動物の群れ・ナワバリ・空腹で襲う・家と火で守る のテスト（描画なし）
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { Ecology, HUNGER, territorial, type PlayerView } from '../src/game/ecology';
import { speciesById } from '../src/game/catalog';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const region = () => regionFromBuffers(env, H, WR);

function setup(spId: string, n: number) {
  const r = region(), eco = new Ecology(r, 3), sp = speciesById(spId)!;
  eco.animals = []; eco.groups.clear();
  // 水場から離れた平らな所（動物は水を渡らない）
  let c = r.spawn;
  for (let k = 0; k < 4000; k++) { const x = r.spawn.x + ((k % 60) - 30) * 80, z = r.spawn.z + (Math.floor(k / 60) - 30) * 80; if (!r.inBounds(x, z, 600) || eco.nearWater(x, z, 200)) continue; let ok = true; for (let i = -3; i <= 3 && ok; i++) for (let j = -3; j <= 3 && ok; j++) if (r.slopeAt(x + i * 25, z + j * 25) > 0.5) ok = false; if (ok) { c = { x, z }; break; } }
  const h = eco.newHerd(sp, c.x + 60, c.z);
  for (let k = 0; k < n; k++) { const a = eco.spawnAt(sp, c.x + 60 + k * 1.5, c.z + (k % 2)); a.gid = h.id; a.heading = Math.PI; }
  return { eco, h, sp, c };
}
const view = (x: number, z: number, o: Partial<PlayerView> = {}): PlayerView => ({ x, z, crouch: false, running: false, alive: true, facing: 0, ...o });
/** t 秒ぶん進めて、出来事を集める（1 秒＝ゲーム内 1 分） */
function run(eco: Ecology, p: PlayerView, sec: number, now0 = 100) {
  const ev = [] as ReturnType<Ecology['update']>; let now = now0;
  for (let t = 0; t < sec * 10; t++) { now += 0.1; ev.push(...eco.update(0.1, 0.1, now, p, false)); }
  return ev;
}

describe('群れ', () => {
  it('動物はカタログの群れの大きさで群れになって置かれる（ブッシュピッグは 4〜10 頭）', () => {
    const r = region(), eco = new Ecology(r, 1);
    for (let k = 0; k < 6; k++) eco.ensureAround(r.spawn.x + k * 3000, r.spawn.z);
    const pigs = eco.living('bushpig'); expect(pigs.length).toBeGreaterThan(0);
    expect(pigs.every(a => a.gid !== undefined && eco.groups.has(a.gid))).toBe(true);
    const sizes = new Map<number, number>(); for (const a of pigs) sizes.set(a.gid!, (sizes.get(a.gid!) ?? 0) + 1);
    expect(Math.max(...sizes.values())).toBeGreaterThan(1);
    expect(Math.max(...sizes.values())).toBeLessThanOrEqual(10);
    expect(territorial(speciesById('bushpig')!)).toBe(true); expect(territorial(speciesById('blueduiker')!)).toBe(false);
  });
});

describe('ナワバリ', () => {
  it('ブッシュピッグの群れのナワバリの奥に入ると威嚇（知らせ）、離れないと群れで襲ってくる', () => {
    const { eco, h } = setup('bushpig', 5);
    const p = view(h.x - 4, h.z);
    const ev = run(eco, p, 12);
    expect(ev.filter(e => e.type === 'warn').length).toBe(1);
    expect(ev.some(e => e.type === 'attack')).toBe(true);
    expect(eco.animals.filter(a => a.state === 'charge').length).toBeGreaterThanOrEqual(3); // 仲間も加わる
  });
  it('ナワバリの外を通るだけなら襲われない', () => {
    const { eco, h } = setup('bushpig', 5);
    const ev = run(eco, view(h.x - h.r * 2.5, h.z), 12);
    expect(ev.some(e => e.type === 'attack' || e.type === 'warn')).toBe(false);
  });
  it('家の中にいれば、ナワバリの中でも襲ってこない', () => {
    const { eco, h } = setup('bushpig', 5);
    const ev = run(eco, view(h.x - 4, h.z, { sheltered: true }), 12);
    expect(ev.some(e => e.type === 'attack' || e.type === 'warn')).toBe(false);
  });
});

describe('空腹の肉食の動物', () => {
  it('おなかをすかせたヒョウは人に忍び寄って襲う。満腹なら襲わない', () => {
    const { eco, h } = setup('leopard', 1);
    const lp = eco.animals[0];
    const far = (k: number) => view(lp.x - 30 - k, lp.z + h.r + 8); // ナワバリの外（約 55 m）
    h.hunger = 0.1; expect(run(eco, far(0), 20).some(e => e.type === 'stalk' || e.type === 'attack')).toBe(false);
    h.hunger = 1; const ev = run(eco, far(0), 40);
    expect(ev.some(e => e.type === 'stalk')).toBe(true);
    expect(ev.some(e => e.type === 'attack')).toBe(true);
  });
  it('家の中・燃えている焚き火のそばにいると、空腹のヒョウもあきらめる', () => {
    for (const o of [{ sheltered: true }, { fires: [] as { x: number; z: number }[] }]) {
      const { eco, h } = setup('leopard', 1); const lp = eco.animals[0]; h.hunger = 1;
      const p = view(lp.x - 30, lp.z + h.r + 8, o);
      if ('fires' in o) p.fires = [{ x: p.x + 1, z: p.z }];
      const ev = run(eco, p, 40);
      expect(ev.some(e => e.type === 'attack')).toBe(false);
    }
  });
  it('肉食の群れは日ごとにおなかがすき、獲物を食べると満ちる', () => {
    const { eco, h, c } = setup('leopard', 1);
    h.hunger = 0; eco.daily(0); expect(h.hunger).toBeCloseTo(HUNGER.perDay, 5);
    const duiker = speciesById('blueduiker')!; for (let k = 0; k < 6; k++) eco.spawnAt(duiker, c.x + 80 + k, c.z + 20);
    h.hunger = 1; for (let d = 0; d < 6 && h.hunger > 0.5; d++) eco.daily(d * 1440);
    expect(h.hunger).toBeLessThan(0.9);
  });
});

describe('保存', () => {
  it('群れとナワバリ・空腹は保存され、頭数だけ保存した遠くの動物も読み直すと群れになる', () => {
    const g = new Game(env, region(), 1);
    for (let k = 1; k < 4; k++) g.eco.ensureAround(g.player.x + k * 2000, g.player.z);
    const s = JSON.parse(JSON.stringify(g.save()));
    const h = new Game(env, region(), 1); expect(h.load(s)).toBe(true);
    const live = h.eco.living().filter(a => a.sp.huntable);
    expect(live.length).toBeGreaterThan(0);
    expect(live.every(a => a.gid !== undefined && h.eco.groups.has(a.gid))).toBe(true);
  });
});

describe('ナワバリから離れる', () => {
  it('追い出そうとする群れは、ナワバリの外まで離れれば追ってこない', () => {
    const { eco, h } = setup('bushpig', 5);
    const p = view(h.x - 4, h.z);
    run(eco, p, 9);
    expect(eco.animals.some(a => a.state === 'charge')).toBe(true);
    p.x = h.x - h.r * 1.5;
    const ev = run(eco, p, 6, 300);
    expect(eco.animals.some(a => a.state === 'charge')).toBe(false);
    expect(ev.some(e => e.type === 'attack')).toBe(false);
  });
});
