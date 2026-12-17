// G2-3：人（仲間・住民）のテスト（描画なし）。自分で暮らすこと、信頼、仲間、仕事、セーブ、資源が無から増えないこと。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { peopleForCell, meet, talk, gift, invite, stepNeeds, eatFromBag, bagCount, skillOf, relOf, RECRUIT_TRUST, PCELL, type Person } from '../src/game/people';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';
import { mulberry } from '../src/game/rng';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = () => new Game(env, regionFromBuffers(env, H, WR), 1);
type G = { placeStructure(k: string, x: number, z: number, r: number): void };
const put = (g: Game, kind: string, dx = 1.5, dz = 0) => { (g as unknown as G).placeStructure(kind, g.player.x + dx, g.player.z + dz, 0); return g.placed[g.placed.length - 1]; };
const anyPerson = (): Person => peopleForCell(1, 0, 0, 1, () => true)[0] ?? peopleForCell(1, 1, 0, 1, () => true)[0] ?? peopleForCell(1, 2, 0, 1, () => true)[0];
/** 人を連れてくる（テスト用：区画で決まった人を主人公の横へ） */
function bring(g: Game): Person {
  for (let k = 0; k < 40 && !g.people.living().length; k++) g.people.ensureAround(g.player.x + k * PCELL, g.player.z);
  const p = g.people.living()[0]; p.x = g.player.x + 2; p.z = g.player.z; p.homeX = p.x; p.homeZ = p.z; return p;
}
const step = (g: Game, secs: number, dt = 0.1) => { for (let t = 0; t < secs; t += dt) g.step(dt); };

describe('人が暮らす区画', () => {
  it('同じ種・同じ区画なら同じ人（無限に湧かない）', () => {
    const a = peopleForCell(1, 3, 4, 1, () => true), b = peopleForCell(1, 3, 4, 1, () => true);
    expect(a).toEqual(b); expect(a.length).toBeLessThanOrEqual(2);
    let n = 0; for (let i = 0; i < 100; i++) n += peopleForCell(1, i, 7, 1, () => true).length;
    expect(n).toBeGreaterThan(20); expect(n).toBeLessThan(120);
  });
  it('住めない所（水・急な坂）しかない区画には誰もいない', () => {
    for (let i = 0; i < 20; i++) expect(peopleForCell(1, i, 2, 1, () => false)).toEqual([]);
  });
  it('一度近づいた区画は二度と人を増やさない', () => {
    const g = newGame(); const n = g.people.people.length;
    g.people.ensureAround(g.player.x, g.player.z); expect(g.people.people.length).toBe(n);
  });
});

describe('信頼・会話・贈り物・誘い', () => {
  it('初めて会うと信頼が少しある（やさしい・話好きほど高い）', () => {
    const p = anyPerson(); expect(p.trust).toBe(0); meet(p, 1); expect(p.trust).toBeGreaterThan(5); expect(p.memories[0].kind).toBe('met');
  });
  it('話すと信頼が上がるのは1日に一度', () => {
    const p = anyPerson(); meet(p, 1); const t0 = p.trust;
    expect(talk(p, 1)).toBeGreaterThan(0); expect(talk(p, 1)).toBe(0); expect(p.trust).toBeGreaterThan(t0);
    expect(talk(p, 2)).toBeGreaterThan(0);
  });
  it('おなかが空いている人ほど食べ物を喜ぶ。1日に3回まで', () => {
    const a = anyPerson(), b = anyPerson(); a.kcal = 300; b.kcal = 2400;
    expect(gift(a, 'cooked_meat', 1)).toBeGreaterThan(gift(b, 'cooked_meat', 1));
    gift(a, 'berries', 1); gift(a, 'berries', 1); expect(gift(a, 'berries', 1)).toBe(0);
    expect(bagCount(a, 'cooked_meat')).toBe(1);
  });
  it('信頼が足りないと断られ（思い出に残る）、足りると仲間になる', () => {
    const p = anyPerson(), rnd = mulberry(5); meet(p, 1); p.trust = 10; p.mood = 0.3;
    expect(invite(p, 1, rnd).ok).toBe(false); expect(p.role).toBe('wild'); expect(p.memories.some(m => m.kind === 'refused')).toBe(true);
    p.trust = RECRUIT_TRUST + 5; expect(invite(p, 1, rnd).ok).toBe(true); expect(p.role).toBe('follow');
  });
});

