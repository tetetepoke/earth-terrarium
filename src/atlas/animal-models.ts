// 動物図鑑の仮モデル（統合版）：正式な GLB がまだ無い動物を、体のつくりの型と特ちょうの値から組み立てる。
// 造形は図鑑の基準に合わせる（ローポリ・頂点カラー・黒い縦長の目と白い光点）。正面は +Z。GLB が game-atlas.json に入れば使われなくなる。
import * as THREE from 'three';
import type { AnimalProfile } from '../game/catalog';
import { Kit } from './food-models';

type V3 = [number, number, number];
const INK = '#211922', SPARK = '#fffefa', CREAM = '#fff1d6', PINK = '#fa9f8f', HORN = '#d8c8a8', BEAK = '#f0a030';

function eyes(k: Kit, x: number, y: number, z: number, r: number) {
  for (const s of [-1, 1]) { k.ball(INK, [s * x, y, z], [r, r * 1.21, r * 0.8]); k.ball(SPARK, [s * x - r * 0.25, y + r * 0.45, z + r * 0.62], r * 0.32, 0); }
}
/** 2点をつなぐ円柱 */
function rod(k: Kit, c: string, a: V3, b: V3, r0: number, r1 = r0, seg = 6) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), len = d.length();
  const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())), m = A.add(B).multiplyScalar(0.5);
  k.add(new THREE.CylinderGeometry(r1, r0, len, seg), c, [m.x, m.y, m.z], 1, [e.x, e.y, e.z]);
}

// ---------- 4本足 ----------
interface Quad { leg?: number; w?: number; h?: number; l?: number; neck?: number; fwd?: number; head?: number; snout?: number; ear?: 'up' | 'round' | 'long' | 'none' | 'wide'; tail?: number; tailW?: number; tip?: string; horn?: 'antler' | 'goat' | 'bull' | 'bison'; mane?: string; stripe?: string; spot?: string; hump?: number; mask?: string; legC?: string; face?: string; belly?: string; wool?: boolean; spikes?: string; flatTail?: boolean; nose?: string; bill?: string; back?: string; earC?: string; tall?: boolean; feet?: string }
function quad(k: Kit, c: string, o: Quad) {
  const L = o.leg ?? 0.45, w = o.w ?? 0.25, h = o.h ?? 0.25, l = o.l ?? 0.48, y = L + h * 0.75, H = o.head ?? 0.2, r = Math.max(0.045, w * 0.27), lc = o.legC ?? c;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { rod(k, lc, [sx * w * 0.6, L + h * 0.35, sz * l * 0.62], [sx * w * 0.62, 0.03, sz * l * 0.66], r * 1.15, r * 0.85); k.ball(o.feet ?? '#302735', [sx * w * 0.62, r * 0.55, sz * l * 0.66 + r * 0.25], [r * 1.05, r * 0.55, r * 1.25]); }
  k.ball(c, [0, y, 0], [w, h, l], 2);
  k.ball(o.belly ?? o.back ?? c, [0, y - h * 0.3, 0], [w * 0.88, h * 0.74, l * 0.88], 1);
  if (o.back) k.ball(o.back, [0, y + h * 0.35, -l * 0.05], [w * 0.8, h * 0.72, l * 0.9], 1);
  if (o.hump) k.ball(c, [0, y + h * 0.9, -l * 0.05], [w * 0.65, o.hump, l * 0.38], 1);
  if (o.wool) for (let i = 0; i < 26; i++) { const t = i * 2.4, u = 1 - 2 * (i + 0.5) / 26, q = Math.sqrt(1 - u * u); k.ball(c, [Math.cos(t) * q * w * 0.95, y + Math.sin(t) * q * h * 0.95, u * l * 0.95], 0.12, 0); }
  if (o.spikes) for (let i = 0; i < 46; i++) { const t = i * 2.4, u = 1 - 2 * (i + 0.5) / 46, q = Math.sqrt(1 - u * u), v = new THREE.Vector3(Math.cos(t) * q, Math.sin(t) * q, u); if (v.y < -0.15 || v.z > 0.8) continue; const p: V3 = [v.x * w, y + v.y * h, v.z * l]; rod(k, o.spikes, p, [p[0] + v.x * 0.13, p[1] + v.y * 0.13, p[2] + v.z * 0.1 - 0.05], 0.035, 0.004, 4); }
  if (o.stripe) for (let i = -2; i <= 2; i++) { const z = i * l * 0.33, q = Math.sqrt(Math.max(0.1, 1 - (z / l) ** 2)); k.add(new THREE.TorusGeometry(1, 0.055, 4, 14, Math.PI * 1.15), o.stripe, [0, y, z], [w * q * 1.0, h * q * 1.0, 0.42], [0, 0, -Math.PI * 0.075]); }
  if (o.spot) for (let i = 0; i < 24; i++) { const t = i * 2.4, u = 1 - 2 * (i + 0.5) / 24, q = Math.sqrt(1 - u * u); if (Math.sin(t) < -0.35) continue; k.ball(o.spot, [Math.cos(t) * q * w * 0.97, y + Math.sin(t) * q * h * 0.97, u * l * 0.97], 0.045, 0); }
  // 首と頭
  const ny = o.neck ?? 0.18, hy = y + ny, hz = l * 0.85 + (o.fwd ?? 0.12);
  rod(k, c, [0, y + h * 0.1, l * 0.6], [0, hy - H * 0.2, hz - H * 0.25], w * 0.62, H * 0.62, 8);
  if (o.stripe && ny > 0.3) for (let i = 1; i < 4; i++) { const t = i / 4; k.ball(o.stripe, [0, y + h * 0.1 + (hy - y) * t, l * 0.6 + (hz - l * 0.6) * t - 0.02], [w * 0.62 * (1 - t) + H * 0.66 * t, 0.028, w * 0.62 * (1 - t) + H * 0.66 * t], 1); }
  if (o.spot && ny > 0.6) for (let i = 1; i < 7; i++) for (const s of [-1, 1]) k.ball(o.spot, [s * (w * 0.5 * (1 - i / 7) + H * 0.52 * i / 7), y + h * 0.1 + (hy - y) * i / 7, l * 0.6 + (hz - l * 0.6) * i / 7], 0.05, 0);
  if (o.mane === 'horse' || (o.mane && ny > 0.3)) for (let i = 0; i < 6; i++) { const t = i / 5; k.ball(o.mane === 'horse' ? '#2a2628' : o.mane!, [0, y + h + (hy + H * 0.8 - y - h) * t, l * 0.5 + (hz - H * 0.55 - l * 0.5) * t], [0.045, 0.11, 0.1], 0); }
  else if (o.mane) for (let i = 0; i < 12; i++) { const t = i / 12 * Math.PI * 2; k.ball(o.mane, [Math.cos(t) * H * 0.95, hy + Math.sin(t) * H * 0.95, hz - H * 0.3], H * 0.52, 0); }
  k.ball(o.face ?? c, [0, hy, hz], [H, H * 0.95, H], 2);
  const sn = o.snout ?? 0.1;
  if (o.bill) k.ball(o.bill, [0, hy - H * 0.25, hz + H * 1.1], [H * 0.72, H * 0.18, H * 0.75], 1);
  else { k.ball(o.nose ? o.nose : CREAM, [0, hy - H * 0.32, hz + H * 0.68], [H * 0.5, H * 0.4, sn + H * 0.18], 1); k.ball(INK, [0, hy - H * 0.16, hz + H * 0.8 + sn], [H * 0.15, H * 0.11, H * 0.1], 0); }
  if (o.mask) for (const s of [-1, 1]) k.ball(o.mask, [s * H * 0.42, hy + H * 0.1, hz + H * 0.68], [H * 0.36, H * 0.3, H * 0.28], 1);
  eyes(k, H * 0.42, hy + H * 0.14, hz + H * (o.mask ? 0.93 : 0.82), H * 0.15);
  const ec = o.earC ?? c;
  for (const s of [-1, 1]) {
    if (o.ear === 'round') { k.ball(ec, [s * H * 0.7, hy + H * 0.8, hz - H * 0.15], [H * 0.36, H * 0.36, H * 0.16]); k.ball(PINK, [s * H * 0.7, hy + H * 0.78, hz], [H * 0.2, H * 0.22, H * 0.06], 0); }
    else if (o.ear === 'long') { k.ball(ec, [s * H * 0.42, hy + H * 1.65, hz - H * 0.25], [H * 0.24, H * 0.95, H * 0.15], 1, [0, 0, -s * 0.15]); k.ball(PINK, [s * H * 0.42, hy + H * 1.65, hz - H * 0.12], [H * 0.13, H * 0.72, H * 0.06], 1, [0, 0, -s * 0.15]); }
    else if (o.ear === 'wide') k.ball(ec, [s * H * 1.1, hy + H * 0.5, hz - H * 0.2], [H * 0.5, H * 0.2, H * 0.18], 1, [0, 0, s * 0.25]);
    else if (o.ear !== 'none') { k.cone(ec, [s * H * 0.56, hy + H * 1.02, hz - H * 0.1], H * 0.32, H * 0.72, [0, 0, -s * 0.22], 5); k.cone(PINK, [s * H * 0.55, hy + H * 0.98, hz + H * 0.03], H * 0.16, H * 0.42, [0, 0, -s * 0.22], 4); }
    const hx = s * H * 0.4, top = hy + H * 0.85;
    if (o.horn === 'antler') { rod(k, HORN, [hx, top, hz - 0.05], [s * H * 1.3, top + H * 1.7, hz - 0.15], 0.03, 0.018, 5); rod(k, HORN, [s * H * 0.75, top + H * 0.75, hz - 0.1], [s * H * 0.7, top + H * 1.5, hz + 0.08], 0.022, 0.008, 4); rod(k, HORN, [s * H * 1.05, top + H * 1.2, hz - 0.12], [s * H * 1.7, top + H * 1.6, hz], 0.02, 0.008, 4); }
    if (o.horn === 'goat') for (let i = 0; i < 6; i++) { const a = i * 0.34, R = H * 1.5, q = (t: number): V3 => [hx * (1 + t * 0.35), top - 0.02 + Math.sin(t) * R, hz - 0.03 - (1 - Math.cos(t)) * R]; rod(k, '#8a7458', q(a), q(a + 0.36), 0.045 - i * 0.005, 0.04 - i * 0.005, 6); }
    if (o.horn === 'bull' || o.horn === 'bison') { rod(k, HORN, [s * H * 0.75, hy + H * 0.55, hz - 0.03], [s * H * 1.35, hy + H * 0.7, hz], 0.045, 0.035); rod(k, HORN, [s * H * 1.35, hy + H * 0.7, hz], [s * H * 1.45, hy + H * 1.3, hz + 0.02], 0.035, 0.006); }
  }
  const T = o.tail ?? 0.2, tw = o.tailW ?? 0.04;
  if (o.flatTail) k.ball(o.tip ?? c, [0, y - h * 0.4, -l - 0.18], [0.17, 0.05, 0.3], 1);
  else if (T > 0.08) { if (tw > 0.07) { k.ball(c, [0, y + h * 0.2 + T * 0.25, -l * 0.9 - T * 0.4], [tw, tw, T * 0.62], 1, [0.5, 0, 0]); if (o.tip) k.ball(o.tip, [0, y + h * 0.2 + T * 0.5, -l * 0.9 - T * 0.85], [tw * 0.75, tw * 0.75, T * 0.24], 1, [0.5, 0, 0]); } else { rod(k, c, [0, y + h * 0.3, -l * 0.9], [0, y - 0.1 + (o.tall ? -T * 0.5 : T * 0.1), -l - T * 0.7], tw, tw * 0.7); if (o.tip) k.ball(o.tip, [0, y - 0.12 + (o.tall ? -T * 0.5 : T * 0.1), -l - T * 0.75], tw * 2, 0); } }
  else k.ball(o.back ?? c, [0, y + h * 0.3, -l * 0.98], 0.08, 0);
}
const Q = (o: Quad) => (k: Kit, a: string, b: string) => quad(k, a, { ...o, tip: o.tip === 'b' ? b : o.tip, belly: o.belly === 'b' ? b : o.belly, mask: o.mask === 'b' ? b : o.mask, legC: o.legC === 'b' ? b : o.legC, spot: o.spot === 'b' ? b : o.spot, stripe: o.stripe === 'b' ? b : o.stripe, back: o.back === 'b' ? b : o.back, face: o.face === 'b' ? b : o.face, earC: o.earC === 'b' ? b : o.earC, mane: o.mane === 'b' ? b : o.mane });

