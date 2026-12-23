import * as THREE from 'three';
import type { TerrainSampler } from './terrain-sampler';

/** 地面に降りたときに会う動物の1種 */
export interface GroundAnimal { id: string; sea: boolean; fly: boolean; /** 表示の大きさ [描画単位] */ size: number }
export interface FaunaSource {
  /** そのセルで暮らせる動物（合いやすい順）。いなければ空 */
  at(cell: number): GroundAnimal[];
  /** 会いに来た動物。降りた所のいちばん近くに必ず置く */
  first(): string | null;
  /** いちばん長い辺を 1 にそろえ、足元を原点に置いた模型 */
  model(id: string): Promise<THREE.Object3D>;
}
interface One { a: GroundAnimal; home: THREE.Vector3; phase: number; speed: number; roam: number; obj: THREE.Object3D | null; /** 模型の高さ（大きさ 1 に対して） */ tall: number; dead: boolean }

const STEP = 0.17, SPAN = 0.6, MAX = 20, R = 1000;
function hash(x: number, y: number, z: number, k: number) { const v = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + k * 19.19) * 43758.5453; return v - Math.floor(v); }

const SHADOW_GEO = new THREE.CircleGeometry(0.42, 14).rotateX(-Math.PI / 2);
const SHADOW_MAT = new THREE.MeshBasicMaterial({ color: 0x1a1030, transparent: true, opacity: 0.28, depthWrite: false });

/**
 * 地面に降りたときだけ見える図鑑の動物（統合版）。宇宙・大陸・地域・風景の高さからは何も描かない。
 * どの種がいるかは、その場所の環境から決まる（src/atlas/habitat.ts）。数・位置・歩き方は表示用で、計算には入らない。
 * 置き場所は世界座標の格子で決めるので、同じ場所には同じ動物がいる。
 */
export class GroundFauna {
  readonly group = new THREE.Group();
  source: FaunaSource | null = null;
  private all = new Map<string, One>();
  private last = new THREE.Vector3();
  private lead: One | null = null;
  /** 会いに来た動物を置いて、着地し終えたか */
  private met = false;
  private still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** 種の決め方が変わった・惑星が変わったとき */
  reset() { for (const o of this.all.values()) this.drop(o); this.all.clear(); this.lead = null; this.met = false; this.last.set(0, 0, 0); }
  private drop(o: One) { o.dead = true; if (o.obj) this.group.remove(o.obj); }
  get count() { return this.all.size; }

  update(focus: THREE.Vector3, landed: boolean, sampler: TerrainSampler | null, now: number, arriving = false) {
    const on = landed && !!this.source && !!sampler;
    this.group.visible = on;
    if (!on) { if (this.all.size) this.reset(); return; }
    if (this.last.lengthSq() === 0 || focus.angleTo(this.last) * R > 0.08) { this.last.copy(focus); this.place(focus, sampler!); }
    // 降りている途中は、会いに来た動物を注視点に合わせておく（着いたときに正面にいるように）
    if (this.lead) { if (arriving) this.lead.home.copy(focus).normalize(); else this.met = true; }
    const seaR = sampler!.seaRadius() ?? -Infinity, t = now / 1000;
    const p = new THREE.Vector3(), ax = new THREE.Vector3(), ay = new THREE.Vector3(), fwd = new THREE.Vector3(), x = new THREE.Vector3(), m = new THREE.Matrix4();
    for (const o of this.all.values()) {
      if (!o.obj) continue;
      const up = o.home;
      ax.set(0, 1, 0).cross(up); if (ax.lengthSq() < 1e-6) ax.set(1, 0, 0); ax.normalize(); ay.copy(up).cross(ax);
      const a = o.phase + (this.still ? 0 : t * o.speed);
      p.copy(up).multiplyScalar(R).addScaledVector(ax, Math.cos(a) * o.roam).addScaledVector(ay, Math.sin(a) * o.roam).normalize();
      const ground = sampler!.surfaceRadiusAt([p.x, p.y, p.z]);
      const bob = this.still ? 0 : Math.abs(Math.sin(t * 5 + o.phase * 7)) * o.a.size * 0.05;
      const lift = o.a.fly ? 0.05 + o.a.size * 0.6 + Math.sin(t * 1.7 + o.phase) * 0.008 : o.a.sea ? -o.a.size * o.tall * 0.55 + Math.sin(t * 1.4 + o.phase) * o.a.size * 0.04 : bob;
      // 陸の動物が海へ、海の動物が陸へはみ出す所では、元の場所にとどまる
      const wet = ground <= seaR + 1e-6;
      if (wet !== o.a.sea && !o.a.fly) p.copy(up);
      fwd.copy(ax).multiplyScalar(-Math.sin(a) * Math.sign(o.speed)).addScaledVector(ay, Math.cos(a) * Math.sign(o.speed)).normalize();
      x.crossVectors(p, fwd).normalize(); fwd.crossVectors(x, p).normalize();
      o.obj.quaternion.setFromRotationMatrix(m.makeBasis(x, p, fwd));
      o.obj.position.copy(p).multiplyScalar((wet !== o.a.sea && !o.a.fly ? sampler!.surfaceRadiusAt([p.x, p.y, p.z]) : ground) + lift);
    }
  }