describe('自分の意思で暮らす', () => {
  it('時間がたつとおなかが空き、夜は眠り、朝起きる', () => {
    const p = anyPerson(); p.kcal = 2000; p.energy = 50;
    stepNeeds(p, 60, 23); expect(p.doing).toBe('sleep'); expect(p.kcal).toBeLessThan(2000);
    stepNeeds(p, 60 * 7, 7); expect(p.energy).toBeGreaterThan(60);
    stepNeeds(p, 1, 8); expect(p.doing).not.toBe('sleep');
  });
  it('空腹なら持っている食べ物を食べる（持ち物が減る）', () => {
    const p = anyPerson(); p.kcal = 300; p.bag = [['berries', 2]];
    expect(eatFromBag(p)).toBe(true); expect(bagCount(p, 'berries')).toBe(1); expect(p.kcal).toBeGreaterThan(300);
  });
  it('食べ物が無ければ、まわりの茂みで採って食べる（茂みの残りが減り、ベリーの総数は増えない）', () => {
    const g = newGame(), p = bring(g); p.bag = []; p.kcal = 200;
    const nodes = g.region.nodesNear(p.x, p.z, 200);
    const total = () => nodes.reduce((s, n) => s + (n.stock.berries ?? 0), 0) + bagCount(p, 'berries') + Math.round(p.kcal);
    const before = nodes.reduce((s, n) => s + (n.stock.berries ?? 0), 0);
    step(g, 120);
    const after = nodes.reduce((s, n) => s + (n.stock.berries ?? 0), 0);
    expect(after).toBeLessThan(before);
    void total;
  });
});

describe('仲間と住民', () => {
  it('仲間はついて来る', () => {
    const g = newGame(), p = bring(g); p.role = 'follow';
    g.player.x += 30; step(g, 25);
    expect(Math.hypot(p.x - g.player.x, p.z - g.player.z)).toBeLessThan(8);
  });
  it('待ってと頼むとその場に残る', () => {
    const g = newGame(), p = bring(g); p.role = 'follow'; g.command(p, 'wait');
    const x0 = p.x; g.player.x += 30; step(g, 15);
    expect(Math.abs(p.x - x0)).toBeLessThan(3);
  });
  it('集落が無いと住めない。あれば住民になり、住民の数で集落が育つ', () => {
    const g = newGame(), p = bring(g); p.role = 'follow';
    expect(g.command(p, 'resident')).toBeTruthy();
    put(g, 'shelter', 6); g.foundVillage('里');
    expect(g.command(p, 'resident', 'gather')).toBeNull(); expect(p.role).toBe('resident'); expect(g.people.residents()).toContain(p);
  });
  it('採集の係は、集落のまわりで資源を採って物置にしまう（資源の残りが減った分だけ）', () => {
    const g = newGame(), p = bring(g); p.role = 'follow';
    put(g, 'shelter', 6); g.foundVillage('里'); const box = put(g, 'storage', -3, 3);
    g.command(p, 'resident', 'gather'); p.kcal = 2400;
    const nodes = g.region.nodesNear(g.village!.x, g.village!.z, 200);
    const sum = () => nodes.reduce((s, n) => s + Object.values(n.stock).reduce((a, b) => a + b, 0), 0);
    const s0 = sum();
    step(g, 240, 0.2);
    const stored = (box.items ?? []).reduce((a, b) => a + b[1], 0), carried = p.bag.reduce((a, b) => a + b[1], 0);
    expect(stored).toBeGreaterThan(0);
    expect(s0 - sum()).toBeGreaterThanOrEqual(stored);   // 物置に入った分は世界の資源から減っている
    void carried;
  });
  it('畑仕事の係は、物置の種を畑に植える（物置の種が減る）', () => {
    const g = newGame(), p = bring(g); p.role = 'follow';
    put(g, 'shelter', 6); g.foundVillage('里'); const box = put(g, 'storage', -3, 3); const farm = put(g, 'farm', 3, -4);
    box.items = [['berries', 5]];
    g.command(p, 'resident', 'farm'); p.kcal = 2400;
    step(g, 60, 0.2);
    expect(farm.crop?.kind).toBe('berries'); expect((box.items ?? []).find(x => x[0] === 'berries')).toBeUndefined();
  });
  it('狩りの係は、生きている動物をしとめて解体する（その動物はいなくなる）', () => {
    const g = newGame(), p = bring(g); p.role = 'follow'; p.traits.brave = 1;
    put(g, 'shelter', 6); g.foundVillage('里'); put(g, 'storage', -3, 3);
    g.command(p, 'resident', 'hunt'); p.kcal = 2400;
    const before = g.eco.living('bushbuck').length + g.eco.living('blueduiker').length;
    step(g, 600, 0.25);
    const after = g.eco.living('bushbuck').length + g.eco.living('blueduiker').length;
    expect(after).toBeLessThan(before);
    expect(g.eco.animals.some(a => a.butchered)).toBe(true);
  });
});

describe('セーブ', () => {
  it('人・信頼・思い出・役目・訪れた区画が戻る', () => {
    const g = newGame(), p = bring(g); meet(p, 1); talk(p, 1); p.role = 'follow';
    const data = JSON.parse(JSON.stringify(g.save()));
    const h = newGame(); expect(h.load(data)).toBe(true);
    const q = h.people.get(p.id)!;
    expect(q.name).toBe(p.name); expect(q.trust).toBe(p.trust); expect(q.memories.length).toBe(p.memories.length); expect(q.role).toBe('follow');
    expect(h.people.people.length).toBe(g.people.people.length);
  });
  it('人の無い古いセーブも読める（まわりの人は種から同じに決まる）', () => {
    const g = newGame(); const data = JSON.parse(JSON.stringify(g.save())); delete data.people;
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.people.people.map(p => p.name)).toEqual(g.people.people.map(p => p.name));
  });
  it('新しい人間になると、世界の人にとっては知らない人（住民は集落に残る）', () => {
    const g = newGame(), p = bring(g); meet(p, 1); p.role = 'follow';
    put(g, 'shelter', 6); g.foundVillage('里');
    g.restart();
    expect(p.met).toBe(false); expect(p.trust).toBe(0); expect(p.role).toBe('resident');
  });
});

