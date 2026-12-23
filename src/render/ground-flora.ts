import * as THREE from 'three';
import type { TerrainSampler } from './terrain-sampler';
import type { Flora, TreeKind } from '../earth/flora';
import { Kit } from '../atlas/food-models';

const R = 1000, MAX_TREE = 260, MAX_GRASS = 900;
function hash(x: number, y: number, z: number, k: number) { const v = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + k * 19.19) * 43758.5453; return v - Math.floor(v); }
const KINDS: TreeKind[] = ['broad', 'conifer', 'palm', 'acacia', 'cactus'];

function treeGeo(kind: TreeKind) {
  const k = new Kit(), T = '#7a5234';
  if (kind === 'broad') k.cyl(T, [0, 0.2, 0], 0.045, 0.07, 0.45).ball('#5aa844', [0, 0.62, 0], [0.3, 0.27, 0.3]).ball('#6cbc50', [0.13, 0.8, 0.05], 0.2).ball('#4e9a3e', [-0.16, 0.7, -0.06], 0.2);
  if (kind === 'conifer') { k.cyl(T, [0, 0.1, 0], 0.045, 0.06, 0.25); for (let i = 0; i < 4; i++) k.cone(i % 2 ? '#3f8a52' : '#357a48', [0, 0.34 + i * 0.18, 0], 0.27 - i * 0.055, 0.32); }
  if (kind === 'palm') { k.cyl(T, [0, 0.36, 0], 0.035, 0.055, 0.75); for (let i = 0; i < 8; i++) { const t = i / 8 * Math.PI * 2; k.leaf(i % 2 ? '#2f9a48' : '#48b254', [0, 0.72, 0], 0.5, 0.085, [Math.sin(t) * 1.25, 0, -Math.cos(t) * 1.25]); } k.ball('#3aa04c', [0, 0.75, 0], [0.16, 0.12, 0.16]); }
  if (kind === 'acacia') k.cyl(T, [0, 0.28, 0], 0.03, 0.055, 0.6).ball('#8aa83c', [0, 0.64, 0], [0.42, 0.09, 0.42]).ball('#9ab848', [0.1, 0.72, 0.04], [0.27, 0.07, 0.27]);
  if (kind === 'cactus') { k.cyl('#4f9a58', [0, 0.25, 0], 0.075, 0.085, 0.5).ball('#4f9a58', [0, 0.5, 0], 0.075); for (const s of [-1, 1]) k.cyl('#5aa862', [s * 0.13, 0.25 + s * 0.04, 0], 0.04, 0.04, 0.12, [0, 0, 1.57]).cyl('#5aa862', [s * 0.18, 0.33 + s * 0.04, 0], 0.042, 0.042, 0.17); }
  return (k.build().children[0] as THREE.Mesh).geometry;
}

