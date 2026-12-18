// 丸太の建築（G2-8、2026-12-19 ユーザーの要望「木を切り倒して丸太にし、一本一本置いて家を建てる」）。
// 丸太は向き（yaw）と傾き（pitch：0＝寝かせる・90°＝立てる）を自由に決めて置く。置いた所の下にある地面か
// ほかの丸太の上に載る（宙に浮かない）。囲いと屋根で守られた所は「家」として扱う（雨・風・寒さをしのぐ）。
// 描画（three.js）には依存しない。地面の高さは関数で受け取る（テストでも同じ計算を使う）。

export interface Log { id: number; x: number; y: number; z: number; yaw: number; pitch: number; len: number; r: number }
export type Ground = (x: number, z: number) => number;

/** 丸太の太さ・長さ（m）。長い丸太 1 本は 3 m、半分に切ると 1.5 m */
export const LOG = { r: 0.14, len: 3, shortLen: 1.5, massKg: 35, shortMassKg: 18,
  /** 人が持ち上げて置ける高さ（足もとから丸太の中心まで） */
  reachUp: 3.2,
  /** 体（半径 m）と、またげる高さ（m） */
  bodyR: 0.3, stepOver: 0.45, bodyTop: 1.75,
} as const;

/** 家とみなす条件：まわりの壁（0〜1）と頭の上の屋根（0〜1） */
export const HOUSE = { walls: 0.7, roof: 0.75, roofMin: 1.5, rayLen: 5, maxR: 4 } as const;

/** 丸太の端からこの長さ m までで直角に交わると、切り欠いて半分ずつかみ合う（井桁） */
const NOTCH = 0.35;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const vertical = (l: Pick<Log, 'pitch'>) => Math.cos(l.pitch) < 0.2;

/** 水平に投影した軸（t は中心からの軸方向の距離 m） */
function proj(l: Log) { const c = Math.cos(l.pitch); return { ux: Math.sin(l.yaw) * c, uz: Math.cos(l.yaw) * c, s: Math.sin(l.pitch) }; }

/** (px, pz) に水平方向でいちばん近い軸の位置 t と、そこまでの水平距離 d */
export function closest(l: Log, px: number, pz: number): { t: number; d: number } {
  const { ux, uz } = proj(l), L2 = ux * ux + uz * uz, h = l.len / 2;
  if (vertical(l)) return { t: h, d: Math.hypot(px - l.x, pz - l.z) };
  const t = clamp(((px - l.x) * ux + (pz - l.z) * uz) / L2, -h, h);
  return { t, d: Math.hypot(px - (l.x + ux * t), pz - (l.z + uz * t)) };
}

/** 軸の位置 t での、丸太の下面と上面の高さ */
export function spanAt(l: Log, t: number): { lo: number; hi: number } {
  if (vertical(l)) { const h = l.len / 2 * Math.abs(Math.sin(l.pitch)); return { lo: l.y - h, hi: l.y + h }; }
  const c = l.y + Math.sin(l.pitch) * t, e = l.r * Math.cos(l.pitch);
  return { lo: c - e, hi: c + e };
}

/** (x, z) で、半径 rr の物が載る面の高さ（地面か、その上にある丸太のいちばん上） */
export function supportAt(logs: readonly Log[], ground: Ground, x: number, z: number, rr: number, skip?: number, below = Infinity, self?: { ux: number; uz: number; nearEnd: boolean }): number {
  let top = ground(x, z);
  for (const l of logs) {
    if (l.id === skip) continue;
    const { t, d } = closest(l, x, z);
    if (d >= l.r + rr) continue;
    let hi = spanAt(l, t).hi;
    // 井桁（角の組み方）：直角に近く交わり、どちらかの端なら、切り欠き（半分ずつ）でかみ合う
    if (self && !vertical(l)) {
      const { ux, uz } = proj(l), L = Math.hypot(ux, uz) || 1, cos = Math.abs((ux * self.ux + uz * self.uz) / L);
      if (cos < 0.5 && (self.nearEnd || Math.abs(Math.abs(t) - l.len / 2) < NOTCH)) hi -= l.r * Math.cos(l.pitch);
    }
    if (hi <= below && hi > top) top = hi;
  }
  return top;
}

/** 置く丸太の中心の高さ：軸に沿って調べ、どこかが地面かほかの丸太に載る高さ（宙に浮かない・めり込まない） */
export function restY(logs: readonly Log[], ground: Ground, l: Omit<Log, 'y' | 'id'> & { id?: number }, below = Infinity): number {
  const { ux, uz, s } = proj({ ...l, y: 0, id: -1 }), h = l.len / 2, c = Math.cos(l.pitch);
  const n = vertical(l) ? 0 : Math.max(2, Math.ceil(l.len / 0.2));
  let y = -Infinity;
  for (let i = 0; i <= n; i++) {
    const t = n ? -h + (2 * h) * i / n : -h;
    const sx = l.x + ux * t, sz = l.z + uz * t;
    const L = Math.hypot(ux, uz) || 1, self = vertical(l) ? undefined : { ux: ux / L, uz: uz / L, nearEnd: Math.abs(Math.abs(t) - h) < NOTCH };
    const need = supportAt(logs, ground, sx, sz, vertical(l) ? l.r : l.r * 0.7, l.id, below, self) - s * t + (vertical(l) ? 0 : l.r * c);
    if (need > y) y = need;
  }
  return y;
}

