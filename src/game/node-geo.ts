// 資源（木・草・石）の形。フィールドと図鑑（仮モデル）で同じ形を使う
import * as THREE from 'three';
import type { NodeKind } from './world';

export function colored(geo: THREE.BufferGeometry, c: number, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) {
  const g = geo.toNonIndexed(); g.scale(sx, sy, sz); g.translate(x, y, z);
  const col = new THREE.Color(c), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const k = 0.92 + ((i / 3) % 5) * 0.03; arr.set([col.r * k, col.g * k, col.b * k], i * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); g.deleteAttribute('uv');
  return g;
}
function merge(parts: THREE.BufferGeometry[]) {
  let total = 0; for (const p of parts) total += p.attributes.position.count;
  const pos = new Float32Array(total * 3), col = new Float32Array(total * 3); let o = 0;
  for (const p of parts) { pos.set(p.attributes.position.array as Float32Array, o * 3); col.set(p.attributes.color.array as Float32Array, o * 3); o += p.attributes.position.count; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals();
  return g;
}
export function nodeGeometry(k: NodeKind): THREE.BufferGeometry {
  switch (k) {
    case 'tree': return merge([colored(new THREE.CylinderGeometry(0.18, 0.28, 3, 6), 0x7a5232, 0, 1.5), colored(new THREE.IcosahedronGeometry(1.9, 0), 0x4f9a4a, 0, 4.2, 0, 1, 1.15, 1), colored(new THREE.IcosahedronGeometry(1.3, 0), 0x63b055, 0.5, 5.3, 0.3)]);
    case 'walnut_tree': return merge([colored(new THREE.CylinderGeometry(0.22, 0.32, 3.2, 6), 0x6e4a2e, 0, 1.6), colored(new THREE.IcosahedronGeometry(2.2, 0), 0x6aa848, 0, 4.4), colored(new THREE.IcosahedronGeometry(0.12, 0), 0x8a6a3a, 1.2, 3.8, 1.4), colored(new THREE.IcosahedronGeometry(0.12, 0), 0x8a6a3a, -1.3, 4, 0.9)]);
    case 'bush': return merge([colored(new THREE.IcosahedronGeometry(0.7, 0), 0x3f8a46, 0, 0.55, 0, 1, 0.8, 1), ...[0, 1, 2, 3, 4].map(i => colored(new THREE.IcosahedronGeometry(0.09, 0), 0x3b4fa8, Math.cos(i * 1.3) * 0.55, 0.6 + (i % 2) * 0.25, Math.sin(i * 1.3) * 0.55))]);
    case 'nettle': return merge([0, 1, 2, 3].map(i => colored(new THREE.ConeGeometry(0.12, 0.9, 4), 0x5f9c3c, Math.cos(i * 1.6) * 0.18, 0.45, Math.sin(i * 1.6) * 0.18)));
    case 'grass': return merge([0, 1, 2, 3, 4].map(i => colored(new THREE.ConeGeometry(0.07, 0.6, 3), 0xd2b86a, Math.cos(i * 1.3) * 0.2, 0.3, Math.sin(i * 1.3) * 0.2)));
    case 'stone': return colored(new THREE.DodecahedronGeometry(0.22, 0), 0x9c968c, 0, 0.12, 0, 1, 0.65, 1);
    case 'flint': return colored(new THREE.OctahedronGeometry(0.2, 0), 0x4a5a78, 0, 0.12, 0, 1, 0.7, 0.8);
    case 'boulder': return colored(new THREE.DodecahedronGeometry(1.4, 0), 0x8f897f, 0, 0.6, 0, 1, 0.75, 1);
  }
}