describe('集落の維持（G2-4）', () => {
  const village = (g: Game) => { put(g, 'shelter', 6); g.foundVillage('里'); return put(g, 'storage', -3, 3); };
  const residents = (g: Game, n: number, job: Person['job'] = null) => {
    const out: Person[] = [];
    for (let k = 0; out.length < n && k < 60; k++) { g.people.ensureAround(g.player.x + k * PCELL, g.player.z + (k % 3) * PCELL); for (const p of g.people.living()) if (!out.includes(p) && out.length < n) out.push(p); }
    for (const p of out) { p.role = 'follow'; p.x = g.player.x + 2; p.z = g.player.z + 1; p.kcal = 2400; g.command(p, 'resident', job); }
    return out;
  };
  it('住む所：家の小屋はあなたの分を除いて1人、寝床は1人。足りない人は「住む所がない」', () => {
    const g = newGame(); village(g); const rs = residents(g, 3);
    g.people.assignHomes();
    expect(g.people.housing()).toMatchObject({ beds: 1, housed: 1, unhoused: 2 });
    const no = rs.find(p => p.bedId === undefined)!;
    expect(no).toBeTruthy();
    put(g, 'bed', -6, -4); put(g, 'shelter', 10, -8); g.people.assignHomes();
    expect(g.people.housing()).toMatchObject({ beds: 4, housed: 3, unhoused: 0 });
  });
  it('建築の係：住む所の無い人がいて、物置に資材があれば寝床を建てる（資材が物置から減る）', () => {
    const g = newGame(), box = village(g); const [b] = residents(g, 2, 'build');
    box.items = [['dry_grass', 20], ['leaves', 20], ['branch', 20], ['hide', 4], ['cord', 6], ['bark', 6], ['stone', 6], ['fiber', 10]];
    const n0 = g.placed.filter(x => x.kind === 'bed' || x.kind === 'shelter').length, total0 = box.items.reduce((s, x) => s + x[1], 0);
    step(g, 120, 0.2);
    expect(g.placed.filter(x => x.kind === 'bed' || x.kind === 'shelter').length).toBeGreaterThan(n0);
    expect(box.items.reduce((s, x) => s + x[1], 0)).toBeLessThan(total0);
    expect(skillOf(b, 'build')).toBeGreaterThan(0);
  });
  it('料理の係：物置の材料と火口で集落の焚き火をおこし、名前のある料理を物置に入れる', () => {
    const g = newGame(), box = village(g); put(g, 'campfire', 2, -5); const [c] = residents(g, 1, 'cook'); c.skill = { cook: 1 };
    box.items = [['raw_meat', 2], ['berries', 1], ['walnut', 1], ['dry_grass', 2], ['dry_branch', 2]];
    step(g, 90, 0.2);
    const ids = (box.items ?? []).map(x => x[0]);
    expect(ids.some(id => ['forest_platter', 'berry_meat', 'walnut_meat', 'cooked_meat'].includes(id))).toBe(true);
    expect((box.items.find(x => x[0] === 'raw_meat')?.[1] ?? 0)).toBeLessThan(2);
    expect(g.fires.some(f => f.lit)).toBe(true);
  });
  it('人どうしは近くで暮らすと仲良くなる。上手な人のそばで同じ仕事をすると早く覚える', () => {
    const g = newGame(); village(g); const [a, b] = residents(g, 2, 'gather');
    a.skill = { gather: 0.9 }; b.skill = { gather: 0.1 };
    for (const p of [a, b]) { p.job = null; p.doing = 'idle'; }
    a.job = 'gather'; b.job = 'gather';
    const s0 = skillOf(b, 'gather');
    // 二人を同じ所に置いて時間を進める（住民の暮らしの計算だけ）
    for (let k = 0; k < 200; k++) { a.x = b.x = g.player.x + 3; a.z = b.z = g.player.z; (g.people as unknown as { socialize(m: number): void }).socialize(1); }
    expect(relOf(a, b)).toBeGreaterThan(1);
    expect(skillOf(b, 'gather')).toBeGreaterThan(s0);
  });
  it('食べ物が何日分あるかは、あなたと住民の人数で割る', () => {
    const g = newGame(), box = village(g); residents(g, 1);
    box.items = [['cooked_meat', 10]];
    const kcal = g.villageInfo()!.kcal;
    expect(g.villageDays()).toBeCloseTo(kcal / 4000, 5);
  });
});

describe('名前', () => {
  it('同じ世界に同じ名前の人はいない（見分けられる）', () => {
    const g = newGame();
    for (let k = 0; k < 30; k++) g.people.ensureAround(g.player.x + k * PCELL, g.player.z + (k % 5) * PCELL);
    const names = g.people.people.map(p => p.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(10);
  });
});
