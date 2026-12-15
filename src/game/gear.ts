// 身につける物の見た目：主人公のボーン（Head・Chest・Hips・脚・足・LeftHand）の位置に、衣服・盾の形を重ねる。
// 世界の主人公（view.ts）と装備画面の3Dプレビュー（pouch.ts）の両方で使う。
// 形はゲームが作る仮の形（ローポリ・頂点の色）。図鑑で衣服の正式モデルができたら、wornMesh を GLB に置き換える。
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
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

/** 主人公に身につけた物を重ねる。待機（Idle）の姿勢で合わせた位置を基準に、ボーンの位置と回転に毎フレーム追従させる
 * （歩く・しゃがむ・攻撃・眠るで脚当てや盾も一緒に動く）。ボーンが見つからない部品は表示しない。 */
export class GearRig {
  private objs = new Map<string, { o: THREE.Object3D; p: Piece }[]>();
  private bones = new Map<string, THREE.Object3D | null>();
  /** 待機の姿勢でのボーン（主人公の根元から見た行列） */
  private rest = new Map<string, THREE.Matrix4>();
  private m1 = new THREE.Matrix4(); private m2 = new THREE.Matrix4(); private m3 = new THREE.Matrix4(); private inv = new THREE.Matrix4();
  private v = new THREE.Vector3(); private off = new THREE.Vector3(); private q = new THREE.Quaternion(); private up = new THREE.Vector3(0, 1, 0); private one = new THREE.Vector3(1, 1, 1);
  constructor(private parent: THREE.Object3D, private root: THREE.Object3D) {
    const clip = ((root.userData.animations ?? []) as THREE.AnimationClip[]).find(c => c.name === 'Idle');
    if (!clip) return;
    // 主人公の複製を待機の姿勢にして、各ボーンの基準を記録する（元の主人公の動きには触れない）
    const twin = cloneSkinned(root); twin.position.set(0, 0, 0); twin.rotation.set(0, 0, 0); twin.scale.copy(root.scale);
    const mx = new THREE.AnimationMixer(twin); mx.clipAction(clip).play(); mx.update(0.4);
    twin.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(twin.matrixWorld).invert();
    twin.traverse(o => { if (o.name) this.rest.set(o.name, new THREE.Matrix4().multiplyMatrices(invRoot, o.matrixWorld)); });
    mx.stopAllAction();
  }

  sync(worn: Partial<Record<Slot, ItemId | null>>) {
    const want = new Map<string, ItemId>();
    for (const [slot, id] of Object.entries(worn)) if (id && slot !== 'rhand') want.set(slot, id);
    for (const [slot, list] of this.objs) if (!want.has(slot) || (list[0]?.o.userData.item !== want.get(slot))) { for (const x of list) { this.parent.remove(x.o); disposeOwned(x.o); } this.objs.delete(slot); }
    for (const [slot, id] of want) {
      if (this.objs.has(slot)) continue;
      const list = pieces(id).map(p => { const o = p.mesh(); o.userData.item = id; o.matrixAutoUpdate = true; this.parent.add(o); return { o, p }; });
      this.objs.set(slot, list);
    }
  }

  /** すべて外して形のデータも解放する */
  dispose() { this.sync({}); }

  /** ボーンの位置と回転に合わせる（facing は主人公の向き、visible で表示） */
  update(facing: number, visible = true) {
    this.root.updateMatrixWorld(true); this.parent.updateMatrixWorld(false);
    this.inv.copy(this.parent.matrixWorld).invert();
    for (const list of this.objs.values()) for (const { o, p } of list) {
      let b = this.bones.get(p.bone);
      if (b === undefined) { b = this.root.getObjectByName(p.bone) ?? null; this.bones.set(p.bone, b); }
      if (!b) { o.visible = false; continue; }
      // 今のボーン（親の座標）
      const now = this.m1.multiplyMatrices(this.inv, b.matrixWorld);
      // 待機の姿勢だった場合のボーン（親の座標）。基準が無ければ今の姿勢を基準にする（位置だけ合わせる）
      const r = this.rest.get(p.bone);
      const idle = r ? this.m2.multiplyMatrices(this.inv, this.m3.multiplyMatrices(this.root.matrixWorld, r)) : this.m2.copy(now);
      // 待機の姿勢での部品の置き方：ボーンの位置＋主人公の向きに回したずれ
      this.v.setFromMatrixPosition(idle);
      this.off.set(p.off[0], p.off[1], p.off[2]).applyAxisAngle(this.up, facing);
      this.q.setFromAxisAngle(this.up, facing);
      const restPiece = this.m3.compose(this.v.add(this.off), this.q, this.one);
      // 待機 → 今 のボーンの動きを部品にも掛ける
      const delta = idle.invert().premultiply(now);
      delta.multiply(restPiece).decompose(o.position, o.quaternion, o.scale);
      o.visible = visible;
    }
  }
}

/** 部品が自分で作った形（geometry）だけ解放する（色の材料は共有なので残す） */
function disposeOwned(o: THREE.Object3D) { o.traverse(x => { const g = (x as THREE.Mesh).geometry; if (g) g.dispose(); }); }
