// 建物の形（ローポリ・フラット）。フィールド・建てる前の見本・建築の画面の3D画像で同じ形を使う。
import * as THREE from 'three';
import { CROPS } from './village';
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
  } else if (kind === 'farm') {
    // 畑：掘り返した土（3 m 四方）と、うね4本、ふちの石
    add(new THREE.BoxGeometry(3.0, 0.08, 3.0), 0x7a5536, 0, 0.04, 0);
    for (const x of [-1.05, -0.35, 0.35, 1.05]) add(new THREE.BoxGeometry(0.42, 0.12, 2.7), 0x8d6440, x, 0.1, 0);
    for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2; const st = add(new THREE.DodecahedronGeometry(0.11, 0), 0x9a948a, Math.cos(a) * 1.62, 0.06, Math.sin(a) * 1.62); st.scale.y = 0.6; }
  } else if (kind === 'trap') {
    // くくりわな：地面に打った杭と、曲げた枝、ひもの輪
    add(new THREE.CylinderGeometry(0.03, 0.04, 0.5, 5), 0x7a5232, -0.25, 0.25, 0);
    const bow = add(new THREE.TorusGeometry(0.32, 0.025, 4, 10, Math.PI), 0x8a6038, 0.05, 0.02, 0); bow.rotation.y = Math.PI / 2;
    const loop = add(new THREE.TorusGeometry(0.18, 0.012, 4, 12), 0xd8c8a0, 0.15, 0.03, 0); loop.rotation.x = Math.PI / 2;
  } else if (kind === 'pen') {
    // 囲い：杭を円く打ち（直径約6.4 m）、ひもで横木を2段に結ぶ。正面に出入り口。中に落ち葉を敷いたえさ場
    const R = 3.2, n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i + 0.5) / n * Math.PI * 2; if (Math.abs(Math.sin(a / 2 - Math.PI / 2)) < 0.12) continue; // 出入り口（+Z）
      add(new THREE.CylinderGeometry(0.05, 0.06, 1.15, 5), 0x7a5232, Math.sin(a) * R, 0.57, Math.cos(a) * R);
      const b = (i + 1.5) / n * Math.PI * 2; if (Math.abs(Math.sin(b / 2 - Math.PI / 2)) < 0.12) continue;
      const mx = (Math.sin(a) + Math.sin(b)) / 2 * R, mz = (Math.cos(a) + Math.cos(b)) / 2 * R, len = 2 * R * Math.sin(Math.PI / n);
      for (const y of [0.4, 0.85]) add(new THREE.CylinderGeometry(0.03, 0.03, len, 4), 0x8a6038, mx, y, mz, 0, -(a + b) / 2, Math.PI / 2);
    }
    const trough = add(new THREE.CylinderGeometry(0.5, 0.42, 0.18, 8), 0x8a6038, 0, 0.09, -1.6); trough.scale.z = 0.6;
    for (let i = 0; i < 4; i++) add(new THREE.IcosahedronGeometry(0.16, 0), i % 2 ? 0xd2b86a : 0xb5642c, -0.25 + i * 0.16, 0.2, -1.6);
  } else if (kind === 'workbench') {
    // 作業台：2本の丸太の上に平たい石
    for (const z of [-0.25, 0.25]) add(new THREE.CylinderGeometry(0.16, 0.17, 1.3, 7), 0x7a5232, 0, 0.17, z, 0, 0, Math.PI / 2);
    add(new THREE.BoxGeometry(1.3, 0.12, 0.75), 0x9a948a, 0, 0.4, 0);
    add(new THREE.BoxGeometry(0.18, 0.08, 0.1), 0x5c7fb8, 0.35, 0.5, 0.05);
    add(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 5), 0x8a6038, -0.3, 0.49, -0.1, 0, 0.4, Math.PI / 2);
  }
  return o;
}

/** 畑の作物（育ち具合 0〜1 で大きさと実が変わる） */
/** 畑の作物の見た目：植物カタログの形・葉と実の色（G2-5） */
export function cropMesh(kind: string, growth: number): THREE.Group {
  const o = new THREE.Group(), g = Math.max(0.15, growth), p = CROPS[kind]?.plant;
  const hx = (c: string | null | undefined, d: number) => c ? parseInt(c.slice(1), 16) : d;
  const tall = p?.form === 'fruit_tree' || p?.form === 'palm' || p?.form === 'bush';
  const leaf = new THREE.MeshLambertMaterial({ color: hx(p?.colors.leaf, 0x4f9a46), flatShading: true });
  const fruit = new THREE.MeshLambertMaterial({ color: hx(p?.colors.fruit, 0x4a4aa0), flatShading: true });
  for (const x of [-1.05, -0.35, 0.35, 1.05]) for (const z of [-0.9, 0, 0.9]) {
    const b = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), leaf);
    b.scale.setScalar(g * (tall ? 1.3 : 1)); b.scale.y *= tall ? 1.6 : 0.9;
    b.position.set(x, 0.16 + b.scale.y * 0.2, z); o.add(b);
    if (growth >= 1 && p?.colors.fruit) for (let k = 0; k < 3; k++) { const f = new THREE.Mesh(new THREE.IcosahedronGeometry(0.05, 0), fruit); f.position.set(x + (k - 1) * 0.09, b.position.y + 0.12, z + ((k * 7) % 3 - 1) * 0.08); o.add(f); }
  }
  return o;
}
