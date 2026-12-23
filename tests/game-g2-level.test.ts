// G2-10（2026-12-22）：一括整地・建築時の自動整地 のテスト（描画なし）
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { planLevel, SOIL_M3 } from '../src/game/terraform';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);

/** 傾いた所（水から離れた所）に立ち、まわり 16 m の木と岩は切ったことにする */
function slope(g: Game, minSlope = 0.25, maxSlope = 0.45) {
  const r = g.region; let best = { x: 0, z: 0, s: 0 };
  for (let k = 0; k < 6400; k++) {
    const x = r.spawn.x + ((k % 80) - 40) * 30 + 0.5, z = r.spawn.z + (Math.floor(k / 80) - 40) * 30 + 0.5;
    if (!r.inBounds(x, z, 600) || r.nearWater(x, z, 40)) continue;
    const s = r.slopeAt(x, z); if (s > best.s && s < maxSlope) best = { x, z, s };
  }
  expect(best.s).toBeGreaterThan(minSlope);
  for (const n of r.nodesNear(best.x, best.z, 34)) if (n.r) { if (n.kind === 'boulder') n.r = 0; else r.fell(n, 0); }
  const P = g.player; P.x = best.x; P.z = best.z; P.facing = 0; P.y = r.heightAt(P.x, P.z);
  return best;
}
const flat = (g: Game, x0: number, z0: number, w: number, d: number) => {
  const hs: number[] = []; for (let j = z0; j < z0 + d; j++) for (let i = x0; i < x0 + w; i++) hs.push(g.region.cellHeight(i, j), g.region.heightAt(i + 0.02, j + 0.02), g.region.heightAt(i + 0.98, j + 0.98));
  return Math.max(...hs) - Math.min(...hs);
};

describe('一括整地', () => {
  it('石のシャベルを作って持つと「整地する」。5×5 m を水平にし、外周はなめらかな斜面に、削った土の余りは土になる', () => {
    const g = newGame(); slope(g);
    g.inv.add('branch'); g.inv.add('stone'); g.inv.add('cord'); g.inv.add('flake');
    expect(g.craft(g.recipes().find(r => r.id === 'stone_shovel')!)).toBe(true);
    g.equip('stone_shovel');
    g.actions().find(a => a.id === 'level')!.run();
    expect(g.levelGhost).toBeTruthy();
    const p = g.levelPlan()!;
    expect(p.w).toBe(5); expect(p.blocked).toEqual([]);
    expect(flat(g, p.x0, p.z0, 5, 5)).toBeGreaterThan(0.5); // 整地前は傾いている
    g.inv.add('soil', 200); const soil0 = g.inv.count('soil'), min0 = g.weather.minutes;
    expect(g.confirmLevel()).toBe(true);
    for (let k = 0; k < 5 && g.levelJobs.length; k++) g.workLevel(g.levelJobs[0]);
    expect(g.levelJobs.length).toBe(0);
    expect(flat(g, p.x0, p.z0, 5, 5)).toBeLessThan(1e-9);
    expect(g.region.cellHeight(p.x0, p.z0)).toBeCloseTo(p.target, 9);
    // 外周の段は、内側の高さともとの高さの間
    for (const c of p.cells.filter(c => c.ring)) { const h = g.region.cellHeight(c.i, c.j); expect(h).toBeGreaterThanOrEqual(Math.min(p.target, c.from) - 0.05); expect(h).toBeLessThanOrEqual(Math.max(p.target, c.from) + 0.05); }
    expect(Math.abs(g.inv.count('soil') - soil0 - p.soilNet)).toBeLessThanOrEqual(1);
    // 外周は段なしの斜面：平らな所から外へ 6 m、10 cm ごとに高さを調べても急な段が無い
    const cx = p.x0 + 2.5, cz = p.z0 + 2.5;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7]]) {
      let prev = g.region.heightAt(cx, cz);
      for (let t = 0.1; t < 8.5; t += 0.1) { const h = g.region.heightAt(cx + dx * t, cz + dz * t); expect(Math.abs(h - prev), `段 dir ${dx},${dz} t ${t.toFixed(1)}`).toBeLessThan(0.25); prev = h; }
    }
    expect(g.weather.minutes - min0).toBeGreaterThan(5);
    // 保存して読み直しても水平
    const s = JSON.parse(JSON.stringify(g.save())); const h = newGame(); expect(h.load(s)).toBe(true);
    expect(flat(h, p.x0, p.z0, 5, 5)).toBeLessThan(1e-9);
  });
  it('高さは上下に変えられ、広さは 3・5・10・20 と自由（幅と奥行き）から選べる', () => {
    const g = newGame(); slope(g); g.inv.add('stone_shovel'); g.equip('stone_shovel'); g.beginLevel();
    const a = g.levelPlan()!; g.levelGhost!.off = 2; const b = g.levelPlan()!;
    expect(b.target).toBeCloseTo(a.auto + 1, 9);
    for (const s of [3, 10, 20] as const) { g.setLevelSize(s); expect(g.levelPlan()!.w).toBe(s); }
    g.setLevelSize('free'); g.resizeLevel(2, -1); const f = g.levelPlan()!; expect([f.w, f.d]).toEqual([22, 19]);
  });
  it('木・建物・川の中は赤（整地できない）。土が足りなければ要る数を出す', () => {
    const g = newGame(); const best = slope(g); g.inv.add('stone_shovel'); g.equip('stone_shovel'); g.beginLevel();
    const p = g.levelPlan()!;
    g.placeStructure('storage', p.x0 + 2.5, p.z0 + 2.5, 0);
    const q = g.levelPlan()!; expect(q.blocked.some(b => b.why.includes('物置'))).toBe(true);
    expect(g.levelProblem(q)).toContain('整地できない');
    g.placed = g.placed.filter(o => o.kind !== 'storage');
    g.levelGhost!.off = 3; // 高く盛る
    const hi = g.levelPlan()!; expect(hi.soilNet).toBeLessThan(0);
    expect(g.levelProblem(hi)).toMatch(/土があと \d+ 要る/);
    void best;
  });
  it('20×20 m は何回かに分けて進める（途中で保存しても続きができる）', () => {
    const g = newGame(); slope(g, 0.04, 0.12); g.inv.add('stone_shovel'); g.equip('stone_shovel'); g.beginLevel(); g.setLevelSize(20);
    const p = g.levelPlan()!; expect(p.blocked.map(b => b.why + '@' + (b.i - p.x0) + ',' + (b.j - p.z0)).slice(0, 5)).toEqual([]);
    g.inv.add('soil', 3000);
    expect(g.confirmLevel()).toBe(true);
    const job = g.levelJobs[0]; expect(job).toBeTruthy(); expect(job.cells.length).toBeGreaterThan(0);
    const s = JSON.parse(JSON.stringify(g.save())); const h = newGame(); expect(h.load(s)).toBe(true);
    expect(h.levelJobs.length).toBe(1);
    h.player.x = h.levelJobs[0].x; h.player.z = h.levelJobs[0].z;
    // 合間に水を飲み・食べ・休んだことにする
    for (let k = 0; k < 40 && h.levelJobs.length; k++) { Object.assign(h.body, { water: 2.4, kcal: 1800, fatigue: 10 }); h.actions().find(a => a.id === 'levelGo')!.run(); }
    expect(h.levelJobs.length).toBe(0);
    expect(flat(h, p.x0, p.z0, 20, 20)).toBeLessThan(1e-9);
  });
});

