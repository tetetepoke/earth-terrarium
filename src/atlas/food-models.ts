// 食べ物図鑑の立体モデル（統合版）：形の型と2つの色から、ローポリの形を組み立てる。食べ物ごとのプログラムは書かない。
// 図鑑の正式な GLB が game-atlas.json に入った食べ物は、そちらが使われる（src/atlas/models.ts）。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

type V3 = [number, number, number];
const GREEN = '#4f9a3c', STEM = '#6b4a2e', WHITE = '#fbf7ee', DISH = '#dfe6f2';

export class Kit {
  private parts: THREE.BufferGeometry[] = [];
  add(geo: THREE.BufferGeometry, color: string, p: V3 = [0, 0, 0], s: V3 | number = 1, r: V3 = [0, 0, 0]) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute('uv');
    const sc = typeof s === 'number' ? new THREE.Vector3(s, s, s) : new THREE.Vector3(...s);
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...p), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), sc));
    const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    this.parts.push(g);
    return this;
  }
  ball(c: string, p: V3, s: V3 | number, d = 1, r: V3 = [0, 0, 0]) { return this.add(new THREE.IcosahedronGeometry(1, d), c, p, s, r); }
  cyl(c: string, p: V3, rTop: number, rBot: number, h: number, r: V3 = [0, 0, 0], seg = 9) { return this.add(new THREE.CylinderGeometry(rTop, rBot, h, seg), c, p, 1, r); }
  cone(c: string, p: V3, rad: number, h: number, r: V3 = [0, 0, 0], seg = 7) { return this.add(new THREE.ConeGeometry(rad, h, seg), c, p, 1, r); }
  box(c: string, p: V3, s: V3, r: V3 = [0, 0, 0]) { return this.add(new THREE.BoxGeometry(1, 1, 1), c, p, s, r); }
  leaf(c: string, p: V3, len: number, w: number, r: V3) { return this.add(new THREE.OctahedronGeometry(1, 0).translate(0, 1, 0), c, p, [w, len / 2, w * 0.18], r); }
  torus(c: string, p: V3, R: number, t: number, arc: number, r: V3) { return this.add(new THREE.TorusGeometry(R, t, 6, 12, arc), c, p, 1, r); }
  build() {
    const m = new THREE.Mesh(mergeGeometries(this.parts), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    this.parts.forEach(g => g.dispose());
    m.geometry.computeVertexNormals();
    const g = new THREE.Group(); g.add(m); return g;
  }
}

const ring = (n: number, f: (a: number, i: number) => void) => { for (let i = 0; i < n; i++) f(i / n * Math.PI * 2, i); };

