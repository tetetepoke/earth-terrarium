// G2-1：地図の記録（家・目印・探索した範囲）とセーブのテスト（描画なし）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { MapState, FOG_N, packBits, unpackBits } from '../src/game/map';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = () => new Game(env, regionFromBuffers(env, H, WR), 1);

describe('地図の記録', () => {
  it('降り立った所のまわりは最初から探索済み、遠くは未探索', () => {
    const g = newGame(), P = g.player;
    expect(g.map.isExplored(P.x, P.z)).toBe(true);
    expect(g.map.isExplored(P.x + 5000, P.z)).toBe(false);
  });
  it('歩くと探索した範囲が広がる（40 m ごとに記録）', () => {
    const g = newGame(), P = g.player, n0 = g.map.exploredCount();
    for (let k = 1; k <= 30; k++) { P.x += 50; g.step(1 / 60); }
    expect(g.map.exploredCount()).toBeGreaterThan(n0);
    expect(g.map.isExplored(P.x, P.z)).toBe(true);
  });
  it('家への直線の向きと距離（北が 0、時計回り）', () => {
    const m = new MapState(10000);
    expect(m.homeVector(0, 0)).toBeNull();
    m.setHome(0, -100);                       // 北へ 100 m
    let v = m.homeVector(0, 0)!; expect(v.dist).toBeCloseTo(100); expect(v.dir).toBeCloseTo(0);
    m.setHome(100, 0);                        // 東
    v = m.homeVector(0, 0)!; expect(v.dir).toBeCloseTo(Math.PI / 2);
    m.setHome(0, 100);                        // 南
    v = m.homeVector(0, 0)!; expect(Math.abs(v.dir)).toBeCloseTo(Math.PI);
  });
  it('目印を置く・消す', () => {
    const m = new MapState(10000);
    const a = m.addPin(1, 2, '⭐'), b = m.addPin(3, 4);
    expect(m.pins.map(p => p.icon)).toEqual(['⭐', '📍']);
    m.removePin(a.id); expect(m.pins).toEqual([b]);
  });
  it('探索の記録を小さくまとめても元に戻る', () => {
    const a = new Uint8Array(FOG_N * FOG_N); for (let i = 0; i < a.length; i += 7) a[i] = 1;
    const s = packBits(a); expect(s.length).toBeLessThan(12000);
    expect(unpackBits(s, a.length)).toEqual(a);
    expect(unpackBits('こわれた', a.length)).toBeNull();
  });
});

describe('家と建築・セーブ', () => {
  it('最初に建てた小屋が家になる（2つ目では変わらない）', () => {
    const g = newGame(), P = g.player;
    // 建てる処理を直接呼ぶ（場所の判定は建築のテストで確かめている）
    (g as unknown as { placeStructure: (k: string, x: number, z: number, r: number) => void }).placeStructure('shelter', P.x + 5, P.z, 0);
    const first = g.placed[g.placed.length - 1];
    expect(g.map.home).toMatchObject({ x: first.x, z: first.z, placedId: first.id });
    (g as unknown as { placeStructure: (k: string, x: number, z: number, r: number) => void }).placeStructure('shelter', P.x + 50, P.z, 0);
    expect(g.map.home!.placedId).toBe(first.id);
  });
  it('家・目印・探索した範囲はセーブして再開すると戻る', () => {
    const g = newGame(), P = g.player;
    g.map.setHome(P.x + 300, P.z - 200); g.map.addPin(P.x - 100, P.z, '🦌');
    for (let k = 1; k <= 20; k++) { P.x += 60; g.step(1 / 60); }
    const n = g.map.exploredCount();
    const data = JSON.parse(JSON.stringify(g.save()));
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.map.home).toEqual(g.map.home);
    expect(h.map.pins).toEqual(g.map.pins);
    expect(h.map.exploredCount()).toBe(n);
    expect(JSON.stringify(data.map).length).toBeLessThan(15000);
  });
  it('地図の無い古いセーブ：小屋があれば最初の小屋を家にし、今いる所から探索を始める', () => {
    const g = newGame(), P = g.player;
    g.placed.push({ id: 77, kind: 'shelter', x: P.x + 8, z: P.z, rot: 0 });
    const data = JSON.parse(JSON.stringify(g.save())); delete data.map;
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.map.home).toMatchObject({ x: P.x + 8, z: P.z, placedId: 77 });
    expect(h.map.isExplored(h.player.x, h.player.z)).toBe(true);
    expect(h.map.pins).toEqual([]);
  });
  it('おかしな地図データは読み飛ばす（ゲームは続けられる）', () => {
    const g = newGame(); const data = JSON.parse(JSON.stringify(g.save()));
    data.map = { v: 1, home: { x: 'x', z: 1 }, pins: [{ id: 1, x: 1, z: 2, icon: '💣' }, { id: 2, x: 1, z: 2, icon: '⭐' }], explored: '###' };
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.map.home).toBeNull(); expect(h.map.pins.map(p => p.icon)).toEqual(['⭐']);
  });
});
