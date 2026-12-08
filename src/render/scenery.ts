import * as THREE from 'three';
import type { TerrainSampler } from './terrain-sampler';
import { dirToFace, type Vec3 } from '../sim/cubesphere';

/**
 * 地表の風景の小物（Visual Phase 1）：岩・微生物マット・水中の微生物の群れ。
 * - 岩：シードと座標から決まる表示用の補完（科学エンジンの地形には無い大きさ）
 * - 微生物：生命エンジンが計算したその場所の生物量・代謝の型・層（表層・深層・堆積物）から数と色を決める。
 *   1つ1つの形・位置は表示用（模式）。生物量が 0 なら何も出さない（計算されていない生命は描かない）。
 * カメラの注視点のまわりだけを作り、インスタンス描画で1回ずつ描く。
 */

/** 代謝の型の表示色（ポップな色。METABOLISMS の順） */
export const METAB_COLORS = [0xd9a066, 0x8fbf5a, 0xff9a4a, 0xb07cff, 0x5fc7c0, 0x3fd47a, 0xd0703a, 0x7fb8ff, 0xe8e070, 0x6aa0e0];

export interface SceneryLife {
  /** 系統：代謝の型と層ごとの生物量 [mol C/m²]（表層・深層・堆積物） */
  lineages: { mode: number; layers: number[] }[];
  waterDepth: number;   // m（0 = 陸）
}

function hash(x: number, y: number, z: number, k: number) {
  const v = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + k * 19.19) * 43758.5453;
  return v - Math.floor(v);
}

export class Scenery {
  readonly group = new THREE.Group();
  private rocks: THREE.InstancedMesh;
  private mats: THREE.InstancedMesh;
  private plankton: THREE.InstancedMesh;
  private lastFocus = new THREE.Vector3();
  private lastKey = '';
  private life: SceneryLife | null = null;
  /** 表示中の微生物の数（説明用） */
  shown = { rocks: 0, mats: 0, plankton: 0 };