const SHAPES: Record<string, (k: Kit, a: string, b: string) => void> = {
  round(k, a, b) { k.ball(a, [0, 0.9, 0], [1, 0.9, 1], 2); k.cyl(STEM, [0, 1.95, 0], 0.05, 0.07, 0.4); k.leaf(b, [0, 1.85, 0], 0.8, 0.25, [0, 0, -1.1]); },
  oval(k, a, b) { k.ball(a, [-0.3, 0.75, 0], [0.75, 1.05, 0.75], 2, [0, 0, 1.2]); k.cyl(b, [1, 0.62, 0.45], 0.68, 0.68, 0.12, [1.35, 0, 0.1], 12); k.cyl(a, [1, 0.6, 0.36], 0.74, 0.74, 0.12, [1.35, 0, 0.1], 12); k.ball(STEM, [1, 0.62, 0.55], [0.24, 0.24, 0.12]); },
  taper(k, a, b) { k.cone(a, [0, 1.1, 0], 0.55, 2.2, [Math.PI, 0, 0], 9); k.ball(a, [0, 2.18, 0], [0.55, 0.2, 0.55]); ring(6, (t, i) => k.leaf(b, [0, 2.25, 0], 1.3, 0.16, [Math.cos(t) * 0.45, i, Math.sin(t) * 0.45])); },
  long(k, a, b) { k.ball(a, [0, 0.45, 0.2], [1.5, 0.42, 0.42], 2, [0, 0.4, 0.05]); k.ball(a, [0.2, 0.42, -0.65], [1.35, 0.38, 0.38], 2, [0, -0.1, 0]); k.cyl(b, [-1.45, 0.45, 0.8], 0.2, 0.28, 0.25, [0, 0.4, 1.57]); },
  tuber(k, a, b) { k.ball(a, [-0.45, 0.6, 0], [0.9, 0.6, 0.65], 1, [0, 0.4, 0.1]); k.ball(a, [0.75, 0.45, 0.45], [0.65, 0.45, 0.5], 1, [0.2, 0, 0]); for (const p of [[-0.7, 0.95, 0.4], [-0.1, 0.85, 0.5], [0.8, 0.75, 0.8]] as V3[]) k.ball(b, p, 0.08, 0); },
  bulb(k, a, b) { k.ball(a, [0, 0.8, 0], [0.95, 0.8, 0.95], 1); k.cone(a, [0, 1.75, 0], 0.32, 0.8); k.cyl(b, [0, 0.05, 0], 0.25, 0.3, 0.1); ring(6, t => k.ball(b, [Math.cos(t) * 0.72, 0.8, Math.sin(t) * 0.72], [0.09, 0.62, 0.3], 0, [0, -t, 0])); },
  leafball(k, a, b) { k.ball(a, [0, 1, 0], [0.95, 0.95, 0.95], 1); ring(7, (t, i) => k.ball(i % 2 ? a : b, [Math.cos(t) * 0.8, 0.75, Math.sin(t) * 0.8], [0.16, 0.8, 0.62], 1, [0, -t, -0.35])); },
  leafy(k, a, b) { ring(9, (t, i) => { const o = i % 2 ? 0.5 : 0.28; k.leaf(i % 2 ? a : b, [Math.cos(t) * 0.1, 0.1, Math.sin(t) * 0.1], 2.1, 0.42, [Math.sin(t) * o, -t + Math.PI / 2, -Math.cos(t) * o]); }); k.cyl(WHITE, [0, 0.2, 0], 0.2, 0.16, 0.4); },
  broccoli(k, a, b) { k.cyl(b, [0, 0.5, 0], 0.32, 0.26, 1); ring(6, t => k.ball(a, [Math.cos(t) * 0.55, 1.25, Math.sin(t) * 0.55], 0.45, 1)); k.ball(a, [0, 1.55, 0], 0.55, 1); },
  squash(k, a, b) { ring(8, t => k.ball(a, [Math.cos(t) * 0.55, 0.7, Math.sin(t) * 0.55], [0.55, 0.7, 0.4], 1, [0, -t, 0])); k.cyl(b, [0, 1.5, 0], 0.1, 0.17, 0.4, [0, 0, 0.25]); },
  melon(k, a, b) { k.ball(a, [0, 1, 0], 1, 2); ring(8, t => k.torus(b, [0, 1, 0], 1, 0.035, Math.PI, [0, t, Math.PI / 2])); k.cyl(STEM, [0, 2.1, 0], 0.05, 0.05, 0.3, [0, 0, 0.3]); },
  bunch(k, a, b) { for (let y = 0; y < 5; y++) { const n = [1, 3, 5, 6, 5][y], r = [0, 0.26, 0.46, 0.56, 0.42][y]; ring(n, t => k.ball(a, [Math.cos(t + y) * r, 0.25 + y * 0.38, Math.sin(t + y) * r], 0.28, 1)); } k.cyl(STEM, [0, 2.3, 0], 0.05, 0.05, 0.6); k.leaf(b, [0, 2.2, 0], 0.9, 0.4, [0.3, 0, -1.2]); },
  berry(k, a, b) { k.cone(a, [0, 0.85, 0], 0.8, 1.5, [Math.PI, 0, 0], 9); k.ball(a, [0, 1.45, 0], [0.82, 0.35, 0.82], 1); ring(5, t => k.leaf(b, [0, 1.75, 0], 0.7, 0.2, [Math.sin(t) * 1.3, 0, -Math.cos(t) * 1.3])); for (let y = 0; y < 3; y++) ring(6, t => k.ball('#ffe08a', [Math.cos(t + y) * (0.36 + y * 0.18), 0.6 + y * 0.35, Math.sin(t + y) * (0.36 + y * 0.18)], [0.05, 0.08, 0.05], 0)); },
  banana(k, a, b) { for (let i = -1; i < 2; i++) k.torus(a, [0, 1.3, i * 0.32], 1, 0.22, 2.2, [i * 0.15, 0, Math.PI + 0.45]); k.box(b, [-0.9, 1.0, 0], [0.24, 0.3, 0.8]); },
  pineapple(k, a, b) { k.ball(a, [0, 0.95, 0], [0.72, 0.98, 0.72], 1); for (let y = 0; y < 4; y++) ring(7, t => k.cone('#8a5a20', [Math.cos(t + y * 0.45) * 0.66, 0.45 + y * 0.32, Math.sin(t + y * 0.45) * 0.66], 0.09, 0.16, [0, 0, 0], 4)); ring(8, t => k.leaf(b, [0, 1.85, 0], 1.2, 0.18, [Math.sin(t) * 0.55, 0, -Math.cos(t) * 0.55])); k.leaf(b, [0, 1.85, 0], 1.4, 0.18, [0, 0, 0]); },
  pair(k, a, b) { for (const s of [-1, 1]) { k.ball(a, [s * 0.6, 0.55, 0], 0.55, 2); k.cyl(GREEN, [s * 0.32, 1.55, 0], 0.035, 0.035, 1.4, [0, 0, s * 0.42]); } k.leaf(b, [0, 2.15, 0], 0.9, 0.28, [0, 0, -1.3]); },
  ear(k, a, b) { for (let s = -1; s < 2; s++) { const x = s * 0.45, r = -s * 0.22; k.cyl(b, [x * 0.75, 0.9, 0], 0.035, 0.05, 1.8, [0, 0, r]); for (let i = 0; i < 6; i++) for (const q of [-1, 1]) k.ball(a, [x * (1 + i * 0.12) + q * 0.12 + s * 0.1, 1.6 + i * 0.2, 0], [0.11, 0.17, 0.11], 0, [0, 0, -q * 0.5]); } k.leaf(b, [0, 0.1, 0], 1.3, 0.1, [0, 0, 0.7]); k.leaf(b, [0, 0.1, 0], 1.3, 0.1, [0, 0, -0.7]); },
  cob(k, a, b) { k.ball(a, [0, 1.2, 0], [0.42, 1.2, 0.42], 1); for (let y = 0; y < 8; y++) ring(9, t => { const r = 0.4 * Math.sqrt(Math.max(0.1, 1 - ((y - 3) / 5) ** 2)); k.ball(a, [Math.cos(t + y * 0.3) * r, 0.5 + y * 0.22, Math.sin(t + y * 0.3) * r], 0.1, 0); }); for (const t of [0, 2.1, 4.2]) k.leaf(b, [0, 0, 0], 1.9, 0.45, [Math.sin(t) * 0.38, -t + Math.PI / 2, -Math.cos(t) * 0.38]); },
  pod(k, a, b) { for (let j = 0; j < 2; j++) { const z = j * 0.75 - 0.35, r = j ? -0.25 : 0.2; k.ball(b, [0, 0.3, z], [1.35, 0.24, 0.3], 1, [0, r, 0]); for (let i = -1; i < 2; i++) k.ball(a, [i * 0.62, 0.42, z - i * 0.62 * r], 0.3, 1); } },
  peanut(k, a, b) { k.ball(a, [-0.5, 0.5, 0], [0.62, 0.5, 0.5]); k.ball(a, [0.5, 0.5, 0], [0.68, 0.54, 0.54]); k.ball(a, [0, 0.5, 0], [0.5, 0.36, 0.36]); k.ball(b, [0.2, 0.28, 1], [0.35, 0.28, 0.26]); k.ball(b, [-0.5, 0.28, 0.95], [0.35, 0.28, 0.26]); },
  nut(k, a, b) { k.ball(a, [-0.35, 0.8, 0], [0.8, 0.8, 0.8], 1); k.cone(a, [-0.35, 1.6, 0], 0.3, 0.45); k.cyl(a, [0.95, 0.42, 0.55], 0.62, 0.45, 0.6, [0.5, 0, -0.2]); k.cyl(b, [0.89, 0.71, 0.71], 0.54, 0.54, 0.08, [0.5, 0, -0.2]); },
  pile(k, a, b) { k.cone(a, [0, 0.45, 0], 1.2, 0.9, [0, 0, 0], 11); for (let i = 0; i < 34; i++) { const t = i * 2.4, r = Math.sqrt(i / 34) * 1.25; k.ball(i % 3 ? a : b, [Math.cos(t) * r, Math.max(0.08, 0.92 - r * 0.72), Math.sin(t) * r], 0.11, 0); } },
  mushroom(k, a, b) { const m = (x: number, z: number, s: number) => { k.cyl(b, [x, 0.55 * s, z], 0.2 * s, 0.27 * s, 1.1 * s); k.ball(a, [x, 1.1 * s, z], [0.85 * s, 0.5 * s, 0.85 * s], 1); k.cyl(b, [x, 1.0 * s, z], 0.7 * s, 0.6 * s, 0.12 * s, [0, 0, 0], 12); }; m(-0.2, 0, 1.2); m(0.95, 0.5, 0.65); },
  fish(k, a, b) { k.ball(a, [0, 0.8, 0], [1.35, 0.6, 0.38], 2); k.ball(b, [0.05, 0.62, 0], [1.2, 0.44, 0.36], 2); k.cone(a, [-1.6, 0.8, 0], 0.55, 0.75, [0, 0, -1.57], 4); k.leaf(a, [0.2, 1.2, 0], 0.7, 0.4, [0, 0, 0.7]); for (const s of [-1, 1]) { k.ball('#211922', [0.85, 0.92, s * 0.29], [0.09, 0.11, 0.05]); k.ball('#fffefa', [0.89, 0.97, s * 0.33], 0.03, 0); k.leaf(a, [0.35, 0.7, s * 0.34], 0.6, 0.2, [s * 1.2, 0, 1.2]); } },
  flatfish(k, a, b) { k.ball(a, [0, 0.22, 0], [1.3, 0.16, 0.85], 2); k.ball(b, [0, 0.12, 0], [1.25, 0.12, 0.8], 2); k.cone(a, [-1.5, 0.2, 0], 0.45, 0.6, [0, 0, -1.57], 4); for (const z of [-0.15, 0.2]) { k.ball(WHITE, [0.85, 0.36, z], 0.12); k.ball('#211922', [0.88, 0.44, z], 0.07); } for (let i = 0; i < 7; i++) k.ball('#6a5a3c', [Math.cos(i * 2.4) * 0.6, 0.36, Math.sin(i * 2.4) * 0.45], [0.1, 0.03, 0.1], 0); },
  shrimp(k, a, b) { for (let i = 0; i < 8; i++) { const t = 0.2 + i * 0.36, r = 0.42 - i * 0.035; k.ball(i % 2 ? a : b, [Math.cos(t) * 0.85, 0.3 + Math.sin(t) * 0.95 + 0.2, 0], [r, r, r * 0.8], 1); } k.leaf(a, [-0.75, 0.6, 0], 0.9, 0.3, [0, 0, 2.6]); for (const s of [-1, 1]) { k.ball('#211922', [1.05, 0.85, s * 0.25], 0.08); k.cyl(a, [1.3, 1.5, s * 0.2], 0.02, 0.03, 1.4, [0, 0, -0.5]); } },
  crab(k, a, b) { k.ball(a, [0, 0.6, 0], [1, 0.42, 0.75], 1); for (const s of [-1, 1]) { for (let i = 0; i < 4; i++) k.cyl(b, [s * 1.2, 0.42, i * 0.32 - 0.6], 0.06, 0.1, 1, [0, 0, s * 1.1]); k.ball(a, [s * 1.1, 0.75, 0.85], [0.4, 0.26, 0.3]); k.cone(a, [s * 0.95, 0.8, 1.25], 0.15, 0.5, [1.57, 0, 0]); k.cyl(b, [s * 0.3, 1.05, 0.55], 0.04, 0.05, 0.35); k.ball('#211922', [s * 0.3, 1.25, 0.55], 0.1); } },
  squid(k, a, b) { k.ball(a, [0, 1.7, 0], [0.55, 0.85, 0.5], 2); for (const s of [-1, 1]) { k.ball('#211922', [s * 0.24, 1.15, 0.44], [0.1, 0.12, 0.05]); k.ball('#fffefa', [s * 0.21, 1.2, 0.49], 0.035, 0); k.leaf(b, [s * 0.35, 2.1, 0], 0.7, 0.35, [0, 0, -s * 0.9]); } ring(8, t => { k.cyl(a, [Math.cos(t) * 0.42, 0.6, Math.sin(t) * 0.4], 0.12, 0.07, 1, [Math.sin(t) * -0.35, 0, Math.cos(t) * 0.35]); k.ball(b, [Math.cos(t) * 0.68, 0.12, Math.sin(t) * 0.66], [0.2, 0.09, 0.12], 0, [0, -t, 0]); }); },
  shell(k, a, b) {
    const half = (x: number, z: number, y: number, tilt: number, S: number) => { k.ball(a, [x, y, z], [S, S * 0.34, S * 0.84], 2, [tilt, 0, 0]); for (let i = -3; i < 4; i++) { const t = i * 0.3; for (let j = 1; j < 5; j++) { const r = j * 0.2 * S, px = Math.sin(t) * r, pz = Math.cos(t) * r - S * 0.15, up = Math.sqrt(Math.max(0, 1 - (px / S) ** 2 - (pz / S / 0.84) ** 2)) * S * 0.34; k.ball(b, [x + px, y + up * Math.cos(tilt) - pz * Math.sin(tilt), z + pz * Math.cos(tilt) + up * Math.sin(tilt)], [0.05, 0.035, 0.1], 0, [tilt, t, 0]); } } };
    half(-0.35, 0, 0.32, 0, 0.95); half(0.8, 0.5, 0.26, 0, 0.62);
  },
  octopus(k, a, b) {
    k.ball(a, [0, 1.5, 0], [0.62, 0.75, 0.6], 2);
    for (const s of [-1, 1]) { k.ball('#211922', [s * 0.28, 1.15, 0.5], [0.1, 0.12, 0.07]); k.ball('#fffefa', [s * 0.25, 1.21, 0.56], 0.035, 0); }
    ring(8, t => { for (let j = 0; j < 6; j++) { const r = 0.4 + j * 0.2; k.ball(j % 2 ? a : b, [Math.cos(t + j * 0.08) * r, Math.max(0.12, 0.8 - j * 0.24) + (j === 5 ? 0.12 : 0), Math.sin(t + j * 0.08) * r], 0.2 - j * 0.022, 1); } });
  },
  urchin(k, a, b) { k.ball(a, [0, 1, 0], 0.65, 1); const p = new THREE.IcosahedronGeometry(1, 1).attributes.position; const seen = new Set<string>(); for (let i = 0; i < p.count; i++) { const v = new THREE.Vector3().fromBufferAttribute(p, i), key = v.toArray().map(x => x.toFixed(2)).join(); if (seen.has(key)) continue; seen.add(key); const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v)); k.cone(a, [v.x * 0.9, 1 + v.y * 0.9, v.z * 0.9], 0.07, 0.75, [e.x, e.y, e.z], 5); } k.ball(b, [0, 1.35, 0.42], [0.35, 0.2, 0.2], 1); },
  seaweed(k, a, b) { for (let j = 0; j < 5; j++) { let x = (j - 2) * 0.4, y = 0; const ph = j * 1.7; for (let i = 0; i < 6; i++) { const r = Math.sin(i * 0.9 + ph) * 0.35; k.box(j % 2 ? a : b, [x, y + 0.2, Math.sin(ph) * 0.3], [0.32 - i * 0.03, 0.46, 0.06], [0, ph * 0.3, r]); x -= Math.sin(r) * 0.4; y += Math.cos(r) * 0.4; } } k.ball('#8a8478', [0, 0.08, 0], [1.1, 0.18, 0.6], 0); },
  nori(k, a, b) { for (let i = 0; i < 5; i++) k.box(i % 2 ? a : b, [0, 0.08 + i * 0.09, 0], [1.9, 0.05, 1.6], [0, i * 0.12, 0.02 * i]); },
  meat(k, a, b) { k.cyl(a, [0, 0.35, 0], 1.05, 1.05, 0.5, [0, 0, 0], 11); k.torus(b, [0, 0.35, 0], 1.05, 0.17, Math.PI * 2, [Math.PI / 2, 0, 0]); k.cyl(WHITE, [0.35, 0.62, 0.2], 0.22, 0.22, 0.06); for (const [x, z, r] of [[-0.35, 0.3, 0.4], [-0.3, -0.35, -0.5], [0.3, -0.5, 0.9]]) k.box(b, [x, 0.61, z], [0.6, 0.04, 0.09], [0, r, 0]); },
  drumstick(k, a, b) { k.ball(a, [0.3, 0.75, 0], [0.85, 0.65, 0.65], 1, [0, 0, 0.25]); k.cyl(b, [-0.85, 0.5, 0], 0.13, 0.13, 1, [0, 0, 1.35]); k.ball(b, [-1.35, 0.5, 0.12], 0.2, 1); k.ball(b, [-1.35, 0.35, -0.12], 0.2, 1); },
  egg(k, a) { k.ball(a, [-0.5, 0.95, 0], [0.7, 0.92, 0.7], 2); k.cyl(WHITE, [0.95, 0.06, 0.6], 0.8, 0.85, 0.1, [0, 0, 0], 11); k.ball('#ffb020', [0.95, 0.14, 0.6], [0.36, 0.24, 0.36], 1); },
  milk(k, a, b) { k.cyl(b, [0, 0.95, 0], 0.62, 0.5, 1.9, [0, 0, 0], 10); k.cyl(a, [0, 1.86, 0], 0.6, 0.6, 0.12, [0, 0, 0], 10); k.cyl(a, [0, 1.1, 0], 0.645, 0.57, 0.9, [0, 0, 0], 10); },
  cheese(k, a, b) { k.add(new THREE.CylinderGeometry(1.5, 1.5, 0.9, 8, 1, false, 0, 1), a, [-0.6, 0.45, -0.7]); for (const p of [[0.05, 0.92, 0.1], [-0.2, 0.92, -0.2], [0.35, 0.92, 0.35]] as V3[]) k.cyl(b, p, 0.14, 0.14, 0.03); k.ball(b, [0.35, 0.45, 0.62], [0.16, 0.16, 0.05]); },
  jar(k, a, b) { k.cyl(a, [0, 0.75, 0], 0.72, 0.72, 1.5, [0, 0, 0], 11); k.cyl(b, [0, 1.35, 0], 0.735, 0.735, 0.2, [0, 0, 0], 11); k.cyl('#c8a070', [0, 1.65, 0], 0.62, 0.62, 0.28, [0, 0, 0], 11); k.box(WHITE, [0, 0.72, 0.7], [0.7, 0.5, 0.06]); },
  cane(k, a, b) { for (let i = -1; i < 2; i++) for (let j = 0; j < 4; j++) k.cyl(j % 2 ? a : b, [i * 0.38 + j * i * 0.04, 0.32 + j * 0.6, i * 0.1], 0.15, 0.16, 0.58, [0, 0, -i * 0.07]); ring(5, t => k.leaf(GREEN, [0, 2.3, 0], 1.3, 0.12, [Math.sin(t) * 0.9, 0, -Math.cos(t) * 0.9])); },
  cup(k, a, b) { k.cyl(b, [0, 0.65, 0], 0.8, 0.55, 1.2, [0, 0, 0], 12); k.cyl(a, [0, 1.24, 0], 0.7, 0.7, 0.06, [0, 0, 0], 12); k.torus(b, [0.8, 0.7, 0], 0.34, 0.09, Math.PI * 2, [0, 0, 0]); k.cyl(DISH, [0, 0.05, 0], 1.15, 1, 0.1, [0, 0, 0], 12); },
  cacao(k, a, b) { k.ball('#d08a30', [-0.5, 0.6, 0], [1.1, 0.55, 0.55], 1, [0, 0.3, 0]); for (let i = 0; i < 6; i++) k.box(i % 2 ? a : b, [0.45 + (i % 3) * 0.44, 0.15, 0.75 + (i < 3 ? 0 : 0.44)], [0.4, 0.22, 0.4]); },
  onigiri(k, a, b) { k.add(new THREE.CylinderGeometry(1.15, 1.15, 0.75, 3, 1), a, [0, 0.68, 0], 1, [Math.PI / 2, Math.PI, 0]); for (const [x, y] of [[0, 1.65], [-0.85, 0.25], [0.85, 0.25]]) k.ball(a, [x, y, 0], [0.3, 0.3, 0.37]); k.box(b, [0, 0.45, 0], [0.75, 0.85, 0.82]); },
  bread(k, a, b) { k.box(b, [0, 0.7, 0], [1.5, 1.2, 1]); k.box(a, [0, 0.7, 0], [1.6, 1.25, 0.9]); for (const x of [-0.4, 0.4]) k.cyl(a, [x, 1.3, 0], 0.45, 0.45, 0.95, [1.57, 0, 0], 10); k.ball(b, [0, 0.75, 0.46], [0.65, 0.5, 0.06], 1); },
  bowl(k, a, b) { k.cyl('#b83a30', [0, 0.5, 0], 1.2, 0.6, 0.9, [0, 0, 0], 13); k.cyl(b, [0, 0.93, 0], 1.08, 1.08, 0.08, [0, 0, 0], 13); for (let i = 0; i < 6; i++) k.torus(a, [Math.cos(i * 1.05) * 0.35, 0.98, Math.sin(i * 1.05) * 0.35], 0.42, 0.06, Math.PI * 1.6, [1.57, 0, i]); for (let i = 0; i < 7; i++) k.cyl(GREEN, [Math.cos(i * 2.4) * 0.35, 1.08, Math.sin(i * 2.4) * 0.35], 0.09, 0.09, 0.07); },
  plate(k, a, b) { k.cyl(DISH, [0, 0.08, 0], 1.45, 1.1, 0.16, [0, 0, 0], 14); k.ball(b, [-0.5, 0.28, 0], [0.75, 0.36, 0.85], 1); k.ball(a, [0.5, 0.22, 0], [0.8, 0.2, 0.9], 1); for (const [x, z, c] of [[0.35, 0.3, '#ff8a30'], [0.75, -0.15, '#e8c060'], [0.4, -0.5, '#ff8a30'], [0.85, 0.4, '#5aa040']] as [number, number, string][]) k.ball(c, [x, 0.42, z], 0.17, 0); },
  sushi(k, a, b) { for (let i = -1; i < 2; i++) { const c = [b, '#f8a058', '#c02838'][i + 1]; k.ball(a, [i * 0.85, 0.42, 0], [0.34, 0.26, 0.72], 1); k.ball(c, [i * 0.85, 0.7, 0], [0.37, 0.13, 0.86], 1); } k.box('#b07a48', [0, 0.08, 0], [2.8, 0.14, 1.9]); },
  pizza(k, a, b) { k.cyl('#c88a48', [0, 0.12, 0], 1.4, 1.35, 0.2, [0, 0, 0], 14); k.cyl(a, [0, 0.23, 0], 1.2, 1.2, 0.06, [0, 0, 0], 14); for (let i = 0; i < 8; i++) { const r = i ? 0.75 : 0; k.cyl(b, [Math.cos(i * 0.9) * r, 0.28, Math.sin(i * 0.9) * r], 0.22, 0.22, 0.06, [0, 0, 0], 8); } for (let i = 0; i < 5; i++) k.leaf(GREEN, [Math.cos(i * 1.3 + 0.4) * 0.5, 0.33, Math.sin(i * 1.3 + 0.4) * 0.5], 0.35, 0.13, [1.4, 0, i]); },
  burger(k, a, b) { k.cyl(a, [0, 0.2, 0], 1, 0.9, 0.4, [0, 0, 0], 12); k.cyl(b, [0, 0.55, 0], 1.05, 1.05, 0.3, [0, 0, 0], 12); k.box('#ffc840', [0, 0.74, 0], [1.55, 0.07, 1.55], [0, 0.5, 0]); k.cyl('#d83828', [0, 0.84, 0], 0.95, 0.95, 0.13, [0, 0, 0], 12); ring(9, t => k.ball('#7ac048', [Math.cos(t) * 0.85, 0.96, Math.sin(t) * 0.85], [0.35, 0.08, 0.3], 0)); k.add(new THREE.SphereGeometry(1.05, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2), a, [0, 1, 0], [1, 0.75, 1]); for (let i = 0; i < 9; i++) k.ball('#f8e8c0', [Math.cos(i * 2.4) * 0.5 * Math.sqrt(i / 5), 1.74 - i * 0.03, Math.sin(i * 2.4) * 0.5 * Math.sqrt(i / 5)], [0.06, 0.04, 0.06], 0); },
  cube(k, a, b) { k.cyl(DISH, [0, 0.06, 0], 1.4, 1.1, 0.12, [0, 0, 0], 12); k.box(a, [0, 0.6, 0], [1.35, 0.95, 1.2]); k.box(b, [0, 1.09, 0], [1.3, 0.04, 1.15]); for (let i = 0; i < 6; i++) k.cyl(GREEN, [Math.cos(i * 2.4) * 0.25, 1.15, Math.sin(i * 2.4) * 0.22], 0.09, 0.09, 0.08); },
  cake(k, a, b) { const w = (y: number, h: number, c: string) => k.add(new THREE.CylinderGeometry(1.6, 1.6, h, 8, 1, false, 0, 0.95), c, [-0.6, y, -0.8]); w(0.3, 0.4, a); w(0.56, 0.12, b); w(0.82, 0.4, a); w(1.07, 0.12, b); k.cone('#e83040', [0, 1.4, 0], 0.2, 0.45, [Math.PI, 0, 0]); k.leaf(GREEN, [0, 1.6, 0], 0.25, 0.1, [0, 0, 1]); },
};
export const FOOD_SHAPES = Object.keys(SHAPES);

export function foodModel(shape: string, colors: string[]): THREE.Object3D {
  const k = new Kit();
  (SHAPES[shape] ?? SHAPES.round)(k, colors[0], colors[1] ?? GREEN);
  return k.build();
}
