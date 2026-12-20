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
  it('斜面でも、掘った床は水平で、同じ回数掘ったとなりのますとは段差が 50 cm 以内（2026-12-19「斜面に掘ると歪む」）', () => {
    const g = newGame(); const r = g.region;
    // いちばん傾いた所を探す
    let best = { x: 0, z: 0, s: 0 };
    for (let k = 0; k < 2500; k++) { const x = r.spawn.x + ((k % 50) - 25) * 40 + 0.5, z = r.spawn.z + (Math.floor(k / 50) - 25) * 40 + 0.5; if (!r.inBounds(x, z, 400) || r.nearWater(x, z, 5)) continue; const s2 = r.slopeAt(x, z); if (s2 > best.s) best = { x, z, s: s2 }; }
    expect(best.s).toBeGreaterThan(0.1);
    const i0 = Math.floor(best.x), j0 = Math.floor(best.z);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { r.digCell(i0 + a + 0.5, j0 + b + 0.5, -1); r.digCell(i0 + a + 0.5, j0 + b + 0.5, -1); }
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
      const x = i0 + a, z = j0 + b, f = r.heightAt(x + 0.5, z + 0.5);
      expect(r.heightAt(x + 0.02, z + 0.02)).toBeCloseTo(f, 9); expect(r.heightAt(x + 0.98, z + 0.98)).toBeCloseTo(f, 9);
      if (a < 2) expect(Math.abs(r.heightAt(x + 1.5, z + 0.5) - f)).toBeLessThanOrEqual(Math.ceil(best.s * 2) * DIG.step + 1e-6);
    }
  });
  it('穴の底に立って、となりのますを「足もとと同じ高さ」まで掘ると、床が平らにつながる', () => {
    const g = newGame(); clearSpot(g); g.inv.add('dig_stick'); g.equip('dig_stick');
    const P = g.player, i0 = Math.floor(P.x) + 2, j0 = Math.floor(P.z) + 2;
    digAt(g, i0, j0, 3);
    // 穴の底に立ち、北（+z）のますを向く
    P.x = i0 + 0.5; P.z = j0 + 0.5 - 0.6 + 0.6; P.facing = 0; P.z = j0 + 0.45;
    for (let k = 0; k < 8; k++) { if (g.actions().find(a => a.id === 'dig')!.note!.includes('同じ高さ')) break; g.digHere(-1); }
    expect(g.region.heightAt(i0 + 0.5, j0 + 1.5)).toBeCloseTo(g.region.heightAt(i0 + 0.5, j0 + 0.5), 9);
    expect(g.log.some(l => l.includes('同じ高さになった'))).toBe(true);
  });
  it('掘り棒を作って手に持つと「掘る」。掘ると 50 cm 下がって土が取れ、埋めると戻る。もとの地形のデータは変わらない', () => {
    const g = newGame(); clearSpot(g);
    g.inv.add('branch'); g.inv.add('flake');
    expect(g.craft(g.recipes().find(r => r.id === 'dig_stick')!)).toBe(true);
    g.equip('dig_stick');
    const t = g.digTarget(), base = g.region.baseHeightAt(t.x, t.z), h0 = g.region.heightAt(t.x, t.z);
    expect(g.actions().find(a => a.id === 'dig')!.disabled).toBeUndefined();
    g.actions().find(a => a.id === 'dig')!.run();
    // 1回目は、もとの地面より 25〜75 cm 低い、50 cm 刻みの水平な床になる
    const f = g.region.heightAt(t.x, t.z);
    expect(h0 - f).toBeGreaterThanOrEqual(0.25 - 1e-6); expect(h0 - f).toBeLessThanOrEqual(0.75 + 1e-6);
    expect(Math.abs(f / DIG.step - Math.round(f / DIG.step))).toBeLessThan(1e-6);
    for (const [dx, dz] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]]) expect(g.region.heightAt(t.x + dx, t.z + dz)).toBeCloseTo(f, 9);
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