/** 地面に降りたときの草木（表示用。種類と多さは気候から、位置は座標から決まる。同じ場所はいつも同じ） */
export class GroundFlora {
  readonly group = new THREE.Group();
  source: ((cell: number) => Flora | null) | null = null;
  private trees = new Map<TreeKind, THREE.InstancedMesh>();
  private grass: THREE.InstancedMesh;
  private last = new THREE.Vector3();
  private lastEye = new THREE.Vector3();
  constructor() {
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    for (const t of KINDS) { const m = new THREE.InstancedMesh(treeGeo(t), mat, MAX_TREE); this.trees.set(t, m); }
    const g = new THREE.BufferGeometry(), v: number[] = [];
    for (let i = 0; i < 5; i++) { const a = i * 1.26, x = Math.cos(a), z = Math.sin(a), l = 0.25; v.push(-z * 0.16 + x * 0.1, 0, x * 0.16 + z * 0.1, z * 0.16 + x * 0.1, 0, -x * 0.16 + z * 0.1, x * (l + 0.3), 0.9 - (i % 2) * 0.25, z * (l + 0.3)); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals();
    // 草の葉は上向きの面として照らす（裏が真っ黒にならないように）
    const nn = g.attributes.normal; for (let i = 0; i < nn.count; i++) nn.setXYZ(i, 0, 1, 0);
    this.grass = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), MAX_GRASS);
    for (const m of [...this.trees.values(), this.grass]) { m.count = 0; m.frustumCulled = false; this.group.add(m); }
    this.group.visible = false;
  }
  reset() { this.last.set(0, 0, 0); }
  update(focus: THREE.Vector3, landed: boolean, s: TerrainSampler | null, camera: THREE.Vector3) {
    this.group.visible = landed && !!this.source && !!s;
    if (!this.group.visible) return;
    const eye = camera.clone().normalize();
    if (this.last.lengthSq() > 0 && focus.angleTo(this.last) * R < 0.18 && eye.angleTo(this.lastEye) * R < 0.18) return;
    this.last.copy(focus); this.lastEye.copy(eye);
    // カメラから注視点までの間（視界の真ん中）には木を置かない
    const e2 = eye.clone().multiplyScalar(R), seg = focus.clone().normalize().multiplyScalar(R).sub(e2), segL = Math.max(1e-6, seg.lengthSq()), dv = new THREE.Vector3();
    const blocks = (p: THREE.Vector3) => { dv.copy(p).multiplyScalar(R).sub(e2); const t = Math.max(-0.4, Math.min(1.15, dv.dot(seg) / segL)); return dv.addScaledVector(seg, -t).length() < 0.24; };
    const up = focus.clone().normalize(), ax = new THREE.Vector3(0, 1, 0).cross(up); if (ax.lengthSq() < 1e-6) ax.set(1, 0, 0); ax.normalize();
    const ay = up.clone().cross(ax), d = new THREE.Vector3(), o = new THREE.Object3D(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    const sea = s!.seaRadius() ?? -Infinity, n: Record<string, number> = {}; for (const t of KINDS) n[t] = 0; let ng = 0;
    const sow = (step: number, span: number, salt: number, f: (g: [number, number, number], fl: Flora, r: number) => void) => {
      const k = Math.ceil(span / step), seen = new Set<string>();
      for (let i = -k; i <= k; i++) for (let j = -k; j <= k; j++) {
        if (i * i + j * j > k * k) continue;
        d.copy(up).multiplyScalar(R).addScaledVector(ax, i * step).addScaledVector(ay, j * step).normalize();
        const g: [number, number, number] = [Math.round(d.x * R / step), Math.round(d.y * R / step), Math.round(d.z * R / step)], key = g.join();
        if (seen.has(key)) continue; seen.add(key);
        d.set(...g).normalize().multiplyScalar(R).addScaledVector(ax, (hash(...g, salt) - 0.5) * step).addScaledVector(ay, (hash(...g, salt + 1) - 0.5) * step).normalize();
        const fl = this.source!(s!.grid.cellAt(d.x, d.y, d.z)); if (!fl) continue;
        const want = salt === 10 ? fl.trees : fl.grass; if (hash(...g, salt + 2) > want) continue;
        if (salt === 10 && blocks(d)) continue;
        const r = s!.surfaceRadiusAt([d.x, d.y, d.z]); if (r <= sea + 0.004) continue;
        f(g, fl, r);
      }
    };
    const put = (r: number, size: number, turn: number) => { q.setFromUnitVectors(Y, d); o.position.copy(d).multiplyScalar(r - size * 0.03); o.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(Y, turn)); o.scale.setScalar(size); o.updateMatrix(); };
    sow(0.13, 1.5, 10, (g, fl, r) => { const m = this.trees.get(fl.tree)!; if (n[fl.tree] >= MAX_TREE) return; put(r, (fl.tree === 'cactus' ? 0.12 : 0.17) + 0.12 * hash(...g, 14), hash(...g, 15) * 6.28); m.setMatrixAt(n[fl.tree]++, o.matrix); });
    sow(0.045, 0.6, 20, (g, fl, r) => { if (ng >= MAX_GRASS) return; put(r, 0.014 + 0.014 * hash(...g, 24), hash(...g, 25) * 6.28); this.grass.setMatrixAt(ng, o.matrix); this.grass.setColorAt(ng++, col.setHex(fl.grassColor).offsetHSL(0, 0, (hash(...g, 26) - 0.5) * 0.12)); });
    for (const [t, m] of this.trees) { m.count = n[t]; m.instanceMatrix.needsUpdate = true; }
    this.grass.count = ng; this.grass.instanceMatrix.needsUpdate = true; if (this.grass.instanceColor) this.grass.instanceColor.needsUpdate = true;
  }
}
