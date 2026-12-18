// G2-7 恋愛・家族のテスト（描画なし）。大人どうしが、おたがいの気持ちで決めること（断る・別れるのも自由）を確かめる。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { PCELL, befriend, type Person } from '../src/game/people';
import { LOVE, addAffection, affinity, bondDay, confess, marry, moveIn, npcRomanceDay } from '../src/game/romance';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);
type G = { placeStructure(k: string, x: number, z: number, r: number): void };
const put = (g: Game, kind: string, dx = 1.5, dz = 0) => { (g as unknown as G).placeStructure(kind, g.player.x + dx, g.player.z + dz, 0); return g.placed[g.placed.length - 1]; };
function people(g: Game, n: number): Person[] {
  for (let k = 0; k < 60 && g.people.living().length < n; k++) g.people.ensureAround(g.player.x + k * PCELL, g.player.z + (k % 3) * PCELL);
  const ps = g.people.living().slice(0, n);
  ps.forEach((p, i) => { p.x = g.player.x + 2 + i; p.z = g.player.z; p.homeX = p.x; p.homeZ = p.z; p.met = true; });
  return ps;
}
const yes = () => 0, no = () => 0.999;

describe('あなたとの恋愛', () => {
  it('「好き」は仲良し（信頼 50）になってから育つ', () => {
    const g = newGame(), [p] = people(g, 1);
    p.trust = 30; expect(addAffection(p, 10)).toBe(0);
    p.trust = 60; expect(addAffection(p, 10)).toBe(10);
  });
  it('気持ちを伝える：相手が決める。「好き」が足りないと断られ、その日はもう言えない。十分なら付き合う', () => {
    const g = newGame(), [p] = people(g, 1); p.trust = 70; p.affection = 40;
    const r1 = confess(p, 3, yes); expect(r1.ok).toBe(false); expect(p.bond).toBeUndefined();
    expect(p.affection).toBe(37);
    expect(confess(p, 3, yes).line).toContain('また今度');
    p.affection = 80;
    p.affection = 62; expect(confess(p, 4, no).ok).toBe(false);     // 受け入れるかは相手しだい（確率）
    p.affection = 80;
    const r = confess(p, 5, yes); expect(r.ok).toBe(true); expect(p.bond).toEqual({ with: 'player', stage: 'dating', since: 5 });
  });
  it('ほかに相手がいる人には伝えられない', () => {
    const g = newGame(), [a, b] = people(g, 2); a.trust = 90; a.affection = 90;
    a.bond = { with: b.id, stage: 'dating', since: 1 };
    expect(confess(a, 3, yes)).toEqual({ ok: false, line: 'ほかに大切な人がいる' });
  });
  it('いっしょに暮らす：交際2日・「好き」75・集落の中のあなたの家（小屋）。相手はあなたの家に住む', () => {
    const g = newGame(), [p] = people(g, 1); p.trust = 80; p.affection = 80;
    const home = put(g, 'shelter', 5); g.foundVillage('里');
    expect(g.map.home?.placedId).toBe(home.id);
    p.bond = { with: 'player', stage: 'dating', since: g.weather.day };
    expect(g.moveInWith(p).ok).toBe(false);          // まだ2日たっていない
    p.bond.since -= LOVE.liveDays;
    expect(g.moveInWith(p).ok).toBe(true);
    expect(p.bond.stage).toBe('living'); expect(p.role).toBe('resident'); expect(p.bedId).toBe(home.id);
  });
  it('結婚：交際5日・「好き」90。集落の人が祝う', () => {
    const g = newGame(), [p, q] = people(g, 2); p.trust = 90; p.affection = 85; p.bond = { with: 'player', stage: 'living', since: 0 };
    q.role = 'resident'; q.mood = 0;
    expect(marry(p, 3).ok).toBe(false);
    expect(g.proposeTo(p).ok).toBe(false);   // 「好き」が 90 に届かない
    p.affection = 95; p.bond.since = g.weather.day - LOVE.marryDays;
    expect(g.proposeTo(p).ok).toBe(true); expect(p.bond.stage).toBe('married'); expect(q.mood).toBeGreaterThan(0);
  });
  it('気にかけない日が続くとさめて、30 を下回ると相手から別れを告げる', () => {
    const g = newGame(), [p] = people(g, 1); p.trust = 80; p.affection = 40; p.bond = { with: 'player', stage: 'dating', since: 0 }; p.caredDay = 0;
    let ended = false;
    for (let d = 1; d < 20 && !ended; d++) ended = bondDay(p, d) === 'breakup';
    expect(ended).toBe(true); expect(p.bond).toBeUndefined();
    // 毎日話していればさめない
    const [q] = people(g, 1); q.trust = 80; q.affection = 40; q.bond = { with: 'player', stage: 'dating', since: 0 };
    for (let d = 1; d < 20; d++) { q.caredDay = d; expect(bondDay(q, d)).toBeNull(); }
  });
  it('moveIn は家が無いと進まない', () => {
    const g = newGame(), [p] = people(g, 1); p.trust = 80; p.affection = 90; p.bond = { with: 'player', stage: 'dating', since: 0 };
    expect(moveIn(p, 10, false).ok).toBe(false);
  });
});

