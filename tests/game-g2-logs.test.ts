// G2-8（2026-12-19）：木を切り倒して丸太にし、1本ずつ自由に置いて家を建てる のテスト（描画なし）
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { LOG, isHouse, pushOut, restY, settle, shelterAt, type Log } from '../src/game/logs';
import { FELL_REGROW_DAYS, regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);

const flat = () => 0;
let nid = 1;
const put = (logs: Log[], x: number, z: number, yaw: number, pitch = 0, len: number = LOG.len) => {
  const l: Log = { id: nid++, x, z, yaw, pitch, len, r: LOG.r, y: 0 };
  l.y = restY(logs, flat, l); logs.push(l); return l;
};
/** 3 m 四方の丸太小屋（壁 layers 段を井桁に組み、屋根を roof 本渡す） */
function cabin(layers = 7, roof = 12, openSides = 0) {
  const logs: Log[] = [];
  for (let k = 0; k < layers; k++) {
    put(logs, 0, 1.5, Math.PI / 2); if (openSides < 1) put(logs, 0, -1.5, Math.PI / 2);
    put(logs, 1.5, 0, 0); if (openSides < 2) put(logs, -1.5, 0, 0);
  }
  for (let i = 0; i < roof; i++) put(logs, -1.54 + i * 0.28, 0, 0);
  return logs;
}

describe('丸太の置き方（地面・ほかの丸太の上に載る）', () => {
  it('寝かせると地面に載り、同じ所に重ねると上に積まれ、交差させると上に渡る', () => {
    const logs: Log[] = [];
    const a = put(logs, 0, 0, 0); expect(a.y).toBeCloseTo(LOG.r, 5);
    const b = put(logs, 0, 0, 0); expect(b.y).toBeCloseTo(LOG.r * 3, 5);
    const c = put(logs, 0, 0, Math.PI / 2); expect(c.y).toBeCloseTo(LOG.r * 5, 5);
    const d = put(logs, 0.3, 0, 0); expect(d.y).toBeCloseTo(LOG.r * 7, 5); // となり（30 cm）は、交差した丸太の上に載る
    const e = put(logs, 3, 3, 0); expect(e.y).toBeCloseTo(LOG.r, 5);      // 離れた所は地面
  });
  it('立てると下の端が地面に着く。傾けると下の端が地面に着く', () => {
    const logs: Log[] = [];
    const v = put(logs, 0, 0, 0, Math.PI / 2); expect(v.y).toBeCloseTo(LOG.len / 2, 5);
    const t = put(logs, 5, 0, 0, Math.PI / 6); expect(t.y - Math.sin(Math.PI / 6) * LOG.len / 2 - LOG.r * Math.cos(Math.PI / 6)).toBeCloseTo(0, 5);
  });
  it('下の丸太を取りのけると、上の丸太は落ちる', () => {
    const logs: Log[] = []; put(logs, 0, 0, 0); const top = put(logs, 0, 0, 0);
    logs.splice(0, 1); expect(settle(logs, flat)).toBe(1); expect(top.y).toBeCloseTo(LOG.r, 5);
  });
  it('1本だけ寝かせた丸太はまたげる。2段に積むと通れない', () => {
    const logs: Log[] = []; put(logs, 0, 0, Math.PI / 2);
    expect(pushOut(logs, 0, 0.1, 0)).toBeNull();
    put(logs, 0, 0, Math.PI / 2);
    const p = pushOut(logs, 0, 0.1, 0)!; expect(Math.abs(p.z)).toBeGreaterThanOrEqual(LOG.r + LOG.bodyR - 1e-6);
  });
});

describe('家の判定（壁と屋根）', () => {
  it('四方を壁で囲い、屋根をかけると家。屋根が無い・壁が2面無いと家ではない', () => {
    expect(isHouse(shelterAt(cabin(), flat, 0, 0))).toBe(true);
    expect(isHouse(shelterAt(cabin(7, 0), flat, 0, 0))).toBe(false);
    expect(isHouse(shelterAt(cabin(7, 12, 1), flat, 0, 0))).toBe(true);   // 1面は出入り口として開いていてよい
    expect(isHouse(shelterAt(cabin(7, 12, 2), flat, 0, 0))).toBe(false);
    expect(isHouse(shelterAt(cabin(), flat, 8, 8))).toBe(false);          // 外は家ではない
  });
  it('掘った穴（まわりの地面が高い）に屋根をかけても家になる', () => {
    const pit = (x: number, z: number) => Math.max(Math.abs(x), Math.abs(z)) < 1.7 ? -2 : 0;
    const logs: Log[] = [];
    for (let i = 0; i < 13; i++) { const l: Log = { id: nid++, x: -1.68 + i * 0.28, z: 0, yaw: 0, pitch: 0, len: 4, r: LOG.r, y: 0 }; l.y = restY(logs, pit, l); logs.push(l); }
    expect(isHouse(shelterAt(logs, pit, 0, 0))).toBe(true);
  });
});

