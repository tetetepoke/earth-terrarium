// 身につける物の見た目：主人公のボーン（Head・Chest・Hips・脚・足・LeftHand）の位置に、衣服・盾の形を重ねる。
// 世界の主人公（view.ts）と装備画面の3Dプレビュー（pouch.ts）の両方で使う。
// 形はゲームが作る仮の形（ローポリ・頂点の色）。図鑑で衣服の正式モデルができたら、wornMesh を GLB に置き換える。
import * as THREE from 'three';
import type { ItemId, Slot } from './data';

const mats = new Map<number, THREE.MeshLambertMaterial>();
const mat = (c: number) => { if (!mats.has(c)) mats.set(c, new THREE.MeshLambertMaterial({ color: c, flatShading: true, side: THREE.DoubleSide })); return mats.get(c)!; };
const FUR = 0x8a5a36, FUR_L = 0xc69a6a, CORD = 0xc9b07a, FIBER = 0x8aa860, STRAW = 0xd2b86a, BARK = 0x7a5232;

/** 部位ごとの付け先のボーンと、その位置からのずれ（主人公の向きの座標：x 右・y 上・z 前） */
interface Piece { bone: string; off: [number, number, number]; mesh: () => THREE.Object3D }
function m(geo: THREE.BufferGeometry, c: number, x = 0, y = 0, z = 0) { const o = new THREE.Mesh(geo, mat(c)); o.position.set(x, y, z); return o; }

function pieces(id: ItemId): Piece[] {
  switch (id) {
    case 'fur_hood': return [{ bone: 'Head', off: [0, 0.42, -0.03], mesh: () => { const g = new THREE.Group(); const cap = m(new THREE.SphereGeometry(0.5, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.5), FUR); cap.scale.set(1.08, 0.92, 1.06); g.add(cap); const rim = m(new THREE.TorusGeometry(0.5, 0.05, 5, 16), FUR_L, 0, 0.01, 0); rim.rotation.x = Math.PI / 2; rim.scale.set(1.04, 1.02, 1); g.add(rim); const ear = (x: number) => { const e = m(new THREE.ConeGeometry(0.09, 0.16, 4), FUR, x, 0.42, 0); e.rotation.z = -x * 1.2; g.add(e); }; ear(0.28); ear(-0.28); return g; } }];
    case 'fur_vest': return [{ bone: 'Chest', off: [0, -0.1, 0], mesh: () => { const g = new THREE.Group(); g.add(m(new THREE.CylinderGeometry(0.19, 0.23, 0.32, 8, 1, true), FUR)); const col = m(new THREE.TorusGeometry(0.17, 0.05, 5, 10), FUR_L, 0, 0.16, 0); col.rotation.x = Math.PI / 2; g.add(col); g.add(m(new THREE.BoxGeometry(0.03, 0.26, 0.02), CORD, 0, 0, 0.215)); return g; } }];
    case 'fiber_tunic': return [{ bone: 'Chest', off: [0, -0.13, 0], mesh: () => m(new THREE.CylinderGeometry(0.18, 0.24, 0.4, 8, 1, true), FIBER) }];
    case 'grass_skirt': return [{ bone: 'Hips', off: [0, -0.04, 0], mesh: () => { const g = new THREE.Group(); for (let i = 0; i < 14; i++) { const a = i / 14 * Math.PI * 2; const c = m(new THREE.ConeGeometry(0.035, 0.2, 3), i % 2 ? STRAW : 0xc4a85a, Math.sin(a) * 0.2, -0.06, Math.cos(a) * 0.2); c.rotation.set(Math.PI + Math.cos(a) * 0.2, 0, -Math.sin(a) * 0.2); g.add(c); } g.add(m(new THREE.TorusGeometry(0.2, 0.025, 4, 12), CORD, 0, 0.04, 0)).rotation.x = Math.PI / 2; return g; } }];
    case 'fur_leggings': return ['LeftLowerLeg', 'RightLowerLeg'].map(b => ({ bone: b, off: [0, 0.02, 0] as [number, number, number], mesh: () => { const g = new THREE.Group(); g.add(m(new THREE.CylinderGeometry(0.075, 0.085, 0.2, 7, 1, true), FUR)); g.add(m(new THREE.TorusGeometry(0.08, 0.015, 4, 8), CORD, 0, 0.04, 0)).rotation.x = Math.PI / 2; return g; } }));
    case 'fur_boots': return ['LeftFoot', 'RightFoot'].map(b => ({ bone: b, off: [0, -0.02, 0.03] as [number, number, number], mesh: () => { const g = new THREE.Group(); const f = m(new THREE.DodecahedronGeometry(0.1, 0), FUR); f.scale.set(0.95, 0.65, 1.35); g.add(f); g.add(m(new THREE.TorusGeometry(0.075, 0.018, 4, 8), FUR_L, 0, 0.06, -0.02)).rotation.x = Math.PI / 2; return g; } }));
    case 'bark_shield': return [{ bone: 'LeftHand', off: [0.06, 0, 0.02], mesh: () => { const g = new THREE.Group(); const d = m(new THREE.CylinderGeometry(0.22, 0.22, 0.04, 9), BARK); d.rotation.z = Math.PI / 2; g.add(d); for (const y of [-0.08, 0.08]) { const s = m(new THREE.BoxGeometry(0.05, 0.03, 0.4), CORD, 0.025, y, 0); g.add(s); } return g; } }];
    default: return [];
  }
}

