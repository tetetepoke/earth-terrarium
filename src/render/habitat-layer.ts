import * as THREE from 'three';
import { DISPLAY_RADIUS } from '../sim/constants';

/**
 * 図鑑の表示の層（統合版）：条件の合うセルに置く丸い印。
 * 動物そのものは宇宙からは見えない（地面に降りたときだけ ground-fauna.ts が描く）。
 * シミュレーションの状態には触れない。
 */
export class HabitatLayer {
  readonly group = new THREE.Group();
  private dots: THREE.InstancedMesh;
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

  /** 地表に近づいたら層ごと隠す */
  update(stage: number, on: boolean) { this.group.visible = on && stage <= 3; }
}