describe('建築時の自動整地（最優先）', () => {
  it('傾いた所に簡易住居を建てると、建物とまわり 1.5 m を自動で水平にしてから建てる（浮かない・埋まらない）', () => {
    const g = newGame(); slope(g, 0.3);
    g.inv.add('stone_shovel'); g.inv.add('branch', 8); g.inv.add('leaves', 6); g.inv.add('cord', 2); g.inv.add('flake'); g.inv.add('soil', 300);
    g.beginBuild('shelter'); expect(g.ghost!.level).toBe(true);
    const at = g.ghostPos()!;
    // 自動整地を切ると、傾きが急すぎて建てられない
    g.ghost!.level = false; expect(g.buildProblem('shelter', at.x, at.z, at.rot)).toContain('傾き'); g.ghost!.level = true;
    expect(g.buildProblem('shelter', at.x, at.z, at.rot)).toBeNull();
    expect(g.confirmBuild() || g.log.slice(-3).join(' / ')).toBe(true);
    for (let k = 0; k < 10 && g.levelJobs.length; k++) g.workLevel(g.levelJobs[0]);
    const sh = g.placed.find(o => o.kind === 'shelter')!;
    expect(sh).toBeTruthy();
    expect(g.isLevelUnder(sh)).toBe(true);
    // 建物のまわり 1.5 m も平ら
    const hs = [-2.9, 0, 2.9].flatMap(dx => [-2.9, 0, 2.9].map(dz => g.region.heightAt(sh.x + dx, sh.z + dz)));
    expect(Math.max(...hs) - Math.min(...hs)).toBeLessThan(1e-9);
    expect(g.inv.count('branch')).toBe(0); // 材料は使った
  });
  it('前に建てた傾いた建物も、シャベルを持って近くで「下を水平に」で直せる', () => {
    const g = newGame(); slope(g, 0.3); g.inv.add('stone_shovel'); g.equip('stone_shovel'); g.inv.add('soil', 300);
    const P = g.player; g.placeStructure('shelter', P.x + 4, P.z, 0);
    const sh = g.placed.find(o => o.kind === 'shelter')!;
    expect(g.isLevelUnder(sh)).toBe(false);
    const a = g.actions().find(x => x.id === 'fixLevel')!; expect(a.disabled).toBeUndefined(); a.run();
    for (let k = 0; k < 10 && g.levelJobs.length; k++) { const j = g.levelJobs[0], n0 = j.cells.length; g.workLevel(j); if (j.cells.length === n0) throw new Error('進まない ' + g.log.slice(-3).join(' / ') + ' tool=' + g.earthTool() + ' soil=' + g.inv.count('soil')); }
    if (!g.isLevelUnder(sh)) { const pts = g.footprint(sh.kind, sh.x, sh.z, 0); throw new Error(JSON.stringify(pts.map(q => [+q.x.toFixed(2), +q.z.toFixed(2), +g.region.heightAt(q.x, q.z).toFixed(2), g.region.dig.get(g.region.digKey(Math.floor(q.x), Math.floor(q.z)))]))); }
  });
});