/** 図鑑の仮モデル（ポーチ・製作の画像用）：身につける形をそのまま1つにまとめる */
export function clothingIcon(id: ItemId): THREE.Object3D {
  const g = new THREE.Group();
  for (const p of pieces(id)) { const o = p.mesh(); o.position.x += (p.bone.startsWith('Left') ? 0.12 : p.bone.startsWith('Right') ? -0.12 : 0); g.add(o); }
  g.userData.placeholder = true;
  return g;
}

/** 主人公に身につけた物を重ねて、毎フレームボーンの位置に合わせる */
export class GearRig {
  private objs = new Map<string, { o: THREE.Object3D; p: Piece }[]>();
  private bones = new Map<string, THREE.Object3D>();
  private v = new THREE.Vector3(); private off = new THREE.Vector3();
  constructor(private parent: THREE.Object3D, private root: THREE.Object3D) {}

  sync(worn: Partial<Record<Slot, ItemId | null>>) {
    const want = new Map<string, ItemId>();
    for (const [slot, id] of Object.entries(worn)) if (id && slot !== 'rhand') want.set(slot, id);
    for (const [slot, list] of this.objs) if (!want.has(slot) || (list[0]?.o.userData.item !== want.get(slot))) { for (const x of list) this.parent.remove(x.o); this.objs.delete(slot); }
    for (const [slot, id] of want) {
      if (this.objs.has(slot)) continue;
      const list = pieces(id).map(p => { const o = p.mesh(); o.userData.item = id; this.parent.add(o); return { o, p }; });
      this.objs.set(slot, list);
    }
  }

  /** ボーンの位置に合わせる（facing は主人公の向き、visible で表示） */
  update(facing: number, visible = true) {
    for (const list of this.objs.values()) for (const { o, p } of list) {
      let b = this.bones.get(p.bone);
      if (!b) { b = this.root.getObjectByName(p.bone) ?? undefined; if (!b) continue; this.bones.set(p.bone, b); }
      b.getWorldPosition(this.v);
      this.parent.worldToLocal(this.v);
      this.off.set(p.off[0], p.off[1], p.off[2]).applyAxisAngle(new THREE.Vector3(0, 1, 0), facing);
      o.position.copy(this.v).add(this.off);
      o.rotation.set(0, facing, 0);
      o.visible = visible;
    }
  }
}