// ---------- 鳥 ----------
interface Bird { leg?: number; neck?: number; body?: number; beak?: 'small' | 'hook' | 'long' | 'big' | 'flat'; beakC?: string; crest?: string; tail?: number; fan?: boolean; stand?: boolean; head?: string; belly?: string; wing?: string; big?: boolean; legC?: string; disc?: string; cap?: string; tailC?: string }
const B = (o: Bird) => (k: Kit, a: string, b: string) => {
  const C = (x?: string) => x === 'b' ? b : x === 'a' ? a : x, L = o.leg ?? 0.15, S = o.body ?? 1, y = L + 0.3 * S, n = o.neck ?? 0, lc = o.legC ?? '#d08a40';
  for (const s of [-1, 1]) { rod(k, lc, [s * 0.1, y - 0.15, 0], [s * 0.1, 0.02, 0.02], 0.022); k.ball(lc, [s * 0.1, 0.02, 0.07], [0.055, 0.02, 0.09], 0); }
  if (o.stand) { k.ball(a, [0, L + 0.42, 0], [0.27, 0.42, 0.24], 2); k.ball(C(o.belly) ?? b, [0, L + 0.38, 0.07], [0.21, 0.35, 0.19], 1); }
  else { k.ball(a, [0, y, 0], [0.24 * S, 0.24 * S, 0.34 * S], 2, [-0.25, 0, 0]); k.ball(C(o.belly) ?? CREAM, [0, y - 0.05, 0.08], [0.19 * S, 0.18 * S, 0.26 * S], 1, [-0.25, 0, 0]); }
  const wc = C(o.wing) ?? a, wy = o.stand ? L + 0.42 : y + 0.04;
  for (const s of [-1, 1]) k.ball(wc, [s * (o.stand ? 0.27 : 0.23 * S), wy, -0.05], o.stand ? [0.05, 0.32, 0.13] : [0.06, 0.15 * S, 0.3 * S], 1, [o.stand ? 0 : -0.3, 0, s * (o.stand ? 0.2 : 0.08)]);
  const hb: V3 = o.stand ? [0, L + 0.98, 0.03] : [0, y + 0.3 * S + n, 0.24 * S + n * 0.12], hr = n > 0.3 ? 0.13 : 0.19, hc = C(o.head) ?? a;
  if (n > 0.1) { rod(k, a, [0, y + 0.1, 0.2 * S], [0, y + 0.1 + n * 0.5, 0.3 * S], 0.1, 0.06, 7); rod(k, a, [0, y + 0.1 + n * 0.5, 0.3 * S], hb, 0.06, 0.06, 7); }
  k.ball(hc, hb, hr, 2);
  if (o.disc) k.ball(C(o.disc)!, [0, hb[1], hb[2] + hr * 0.35], [hr * 0.92, hr * 0.88, hr * 0.72], 1);
  if (o.cap) k.ball(C(o.cap)!, [0, hb[1] + hr * 0.6, hb[2]], [hr * 0.62, hr * 0.5, hr * 0.65], 1);
  if (o.crest) for (let i = 0; i < 4; i++) k.leaf(C(o.crest)!, [0, hb[1] + hr * 0.75, hb[2] - 0.02 - i * 0.035], 0.22 - i * 0.02, 0.04, [-0.25 - i * 0.32, 0, 0]);
  const bc = C(o.beakC) ?? BEAK, bz = hb[2] + hr * 0.9;
  if (o.beak === 'long') k.cone(bc, [0, hb[1] - 0.02, bz + 0.14], 0.035, 0.34, [Math.PI / 2, 0, 0], 5);
  else if (o.beak === 'big') { k.ball(bc, [0, hb[1] + 0.01, bz + 0.13], [0.065, 0.1, 0.24], 1, [0.25, 0, 0]); k.ball(INK, [0, hb[1] - 0.05, bz + 0.33], [0.04, 0.05, 0.05], 0); }
  else if (o.beak === 'flat') k.ball(bc, [0, hb[1] - 0.05, bz + 0.07], [0.08, 0.028, 0.13], 1);
  else if (o.beak === 'hook') { k.ball(bc, [0, hb[1], bz + 0.01], [0.055, 0.075, 0.09], 1); k.cone(bc, [0, hb[1] - 0.08, bz + 0.06], 0.035, 0.1, [Math.PI, 0, 0], 5); }
  else k.cone(bc, [0, hb[1] - 0.02, bz + 0.03], 0.045, 0.13, [Math.PI / 2, 0, 0], 5);
  eyes(k, hr * 0.48, hb[1] + hr * 0.2, hb[2] + hr * 0.84, hr * 0.17);
  const T = o.tail ?? 0.25, tc = C(o.tailC) ?? wc;
  if (o.fan) for (let i = -5; i <= 5; i++) { const an = i * 0.24; k.leaf(b, [0, y, -0.3], 1.15, 0.12, [-0.25, 0, an]); k.ball('#3a6ac8', [-Math.sin(an) * 1.0, y + Math.cos(an) * 1.0, -0.5], [0.07, 0.07, 0.04], 0); }
  else for (const s of [-1, 0, 1]) k.ball(tc, [s * 0.05, (o.stand ? L + 0.1 : y + 0.04 - T * 0.12), -0.3 * S - T * 0.45], [0.05, 0.025, T * 0.6], 0, [0.2, s * 0.2, 0]);
};

