import * as THREE from 'three';
import { DISPLAY_RADIUS } from '../sim/constants';

/** 図鑑の目印の1つ：セルの上に立つ模型。計算された生き物ではない */
export interface HabitatFigure { id: string; cell: number; object: THREE.Object3D }

/**
 * 図鑑の表示の層（統合版）：条件の合うセルに置く丸い印と、その上に立つ模型。
 * シミュレーションの状態には触れない。大きさは見やすさのため（実際の大きさ・数ではない）。
 */
export class HabitatLayer {
  readonly group = new THREE.Group();
  private dots: THREE.InstancedMesh;
  private figures: HabitatFigure[] = [];
  private tmp = new THREE.Object3D();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(maxCells: number) {
    const geo = new THREE.CircleGeometry(1, 6).rotateX(-Math.PI / 2);
    this.dots = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.82, depthWrite: false }), maxCells);
    this.dots.count = 0; this.dots.frustumCulled = false;
    this.group.add(this.dots);
    this.group.visible = false;
  }

  setCells(cells: ArrayLike<number>, scores: ArrayLike<number>, centers: ArrayLike<number>, radiusAt: (d: [number, number, number]) => number) {
    const m = this.dots, N = Math.sqrt(centers.length / 18), r = DISPLAY_RADIUS * (Math.PI / 2) / N * 0.4, col = new THREE.Color(), lo = new THREE.Color('#ffd34a'), hi = new THREE.Color('#3cf08a');
    m.count = Math.min(cells.length, m.instanceMatrix.count);
    for (let i = 0; i < m.count; i++) {
      const c = cells[i], d = new THREE.Vector3(centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]);
      this.tmp.position.copy(d).multiplyScalar(radiusAt([d.x, d.y, d.z]) + 4);
      this.tmp.quaternion.setFromUnitVectors(this.up, d);
      this.tmp.scale.setScalar(r * (0.55 + 0.45 * scores[i]));
      this.tmp.updateMatrix();
      m.setMatrixAt(i, this.tmp.matrix);
      m.setColorAt(i, col.copy(lo).lerp(hi, scores[i]));
    }
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  setFigures(list: HabitatFigure[], centers: ArrayLike<number>, radiusAt: (d: [number, number, number]) => number) {
    for (const f of this.figures) if (!list.includes(f)) this.group.remove(f.object);
    this.figures = list;
    for (const f of list) {
      const d = new THREE.Vector3(centers[f.cell * 3], centers[f.cell * 3 + 1], centers[f.cell * 3 + 2]);
      f.object.position.copy(d).multiplyScalar(radiusAt([d.x, d.y, d.z]) + 3);
      f.object.userData.figure = f.id;
      f.object.userData.up = d;
      if (f.object.parent !== this.group) this.group.add(f.object);
    }
  }

  /** 模型を立てたまま、正面をカメラに向ける。地表に近づいたら層ごと隠す */
  update(camera: THREE.Camera, stage: number, on: boolean) {
    this.group.visible = on && stage <= 3;
    if (!this.group.visible) return;
    const toCam = new THREE.Vector3(), x = new THREE.Vector3(), m = new THREE.Matrix4();
    for (const f of this.figures) {
      const y = f.object.userData.up as THREE.Vector3;
      toCam.copy(camera.position).sub(f.object.position);
      const dist = toCam.length();
      toCam.addScaledVector(y, -toCam.dot(y));
      if (toCam.lengthSq() < 1) toCam.set(y.z, 0, -y.x).cross(y);
      toCam.normalize(); x.crossVectors(y, toCam).normalize();
      f.object.quaternion.setFromRotationMatrix(m.makeBasis(x, y, toCam));
      // 真上から見ると背中しか見えないので、カメラの方へ少し起こす
      f.object.rotateX(0.75);
      f.object.scale.setScalar(THREE.MathUtils.clamp(dist * 0.075, 14, 260));
    }
  }

  /** 画面の点の下にある模型の図鑑ID */
  pick(ray: THREE.Raycaster, before: number): string | null {
    if (!this.group.visible) return null;
    for (const h of ray.intersectObjects(this.figures.map(f => f.object), true)) {
      if (h.distance > before + 60) break;
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (o.userData.figure) return o.userData.figure as string;
    }
    return null;
  }
}