describe('水', () => {
  it('整地で水が宙に浮かない：水路のますを高く整地すると水はなくなり、水の残るますは床が水面より低い', () => {
    const g = newGame(); const r = g.region;
    // 川のふちを探して水路を掘る
    let c: { x: number; z: number } | null = null;
    for (let k = 0; k < 160000 && !c; k++) { const x = r.spawn.x + ((k % 400) - 200) * 20 + 0.3, z = r.spawn.z + (Math.floor(k / 400) - 200) * 20 + 0.3; if (r.naturalWaterAt(x, z) !== 'river') continue;
      for (let t = 0; t < 40; t += 0.5) { const px = Math.floor(x + t) + 0.5; if (!r.naturalWaterAt(px, z) && !g.digProblem(px, z, -1)) { c = { x: px, z: Math.floor(z) + 0.5 }; break; } } }
    for (let t = 0; t < 4; t++) for (let k = 0; k < 6; k++) r.digCell(c!.x + t, c!.z, -1);
    expect(r.canal.size).toBeGreaterThan(0);
    const before = r.canal.size;
    const p = planLevel(r, Math.floor(c!.x) + 1, Math.floor(c!.z) - 1, 3, 3, (i, j, inn) => g.levelCheck(i, j, inn), r.cellHeight(Math.floor(c!.x) + 6, Math.floor(c!.z)) + 1, false);
    r.setLevels(p.cells.map(x => [x.i, x.j, x.to] as const));
    expect(r.canal.size).toBeLessThan(before);
    for (const [k, lv] of r.canal) { const i = Math.floor(k / 2_000_001) - 1_000_000, j = (k % 2_000_001) - 1_000_000; expect(r.cellHeight(i, j)).toBeLessThan(lv); }
    expect(SOIL_M3).toBe(0.5);
  });
});

describe('体の限界', () => {
  it('水分・空腹・疲れが限界に近いと、整地を続けず知らせる', () => {
    const g = newGame(); slope(g); g.inv.add('stone_shovel'); g.equip('stone_shovel'); g.inv.add('soil', 500);
    g.beginLevel(); g.setLevelSize(10); g.body.water = 0.4;
    const p = g.levelPlan()!; g.confirmLevel();
    expect(g.levelJobs[0].cells.length).toBe(g.levelJobs[0].total);
    expect(g.log.at(-1)).toContain('水分が限界');
    void p;
  });
});

describe('となりあう整地（2026-12-24「段差」）', () => {
  it('高さの違う床をとなりに整地すると、間は段でなく斜面でつながる。前の床の、斜面から離れた所は水平のまま', () => {
    const g = newGame(); slope(g); g.inv.add('stone_shovel'); g.equip('stone_shovel'); g.inv.add('soil', 3000);
    g.beginLevel(); const a = g.levelPlan()!; expect(g.confirmLevel()).toBe(true);
    for (let k = 0; k < 6 && g.levelJobs.length; k++) g.workLevel(g.levelJobs[0]);
    const P = g.player; P.x += 6; g.beginLevel(); g.levelGhost!.off = 3;
    const b = g.levelPlan()!; expect(g.levelProblem(b)).toBeNull();
    g.confirmLevel(); for (let k = 0; k < 8 && g.levelJobs.length; k++) g.workLevel(g.levelJobs[0]);
    expect(Math.abs(b.target - a.target)).toBeGreaterThan(0.6);
    // A の真ん中から B の真ん中へ 10 cm ずつ：段（25 cm 以上の急な差）が無い
    const ax = a.x0 + 2.5, az = a.z0 + 2.5, bx = b.x0 + 2.5, bz = b.z0 + 2.5, n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.1);
    let prev = g.region.heightAt(ax, az);
    for (let k = 1; k <= n; k++) { const h = g.region.heightAt(ax + (bx - ax) * k / n, az + (bz - az) * k / n); expect(Math.abs(h - prev), `k ${k}`).toBeLessThan(0.25); prev = h; }
    expect(g.region.heightAt(bx, bz)).toBeCloseTo(b.target, 6);
    expect(g.region.heightAt(ax - 1.5, az)).toBeCloseTo(a.target, 6);
  });
});