// ---------- 魚・海のけもの ----------
interface Fish { l?: number; h?: number; w?: number; belly?: string; band?: string; sword?: boolean; hammer?: boolean; fin?: number; spiky?: boolean; patch?: string; bare?: boolean }
const F = (o: Fish) => (k: Kit, a: string, b: string) => {
  const l = o.l ?? 0.8, h = o.h ?? 0.32, w = o.w ?? 0.2, y = h + 0.12, fin = o.fin ?? 0.25;
  k.ball(a, [0, y, 0], [w, h, l], 2); k.ball(b, [0, y - h * 0.22, 0.03], [w * 0.95, h * 0.8, l * 0.94], 2);
  if (!o.bare) for (const s of [-1, 1]) k.leaf(a, [0, y, -l * 0.9], fin * 1.7, 0.13, [-1.57 + s * 0.62, 0, 0]);
  k.leaf(a, [0, y + h * 0.75, -0.02], fin * 1.3, 0.14, [-0.6, 0, 0]);
  for (const s of [-1, 1]) k.leaf(a, [s * w * 0.8, y - h * 0.2, l * 0.35], fin * 1.2, 0.09, [-1.9, 0, -s * 0.95]);
  if (o.band) for (const z of [0.45, -0.05, -0.5]) { const q = Math.sqrt(1 - z * z); k.ball(o.band === 'b' ? b : o.band, [0, y, z * l], [w * q * 1.05, h * q * 1.05, 0.07], 2); }
  if (o.patch) for (const [x, z] of [[0.05, 0.4], [-0.04, -0.15], [0.05, -0.5]]) k.ball(b, [x, y + h * 0.62, z * l], [w * 0.75, h * 0.42, l * 0.2], 1);
  if (o.sword) k.cone(a, [0, y + 0.02, l + 0.35], 0.045, 0.85, [Math.PI / 2, 0, 0], 5);
  if (o.spiky) for (let i = 0; i < 60; i++) { const t = i * 2.4, u = 1 - 2 * (i + 0.5) / 60, q = Math.sqrt(1 - u * u); if (u > 0.85) continue; const v: V3 = [Math.cos(t) * q, Math.sin(t) * q, u]; rod(k, CREAM, [v[0] * w, y + v[1] * h, v[2] * l], [v[0] * (w + 0.13), y + v[1] * (h + 0.13), v[2] * (l + 0.13)], 0.022, 0.003, 4); }
  if (o.hammer) { k.ball(a, [0, y, l * 0.95], [0.5, 0.06, 0.13], 1); for (const s of [-1, 1]) { k.ball(INK, [s * 0.47, y + 0.02, l * 0.95 + 0.05], [0.05, 0.06, 0.05]); k.ball(SPARK, [s * 0.47, y + 0.05, l * 0.95 + 0.1], 0.016, 0); } }
  else for (const s of [-1, 1]) { const ez = l * 0.7; k.ball(INK, [s * w * 0.68, y + h * 0.18, ez], [0.04, 0.062, 0.052]); k.ball(SPARK, [s * w * 0.68 + s * 0.028, y + h * 0.18 + 0.025, ez + 0.012], 0.018, 0); }
};
interface Whale { l?: number; h?: number; dorsal?: number; tusk?: boolean; beak?: boolean; patch?: boolean; throat?: boolean }
const W = (o: Whale) => (k: Kit, a: string, b: string) => {
  const l = o.l ?? 1, h = o.h ?? 0.36, y = h + 0.1;
  k.ball(a, [0, y, 0.1], [h * 0.95, h, l * 0.8], 2); k.ball(b, [0, y - h * 0.24, 0.16], [h * 0.88, h * 0.82, l * 0.74], 2);
  rod(k, a, [0, y + 0.02, -l * 0.3], [0, y + 0.16, -l * 1.02], h * 0.7, 0.07, 9);
  for (const s of [-1, 1]) { k.ball(a, [s * 0.2, y + 0.17, -l * 1.1], [0.26, 0.03, 0.13], 1, [0, s * 0.45, 0]); k.ball(a, [s * h * 0.95, y - h * 0.45, l * 0.3], [0.24, 0.035, 0.12], 1, [0, s * 0.5, -s * 0.5]); }
  if (o.dorsal) k.leaf(a, [0, y + h * 0.75, -0.05], o.dorsal, 0.12, [-0.5, 0, 0]);
  if (o.beak) k.ball(a, [0, y - 0.07, l * 0.95], [0.09, 0.07, 0.2], 1);
  if (o.tusk) k.cone(CREAM, [0, y, l * 1.3], 0.035, 1, [Math.PI / 2, 0, 0], 6);
  if (o.throat) for (let i = -2; i < 3; i++) k.ball('#8a98a6', [i * 0.09, y - h * 0.92 + Math.abs(i) * 0.03, 0.42], [0.012, 0.03, 0.38], 0);
  for (const s of [-1, 1]) { if (o.patch) k.ball(b, [s * h * 0.72, y + h * 0.3, l * 0.5], [0.06, 0.08, 0.14], 1); const ex = h * 0.72, ez = l * 0.58; k.ball(INK, [s * ex, y + (o.patch ? 0.02 : 0.04), ez + 0.04], [0.04, 0.052, 0.045]); k.ball(SPARK, [s * (ex + 0.025), y + (o.patch ? 0.045 : 0.065), ez + 0.06], 0.016, 0); }
};
const seal = (tusk: boolean, ears: boolean) => (k: Kit, a: string, b: string) => {
  k.ball(a, [0, 0.3, -0.1], [0.32, 0.28, 0.6], 2); k.ball(a, [0, 0.5, 0.32], [0.24, 0.35, 0.24], 1, [0.35, 0, 0]); k.ball(a, [0, 0.82, 0.45], 0.21, 2); k.ball(b, [0, 0.38, 0.4], [0.19, 0.28, 0.16], 1, [0.3, 0, 0]);
  for (const s of [-1, 1]) { k.ball(CREAM, [s * 0.065, 0.76, 0.64], 0.08); k.ball(a, [s * 0.36, 0.1, 0.25], [0.22, 0.04, 0.12], 1, [0, s * 0.5, -s * 0.2]); k.ball(a, [s * 0.13, 0.13, -0.75], [0.08, 0.04, 0.2], 1, [0, s * 0.4, 0]); if (tusk) k.cone(SPARK, [s * 0.075, 0.58, 0.67], 0.03, 0.3, [Math.PI, 0, 0], 5); if (ears) k.ball(a, [s * 0.2, 0.85, 0.4], [0.03, 0.06, 0.04], 0); }
  k.ball(INK, [0, 0.82, 0.7], [0.04, 0.03, 0.03], 0); eyes(k, 0.1, 0.89, 0.61, 0.035);
};

// ---------- 虫など ----------
interface Bug { seg: V3[]; r: V3[]; col?: (string | 0 | 1)[]; legs?: number; reach?: number; wings?: string; wingL?: number; wingW?: number; open?: boolean; horn?: 'fork' | 'jaw'; feeler?: number; stripes?: boolean; dots?: boolean; hop?: boolean; glow?: string; claws?: boolean; sting?: boolean; shell?: boolean; big?: number }
const I = (o: Bug) => (k: Kit, a: string, b: string) => {
  o.seg.forEach((p, i) => k.ball(o.col?.[i] === 1 ? b : typeof o.col?.[i] === 'string' ? o.col[i] as string : a, p, o.r[i], 2));
  const n = o.legs ?? 3, R = o.reach ?? 0.42, mid = o.seg[Math.min(1, o.seg.length - 1)];
  for (let i = 0; i < n; i++) for (const s of [-1, 1]) { const z = mid[2] + (i - (n - 1) / 2) * 0.17, kn: V3 = [s * R * 0.7, mid[1] + 0.12, z + (i - (n - 1) / 2) * 0.1]; rod(k, INK, [s * 0.08, mid[1], z], kn, 0.022, 0.018, 4); rod(k, INK, kn, [s * R, 0.0, z + (i - (n - 1) / 2) * 0.18], 0.018, 0.01, 4); }
  const hd = o.seg[0], hr = o.r[0];
  if (o.wings) for (const s of [-1, 1]) { const wl = o.wingL ?? 0.5, ww = o.wingW ?? 0.16; if (o.open) { k.ball(o.wings, [s * wl * 0.95, mid[1] + 0.12, mid[2] + 0.12], [wl, 0.016, ww], 1, [0, s * 0.2, s * 0.18]); k.ball(o.wings, [s * wl * 0.8, mid[1] + 0.1, mid[2] - ww * 1.4], [wl * 0.8, 0.016, ww * 0.9], 1, [0, -s * 0.35, s * 0.14]); } else k.ball(o.wings, [s * 0.12, mid[1] + 0.17, mid[2] - wl * 0.55], [ww, 0.05, wl], 1, [0.1, s * 0.12, s * 0.35]); }
  if (o.shell) { const e = o.seg[1], q = o.r[1]; for (const s of [-1, 1]) k.ball(a, [s * q[0] * 0.28, e[1] + q[1] * 0.12, e[2] - 0.02], [q[0] * 0.76, q[1], q[2] * 1.02], 2, [0, 0, -s * 0.12]); k.box(INK, [0, e[1] + q[1] * 1.02, e[2]], [0.014, 0.05, q[2] * 1.5]); }
  if (o.dots) { const e = o.seg[1], q = o.r[1]; for (const [x, z] of [[0.45, 0.35], [0.6, -0.2], [0.3, -0.6]]) for (const s of [-1, 1]) k.ball(b, [s * x * q[0], e[1] + q[1] * Math.sqrt(Math.max(0.1, 1 - x * x - z * z)) * 1.12, e[2] + z * q[2]], [0.07, 0.03, 0.07], 1); }
  if (o.stripes) { const e = o.seg[o.seg.length - 1], q = o.r[o.r.length - 1]; for (const z of [0.35, -0.15, -0.62]) { const m = Math.sqrt(1 - z * z); k.ball(b, [0, e[1], e[2] + z * q[2]], [q[0] * m * 1.04, q[1] * m * 1.04, 0.045], 2); } }
  if (o.horn === 'fork') { rod(k, a, [0, hd[1], hd[2] + hr[2] * 0.5], [0, hd[1] + 0.42, hd[2] + 0.42], 0.045, 0.035); for (const s of [-1, 1]) rod(k, a, [0, hd[1] + 0.42, hd[2] + 0.42], [s * 0.13, hd[1] + 0.55, hd[2] + 0.46], 0.03, 0.012); }
  if (o.horn === 'jaw') for (const s of [-1, 1]) { rod(k, a, [s * 0.09, hd[1], hd[2] + hr[2] * 0.7], [s * 0.22, hd[1] + 0.03, hd[2] + 0.38], 0.04, 0.035); rod(k, a, [s * 0.22, hd[1] + 0.03, hd[2] + 0.38], [s * 0.06, hd[1] + 0.05, hd[2] + 0.62], 0.035, 0.01); }
  if (o.feeler) for (const s of [-1, 1]) rod(k, INK, [s * 0.05, hd[1] + hr[1] * 0.7, hd[2] + hr[2] * 0.5], [s * 0.2, hd[1] + o.feeler, hd[2] + o.feeler * 0.9], 0.012, 0.008, 4);
  if (o.hop) for (const s of [-1, 1]) { const m = o.seg[1]; rod(k, a, [s * 0.12, m[1], m[2] - 0.05], [s * 0.24, m[1] + 0.36, m[2] - 0.4], 0.055, 0.035); rod(k, a, [s * 0.24, m[1] + 0.36, m[2] - 0.4], [s * 0.26, 0, m[2] - 0.62], 0.028, 0.012); }
  if (o.glow) k.ball(o.glow, [0, o.seg[1][1] - 0.02, o.seg[1][2] - o.r[1][2] * 0.85], [0.13, 0.1, 0.13], 1);
  if (o.claws) for (const s of [-1, 1]) { rod(k, a, [s * 0.14, hd[1], hd[2]], [s * 0.42, hd[1] + 0.05, hd[2] + 0.32], 0.045); k.ball(a, [s * 0.42, hd[1] + 0.05, hd[2] + 0.46], [0.11, 0.08, 0.19], 1); for (const q of [-1, 1]) k.cone(a, [s * 0.42 + q * 0.055, hd[1] + 0.05, hd[2] + 0.69], 0.035, 0.18, [Math.PI / 2, 0, 0], 4); }
  if (o.sting) for (let i = 0; i < 6; i++) { const t = i * 0.52; k.ball(a, [0, 0.2 + Math.sin(t) * 0.32 + i * 0.05, -0.5 - Math.sin(t) * 0.3 + i * 0.03], 0.085 - i * 0.006, 1); if (i === 5) k.cone(b, [0, 0.66, -0.42], 0.045, 0.2, [1.9, 0, 0], 5); }
  const e = o.big ?? 0.2; eyes(k, hr[0] * 0.5, hd[1] + hr[1] * 0.2, hd[2] + hr[2] * 0.8, hr[0] * e);
};
const BEETLE = { seg: [[0, 0.22, 0.42], [0, 0.26, -0.12]] as V3[], r: [[0.17, 0.13, 0.15], [0.3, 0.24, 0.44]] as V3[] };

