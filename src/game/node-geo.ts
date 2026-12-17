// 資源（木・草・石）の形。フィールドと図鑑（仮モデル）で同じ形を使う
import * as THREE from 'three';
import type { NodeKind } from './world';
import type { PlantDef } from './catalog';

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
const hx = (c: string | null | undefined, d: number) => c ? parseInt(c.slice(1), 16) : d;

/** 資源の形。植物は形（form）ごとの共通の形に、植物カタログの色（幹・葉・実）を塗る（G3-2） */
export function nodeGeometry(k: NodeKind, plant?: PlantDef): THREE.BufferGeometry {
  const trunk = hx(plant?.colors.trunk, 0x7a5232), leaf = hx(plant?.colors.leaf, 0x4f9a4a), fruit = plant?.colors.fruit ? hx(plant.colors.fruit, 0) : null;
  const lighter = new THREE.Color(leaf).offsetHSL(0, 0, 0.06).getHex();
  const dots = (n: number, r: number, y: number, rr: number, dy: number) => fruit === null ? [] : Array.from({ length: n }, (_, i) => colored(new THREE.IcosahedronGeometry(rr, 0), fruit, Math.cos(i * 1.3) * r, y + (i % 2) * dy, Math.sin(i * 1.3) * r));
  switch (k) {
    case 'tree': return merge([colored(new THREE.CylinderGeometry(0.18, 0.28, 3, 6), trunk, 0, 1.5), colored(new THREE.IcosahedronGeometry(1.9, 0), leaf, 0, 4.2, 0, 1, 1.15, 1), colored(new THREE.IcosahedronGeometry(1.3, 0), lighter, 0.5, 5.3, 0.3)]);
    case 'fruit_tree': return merge([colored(new THREE.CylinderGeometry(0.22, 0.32, 3.2, 6), trunk, 0, 1.6), colored(new THREE.IcosahedronGeometry(2.2, 0), leaf, 0, 4.4), ...dots(6, 1.6, 3.6, 0.16, 0.7)]);
    case 'palm': return merge([colored(new THREE.CylinderGeometry(0.16, 0.26, 2.6, 6), trunk, 0, 1.3), ...[0, 1, 2, 3, 4, 5].map(i => { const g = colored(new THREE.ConeGeometry(0.35, 2.2, 3), i % 2 ? leaf : lighter, 0, 0, 0, 1, 1, 0.25); g.rotateZ(1.1); g.rotateY(i * 1.05); g.translate(0, 2.9, 0); return g; }), ...dots(5, 0.35, 2.4, 0.14, 0.15)]);
    case 'bush': return merge([colored(new THREE.IcosahedronGeometry(0.7, 0), leaf, 0, 0.55, 0, 1, 0.8, 1), ...dots(5, 0.55, 0.6, 0.09, 0.25)]);
    case 'herb': return merge([...[0, 1, 2, 3].map(i => colored(new THREE.ConeGeometry(0.12, 0.9, 4), i % 2 ? leaf : lighter, Math.cos(i * 1.6) * 0.18, 0.45, Math.sin(i * 1.6) * 0.18)), ...dots(3, 0.12, 0.12, 0.08, 0.05)]);
    case 'grass': return merge([0, 1, 2, 3, 4].map(i => colored(new THREE.ConeGeometry(0.07, 0.6, 3), leaf, Math.cos(i * 1.3) * 0.2, 0.3, Math.sin(i * 1.3) * 0.2)));
    case 'stone': return colored(new THREE.DodecahedronGeometry(0.22, 0), 0x9c968c, 0, 0.12, 0, 1, 0.65, 1);
    case 'flint': return colored(new THREE.OctahedronGeometry(0.2, 0), 0x4a5a78, 0, 0.12, 0, 1, 0.7, 0.8);
    case 'boulder': return colored(new THREE.DodecahedronGeometry(1.4, 0), 0x8f897f, 0, 0.6, 0, 1, 0.75, 1);
  }
}