  private place(focus: THREE.Vector3, sampler: TerrainSampler) {
    const up = focus.clone().normalize(), ax = new THREE.Vector3(0, 1, 0).cross(up); if (ax.lengthSq() < 1e-6) ax.set(1, 0, 0); ax.normalize();
    const ay = up.clone().cross(ax), d = new THREE.Vector3(), want = new Map<string, { dir: THREE.Vector3; g: [number, number, number]; dist: number }>();
    const n = Math.ceil(SPAN / STEP), seaR = sampler.seaRadius() ?? -Infinity;
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
      d.copy(up).multiplyScalar(R).addScaledVector(ax, i * STEP).addScaledVector(ay, j * STEP).normalize();
      const g: [number, number, number] = [Math.round(d.x * R / STEP), Math.round(d.y * R / STEP), Math.round(d.z * R / STEP)], key = g.join();
      if (want.has(key) || hash(...g, 1) > 0.42) continue;
      const dir = new THREE.Vector3(...g).normalize();
      const u = hash(...g, 2) - 0.5, v = hash(...g, 3) - 0.5;
      dir.multiplyScalar(R).addScaledVector(ax, u * STEP * 0.5).addScaledVector(ay, v * STEP * 0.5).normalize();
      want.set(key, { dir, g, dist: dir.angleTo(up) });
    }
    const near = new Set([...want].sort((a, b) => a[1].dist - b[1].dist).slice(0, MAX).map(e => e[0]));
    for (const [k, o] of this.all) if (!near.has(k) && !(o === this.lead && o.home.angleTo(up) * R < SPAN)) { if (o === this.lead) this.lead = null; this.drop(o); this.all.delete(k); }
    let lead = this.lead || this.met ? null : this.source!.first();
    for (const k of near) {
      if (this.all.has(k)) continue;
      const w = want.get(k)!, wet = sampler.surfaceRadiusAt([w.dir.x, w.dir.y, w.dir.z]) <= seaR + 1e-6;
      const list = this.source!.at(sampler.grid.cellAt(w.dir.x, w.dir.y, w.dir.z)).filter(a => a.sea === wet || a.fly);
      if (!list.length) continue;
      const a = list.find(x => x.id === lead) ?? list[Math.floor(hash(...w.g, 4) * list.length)];

      const o: One = { a, home: w.dir, phase: hash(...w.g, 5) * 6.28, speed: (hash(...w.g, 6) > 0.5 ? 1 : -1) * (a.fly ? 0.7 : 0.12 + 0.16 * hash(...w.g, 7)), roam: a.fly ? 0.08 : 0.02 + 0.04 * hash(...w.g, 8), obj: null, tall: 0.4, dead: false };
      if (a.id === lead) { lead = null; w.dir.copy(up); o.roam = 0.022; this.lead = o; }
      this.all.set(k, o);
      void this.source!.model(a.id).then(m => {
        if (o.dead) return;
        const g = new THREE.Group(), c = m.clone(); o.tall = Math.max(0.1, new THREE.Box3().setFromObject(m).max.y); if (!Number.isFinite(o.tall)) o.tall = 0.4; g.add(c); g.scale.setScalar(a.size); g.userData.figure = a.id;
        if (!a.sea && !a.fly) { const s = new THREE.Mesh(SHADOW_GEO, SHADOW_MAT); s.position.y = 0.012; g.add(s); }
        o.obj = g; this.group.add(g);
      }).catch(e => console.warn('動物の模型を読めませんでした', a.id, e));
    }
  }

  /** 画面の点の下にいる動物の図鑑ID */
  pick(ray: THREE.Raycaster): string | null {
    if (!this.group.visible) return null;
    for (const h of ray.intersectObjects(this.group.children, true)) for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (o.userData.figure) return o.userData.figure as string;
    // 指では小さな動物を正確に押しにくいので、すぐ近くなら押したことにする
    let best: string | null = null, bd = Infinity;
    for (const o of this.all.values()) {
      if (!o.obj) continue;
      const c = o.obj.position.clone().addScaledVector(o.home, o.a.size * 0.4), d = ray.ray.distanceToPoint(c) / (o.a.size * 0.6 + ray.ray.origin.distanceTo(c) * 0.03);
      if (d < 1 && d < bd) { bd = d; best = o.a.id; }
    }
    return best;
  }
}