const crab = (k: Kit, a: string, b: string) => { k.ball(a, [0, 0.35, 0], [0.5, 0.2, 0.36], 1); k.ball(b, [0, 0.27, 0.03], [0.46, 0.15, 0.33], 1); for (const s of [-1, 1]) { for (let i = 0; i < 4; i++) { const z = 0.12 - i * 0.14; rod(k, a, [s * 0.42, 0.33, z], [s * 0.74, 0.42, z - 0.04 * i], 0.045, 0.035, 5); rod(k, a, [s * 0.74, 0.42, z - 0.04 * i], [s * 0.88, 0, z - 0.07 * i], 0.035, 0.01, 5); } rod(k, a, [s * 0.36, 0.36, 0.24], [s * 0.55, 0.42, 0.5], 0.06, 0.06); k.ball(a, [s * 0.5, 0.48, 0.62], [0.16, 0.12, 0.17], 1); for (const q of [-1, 1]) k.cone(a, [s * 0.48 + q * 0.07, 0.52, 0.8], 0.05, 0.22, [Math.PI / 2, 0, 0], 4); rod(k, a, [s * 0.14, 0.48, 0.28], [s * 0.14, 0.62, 0.32], 0.025); } eyes(k, 0.14, 0.66, 0.33, 0.055); };
const lobster = (big: boolean) => (k: Kit, a: string, b: string) => { k.ball(a, [0, 0.26, 0.2], [0.19, 0.17, 0.4], 2); for (let i = 0; i < 6; i++) k.ball(i % 2 ? b : a, [0, 0.27 + (big ? 0 : Math.sin(i * 0.5) * 0.12) - i * 0.012, -0.18 - i * 0.13], [0.165 - i * 0.012, 0.14 - i * 0.01, 0.1], 1); for (const s of [-1, 0, 1]) k.ball(a, [s * 0.13, 0.18, -1.02], [0.09, 0.025, 0.16], 1, [0, -s * 0.5, 0]); for (const s of [-1, 1]) { for (let i = 0; i < 4; i++) rod(k, a, [s * 0.12, 0.2, 0.35 - i * 0.14], [s * 0.36, 0, 0.42 - i * 0.18], 0.022, 0.01, 4); rod(k, a, [s * 0.06, 0.34, 0.55], [s * 0.5, 0.75, 0.2], 0.013, 0.005, 4); if (big) { rod(k, a, [s * 0.14, 0.24, 0.45], [s * 0.32, 0.28, 0.72], 0.05); k.ball(a, [s * 0.33, 0.3, 0.9], [0.13, 0.09, 0.22], 1); for (const q of [-1, 1]) k.cone(a, [s * 0.33 + q * 0.06, 0.3, 1.17], 0.045, 0.24, [Math.PI / 2, 0, 0], 4); } } eyes(k, 0.09, 0.38, 0.53, 0.04); };
const tentacles = (k: Kit, c: string, n: number, y: number, r: number, len: number) => { for (let i = 0; i < n; i++) { const t = (i + 0.5) / n * Math.PI * 2; let p: V3 = [Math.sin(t) * r, y, Math.cos(t) * r]; for (let j = 1; j < 5; j++) { const R = r + j * len * 0.22, q: V3 = [Math.sin(t + j * 0.09) * R, Math.max(0.05, y * (1 - j / 3.2)) + (j === 4 ? 0.09 : 0), Math.cos(t + j * 0.09) * R]; rod(k, c, p, q, 0.09 - j * 0.013, 0.078 - j * 0.013, 6); p = q; } } };
const snailShell = (k: Kit, c: string, d: string, x: number, y: number, z: number, R: number) => { for (let i = 0; i < 13; i++) { const t = i * 0.72, q = R * (1 - i / 15); k.ball(i % 2 ? c : d, [x + (i / 13) * 0.05, y + Math.sin(t) * q * 0.55, z - Math.cos(t) * q * 0.55], [q * 0.42, q * 0.52, q * 0.52], 1); } };