describe('水路（穴を掘って川の水をひく）', () => {
  /** 川のふち：川の中の点と、そこから離れる向き（陸へ） */
  function bank(g: Game) {
    const r = g.region, s = r.spawn;
    for (let k = 0; k < 40000; k++) {
      const x = s.x + ((k % 200) - 100) * 7.3, z = s.z + (Math.floor(k / 200) - 100) * 7.3;
      if (r.naturalWaterAt(x, z) !== 'river') continue;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        // 川のふちから陸へ 6 ます、水が無く、木や岩も無い
        let edge = -1; for (let t = 0; t < 30; t++) if (!r.naturalWaterAt(x + dx * t, z + dz * t)) { edge = t; break; }
        if (edge < 0) continue;
        const ex = Math.floor(x + dx * edge), ez = Math.floor(z + dz * edge);
        let ok = true; for (let t = 0; t < 6 && ok; t++) { const cx = ex + dx * t + 0.5, cz = ez + dz * t + 0.5; if (r.naturalWaterAt(cx, cz) || r.nodesNear(cx, cz, 3).some(n => n.r && Math.hypot(n.x - cx, n.z - cz) < n.r * n.scale + 1)) ok = false; }
        if (ok && r.naturalWaterAt(ex - dx + 0.5, ez - dz + 0.5)) return { ex, ez, dx, dz };
      }
    }
    throw new Error('川のふちが見つからない');
  }
  it('川のふちから陸へ掘ると水が入り、掘ったますがつながる間、同じ水面で広がる。水路の水は飲め、そばの畑はしめる', () => {
    const g = newGame(); const r = g.region; g.inv.add('dig_stick'); g.equip('dig_stick');
    const b = bank(g);
    const cell = (t: number) => ({ x: b.ex + b.dx * t + 0.5, z: b.ez + b.dz * t + 0.5 });
    // ふちのますから陸へ 4 ます、それぞれ 3 回ずつ掘る（その場で digCell）
    for (let t = 0; t < 4; t++) for (let k = 0; k < 3; k++) expect(g.digProblem(cell(t).x, cell(t).z, -1)).toBeNull(), r.digCell(cell(t).x, cell(t).z, -1);
    const lv = r.canal.get(r.digKey(Math.floor(cell(0).x), Math.floor(cell(0).z)));
    expect(lv).toBeDefined();
    expect(r.waterAt(cell(0).x, cell(0).z)).toBe('river');
    let wetN = 0; for (let t = 0; t < 4; t++) { const v = r.canal.get(r.digKey(Math.floor(cell(t).x), Math.floor(cell(t).z))); if (v !== undefined) { wetN++; expect(v).toBeCloseTo(lv!, 9); expect(r.heightAt(cell(t).x, cell(t).z)).toBeLessThan(v); } }
    expect(wetN).toBeGreaterThanOrEqual(2);
    // 掘っていないますには水は来ない
    expect(r.canal.has(r.digKey(Math.floor(cell(5).x), Math.floor(cell(5).z)))).toBe(false);
    // 水路のそばで「水を飲む」
    const P = g.player; P.x = cell(1).x + b.dz * 1.2; P.z = cell(1).z + b.dx * 1.2; P.y = r.heightAt(P.x, P.z);
    expect(g.actions().some(a => a.id === 'drink')).toBe(true);
    // 埋めると水が無くなる
    for (let t = 0; t < 4; t++) for (let k = 0; k < 3; k++) r.digCell(cell(t).x, cell(t).z, 1);
    expect(r.canal.size).toBe(0);
    expect(g.digProblem(b.ex - b.dx + 0.5, b.ez - b.dz + 0.5, -1)).toContain('川');
  });
});

describe('水路：川の岸のどこでも、ふちを水面より深く掘れば水が入る（2026-12-19「水路が繋がらない」）', () => {
  it('地域の川の岸（4 方向から）で、岸のますを掘り下げると水が入る', () => {
    const g = newGame(); const r = g.region, s = r.spawn;
    let tried = 0, ok = 0; const fails: string[] = [];
    for (let k = 0; k < 160000 && tried < 60; k++) {
      const x = s.x + ((k % 400) - 200) * 20 + 0.3, z = s.z + (Math.floor(k / 400) - 200) * 20 + 0.3;
      if (r.naturalWaterAt(x, z) !== 'river') continue;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        // 川から陸へ進んで、最初の掘れるます
        let c: { x: number; z: number } | null = null;
        for (let t = 0; t < 60; t += 0.25) { const px = Math.floor(x + dx * t) + 0.5, pz = Math.floor(z + dz * t) + 0.5; if (!g.digProblem(px, pz, -1)) { c = { x: px, z: pz }; break; } if (!r.naturalWaterAt(x + dx * t, z + dz * t) && t > 3) break; }
        if (!c) continue;
        tried++;
        for (let n = 0; n < 6 && !r.canal.size; n++) r.digCell(c.x, c.z, -1);
        if (r.canal.size) ok++; else fails.push(`${c.x},${c.z} floor ${r.heightAt(c.x, c.z).toFixed(2)} near ${r.waterNearCell(c.x, c.z)}`);
        r.digLoad([]);
      }
    }
    expect(tried).toBeGreaterThan(10);
    expect(ok / tried, fails.slice(0, 5).join(' / ')).toBeGreaterThanOrEqual(0.95);
  });
});
