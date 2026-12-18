// G2-8（2026-12-19）：地面を掘る・埋める、穴に屋根をかけて家にする のテスト（描画なし）
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { DIG, regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);

/** まわり 4 m に木・岩・水の無い所に立つ */
function clearSpot(g: Game) {
  const P = g.player;
  for (let k = 0; k < 1600; k++) {
    const x = Math.floor(P.x) + 0.5 + ((k % 40) - 20) * 15, z = Math.floor(P.z) + 0.5 + (Math.floor(k / 40) - 20) * 15;
    if (g.region.nodesNear(x, z, 6).some(n => n.r && Math.hypot(n.x - x, n.z - z) < 5) || g.region.nearWater(x, z, 8)) continue;
    P.x = x; P.z = z; P.facing = 0; P.y = g.region.heightAt(x, z); return;
  }
  throw new Error('空き地が見つからない');
}
/** (x, z) のますを掘る（前に立って） */
function digAt(g: Game, x: number, z: number, times: number) {
  const P = g.player; P.x = x + 0.5; P.z = z + 0.5 - 1.1; P.facing = 0;
  let ok = 0; for (let k = 0; k < times; k++) if (g.digHere(-1)) ok++;
  return ok;
}

describe('地面を掘る・埋める', () => {
  it('掘り棒を作って手に持つと「掘る」。掘ると 50 cm 下がって土が取れ、埋めると戻る。もとの地形のデータは変わらない', () => {
    const g = newGame(); clearSpot(g);
    g.inv.add('branch'); g.inv.add('flake');
    expect(g.craft(g.recipes().find(r => r.id === 'dig_stick')!)).toBe(true);
    g.equip('dig_stick');
    const t = g.digTarget(), base = g.region.baseHeightAt(t.x, t.z), h0 = g.region.heightAt(t.x, t.z);
    expect(g.actions().find(a => a.id === 'dig')!.disabled).toBeUndefined();
    g.actions().find(a => a.id === 'dig')!.run();
    expect(g.region.heightAt(t.x, t.z)).toBeCloseTo(h0 - DIG.step, 5);
    expect(g.region.baseHeightAt(t.x, t.z)).toBe(base);
    expect(g.inv.count('soil')).toBe(1);
    expect(g.region.heightAt(t.x + 1, t.z)).toBeCloseTo(g.region.baseHeightAt(t.x + 1, t.z), 9); // となりのますは変わらない
    g.actions().find(a => a.id === 'fill')!.run();
    expect(g.region.heightAt(t.x, t.z)).toBeCloseTo(h0, 9); expect(g.inv.count('soil')).toBe(0); expect(g.region.dig.size).toBe(0);
  });
  it('深さには限りがあり、水のそば・木の根もとは掘れない', () => {
    const g = newGame(); clearSpot(g); g.inv.add('dig_stick'); g.equip('dig_stick');
    const t = g.digTarget();
    for (let k = 0; k < 10; k++) g.digHere(-1);
    expect(g.region.digAt(t.x, t.z)).toBe(-DIG.maxDown);
    expect(g.digProblem(t.x, t.z, -1)).toContain('深く');
    const tree = g.region.nodesNear(g.player.x, g.player.z, 500).find(n => n.kind === 'tree')!;
    expect(g.digProblem(tree.x + 0.3, tree.z, -1)).toContain('木の根');
  });
  it('2 m 四方・深さ 2 m の穴を掘り、丸太を渡して屋根をかけると家になる。保存して読み直しても残る', () => {
    const g = newGame(); clearSpot(g); g.inv.add('dig_stick'); g.equip('dig_stick');
    const ox = Math.floor(g.player.x) + 2, oz = Math.floor(g.player.z) + 2;
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) expect(digAt(g, ox + i, oz + j, 4)).toBe(4);
    expect(g.inv.count('soil')).toBe(16);
    // 穴の外に立って、屋根の丸太（3 m）を穴の上に渡す
    const P = g.player; P.x = ox - 1.5; P.z = oz + 1; P.y = g.region.heightAt(P.x, P.z);
    g.inv.add('log', 8);
    for (let k = 0; k < 8; k++) expect(g.placeLogAt('log', ox + 1, oz - 0.05 + k * 0.28, Math.PI / 2) || g.log.at(-1)).toBe(true);
    const cab = g.placed.find(p => p.kind === 'cabin');
    expect(cab).toBeTruthy();
    expect(g.houseAt(ox + 1, oz + 1)).toBe(true);
    const s = JSON.parse(JSON.stringify(g.save())); const h = newGame(); expect(h.load(s)).toBe(true);
    expect(h.region.digAt(ox + 0.5, oz + 0.5)).toBe(-2);
    expect(h.houseAt(ox + 1, oz + 1)).toBe(true);
  });
});