describe('住民どうし', () => {
  it('仲が良く相性が合う2人は、交際 → 同居（同じ小屋）→ 結婚。相性が合わない2人は友だちのまま', () => {
    const g = newGame(), ps = people(g, 4);
    for (const p of ps) p.role = 'resident';
    // 相性の合う組と合わない組を探す
    const pairs: [Person, Person][] = [];
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) pairs.push([ps[i], ps[j]]);
    const good = pairs.find(([a, b]) => affinity(a, b, 1) >= 0.5), bad = pairs.find(([a, b]) => affinity(a, b, 1) < 0.5);
    expect(good).toBeTruthy();
    for (const [a, b] of pairs) befriend(a, b, 80);
    const [a, b] = good!;
    let stage = '';
    for (let d = 1; d <= 40; d++) for (const e of npcRomanceDay(ps, d, 1)) if ((e.a === a.id && e.b === b.id) || (e.a === b.id && e.b === a.id)) stage = e.type;
    if (a.bond?.with === b.id) { expect(stage).toBe('married'); expect(a.bond.stage).toBe('married'); expect(b.bond!.with).toBe(a.id); }
    else expect(a.bond !== undefined || b.bond !== undefined).toBe(true);   // どちらかがほかの相性の合う人と先に結ばれた
    if (bad) { const [c, d2] = bad; expect(c.bond?.with === d2.id).toBe(false); }
  });
  it('同居した2人は、相手の小屋に空きがあれば同じ小屋に住む', () => {
    const g = newGame(), [a, b] = people(g, 2);
    put(g, 'shelter', 5); g.foundVillage('里'); const s2 = put(g, 'shelter', -6, 6); put(g, 'shelter', 6, -8);
    for (const p of [a, b]) g.command(p, 'resident', null);
    a.bond = { with: b.id, stage: 'living', since: 0 }; b.bond = { with: a.id, stage: 'living', since: 0 };
    a.bedId = s2.id; b.bedId = undefined;
    g.people.assignHomes();
    expect(b.bedId).toBe(a.bedId);
  });
  it('セーブして再開すると交際の状態が戻る', () => {
    const g = newGame(), [p] = people(g, 1); p.trust = 80; p.affection = 77; p.bond = { with: 'player', stage: 'dating', since: 2 };
    const h = newGame(); expect(h.load(JSON.parse(JSON.stringify(g.save())))).toBe(true);
    const q = h.people.get(p.id)!; expect(q.bond).toEqual(p.bond); expect(q.affection).toBe(77);
  });
});