const SPECIAL: Record<string, (k: Kit, a: string, b: string) => void> = {
  // けもの
  A00001: Q({ leg: 0.38, w: 0.2, h: 0.2, l: 0.42, head: 0.21, snout: 0.15, tail: 0.55, tailW: 0.15, tip: 'b', belly: 'b', legC: '#4a3430', neck: 0.24 }),
  A00035: Q({ wool: true, w: 0.34, h: 0.3, l: 0.46, leg: 0.32, face: 'b', legC: 'b', ear: 'wide', earC: 'b', tail: 0, nose: '#6a5a5e' }),
  A00046: Q({ leg: 0.48, w: 0.23, neck: 0.32, horn: 'goat', ear: 'wide', tail: 0, head: 0.18, snout: 0.13 }),
  A00047: Q({ leg: 0.5, wool: true, w: 0.27, h: 0.27, l: 0.4, neck: 0.68, fwd: 0.05, head: 0.18, ear: 'long', tail: 0 }),
  A00112: Q({ leg: 0.38, w: 0.23, h: 0.23, l: 0.55, neck: 0.04, fwd: 0.18, head: 0.13, snout: 0.5, nose: '#8a7a6a', ear: 'round', tail: 0.75, tailW: 0.2, back: '#3a3230', legC: 'b' }),
  A00126: Q({ leg: 0.42, w: 0.25, neck: 0.32, horn: 'goat', ear: 'wide', tail: 0, belly: 'b', head: 0.18, snout: 0.13 }),
  A00002: Q({ leg: 0.3, w: 0.38, h: 0.36, l: 0.55, neck: 0.12, head: 0.27, snout: 0.14, ear: 'round', tail: 0, hump: 0.2 }),
  A00006: Q({ leg: 0.3, w: 0.37, h: 0.36, l: 0.5, neck: 0.18, head: 0.3, snout: 0.09, ear: 'round', tail: 0, legC: 'b', earC: 'b', mask: 'b' }),
  A00053: Q({ leg: 0.36, w: 0.36, h: 0.34, l: 0.6, neck: 0.16, head: 0.22, snout: 0.18, ear: 'round', tail: 0 }),
  A00069: Q({ leg: 0.2, w: 0.28, h: 0.3, l: 0.33, neck: 0.28, fwd: 0, head: 0.27, snout: 0.05, ear: 'round', tail: 0, belly: 'b', nose: INK }),
  A00003: Q({ leg: 0.6, w: 0.22, neck: 0.42, head: 0.17, snout: 0.14, horn: 'antler', ear: 'wide', tail: 0, belly: 'b' }),
  A00125: Q({ leg: 0.52, w: 0.26, h: 0.26, l: 0.5, neck: 0.3, head: 0.19, snout: 0.15, horn: 'antler', ear: 'wide', tail: 0, mane: undefined, belly: 'b' }),
  A00004: Q({ leg: 0.08, w: 0.3, h: 0.27, l: 0.36, neck: -0.02, head: 0.18, snout: 0.14, ear: 'round', tail: 0, spikes: '#5a4a3e', face: 'b' }),
  A00012: (k, a, b) => { k.ball(a, [0, 0.5, 0], [0.17, 0.42, 0.16], 2); k.ball(b, [0, 0.47, 0.06], [0.12, 0.34, 0.12], 1); for (const s of [-1, 1]) { k.ball(a, [s * 0.12, 0.08, 0.05], [0.09, 0.08, 0.16]); rod(k, a, [s * 0.15, 0.66, 0.05], [s * 0.1, 0.45, 0.2], 0.04, 0.03); k.ball('#3a2e28', [s * 0.17, 1.0, 0], [0.04, 0.06, 0.05], 0); k.ball('#3a2e28', [s * 0.08, 1.02, 0.13], [0.055, 0.055, 0.05]); } k.ball(a, [0, 1, 0.02], 0.18, 2); k.ball(CREAM, [0, 0.94, 0.18], [0.07, 0.06, 0.1]); k.ball(INK, [0, 0.96, 0.28], 0.025, 0); eyes(k, 0.08, 1.03, 0.17, 0.03); rod(k, a, [0, 0.15, -0.12], [0.1, 0.05, -0.6], 0.045, 0.02); },
  A00043: Q({ leg: 0.25, w: 0.24, h: 0.23, l: 0.36, neck: 0.15, head: 0.22, snout: 0.11, ear: 'up', tail: 0.4, tailW: 0.11, mask: 'b', tip: 'b', legC: 'b' }),
  A00049: Q({ leg: 0.12, w: 0.28, h: 0.26, l: 0.4, neck: 0.1, head: 0.2, snout: 0.08, ear: 'round', flatTail: true, tip: 'b' }),
  A00060: (k, a, b) => { k.ball(a, [0, 0.38, 0], [0.19, 0.22, 0.22], 2); k.ball(b, [0, 0.33, 0.06], [0.15, 0.17, 0.17], 1); for (const s of [-1, 1]) { rod(k, a, [s * 0.14, 0.32, -0.05], [s * 0.18, 0.2, -0.2], 0.06, 0.04); rod(k, a, [s * 0.18, 0.2, -0.2], [s * 0.17, 0.02, 0.0], 0.03); k.ball(b, [s * 0.17, 0.025, 0.1], [0.04, 0.025, 0.14], 0); k.ball(a, [s * 0.12, 0.93, 0.12], [0.07, 0.22, 0.04], 1, [0, 0, -s * 0.2]); k.ball(PINK, [s * 0.12, 0.93, 0.15], [0.04, 0.16, 0.02], 1, [0, 0, -s * 0.2]); } k.ball(a, [0, 0.62, 0.16], 0.17, 2); k.ball(b, [0, 0.56, 0.31], [0.07, 0.055, 0.06]); k.ball(INK, [0, 0.58, 0.37], 0.02, 0); eyes(k, 0.09, 0.66, 0.29, 0.04); rod(k, a, [0, 0.35, -0.2], [0, 0.18, -0.6], 0.022, 0.015); rod(k, a, [0, 0.18, -0.6], [0, 0.35, -0.95], 0.015, 0.012); k.ball('#3a302a', [0, 0.38, -1], [0.05, 0.09, 0.09], 1); },
  A00071: Q({ leg: 0.08, w: 0.24, h: 0.17, l: 0.42, neck: 0.03, head: 0.16, bill: '#3a3234', ear: 'none', flatTail: true, tip: 'b' }),
  A00074: Q({ leg: 0.22, w: 0.24, h: 0.23, l: 0.38, neck: 0.16, head: 0.23, snout: 0.07, ear: 'up', tail: 0.55, tailW: 0.12, tip: '#8a3a28', legC: 'b', face: '#f0d8c0' }),
  A00090: Q({ leg: 0.04, w: 0.24, h: 0.2, l: 0.36, neck: 0, head: 0.16, snout: 0.16, nose: '#e89a90', ear: 'none', tail: 0, legC: '#e89a90', feet: '#e89a90' }),
  A00130: Q({ leg: 0.12, w: 0.23, h: 0.25, l: 0.31, neck: 0.22, fwd: 0.02, head: 0.2, snout: 0.06, ear: 'round', tail: 0.2, belly: 'b' }),
  A00131: Q({ leg: 0.05, w: 0.26, h: 0.25, l: 0.3, neck: 0.12, fwd: 0, head: 0.22, snout: 0.05, ear: 'round', tail: 0, belly: 'b', feet: '#f0a8a0' }),
  A00007: Q({ leg: 0.42, w: 0.23, l: 0.5, neck: 0.25, head: 0.21, snout: 0.1, ear: 'round', mane: '#8a5028', tail: 0.45, tip: '#6a3c20' }),
  A00063: Q({ leg: 0.36, w: 0.23, h: 0.22, l: 0.5, neck: 0.18, head: 0.21, ear: 'round', spot: '#3a2a20', tail: 0.5 }),
  A00073: Q({ leg: 0.38, w: 0.24, h: 0.23, l: 0.52, neck: 0.18, head: 0.23, ear: 'round', stripe: 'b', tail: 0.5, tip: 'b' }),
  A00078: Q({ leg: 0.3, w: 0.17, h: 0.17, l: 0.36, neck: 0.2, head: 0.19, snout: 0.05, ear: 'up', earC: 'b', back: 'b', tail: 0.45, tip: '#2a2628', tailW: 0.045 }),
  A00009: Q({ leg: 0.85, w: 0.21, h: 0.22, l: 0.4, neck: 1.15, fwd: 0.12, head: 0.15, snout: 0.12, ear: 'wide', spot: '#a8602a', tail: 0.4, tip: '#4a3020', tall: true }),
  A00057: Q({ leg: 0.72, w: 0.25, h: 0.25, l: 0.46, hump: 0.32, neck: 0.42, fwd: 0.3, head: 0.17, snout: 0.15, ear: 'round', tail: 0.3, tall: true }),
  A00011: Q({ leg: 0.52, w: 0.24, l: 0.48, neck: 0.4, fwd: 0.2, head: 0.18, snout: 0.18, nose: '#3a3436', stripe: 'b', mane: 'b', tail: 0.4, tip: 'b', tall: true }),
  A00045: Q({ leg: 0.58, w: 0.25, h: 0.26, l: 0.5, neck: 0.46, fwd: 0.22, head: 0.18, snout: 0.2, nose: '#6a442c', mane: 'horse', tail: 0.4, tip: 'b', tall: true }),
  A00079: Q({ leg: 0.46, w: 0.23, l: 0.45, neck: 0.36, fwd: 0.2, head: 0.18, snout: 0.17, ear: 'long', mane: '#4a4440', tail: 0.35, tip: '#3a3634', tall: true, belly: 'b' }),
  A00025: Q({ leg: 0.1, w: 0.24, h: 0.25, l: 0.32, neck: 0.26, fwd: 0, head: 0.2, snout: 0.05, ear: 'long', tail: 0, belly: 'b' }),
  A00056: Q({ leg: 0.14, w: 0.24, h: 0.25, l: 0.32, neck: 0.28, fwd: 0, head: 0.2, snout: 0.05, ear: 'long', tail: 0 }),
  A00033: Q({ leg: 0.42, w: 0.33, h: 0.32, l: 0.58, neck: 0.14, head: 0.23, snout: 0.13, nose: '#f0b0a8', ear: 'wide', horn: 'bull', belly: 'b', tail: 0.45, tip: 'a', tall: true, back: 'b' }),
  A00096: Q({ leg: 0.36, w: 0.34, h: 0.36, l: 0.52, hump: 0.42, neck: -0.05, head: 0.27, snout: 0.09, face: '#3a2620', horn: 'bison', ear: 'none', tail: 0.35, tall: true }),
  A00127: Q({ leg: 0.25, wool: true, w: 0.38, h: 0.38, l: 0.55, neck: 0.05, head: 0.24, snout: 0.1, nose: 'b', horn: 'bull', ear: 'wide', tail: 0.3, tailW: 0.12 }),
  A00034: Q({ leg: 0.22, w: 0.32, h: 0.31, l: 0.5, neck: 0.08, head: 0.25, snout: 0.09, nose: '#e08a80', ear: 'up', tail: 0.12 }),
  A00042: Q({ leg: 0.26, w: 0.3, h: 0.32, l: 0.5, neck: 0, head: 0.25, snout: 0.22, nose: '#8a6c5a', ear: 'up', tail: 0.2, back: '#3b2c22' }),
  A00072: Q({ leg: 0.14, w: 0.33, h: 0.3, l: 0.46, neck: 0.08, head: 0.26, snout: 0.08, nose: '#6a5a50', ear: 'round', tail: 0 }),
  A00076: Q({ leg: 0.34, w: 0.3, h: 0.3, l: 0.52, neck: 0.12, head: 0.21, snout: 0.26, nose: '#4a4446', ear: 'round', tail: 0, back: 'b' }),
  A00093: Q({ leg: 0.2, w: 0.31, h: 0.31, l: 0.48, neck: 0.2, head: 0.23, snout: 0.16, nose: '#7a5238', ear: 'round', tail: 0 }),
  A00041: Q({ leg: 0.45, w: 0.21, h: 0.22, l: 0.44, neck: 0.24, head: 0.2, snout: 0.17, ear: 'up', tail: 0.45, tailW: 0.1, belly: 'b' }),
  A00077: Q({ leg: 0.33, w: 0.21, h: 0.21, l: 0.36, neck: 0.24, head: 0.21, snout: 0.1, ear: 'up', tail: 0.26, tailW: 0.11, tip: 'b', belly: 'b' }),
  A00089: Q({ leg: 0.2, w: 0.27, h: 0.26, l: 0.38, neck: 0.12, head: 0.21, snout: 0.1, ear: 'round', mask: 'b', legC: 'b', tail: 0.3, tailW: 0.12 }),
  A00058: Q({ leg: 0.28, w: 0.16, h: 0.16, l: 0.3, neck: 0.2, head: 0.17, snout: 0.09, ear: 'long', tail: 0.35, tailW: 0.09, tip: '#5a4030' }),
  A00064: Q({ leg: 0.3, w: 0.25, h: 0.25, l: 0.4, neck: 0.14, head: 0.2, snout: 0.05, ear: 'none', face: '#e8d8c0', mask: 'b', tail: 0, feet: '#4a3e34' }),
  A00095: Q({ leg: 0.32, w: 0.17, h: 0.17, l: 0.33, neck: 0.24, head: 0.17, snout: 0.1, ear: 'round', face: '#f0ece4', mask: 'b', tail: 0.75, tailW: 0.09, tip: 'b' }),
  A00070: (k, a, b) => { k.ball(a, [0, 0.62, -0.05], [0.26, 0.38, 0.28], 2, [0.3, 0, 0]); k.ball(b, [0, 0.62, 0.08], [0.19, 0.3, 0.2], 1, [0.3, 0, 0]); rod(k, a, [0, 0.85, 0.05], [0, 1.18, 0.18], 0.15, 0.09, 8); k.ball(a, [0, 1.25, 0.24], [0.14, 0.14, 0.18], 2); k.ball(CREAM, [0, 1.2, 0.4], [0.07, 0.06, 0.1]); k.ball(INK, [0, 1.23, 0.49], 0.03, 0); eyes(k, 0.075, 1.3, 0.37, 0.03); for (const s of [-1, 1]) { k.ball(a, [s * 0.1, 1.48, 0.16], [0.055, 0.16, 0.035], 1, [0, 0, -s * 0.2]); k.ball(a, [s * 0.21, 0.42, -0.02], [0.12, 0.22, 0.2], 1); rod(k, a, [s * 0.22, 0.28, -0.14], [s * 0.2, 0.06, -0.12], 0.055, 0.045); k.ball(a, [s * 0.2, 0.05, 0.12], [0.06, 0.05, 0.28], 1); rod(k, a, [s * 0.16, 0.86, 0.16], [s * 0.12, 0.66, 0.36], 0.045, 0.03); } rod(k, a, [0, 0.4, -0.25], [0, 0.08, -0.75], 0.12, 0.07, 7); rod(k, a, [0, 0.08, -0.75], [0, 0.06, -1.2], 0.07, 0.03, 7); },
  A00091: Q({ leg: 0.18, w: 0.2, h: 0.18, l: 0.36, neck: 0.08, head: 0.16, ear: 'round', back: 'b', tail: 0.65, tailW: 0.16, tip: 'b' }),
  A00129: Q({ leg: 0.14, w: 0.26, h: 0.21, l: 0.42, neck: 0.05, head: 0.19, snout: 0.14, ear: 'round', face: '#f2f0ea', mask: 'b', legC: 'b', tail: 0.15 }),
  A00092: (k, a, b) => { for (let i = 0; i < 8; i++) { const z = (i - 3.5) * 0.12, q = Math.sqrt(1 - (z / 0.56) ** 2); k.ball(i % 2 ? a : b, [0, 0.27, z], [0.3 * q + 0.02, 0.29 * q + 0.02, 0.09], 1); } k.ball(b, [0, 0.24, 0.6], [0.11, 0.11, 0.18], 1); k.ball(INK, [0, 0.21, 0.79], 0.025, 0); eyes(k, 0.075, 0.28, 0.68, 0.028); for (const s of [-1, 1]) { k.ball(b, [s * 0.09, 0.42, 0.5], [0.04, 0.1, 0.03], 1); for (const z of [-0.25, 0.25]) k.ball(b, [s * 0.2, 0.06, z], [0.07, 0.07, 0.09]); } rod(k, a, [0, 0.18, -0.48], [0, 0.05, -0.95], 0.06, 0.015); },
  A00109: (k, a, b) => { k.ball(a, [0, 0.55, 0], [0.18, 0.24, 0.16], 2); k.ball(b, [0, 0.54, 0.06], [0.13, 0.18, 0.12], 1); k.ball(a, [0, 0.86, 0.04], 0.17, 2); k.ball(b, [0, 0.8, 0.18], [0.07, 0.055, 0.06]); k.ball(INK, [0, 0.83, 0.24], 0.022, 0); eyes(k, 0.08, 0.9, 0.18, 0.03); for (const s of [-1, 1]) { k.cone(a, [s * 0.11, 1.08, 0.02], 0.075, 0.22, [0, 0, -s * 0.2], 4); for (let i = 0; i < 3; i++) k.ball('#6a4a48', [s * (0.34 + i * 0.27), 0.66 - i * 0.05 + (i === 1 ? 0.03 : 0), -0.02], [0.17, 0.26 - i * 0.05, 0.02], 1, [0, 0, s * -0.12 * i]); rod(k, a, [s * 0.12, 0.72, 0], [s * 0.6, 0.98, -0.02], 0.03, 0.022); rod(k, a, [s * 0.6, 0.98, -0.02], [s * 1.08, 0.62, -0.02], 0.022, 0.01); } },
  // 海のけもの
  A00019: W({ l: 1.1, h: 0.46, throat: true }), A00020: W({ l: 0.9, h: 0.26, dorsal: 0.32, beak: true }), A00065: W({ l: 0.95, h: 0.34, dorsal: 0.6, patch: true }), A00105: W({ l: 0.9, h: 0.3, tusk: true }),
  A00024: seal(false, false), A00054: seal(true, false), A00108: seal(false, true),
  // 鳥
  A00005: B({ stand: true, disc: 'b', beak: 'hook', beakC: '#e0b040', belly: 'b', tail: 0.1 }), A00013: B({ head: 'b', beak: 'flat', body: 1.1, leg: 0.08, wing: '#8a7a68', belly: '#c8b8a0' }),
  A00017: B({ leg: 0.85, neck: 0.7, beak: 'hook', beakC: '#3a3034', legC: '#e88a98', belly: 'a' }), A00023: B({ stand: true, leg: 0.05, belly: 'b', disc: undefined, tail: 0.08 }), A00026: B({ belly: 'b' }),
  A00036: B({ leg: 0.2, crest: 'b', body: 1.15, belly: 'a', tail: 0.3 }), A00044: B({ cap: 'b', beak: 'long', beakC: '#c8c0b0', belly: '#f2f0ea', tail: 0.35 }), A00048: B({ beak: 'hook', belly: 'b', tail: 0.4, body: 1.15, leg: 0.2, legC: '#e0b040' }),
  A00055: B({ stand: true, leg: 0.08, belly: '#f2f0ea', disc: '#f2f0ea', beak: 'big', beakC: '#e0803a', legC: '#e0803a', tail: 0.08 }), A00061: B({ beak: 'big', beakC: 'b', belly: 'a', disc: '#f8f4ec', tail: 0.4 }), A00080: B({ leg: 0.1, belly: 'a', tail: 0.05, body: 0.85 }),
  A00085: B({ belly: 'b', cap: '#7a4a30', beakC: '#4a4038', tail: 0.28 }), A00086: B({ beak: 'hook', beakC: '#f2ead8', belly: 'a', wing: 'b', disc: '#f8f0e8', tail: 0.85, tailC: 'a' }), A00087: B({ leg: 0.35, neck: 0.4, belly: 'a', fan: true, crest: 'a', body: 1.1 }),
  A00088: B({ leg: 0.08, neck: 0.75, body: 1.35, beak: 'flat', belly: 'a' }), A00101: B({ leg: 0.8, neck: 0.65, body: 1.1, beak: 'long', beakC: '#8a8a70', cap: 'b', legC: '#3a3436', belly: 'a', tailC: '#2a2628' }), A00102: B({ beak: 'long', beakC: '#3a3034', belly: 'b', leg: 0.06, body: 0.85, tail: 0.12 }),
  A00103: B({ leg: 0.08, beak: 'small', beakC: '#d84838', crest: 'b', belly: '#f8f0e0', wing: 'a', body: 1.05 }), A00104: B({ belly: '#f8f4ec', disc: 'b', beakC: '#2a2628', tail: 0.6, body: 0.85, leg: 0.07 }), A00114: B({ leg: 0.18, beakC: '#c83a30', legC: '#c83a30', wing: '#b8c0c8', belly: 'a' }),
  A00133: B({ beak: 'big', beakC: 'b', cap: 'b', belly: '#f2f0ea', tail: 0.6, body: 1.15, leg: 0.12 }), A00134: B({ leg: 0.9, neck: 0.35, crest: 'b', beak: 'hook', disc: '#e8804a', tail: 0.7, belly: 'a', legC: '#d8b0a0' }), A00135: B({ leg: 0.2, beak: 'long', beakC: 'b', belly: 'a', tail: 0, body: 1.2 }), A00136: B({ crest: 'b', beak: 'hook', beakC: '#4a4448', belly: 'a', tail: 0.35, leg: 0.12 }),
  // 魚
  A00039: F({ l: 0.95, h: 0.26, w: 0.17 }), A00051: F({ l: 0.55, h: 0.3, w: 0.16, band: 'b' }), A00121: F({ l: 1, h: 0.36, w: 0.27, fin: 0.3 }), A00122: F({ l: 0.75, h: 0.28, w: 0.22, patch: 'b' }), A00124: F({ l: 1, h: 0.27, w: 0.19, sword: true, fin: 0.38 }), A00106: F({ l: 1, h: 0.24, w: 0.2, hammer: true, fin: 0.36 }), A00098: F({ l: 0.42, h: 0.38, w: 0.36, spiky: true, fin: 0.18 }),
  A00097: (k, a, b) => { k.ball(a, [0, 0.72, 0], [0.18, 0.5, 0.52], 2); k.ball(b, [0, 0.66, 0.06], [0.175, 0.4, 0.46], 1); k.leaf(a, [0, 1.05, -0.28], 0.75, 0.17, [-0.2, 0, 0]); k.leaf(a, [0, 0.38, -0.28], 0.75, 0.17, [Math.PI + 0.2, 0, 0]); k.ball(a, [0, 0.72, -0.52], [0.05, 0.42, 0.13], 1); for (const s of [-1, 1]) { k.ball(INK, [s * 0.14, 0.82, 0.32], [0.035, 0.065, 0.055]); k.ball(SPARK, [s * 0.165, 0.85, 0.335], 0.018, 0); k.leaf(a, [s * 0.16, 0.66, 0.1], 0.26, 0.08, [-1.4, 0, -s * 0.8]); } k.ball(PINK, [0, 0.7, 0.51], [0.05, 0.05, 0.04]); },
  A00066: (k, a, b) => { k.ball(a, [0, 0.5, 0], [0.42, 0.13, 0.5], 2); k.ball(b, [0, 0.46, 0.02], [0.4, 0.12, 0.47], 1); for (const s of [-1, 1]) { k.ball(a, [s * 0.62, 0.56, 0.02], [0.52, 0.045, 0.27], 1, [0, s * 0.25, s * 0.28]); rod(k, a, [s * 0.2, 0.5, 0.42], [s * 0.18, 0.46, 0.72], 0.055, 0.03); k.ball(INK, [s * 0.32, 0.53, 0.38], 0.045); k.ball(SPARK, [s * 0.33, 0.56, 0.41], 0.016, 0); } rod(k, a, [0, 0.5, -0.45], [0, 0.45, -1.2], 0.03, 0.008); },
  A00099: (k, a, b) => { let p: V3 = [0, 0.95, 0.02]; const pts: V3[] = [[0, 0.72, 0.08], [0, 0.5, 0.04], [0, 0.32, -0.06], [0, 0.16, -0.08], [0, 0.05, 0.03], [0, 0.1, 0.13], [0, 0.18, 0.08]], rs = [0.15, 0.17, 0.12, 0.085, 0.065, 0.045, 0.03]; pts.forEach((q, i) => { rod(k, a, p, q, i ? rs[i - 1] : 0.09, rs[i], 7); k.ball(i % 2 ? a : b, q, rs[i] * 1.08, 1); p = q; }); k.ball(a, [0, 1.05, 0.06], [0.13, 0.14, 0.15], 2); rod(k, a, [0, 1.02, 0.14], [0, 0.95, 0.4], 0.05, 0.04); for (let i = -1; i < 2; i++) k.cone(b, [i * 0.05, 1.23, 0.02], 0.035, 0.13, [0, 0, -i * 0.4], 4); k.ball(b, [0, 0.62, -0.13], [0.02, 0.13, 0.1], 1); eyes(k, 0.09, 1.08, 0.13, 0.035); },
  A00123: (k, a, b) => { for (let i = 0; i < 18; i++) { const z = 0.75 - i * 0.12, x = Math.sin(i * 0.55) * 0.22 * Math.min(1, i / 4), r = i > 13 ? 0.13 - (i - 13) * 0.02 : 0.13; k.ball(a, [x, 0.17, z], [r, r, 0.12], 1); if (i < 14) k.ball(b, [x, 0.12, z], [r * 0.85, r * 0.8, 0.11], 1); if (i > 3) k.ball(a, [x, 0.3, z], [0.02, 0.05, 0.08], 0); } for (const s of [-1, 1]) k.ball(a, [s * 0.15, 0.17, 0.5], [0.07, 0.05, 0.08]); eyes(k, 0.07, 0.24, 0.84, 0.03); },
  // 虫・貝など
  A00029: I({ seg: [[0, 0.42, 0.36], [0, 0.44, 0.08], [0, 0.4, -0.3]], r: [[0.16, 0.15, 0.13], [0.19, 0.18, 0.18], [0.2, 0.19, 0.3]], col: [1, 0, 0], wings: '#e8f4ff', wingL: 0.3, wingW: 0.12, open: true, stripes: true, feeler: 0.2, reach: 0.28 }),
  A00030: I({ seg: [[0, 0.42, 0.28], [0, 0.42, 0.05], [0, 0.4, -0.25]], r: [[0.09, 0.09, 0.08], [0.07, 0.08, 0.14], [0.055, 0.055, 0.24]], col: [1, 1, 1], wings: '#f8f6ee', wingL: 0.44, wingW: 0.32, open: true, feeler: 0.3, reach: 0.2, big: 0.3 }),
  A00031: I({ seg: [[0, 0.34, 0.45], [0, 0.33, 0.1], [0, 0.31, -0.35]], r: [[0.13, 0.17, 0.13], [0.14, 0.15, 0.25], [0.11, 0.11, 0.4]], wings: '#6a8a3a', wingL: 0.42, wingW: 0.08, hop: true, feeler: 0.25 }),
  A00050: I({ seg: [[0, 0.46, 0.42], [0, 0.46, 0.18], [0, 0.45, -0.4]], r: [[0.13, 0.12, 0.11], [0.12, 0.13, 0.19], [0.05, 0.05, 0.5]], wings: '#d8ecf8', wingL: 0.52, wingW: 0.1, open: true, reach: 0.22, big: 0.36 }),
  A00081: I({ seg: [[0, 0.2, 0.32], [0, 0.25, -0.04]], r: [[0.16, 0.13, 0.13], [0.36, 0.3, 0.38]], col: [1, 0], shell: true, dots: true, feeler: 0.14, reach: 0.48 }),
  A00082: I({ ...BEETLE, shell: true, horn: 'fork', reach: 0.52 }), A00083: I({ ...BEETLE, shell: true, horn: 'jaw', reach: 0.52 }),
  A00084: I({ seg: [[0, 0.2, 0.38], [0, 0.22, -0.08]], r: [[0.13, 0.1, 0.12], [0.18, 0.14, 0.4]], col: ['#e0604a', 0], shell: true, glow: '#f4ff70', feeler: 0.22, reach: 0.34 }),
  A00137: (k, a, b) => { rod(k, a, [0, 0.4, 0.05], [0, 0.82, 0.32], 0.06, 0.05); k.ball(a, [0, 0.3, -0.32], [0.12, 0.11, 0.44], 1); k.ball(b, [0, 0.36, -0.36], [0.1, 0.09, 0.42], 1); k.ball(a, [0, 0.93, 0.38], [0.17, 0.1, 0.09], 1); eyes(k, 0.12, 0.96, 0.43, 0.04); for (const s of [-1, 1]) { rod(k, a, [s * 0.05, 0.75, 0.3], [s * 0.2, 0.58, 0.62], 0.035, 0.045); rod(k, a, [s * 0.2, 0.58, 0.62], [s * 0.16, 0.92, 0.74], 0.045, 0.012); rod(k, INK, [s * 0.04, 1, 0.4], [s * 0.16, 1.25, 0.45], 0.01, 0.006, 4); for (const z of [0, -0.22]) { rod(k, a, [s * 0.06, 0.36, z], [s * 0.36, 0.5, z - 0.05], 0.022); rod(k, a, [s * 0.36, 0.5, z - 0.05], [s * 0.48, 0, z - 0.12], 0.02, 0.01); } } },
  A00138: I({ seg: [[0, 0.24, 0.42], [0, 0.23, 0.1], [0, 0.25, -0.34]], r: [[0.17, 0.15, 0.16], [0.1, 0.1, 0.2], [0.2, 0.18, 0.27]], feeler: 0.25, reach: 0.46 }),
  A00140: I({ seg: [[0, 0.24, 0.38], [0, 0.24, 0.05], [0, 0.21, -0.28]], r: [[0.24, 0.13, 0.11], [0.22, 0.17, 0.26], [0.17, 0.13, 0.28]], wings: '#a87850', wingL: 0.52, wingW: 0.17, reach: 0.38, big: 0.14 }),
  A00139: I({ seg: [[0, 0.3, 0.16], [0, 0.3, -0.26]], r: [[0.23, 0.18, 0.2], [0.24, 0.2, 0.26]], col: [0, 1], legs: 4, reach: 0.56, big: 0.25 }),
  A00059: I({ seg: [[0, 0.16, 0.32], [0, 0.16, 0], [0, 0.16, -0.34]], r: [[0.17, 0.1, 0.18], [0.18, 0.11, 0.26], [0.12, 0.09, 0.2]], legs: 4, reach: 0.5, claws: true, sting: true }),
  A00032: (k, a, b) => { for (let i = 0; i < 18; i++) k.ball(i > 3 && i < 6 ? b : a, [Math.sin(i * 0.5) * 0.24, 0.1, 0.9 - i * 0.105], [0.09 - Math.max(0, i - 13) * 0.01, 0.09, 0.085], 1); eyes(k, 0.04, 0.16, 0.95, 0.022); },
  A00038: (k, a, b) => { k.ball(b, [0, 0.1, 0.05], [0.14, 0.1, 0.62], 1); k.ball(b, [0, 0.24, 0.5], [0.11, 0.18, 0.13], 1); snailShell(k, a, '#8a5a38', 0, 0.42, -0.08, 0.42); for (const s of [-1, 1]) { rod(k, b, [s * 0.05, 0.38, 0.54], [s * 0.11, 0.6, 0.62], 0.022); k.ball(INK, [s * 0.11, 0.62, 0.63], 0.04); k.ball(SPARK, [s * 0.1, 0.64, 0.665], 0.013, 0); } },
  A00022: crab, A00040: lobster(false), A00107: lobster(true),
  A00119: (k, a, b) => { snailShell(k, b, '#c89868', 0, 0.45, -0.16, 0.5); k.ball(a, [0, 0.24, 0.3], [0.2, 0.15, 0.22], 1); for (const s of [-1, 1]) { rod(k, a, [s * 0.15, 0.24, 0.4], [s * 0.3, 0.2, 0.6], 0.055); k.ball(a, [s * 0.28, 0.22, 0.72], [0.12, 0.09, 0.14], 1); for (let i = 0; i < 2; i++) { rod(k, a, [s * 0.17, 0.22, 0.28 - i * 0.12], [s * 0.45, 0.28, 0.34 - i * 0.18], 0.03); rod(k, a, [s * 0.45, 0.28, 0.34 - i * 0.18], [s * 0.55, 0, 0.36 - i * 0.2], 0.026, 0.01); } rod(k, a, [s * 0.07, 0.34, 0.44], [s * 0.08, 0.52, 0.52], 0.02); } eyes(k, 0.08, 0.55, 0.53, 0.04); },
  A00021: (k, a, b) => { k.ball(a, [0, 0.78, -0.03], [0.32, 0.4, 0.32], 2); eyes(k, 0.15, 0.6, 0.27, 0.055); k.ball(b, [0, 0.46, 0.3], [0.07, 0.07, 0.07]); tentacles(k, a, 8, 0.42, 0.22, 0.62); },
  A00052: (k, a, b) => { k.ball(a, [0, 1.05, 0], [0.24, 0.5, 0.22], 2); for (const s of [-1, 1]) k.leaf(b, [s * 0.12, 1.32, 0], 0.42, 0.18, [0, 0, -s * 1.0]); eyes(k, 0.12, 0.62, 0.19, 0.05); k.ball(a, [0, 0.58, 0], [0.18, 0.14, 0.17], 1); tentacles(k, a, 8, 0.48, 0.12, 0.36); },
  A00067: (k, a, b) => { k.ball(a, [0, 0.2, 0], [0.3, 0.17, 0.3], 1); for (let i = 0; i < 5; i++) { const t = i / 5 * Math.PI * 2; for (let j = 0; j < 4; j++) { const R = 0.26 + j * 0.17; k.ball(a, [Math.sin(t) * R, 0.17 - j * 0.02, Math.cos(t) * R], 0.17 - j * 0.032, 1); k.ball(b, [Math.sin(t) * R, 0.31 - j * 0.05, Math.cos(t) * R], 0.04, 0); } } eyes(k, 0.09, 0.36, 0.13, 0.04); },
  A00068: (k, a, b) => { k.add(new THREE.SphereGeometry(0.5, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), a, [0, 0.85, 0], [1, 0.95, 1]); k.cyl(b, [0, 0.84, 0], 0.5, 0.42, 0.06, [0, 0, 0], 12); eyes(k, 0.13, 1.0, 0.45, 0.045); for (let i = 0; i < 10; i++) { const t = i / 10 * Math.PI * 2; let p: V3 = [Math.sin(t) * 0.4, 0.82, Math.cos(t) * 0.4]; for (let j = 1; j < 6; j++) { const q: V3 = [Math.sin(t) * (0.4 - j * 0.02) + Math.sin(j * 1.3 + i) * 0.05, 0.82 - j * 0.15, Math.cos(t) * (0.4 - j * 0.02)]; rod(k, i % 2 ? a : b, p, q, 0.022, 0.018, 4); p = q; } } for (let i = 0; i < 4; i++) k.ball(b, [Math.sin(i * 1.57) * 0.12, 0.62, Math.cos(i * 1.57) * 0.12], [0.07, 0.24, 0.07], 1); },
  A00118: (k, a, b) => { k.ball(a, [0, 0.16, 0], [0.22, 0.16, 0.62], 2); for (const s of [-1, 1]) { k.ball(b, [s * 0.17, 0.15, 0], [0.06, 0.05, 0.56], 1); rod(k, b, [s * 0.09, 0.26, 0.45], [s * 0.13, 0.5, 0.52], 0.035, 0.02); } k.ball(b, [0, 0.31, 0], [0.03, 0.02, 0.4], 0); for (let i = 0; i < 6; i++) { const t = i / 6 * Math.PI * 2; k.leaf(b, [Math.cos(t) * 0.05, 0.28, -0.42 + Math.sin(t) * 0.05], 0.3, 0.045, [Math.sin(t) * 0.5, 0, -Math.cos(t) * 0.5]); } eyes(k, 0.08, 0.22, 0.58, 0.025); },
  A00120: (k, a, b) => { snailShell(k, a, b, 0, 0.62, -0.1, 0.62); k.ball(a, [0, 0.45, 0.32], [0.24, 0.26, 0.2], 1); k.ball(b, [0, 0.68, 0.3], [0.22, 0.09, 0.22], 1); for (let i = 0; i < 9; i++) { const x = (i % 3 - 1) * 0.11, y = 0.52 - Math.floor(i / 3) * 0.12; rod(k, b, [x, y, 0.42], [x * 1.7, y - 0.14, 0.78], 0.032, 0.014, 5); } for (const s of [-1, 1]) { k.ball(CREAM, [s * 0.24, 0.52, 0.3], 0.08); k.ball(INK, [s * 0.3, 0.52, 0.32], 0.045); } },
  A00117: (k, a, b) => { k.add(new THREE.SphereGeometry(0.5, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), a, [0, 0.06, 0.18], [1, 0.62, 0.95]); k.add(new THREE.SphereGeometry(0.36, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2), b, [0, 0.06, -0.32], [1, 0.6, 1]); for (const s of [-1, 1]) { for (let i = 0; i < 4; i++) k.cone(a, [s * (0.36 - i * 0.05), 0.09, -0.3 - i * 0.1], 0.03, 0.16, [0, 0, -s * 1.4], 4); k.ball(INK, [s * 0.27, 0.32, 0.3], 0.04); k.ball(SPARK, [s * 0.27, 0.35, 0.325], 0.013, 0); } k.cone(a, [0, 0.1, -1.0], 0.05, 0.9, [-Math.PI / 2, 0, 0], 5); },
  A00062: (k, a, b) => { k.ball(a, [0, 0.28, 0], [0.25, 0.2, 0.36], 2, [-0.3, 0, 0]); k.ball(CREAM, [0, 0.2, 0.06], [0.2, 0.14, 0.3], 1, [-0.3, 0, 0]); k.ball(a, [0, 0.44, 0.27], [0.23, 0.15, 0.2], 2); for (const s of [-1, 1]) { k.ball(b, [s * 0.16, 0.57, 0.32], 0.095, 1); k.ball(INK, [s * 0.18, 0.58, 0.4], [0.025, 0.065, 0.02]); k.ball(a, [s * 0.28, 0.16, -0.18], [0.09, 0.13, 0.24], 1); k.ball('#4a7ac8', [s * 0.24, 0.24, -0.02], [0.03, 0.09, 0.15], 0); k.ball('#f08a3a', [s * 0.36, 0.03, 0.02], [0.09, 0.03, 0.12], 0); rod(k, a, [s * 0.18, 0.24, 0.24], [s * 0.26, 0.03, 0.4], 0.04, 0.03); k.ball('#f08a3a', [s * 0.27, 0.03, 0.44], [0.07, 0.025, 0.07], 0); } },
  A00100: (k, a, b) => { k.ball(a, [0, 0.2, 0], [0.18, 0.16, 0.42], 2); k.ball(a, [0, 0.27, 0.45], [0.27, 0.18, 0.22], 2); k.ball(a, [0, 0.22, -0.55], [0.045, 0.15, 0.38], 1); eyes(k, 0.17, 0.3, 0.62, 0.028); for (const s of [-1, 1]) { for (let i = 0; i < 3; i++) k.leaf(b, [s * 0.22, 0.3, 0.32], 0.36, 0.06, [-0.5, 0, -s * (0.55 + i * 0.5)]); for (const z of [-0.22, 0.22]) { rod(k, a, [s * 0.13, 0.15, z], [s * 0.3, 0.03, z + 0.06], 0.04, 0.03); } } },
};
export const hasAnimalShape = (id: string) => id in SPECIAL;
/** 仮モデル。型の無い動物は null（ゲームと共通の仮モデルを使う） */
export function animalModel(a: AnimalProfile): THREE.Object3D | null {
  const f = SPECIAL[a.id]; if (!f) return null;
  const k = new Kit(); f(k, a.color[0], a.color[1] ?? CREAM);
  const g = k.build(); g.userData.placeholder = true; return g;
}
