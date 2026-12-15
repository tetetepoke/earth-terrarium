// 建物の形（ローポリ・フラット）。フィールド・建てる前の見本・建築の画面の3D画像で同じ形を使う。
import * as THREE from 'three';
import type { BuildKind } from './data';

/** 建物の形（ローポリ）。向きは +Z が正面 */
const bm = (c: number) => new THREE.MeshLambertMaterial({ color: c, flatShading: true, side: THREE.DoubleSide });
export function buildMesh(kind: BuildKind): THREE.Group {
  const o = new THREE.Group();
  if (kind === 'campfire') {
    for (let i = 0; i < 7; i++) { const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.16, 0), new THREE.MeshLambertMaterial({ color: 0x9a948a, flatShading: true })); const a = i / 7 * Math.PI * 2; s.position.set(Math.cos(a) * 0.45, 0.08, Math.sin(a) * 0.45); o.add(s); }
    for (let i = 0; i < 3; i++) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.7, 5), new THREE.MeshLambertMaterial({ color: 0x6b4a2e, flatShading: true })); l.rotation.set(Math.PI / 2.6, i * 2.1, 0); l.position.y = 0.18; o.add(l); }
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.6, 6), new THREE.MeshBasicMaterial({ color: 0xffa030 })); flame.position.y = 0.45; flame.name = 'flame'; o.add(flame);
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.38, 5), new THREE.MeshBasicMaterial({ color: 0xffe070 })); inner.position.y = 0.38; inner.name = 'inner'; o.add(inner);
    return o;
  }
  const add = (geo: THREE.BufferGeometry, c: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(geo, bm(c)); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); o.add(m); return m; };
  if (kind === 'bed') {
    add(new THREE.BoxGeometry(0.9, 0.18, 1.9), 0xc08a3a, 0, 0.09, 0);
    for (let i = 0; i < 8; i++) { const l = add(new THREE.IcosahedronGeometry(0.22, 0), i % 2 ? 0xd9a040 : 0xb5642c, ((i * 37) % 7 / 7 - 0.5) * 0.7, 0.2, ((i * 53) % 9 / 9 - 0.5) * 1.6); l.scale.y = 0.3; }
  } else if (kind === 'shelter') {
    // 簡易住居：枝の骨組み＋葉でふいた円すいの屋根、入口が正面
    const roof = new THREE.ConeGeometry(1.6, 2.4, 9, 1, true, Math.PI * 0.18, Math.PI * 1.64); add(roof, 0x7a9a4a, 0, 1.2, 0, 0, Math.PI, 0);
    for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2; add(new THREE.CylinderGeometry(0.035, 0.04, 2.7, 4), 0x7a5232, Math.sin(a) * 0.8, 1.25, Math.cos(a) * 0.8, Math.cos(a) * 0.62, 0, -Math.sin(a) * 0.62); }
    add(new THREE.CylinderGeometry(1.5, 1.5, 0.05, 12), 0xb08a58, 0, 0.03, 0);
  } else if (kind === 'storage') {
    add(new THREE.BoxGeometry(1.1, 0.6, 0.8), 0x7a5232, 0, 0.36, 0);
    add(new THREE.BoxGeometry(1.2, 0.08, 0.9), 0x6b4a2e, 0, 0.7, 0);
    for (const x of [-0.5, 0.5]) for (const z of [-0.35, 0.35]) add(new THREE.CylinderGeometry(0.04, 0.04, 0.75, 5), 0x8a6038, x, 0.37, z);
    add(new THREE.BoxGeometry(1.12, 0.05, 0.05), 0xc9b07a, 0, 0.45, 0.41);
  } else if (kind === 'fence') {
    for (const x of [-1, 0, 1]) add(new THREE.CylinderGeometry(0.05, 0.06, 1.1, 5), 0x7a5232, x, 0.55, 0);
    for (const y of [0.35, 0.8]) add(new THREE.CylinderGeometry(0.035, 0.035, 2.1, 5), 0x8a6038, 0, y, 0, 0, 0, Math.PI / 2);
    for (const x of [-1, 0, 1]) add(new THREE.TorusGeometry(0.06, 0.015, 4, 8), 0xc9b07a, x, 0.8, 0, Math.PI / 2);
  }
  return o;
}