  constructor() {
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const p = rockGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) * (0.8 + 0.4 * hash(i, 1, 2, 3)), p.getY(i) * 0.6, p.getZ(i) * (0.8 + 0.4 * hash(i, 4, 5, 6)));
    rockGeo.computeVertexNormals();
    this.rocks = new THREE.InstancedMesh(rockGeo, new THREE.MeshLambertMaterial({ flatShading: true }), 700);
    this.mats = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1.1, 0.25, 6), new THREE.MeshLambertMaterial({ flatShading: true }), 400);
    this.plankton = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85 }), 500);
    for (const m of [this.rocks, this.mats, this.plankton]) { m.count = 0; m.frustumCulled = false; this.group.add(m); }
    this.group.visible = false;
  }

  setLife(life: SceneryLife | null) {
    const key = life ? life.lineages.map(l => `${l.mode}:${l.layers.map(v => v.toExponential(1)).join(',')}`).join('|') : 'none';
    if (key === this.lastKey) return false;
    this.lastKey = key; this.life = life; this.lastFocus.set(0, 0, 0);
    return true;
  }

  /** 注視点（単位ベクトル）のまわりに置き直す。stage が 4 未満なら隠す。戻り値：作り直したか */
  update(focus: THREE.Vector3, stage: number, sampler: TerrainSampler | null): boolean {
    const show = stage >= 4 && !!sampler;
    this.group.visible = show;
    if (!show || !sampler) return false;
    if (this.lastFocus.lengthSq() > 0 && focus.angleTo(this.lastFocus) < 0.0008) return false;
    this.lastFocus.copy(focus);
    const sea = sampler.src.seaLevel, seaR = sampler.seaRadius();
    // 注視点の接平面の基底
    const up = focus.clone().normalize();
    const ax = new THREE.Vector3(0, 1, 0).cross(up); if (ax.lengthSq() < 1e-6) ax.set(1, 0, 0); ax.normalize();
    const ay = up.clone().cross(ax);
    const R = 1000;
    const tmp = new THREE.Object3D(), col = new THREE.Color(), d = new THREE.Vector3(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
    // 格子の点を少しずらして置く（注視点が動いても同じ場所には同じ岩：世界座標の格子）
    const cellSize = 0.12, span = 2.6;
    let nr = 0;
    const n = Math.ceil(span / cellSize), seen = new Set<string>();
    for (let i = -n; i <= n && nr < 700; i++) for (let j = -n; j <= n && nr < 700; j++) {
      // 接平面上の点 → 球面
      d.copy(up).multiplyScalar(R).addScaledVector(ax, i * cellSize).addScaledVector(ay, j * cellSize).normalize();
      const gx = Math.round(d.x * R / cellSize), gy = Math.round(d.y * R / cellSize), gz = Math.round(d.z * R / cellSize);
      const key = `${gx},${gy},${gz}`;
      if (seen.has(key)) continue; seen.add(key);
      if (hash(gx, gy, gz, 1) > 0.32) continue;
      d.set(gx, gy, gz).normalize();
      const jx = (hash(gx, gy, gz, 2) - 0.5) * cellSize, jy = (hash(gx, gy, gz, 3) - 0.5) * cellSize;
      d.multiplyScalar(R).addScaledVector(ax, jx).addScaledVector(ay, jy).normalize();
      const dv: Vec3 = [d.x, d.y, d.z];
      const { f, s, t } = dirToFace(d.x, d.y, d.z);
      const h = sampler.displayHeight(f, s, t, dv, 14);
      if (sea !== null && h < sea + 5) continue; // 岩は陸だけ（水中は微生物マット）
      const r = sampler.radiusAt(f, s, t, dv, 14, h);
      const size = 0.012 + 0.05 * hash(gx, gy, gz, 4) ** 3;
      tmp.position.copy(d).multiplyScalar(r - size * 0.15);
      q.setFromUnitVectors(Y, d);
      tmp.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(Y, hash(gx, gy, gz, 5) * 6.28));
      tmp.scale.setScalar(size);
      tmp.updateMatrix();
      this.rocks.setMatrixAt(nr, tmp.matrix);
      const k = sampler.grid.interpolate(sampler.src.cornerContinentality, f, s, t);
      col.setHex(k > 0.5 ? 0xc98f72 : 0x6d6680).offsetHSL(0, 0, (hash(gx, gy, gz, 6) - 0.5) * 0.12);
      this.rocks.setColorAt(nr, col);
      nr++;
    }
    this.rocks.count = nr;
    this.rocks.instanceMatrix.needsUpdate = true;
    if (this.rocks.instanceColor) this.rocks.instanceColor.needsUpdate = true;

    // 微生物（生命エンジンの計算値がある場所だけ）
    let nm = 0, np = 0;
    const L = this.life;
    if (L && L.lineages.length && seaR !== null && L.waterDepth > 0) {
      const surf: { mode: number; b: number }[] = [], sed: { mode: number; b: number }[] = [];
      for (const x of L.lineages) { if (x.layers[0] > 0) surf.push({ mode: x.mode, b: x.layers[0] }); if (x.layers[2] > 0) sed.push({ mode: x.mode, b: x.layers[2] }); }
      // 数：生物量の対数に比例（10⁻¹⁴ mol C/m² で 0、1 mol C/m² で最大）
      const count = (b: number, max: number) => Math.round(max * Math.max(0, Math.min(1, (Math.log10(b) + 14) / 14)));
      const totS = surf.reduce((a, x) => a + x.b, 0), totD = sed.reduce((a, x) => a + x.b, 0);
      const wantP = totS > 0 ? count(totS, 500) : 0, wantM = totD > 0 ? count(totD, 400) : 0;
      const pick = (list: { mode: number; b: number }[], u: number) => { const tot = list.reduce((a, x) => a + x.b, 0); let acc = 0; for (const x of list) { acc += x.b / tot; if (u <= acc) return x.mode; } return list[list.length - 1].mode; };
      for (let k = 0; k < 4000 && (np < wantP || nm < wantM); k++) {
        const u1 = hash(k, 7, up.x * 1e3, 1), u2 = hash(k, 8, up.y * 1e3, 2);
        const a = u1 * Math.PI * 2, rr = Math.sqrt(u2) * 1.6;
        d.copy(up).multiplyScalar(R).addScaledVector(ax, Math.cos(a) * rr).addScaledVector(ay, Math.sin(a) * rr).normalize();
        const dv: Vec3 = [d.x, d.y, d.z];
        const { f, s, t } = dirToFace(d.x, d.y, d.z);
        const h = sampler.displayHeight(f, s, t, dv, 14);
        if (h >= sea!) continue;
        const floorR = sampler.radiusAt(f, s, t, dv, 14, h);
        if (np < wantP) {
          // 表層の水の中（海面から少し下）に漂う群れ
          const depthU = Math.max(0.004, Math.min(0.25, seaR - floorR));
          tmp.position.copy(d).multiplyScalar(seaR - depthU * (0.1 + 0.8 * hash(k, 9, 1, 3)));
          tmp.quaternion.identity(); tmp.scale.setScalar(0.004 + 0.005 * hash(k, 10, 2, 4)); tmp.updateMatrix();
          this.plankton.setMatrixAt(np, tmp.matrix);
          this.plankton.setColorAt(np, col.setHex(METAB_COLORS[pick(surf, hash(k, 11, 3, 5))] ?? 0xffffff));
          np++;
        } else if (nm < wantM) {
          // 堆積物の上の微生物マット（浅い所ほど見やすい）
          q.setFromUnitVectors(Y, d);
          tmp.position.copy(d).multiplyScalar(floorR + 0.001);
          tmp.quaternion.copy(q); tmp.scale.set(0.02 + 0.03 * hash(k, 12, 4, 6), 0.02, 0.02 + 0.03 * hash(k, 13, 5, 7)); tmp.updateMatrix();
          this.mats.setMatrixAt(nm, tmp.matrix);
          this.mats.setColorAt(nm, col.setHex(METAB_COLORS[pick(sed, hash(k, 14, 6, 8))] ?? 0xffffff));
          nm++;
        }
      }
    }
    this.plankton.count = np; this.mats.count = nm;
    for (const m of [this.plankton, this.mats]) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
    this.shown = { rocks: nr, mats: nm, plankton: np };
    return true;
  }
}
