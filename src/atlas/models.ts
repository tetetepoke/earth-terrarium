// 図鑑の立体モデル（統合版）。対応表 public/play/atlas/game-atlas.json はゲーム（play.html）と共通：GLB が増えれば両方に出る。
import * as THREE from 'three';
import { Atlas } from '../game/atlas';
import type { Entry } from './entries';
import { animalModel } from './animal-models';
import { foodModel } from './food-models';

const atlas = new Atlas('./play/atlas/');
let ready: Promise<void> | null = null;
const load = () => ready ??= atlas.load().catch(e => { console.warn('図鑑の対応表を読めませんでした', e); });

/** いちばん長い辺を size にそろえ、足元の中心を原点に置いたモデル */
export async function entryModel(e: Entry, size = 1): Promise<THREE.Object3D> {
  await load();
  const hasGlb = !!atlas.entries[e.id]?.model;
  const obj = e.food && !hasGlb ? foodModel(e.food.shape, e.food.colors) : (!hasGlb && e.animal && animalModel(e.animal)) || await atlas.model(e.id, 1);
  const box = new THREE.Box3().setFromObject(obj), s = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const k = size / Math.max(1e-3, s.x, s.y, s.z);
  const wrap = new THREE.Group();
  obj.scale.multiplyScalar(k);
  obj.position.add(new THREE.Vector3(-c.x, -box.min.y, -c.z)).sub(new THREE.Vector3(0, 0, 0));
  obj.position.multiplyScalar(k);
  wrap.add(obj);
  wrap.userData = { id: e.id, simple: !hasGlb || !!obj.userData.placeholder };
  return wrap;
}
/** 図鑑の正式・候補の GLB があるか（無いものは簡単な形で表示） */
export async function hasModel(id: string) { await load(); return !!atlas.entries[id]?.model; }