describe('ゲーム：木を切り倒す・丸太を置く・家になる', () => {
  it('石斧を手に持って木のそばで「木を切り倒す」と丸太が取れ、切り株になる（日がたつと木に戻る）', () => {
    const g = newGame();
    const tree = g.region.nodesNear(g.player.x, g.player.z, 400).find(n => n.kind === 'tree')!;
    g.player.x = tree.x + 1.2; g.player.z = tree.z; g.player.facing = Math.atan2(tree.x - g.player.x, tree.z - g.player.z);
    expect(g.actions().some(a => a.id === 'fell')).toBe(false); // 石斧が無い
    g.inv.add('stone_axe'); g.equip('stone_axe');
    const act = g.actions().find(a => a.id === 'fell')!;
    expect(act.note).toMatch(/丸太\d本/);
    const min0 = g.weather.minutes; act.run();
    expect(g.inv.count('log')).toBeGreaterThanOrEqual(2);
    expect(tree.felled).toBe(true);
    expect(g.weather.minutes - min0).toBeGreaterThanOrEqual(25);
    expect(g.actions().some(a => a.id === 'fell')).toBe(false);
    // 保存して読み直しても切り株のまま
    const s = JSON.parse(JSON.stringify(g.save())); const h = newGame(); expect(h.load(s)).toBe(true);
    expect(h.region.nodesNear(tree.x, tree.z, 1).find(n => n.id === tree.id)!.felled).toBe(true);
    h.region.regrowFelled(g.weather.day + FELL_REGROW_DAYS);
    expect(h.region.nodesNear(tree.x, tree.z, 1).find(n => n.id === tree.id)!.felled).toBe(false);
  });
  it('丸太を手に持つと「丸太を置く」。壁と屋根を組むと「丸太の家」ができ、家になり、雨をしのげる。拾うと家でなくなる', () => {
    const g = newGame();
    const P = g.player; P.y = g.region.heightAt(P.x, P.z);
    g.inv.add('log', 60); g.equip('log');
    expect(g.actions().some(a => a.id === 'placeLog')).toBe(true);
    g.actions().find(a => a.id === 'placeLog')!.run(); expect(g.logGhost).toBeTruthy(); expect(g.ghostLog()).toBeTruthy(); g.cancelLog();
    const cx = P.x, cz = P.z;
    for (let k = 0; k < 7; k++) for (const [dx, dz, yaw] of [[0, 1.5, Math.PI / 2], [0, -1.5, Math.PI / 2], [1.5, 0, 0], [-1.5, 0, 0]] as const)
      expect(g.placeLogAt('log', cx + dx, cz + dz, yaw) || g.log.at(-1)).toBe(true);
    expect(g.placed.some(p => p.kind === 'cabin')).toBe(false);
    for (let i = 0; i < 12; i++) g.placeLogAt('log', cx - 1.54 + i * 0.28, cz, 0);
    const cab = g.placed.find(p => p.kind === 'cabin')!;
    expect(cab).toBeTruthy();
    expect(g.map.home?.placedId).toBe(cab.id);
    expect(g.underShelter()).toBe(true);
    expect(g.destinations()[0].label).toContain('丸太の家');
    // 保存・読み直し
    const s = JSON.parse(JSON.stringify(g.save())); const h = newGame(); expect(h.load(s)).toBe(true);
    expect(h.logs.length).toBe(g.logs.length); h.player.x = cx; h.player.z = cz; expect(h.underShelter()).toBe(true);
    // 屋根の丸太を全部拾うと家ではなくなる
    for (const l of [...g.logs].sort((a, b) => b.y - a.y).slice(0, 12)) g.pickLog(l);
    expect(g.placed.some(p => p.kind === 'cabin')).toBe(false);
    expect(g.underShelter()).toBe(false);
    expect(g.inv.count('log')).toBe(60 - 28);
  });
  it('高すぎる所・自分の体の所には置けない。丸太は半分に切れる', () => {
    const g = newGame(); const P = g.player; P.y = g.region.heightAt(P.x, P.z);
    g.inv.add('log', 2);
    expect(g.placeLogAt('log', P.x, P.z, 0)).toBe(false); // 体にぶつかる
    const tower = 14; g.inv.add('log', tower);
    let last = true; for (let k = 0; k < tower && last; k++) last = g.placeLogAt('log', P.x + 3, P.z, 0);
    expect(last).toBe(false); // 3.2 m より上には持ち上げられない
    expect(g.log.at(-1)).toContain('高すぎ');
    g.inv.add('stone_axe');
    const r = g.recipes().find(x => x.id === 'cut_log')!; expect(g.craft(r)).toBe(true); expect(g.inv.count('log_short')).toBe(2);
  });
});
