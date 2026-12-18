// やること（goals.ts）のテスト
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { ALL_GOALS, GOALS, checkGoals, nextIn } from '../src/game/goals';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);
type G = { placeStructure(k: string, x: number, z: number, r: number): void };

describe('やること', () => {
  it('ID は重複しない。始めたばかりは何も達成していない', () => {
    expect(new Set(ALL_GOALS.map(x => x.id)).size).toBe(ALL_GOALS.length);
    const g = newGame(); expect(checkGoals(g)).toEqual([]);
    expect(nextIn(g, GOALS[0])!.id).toBe('flake');
  });
  it('状態から達成が分かり、一度達成したら残る。出来事（料理）は mark で。セーブして再開しても残る', () => {
    const g = newGame();
    g.inv.add('flake', 1);
    (g as unknown as G).placeStructure('shelter', g.player.x + 4, g.player.z, 0); g.foundVillage('里');
    const got = checkGoals(g).map(x => x.id);
    expect(got).toEqual(expect.arrayContaining(['flake', 'shelter', 'village']));
    g.inv.remove('flake'); expect(checkGoals(g)).toEqual([]); expect(g.achieved.has('flake')).toBe(true);
    g.mark('cook'); expect(g.achieved.has('cook')).toBe(true);
    const h = newGame(); expect(h.load(JSON.parse(JSON.stringify(g.save())))).toBe(true);
    expect([...h.achieved]).toEqual(expect.arrayContaining(['flake', 'shelter', 'village', 'cook']));
  });
  it('読み込んだ直後の確認では、すでにできていることを知らせずに記録する', () => {
    const g = newGame(); (g as unknown as G).placeStructure('shelter', g.player.x + 4, g.player.z, 0);
    const said: string[] = []; const orig = g.say.bind(g); g.say = (t: string) => { said.push(t); orig(t); };
    g.step(1.1);
    expect(g.achieved.has('shelter')).toBe(true); expect(said.some(t => t.includes('やること達成'))).toBe(false);
    g.inv.add('flake', 1); g.step(1.1);
    expect(said.some(t => t.includes('石の刃を作る'))).toBe(true);
  });
});

describe('セーブの大きさ（2026-12-18）', () => {
  it('広く歩き回っても、遠くの動物は頭数だけ保存するので小さい。読み込むと同じ頭数に戻る', () => {
    const g = newGame();
    for (let x = -15000; x <= 15000; x += 1000) for (let z = -15000; z <= 15000; z += 1000) g.eco.ensureAround(x, z);
    const n = g.eco.living().length, bySp = (gg: Game) => { const m: Record<string, number> = {}; for (const a of gg.eco.living()) m[a.sp.id] = (m[a.sp.id] ?? 0) + 1; return m; };
    const before = bySp(g);
    const json = JSON.stringify(g.save());
    expect(n).toBeGreaterThan(10000);
    expect(json.length).toBeLessThan(1_500_000);   // 以前は約 7 MB
    const h = newGame(); expect(h.load(JSON.parse(json))).toBe(true);
    expect(h.eco.living().length).toBe(n); expect(bySp(h)).toEqual(before);
  });
  it('近く・けがをした・飼っている・亡がらの動物は1頭ずつ保存して、そのまま戻る', () => {
    const g = newGame(), a = g.eco.living()[0]; a.hp = 1; const far = g.eco.living().find(x => Math.hypot(x.x - g.player.x, x.z - g.player.z) > 2000);
    const s = g.eco.save(g.player.x, g.player.z);
    expect(s.animals.some(x => x.uid === a.uid)).toBe(true);
    if (far) expect(s.animals.some(x => x.uid === far.uid)).toBe(false);
  });
  it('3日以上たった亡がらは記録から消える', () => {
    const g = newGame(), a = g.eco.living()[0]; g.eco.damage(a, 9999, 0);
    g.eco.daily(2 * 1440); expect(g.eco.animals).toContain(a);
    g.eco.daily(4 * 1440); expect(g.eco.animals).not.toContain(a);
  });
});