/** 下から順に載せ直す（丸太を取りのけたとき、上の丸太が落ちる） */
export function settle(logs: Log[], ground: Ground): number {
  let moved = 0;
  const order = [...logs].sort((a, b) => (a.y - a.len / 2 * Math.abs(Math.sin(a.pitch))) - (b.y - b.len / 2 * Math.abs(Math.sin(b.pitch))));
  const done: Log[] = [];
  for (const l of order) {
    const y = restY(done, ground, l);
    if (Math.abs(y - l.y) > 0.01) { l.y = y; moved++; }
    done.push(l);
  }
  return moved;
}

/** 体（足もとの高さ feet）が丸太にぶつかるなら、押し戻した位置。ぶつからなければ null */
export function pushOut(logs: readonly Log[], x: number, z: number, feet: number): { x: number; z: number } | null {
  let hit = false;
  for (let k = 0; k < 3; k++) {
    let any = false;
    for (const l of logs) {
      if (Math.abs(l.x - x) > l.len / 2 + 1 || Math.abs(l.z - z) > l.len / 2 + 1) continue;
      const { t, d } = closest(l, x, z), min = l.r + LOG.bodyR;
      if (d >= min) continue;
      const sp = spanAt(l, t);
      if (sp.hi <= feet + LOG.stepOver || sp.lo >= feet + LOG.bodyTop) continue;
      // 軸からの向きへ押し出す
      const { ux, uz } = proj(l), cx = l.x + (vertical(l) ? 0 : ux * t), cz = l.z + (vertical(l) ? 0 : uz * t);
      let dx = x - cx, dz = z - cz, dd = Math.hypot(dx, dz);
      if (dd < 1e-4) { const L = Math.hypot(ux, uz) || 1; dx = -uz / L; dz = ux / L; dd = 1; }
      x = cx + dx / dd * min; z = cz + dz / dd * min; any = hit = true;
    }
    if (!any) break;
  }
  return hit ? { x, z } : null;
}

/** (x, z) に立ったときの、まわりの壁（0〜1）と頭の上の屋根（0〜1）。壁は丸太か、掘ってできた土の壁（地面の高さ） */
export function shelterAt(logs: readonly Log[], ground: Ground, x: number, z: number): { walls: number; roof: number } {
  const g0 = ground(x, z);
  const near = logs.filter(l => Math.hypot(l.x - x, l.z - z) < HOUSE.rayLen + l.len / 2 + 0.5);
  // 屋根：立った所と、まわり 0.9 m の 8 点。頭より上（1.5 m 以上）を丸太が覆っていれば屋根
  let cov = 0, pts = 0;
  for (let i = 0; i <= 8; i++) {
    const a = i / 8 * Math.PI * 2, px = i ? x + Math.cos(a) * 0.9 : x, pz = i ? z + Math.sin(a) * 0.9 : z;
    pts++;
    if (near.some(l => { if (vertical(l)) return false; const { t, d } = closest(l, px, pz); return d < l.r + 0.12 && spanAt(l, t).lo >= g0 + HOUSE.roofMin; })) cov++;
  }
  // 壁：16 の向き × 2 つの高さ。5 m までの間に丸太か土の壁があればふさがっている
  let blocked = 0, rays = 0;
  for (let i = 0; i < 16; i++) {
    const a = i / 16 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    for (const hy of [0.5, 1.3]) {
      rays++;
      const yy = g0 + hy;
      for (let s = 0.3; s <= HOUSE.rayLen; s += 0.2) {
        const px = x + dx * s, pz = z + dz * s;
        if (ground(px, pz) >= yy) { blocked++; break; }
        if (near.some(l => { const { t, d } = closest(l, px, pz); if (d >= l.r + 0.08) return false; const sp = spanAt(l, t); return sp.lo - 0.12 <= yy && sp.hi + 0.12 >= yy; })) { blocked++; break; }
      }
    }
  }
  return { walls: blocked / rays, roof: cov / pts };
}
export const isHouse = (s: { walls: number; roof: number }) => s.walls >= HOUSE.walls && s.roof >= HOUSE.roof;

/** 丸太のまわり（rad m）で家になった所の中心（無ければ null）。いちばん囲われた所の、まとまりの真ん中 */
export function findHouse(logs: readonly Log[], ground: Ground, x: number, z: number, rad = 5, step = 0.5): { x: number; z: number } | null {
  const ok: { x: number; z: number }[] = [];
  for (let j = -rad; j <= rad; j += step) for (let i = -rad; i <= rad; i += step) {
    if (i * i + j * j > rad * rad) continue;
    if (isHouse(shelterAt(logs, ground, x + i, z + j))) ok.push({ x: x + i, z: z + j });
  }
  if (!ok.length) return null;
  const cx = ok.reduce((s, p) => s + p.x, 0) / ok.length, cz = ok.reduce((s, p) => s + p.z, 0) / ok.length;
  return ok.reduce((b, p) => Math.hypot(p.x - cx, p.z - cz) < Math.hypot(b.x - cx, b.z - cz) ? p : b);
}

/** 保存用（小数2桁に丸めた配列） */
export const packLog = (l: Log) => [l.id, +l.x.toFixed(2), +l.y.toFixed(2), +l.z.toFixed(2), +l.yaw.toFixed(3), +l.pitch.toFixed(3), l.len] as const;
export function unpackLogs(a: unknown): Log[] {
  if (!Array.isArray(a)) return [];
  return a.filter(v => Array.isArray(v) && v.length >= 7 && v.slice(0, 7).every(n => typeof n === 'number' && Number.isFinite(n)))
    .map(v => ({ id: v[0], x: v[1], y: v[2], z: v[3], yaw: v[4], pitch: v[5], len: v[6] > 2 ? LOG.len : LOG.shortLen, r: LOG.r }));
}
