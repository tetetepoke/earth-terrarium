// G1 の描画（Three.js）。ゲームの状態（game.ts）を読むだけで、状態の規則は持たない。
// 地形は科学エンジンの地域の地形（world.ts の Region）を、近く（細かい網・約1.8 km 四方）と遠く（粗い網・地域全体）の2枚で描く。
import * as THREE from 'three';
import type { Game } from './game';
import type { NodeKind, ResourceNode, Region } from './world';
import { SPECIES, ITEMS, BUILDS, RECIPES, type BuildKind } from './data';
import type { Atlas } from './atlas';
import { GearRig } from './gear';
import type { Animal } from './ecology';

const NODE_RADIUS = 260;        // 木・石を描く範囲 m
const ANIMAL_RADIUS = 260;
const FAR_STRIDE = 4;           // 遠くの網：地域の格子4点ごと（約610 m）
const NEAR_CELLS = 3;           // 近くの網：遠くの網の 3×3 マス
const NEAR_RES = 12;            // 近くの網の間隔 m

export class View {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(55, 1, 0.1, 9000);
  hemi = new THREE.HemisphereLight(0xcfe8ff, 0x5a6b3a, 1.1);
  sun = new THREE.DirectionalLight(0xfff2d8, 1.6);
  amb = new THREE.AmbientLight(0xffffff, 0.3);
  hero!: THREE.Object3D;
  private mixer?: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private current = '';
  camYaw = 0; camPitch = 0.3; camDist = 6;
  private animalObjs = new Map<number, THREE.Object3D>();
  private protos = new Map<string, THREE.Object3D>();
  private nodeMeshes = new Map<NodeKind, THREE.InstancedMesh>();
  private nodeGeos = new Map<NodeKind, THREE.BufferGeometry>();
  private nodeMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  private nodeCenter = { x: 1e9, z: 1e9 };
  private shown: ResourceNode[] = [];
  private fireObjs = new Map<number, THREE.Group>();
  private placedObjs = new Map<number, THREE.Object3D>();
  private thrownGroup = new THREE.Group();
  private groundObjs = new Map<object, THREE.Object3D>();
  private fireLight = new THREE.PointLight(0xffa040, 0, 14, 1.6);
  private rain: THREE.LineSegments;
  private far?: THREE.Mesh; private near?: THREE.Mesh; private river?: THREE.Mesh;
  private nearKey = '';
  private sea: THREE.Mesh;
  private nodeTimer = 0;
  private sky = new THREE.Color();
  private slowFrames = 0; private frames = 0; private ratio = Math.min(window.devicePixelRatio, 1.5);
  private terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  private waterMat = new THREE.MeshLambertMaterial({ color: 0x3f9ac4, transparent: true, opacity: 0.85 });
  placeholderIds = new Set<string>();
  // 手に持った道具（主人公の右手に付いていく）
  private gear?: GearRig;
  private ghostObj?: THREE.Object3D;
  private ghostMat = new THREE.MeshBasicMaterial({ color: 0x6fe07a, transparent: true, opacity: 0.42, depthWrite: false });
  private heldObj?: THREE.Object3D; private heldId: string | null = null; private hand?: THREE.Object3D;
  // 狩りの見た目：届く範囲の輪、獲物への線、命中した動物の反応、飛んでいく槍
  private ring: THREE.Mesh;
  private aimLine: THREE.Line;
  private hitFx = new Map<number, number>();      // uid → 反応の残り秒
  private flights: { obj: THREE.Object3D; from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number }[] = [];

  constructor(canvasHost: HTMLElement, private game: Game, private atlas: Atlas) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    canvasHost.append(this.renderer.domElement);
    this.scene.fog = new THREE.Fog(0xbfe0f0, 300, 6000);
    this.scene.add(this.amb, this.hemi, this.sun, this.sun.target, this.fireLight, this.thrownGroup);
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000), new THREE.MeshLambertMaterial({ color: 0x3a8fc0 }));
    this.sea.rotation.x = -Math.PI / 2; this.sea.position.y = -0.05; this.scene.add(this.sea);
    for (const k of ['tree', 'walnut_tree', 'bush', 'nettle', 'grass', 'stone', 'flint', 'boulder'] as NodeKind[]) this.nodeGeos.set(k, nodeGeometry(k));
    const rp = new Float32Array(600 * 6);
    for (let i = 0; i < 600; i++) { const x = (Math.random() - 0.5) * 40, y = Math.random() * 20, z = (Math.random() - 0.5) * 40; rp.set([x, y, z, x + 0.05, y - 0.6, z], i * 6); }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xaac4dd, transparent: true, opacity: 0.55 }));
    this.rain.visible = false; this.scene.add(this.rain);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.96, 1, 64), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.visible = false; this.ring.renderOrder = 2; this.scene.add(this.ring);
    this.aimLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineDashedMaterial({ color: 0xffe070, dashSize: 0.5, gapSize: 0.35, transparent: true, opacity: 0.9 }));
    this.aimLine.visible = false; this.scene.add(this.aimLine);
    this.resize();
  }

  async loadModels() {
    this.hero = await this.atlas.model('HERO', this.atlas.entries.HERO?.heightM ?? 1.6);
    this.scene.add(this.hero);
    this.hero.add(blob(0.45));
    this.camYaw = this.game.player.facing;
    if (this.hero.userData.placeholder) this.placeholderIds.add('HERO');
    const clips = (this.hero.userData.animations ?? []) as THREE.AnimationClip[];
    if (clips.length) {
      this.mixer = new THREE.AnimationMixer(this.hero.children[0]);
      for (const c of clips) this.actions.set(c.name, this.mixer.clipAction(c));
      this.play('Idle');
    }
    await Promise.all(SPECIES.map(async sp => {
      const m = await this.atlas.model(sp.atlasId, sp.heightM * 1.35);
      if (m.userData.placeholder) this.placeholderIds.add(sp.atlasId);
      this.protos.set(sp.id, m);
    }));
    if (this.hero.userData.placeholder) this.placeholderIds.add('HERO');
  }

  /** 主人公の動作を切り替える（0.2秒でつなぐ） */
  private play(name: string, speed = 1) {
    const next = this.actions.get(name); if (!next) return;
    next.timeScale = speed;
    if (this.current === name) return;
    const prev = this.actions.get(this.current);
    next.reset();
    if (name === 'Sleep' || name === 'Sit') { next.setLoop(THREE.LoopOnce, 1); next.clampWhenFinished = true; } else next.setLoop(THREE.LoopRepeat, Infinity);
    next.play();
    if (prev) prev.crossFadeTo(next, 0.2, false);
    this.current = name;
  }

  /** 手に持った道具を主人公の右手に付ける（図鑑の共通IDのモデル、無ければ仮モデル） */
  private updateHeld() {
    const id = this.game.held();
    if (!this.hand) this.hand = this.hero.getObjectByName('RightHand') ?? undefined;
    if (id !== this.heldId) {
      this.heldId = id;
      if (this.heldObj) { this.scene.remove(this.heldObj); this.heldObj = undefined; }
      if (id) {
        const it = ITEMS[id], g = new THREE.Group(); this.heldObj = g; this.scene.add(g);
        void this.atlas.model(it.atlasId, it.holdM ?? 0.3).then(m => { if (this.heldId !== id) return; m.position.y -= (it.holdM ?? 0.3) * (id === 'spear' ? 0.35 : id === 'stone_axe' ? 0.15 : 0.3); g.add(m); });
      }
    }
    if (!this.heldObj || !this.hand) return;
    const p = this.game.player;
    this.hand.getWorldPosition(this.heldObj.position);
    const swing = this.current === 'Swing' ? 0.9 : this.current === 'Run' ? 0.25 : 0.12;
    this.heldObj.rotation.set(0, 0, 0);
    this.heldObj.rotateY(p.facing); this.heldObj.rotateX(swing);
    this.heldObj.visible = !this.game.sleeping && this.game.body.alive && !p.swimming;
  }

  /** 命中した動物を跳ねさせる */
  flash(uid: number) { this.hitFx.set(uid, 0.45); }
  /** 投げた槍・石が飛んでいく */
  fly(item: string, from: { x: number; z: number }, to: { x: number; z: number }) {
    const r = this.game.region;
    const obj = item === 'spear' ? new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2, 5).rotateX(Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x8a6a40 })) : new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), new THREE.MeshLambertMaterial({ color: 0x9a948a }));
    const a = new THREE.Vector3(from.x, r.heightAt(from.x, from.z) + 1.4, from.z), b = new THREE.Vector3(to.x, r.heightAt(to.x, to.z) + 0.5, to.z);
    this.scene.add(obj);
    this.flights.push({ obj, from: a, to: b, t: 0, dur: Math.max(0.2, a.distanceTo(b) / 22) });
  }
  /** 届く範囲の輪と獲物への線（target が無ければ隠す） */
  setRange(radius: number, inRange: boolean, target: { x: number; z: number; y: number } | null) {
    const p = this.game.player;
    this.ring.visible = !!target;
    this.aimLine.visible = !!target && inRange;
    if (!target) return;
    this.ring.scale.setScalar(radius);
    this.ring.position.set(p.x, this.game.region.heightAt(p.x, p.z) + 0.08, p.z);
    (this.ring.material as THREE.MeshBasicMaterial).color.set(inRange ? 0x6fe07a : 0xffffff);
    const g = this.aimLine.geometry as THREE.BufferGeometry;
    g.setFromPoints([new THREE.Vector3(p.x, p.y + 1, p.z), new THREE.Vector3(target.x, target.y, target.z)]);
    this.aimLine.computeLineDistances();
  }

  /** 世界の点の画面上の位置（目印用） */
  project(x: number, y: number, z: number): ScreenPoint {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const behind = v.z >= 1;
    return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight, front: !behind && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1, behind, nx: behind ? -v.x : v.x };
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // ---------- 地形 ----------
  private colorAt(r: Region, x: number, z: number, y: number, steep: number, c: THREE.Color) {
    const w = r.waterAt(x, z);
    if (w === 'river' || w === 'lake') return c.set(0x6f8f6a);
    if (y < 2) return c.set(0xdcc996);
    if (steep > 0.55) return c.set(0xa29a8a);
    if (y > 2600) return c.set(0xf2f4f6);
    if (y > 1800) return c.set(0x9aa58a);
    const n = Math.sin(x * 0.011) * Math.cos(z * 0.009);
    return c.set(0x8cc063).lerp(new THREE.Color(0x5f9447), 0.45 + 0.35 * n);
  }
  /** 遠くの網（地域全体）。近くの網の範囲は穴をあける */
  private buildFar(hole: { x0: number; z0: number; x1: number; z1: number }) {
    const r = this.game.region, st = r.step * FAR_STRIDE, n = Math.floor((r.N - 1) / FAR_STRIDE);
    const pos: number[] = [], col: number[] = [], c = new THREE.Color();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x0 = i * st - r.extent, z0 = j * st - r.extent, x1 = x0 + st, z1 = z0 + st;
      if (x0 >= hole.x0 - 1 && x1 <= hole.x1 + 1 && z0 >= hole.z0 - 1 && z1 <= hole.z1 + 1) continue;
      const h = (gi: number, gj: number) => r.gridHeight(gi * FAR_STRIDE, gj * FAR_STRIDE);
      const y00 = h(i, j), y10 = h(i + 1, j), y01 = h(i, j + 1), y11 = h(i + 1, j + 1);
      const steep = (Math.max(y00, y10, y01, y11) - Math.min(y00, y10, y01, y11)) / st;
      this.colorAt(r, (x0 + x1) / 2, (z0 + z1) / 2, (y00 + y11) / 2, steep, c);
      if (r.gridWater(i * FAR_STRIDE + 2, j * FAR_STRIDE + 2) === 3) c.set(0x3f9ac4);
      pos.push(x0, y00, z0, x0, y01, z1, x1, y11, z1, x0, y00, z0, x1, y11, z1, x1, y10, z0);
      for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals();
    if (this.far) { this.scene.remove(this.far); this.far.geometry.dispose(); }
    this.far = new THREE.Mesh(g, this.terrainMat); this.scene.add(this.far);
  }
  /** 近くの網：遠くの網のマスにそろえた 3×3 マス、12 m 間隔。縁にはすき間を隠す「すそ」を付ける */
  private updateNear() {
    const r = this.game.region, p = this.game.player, st = r.step * FAR_STRIDE;
    const ci = Math.floor((p.x + r.extent) / st), cj = Math.floor((p.z + r.extent) / st);
    const key = `${ci},${cj}`;
    if (key === this.nearKey) return;
    this.nearKey = key;
    const h0 = Math.floor(NEAR_CELLS / 2);
    const x0 = (ci - h0) * st - r.extent, z0 = (cj - h0) * st - r.extent, size = NEAR_CELLS * st;
    const n = Math.ceil(size / NEAR_RES), d = size / n;
    const pos: number[] = [], col: number[] = [], c = new THREE.Color();
    const Y: number[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) Y.push(r.heightAt(x0 + i * d, z0 + j * d));
    const y = (i: number, j: number) => Y[j * (n + 1) + i];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const xa = x0 + i * d, za = z0 + j * d, xb = xa + d, zb = za + d;
      const a = y(i, j), b = y(i + 1, j), cc = y(i, j + 1), dd = y(i + 1, j + 1);
      const steep = (Math.max(a, b, cc, dd) - Math.min(a, b, cc, dd)) / d;
      this.colorAt(r, xa + d / 2, za + d / 2, (a + dd) / 2, steep, c);
      c.offsetHSL(0, 0, (((i * 7 + j * 13) % 5) - 2) * 0.006);
      pos.push(xa, a, za, xa, cc, zb, xb, dd, zb, xa, a, za, xb, dd, zb, xb, b, za);
      for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);
    }
    const skirt = (xa: number, za: number, ya: number, xb: number, zb: number, yb: number) => { pos.push(xa, ya, za, xa, ya - 40, za, xb, yb - 40, zb, xa, ya, za, xb, yb - 40, zb, xb, yb, zb); for (let k = 0; k < 6; k++) col.push(0.45, 0.55, 0.35); };
    for (let i = 0; i < n; i++) {
      skirt(x0 + (i + 1) * d, z0, y(i + 1, 0), x0 + i * d, z0, y(i, 0));
      skirt(x0 + i * d, z0 + size, y(i, n), x0 + (i + 1) * d, z0 + size, y(i + 1, n));
      skirt(x0, z0 + i * d, y(0, i), x0, z0 + (i + 1) * d, y(0, i + 1));
      skirt(x0 + size, z0 + (i + 1) * d, y(n, i + 1), x0 + size, z0 + i * d, y(n, i));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals();
    if (this.near) { this.scene.remove(this.near); this.near.geometry.dispose(); }
    this.near = new THREE.Mesh(g, this.terrainMat); this.scene.add(this.near);
    // 川・湖の水面（近くの範囲、12 m ごと）
    const w: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const xa = x0 + i * d, za = z0 + j * d, cx = xa + d / 2, cz = za + d / 2;
      const kind = r.waterAt(cx, cz); if (kind !== 'river' && kind !== 'lake') continue;
      const s = r.waterSurfaceAt(cx, cz)!;
      w.push(xa, s, za, xa, s, za + d, xa + d, s, za + d, xa, s, za, xa + d, s, za + d, xa + d, s, za);
    }
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(w, 3)); wg.computeVertexNormals();
    if (this.river) { this.scene.remove(this.river); this.river.geometry.dispose(); }
    this.river = new THREE.Mesh(wg, this.waterMat); this.scene.add(this.river);
    this.buildFar({ x0, z0, x1: x0 + size, z1: z0 + size });
  }

  // ---------- 木・草・石 ----------
  private refreshNodes(force: boolean) {
    const g = this.game, r = g.region, p = g.player;
    const moved = Math.hypot(p.x - this.nodeCenter.x, p.z - this.nodeCenter.z) > 60;
    if (!moved && !force) return;
    if (moved) { this.nodeCenter = { x: p.x, z: p.z }; this.shown = r.nodesNear(p.x, p.z, NODE_RADIUS); }
    const by = new Map<NodeKind, ResourceNode[]>();
    for (const n of this.shown) { if (!by.has(n.kind)) by.set(n.kind, []); by.get(n.kind)!.push(n); }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (const [k, geo] of this.nodeGeos) {
      const list = by.get(k) ?? [];
      let mesh = this.nodeMeshes.get(k);
      if (!mesh || mesh.instanceMatrix.count < list.length) {
        if (mesh) { this.scene.remove(mesh); mesh.dispose(); }
        mesh = new THREE.InstancedMesh(geo, this.nodeMat, Math.max(16, Math.ceil(list.length * 1.5)));
        mesh.frustumCulled = false; this.nodeMeshes.set(k, mesh); this.scene.add(mesh);
      }
      mesh.count = list.length;
      list.forEach((n, i) => {
        const left = Object.values(n.stock).reduce((a, b) => a + Math.floor(b), 0);
        const full = Object.values(n.max).reduce((a, b) => a + b, 0);
        const sc = k === 'tree' || k === 'walnut_tree' || k === 'boulder' ? n.scale : left < 1 ? (k === 'bush' || k === 'nettle' ? n.scale * 0.55 : 0) : n.scale * (k === 'bush' ? 0.75 + 0.25 * left / full : 1);
        q.setFromAxisAngle(up, n.rot); s.setScalar(sc); v.set(n.x, r.heightAt(n.x, n.z) - 0.05, n.z);
        mesh!.setMatrixAt(i, m.compose(v, q, s));
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private syncAnimals() {
    const g = this.game, px = g.player.x, pz = g.player.z;
    const alive = new Set<number>();
    for (const a of g.eco.animals) {
      if (a.butchered) continue;
      if (Math.abs(a.x - px) > ANIMAL_RADIUS || Math.abs(a.z - pz) > ANIMAL_RADIUS) continue;
      alive.add(a.uid);
      let o = this.animalObjs.get(a.uid);
      if (!o) {
        const proto = this.protos.get(a.sp.id); if (!proto) continue;
        o = proto.clone(true); o.add(blob(a.sp.heightM * 0.5));
        this.animalObjs.set(a.uid, o); this.scene.add(o);
      }
      this.poseAnimal(o, a);
    }
    for (const [uid, o] of this.animalObjs) if (!alive.has(uid)) { this.scene.remove(o); this.animalObjs.delete(uid); }
  }
  private poseAnimal(o: THREE.Object3D, a: Animal) {
    const y = this.game.region.heightAt(a.x, a.z);
    o.position.set(a.x, y + (a.state !== 'dead' && a.speed > 0.5 ? Math.abs(Math.sin(performance.now() / 1000 * a.speed * 2.2)) * 0.06 * a.sp.heightM : 0), a.z);
    o.rotation.set(0, Math.PI / 2 - a.heading, a.state === 'dead' ? Math.PI / 2 : 0);
    if (a.state === 'dead') o.position.y += a.sp.heightM * 0.3;
    const fx = this.hitFx.get(a.uid);
    if (fx !== undefined) { const k = Math.sin((0.45 - fx) / 0.45 * Math.PI); o.position.y += k * 0.35 * Math.max(0.5, a.sp.heightM); o.scale.setScalar(1 + k * 0.18); o.rotation.z += a.state === 'dead' ? 0 : k * 0.25; }
    else o.scale.setScalar(1);
  }

  private syncStructures() {
    const g = this.game, r = g.region;
    for (const f of g.fires) {
      let o = this.fireObjs.get(f.id);
      if (!o) {
        o = new THREE.Group();
        for (let i = 0; i < 7; i++) { const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.16, 0), new THREE.MeshLambertMaterial({ color: 0x9a948a, flatShading: true })); const a = i / 7 * Math.PI * 2; s.position.set(Math.cos(a) * 0.45, 0.08, Math.sin(a) * 0.45); o.add(s); }
        for (let i = 0; i < 3; i++) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.7, 5), new THREE.MeshLambertMaterial({ color: 0x6b4a2e, flatShading: true })); l.rotation.set(Math.PI / 2.6, i * 2.1, 0); l.position.y = 0.18; o.add(l); }
        const flame = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.6, 6), new THREE.MeshBasicMaterial({ color: 0xffa030 })); flame.position.y = 0.45; flame.name = 'flame'; o.add(flame);
        const inner = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.38, 5), new THREE.MeshBasicMaterial({ color: 0xffe070 })); inner.position.y = 0.38; inner.name = 'inner'; o.add(inner);
        o.position.set(f.x, r.heightAt(f.x, f.z), f.z); this.fireObjs.set(f.id, o); this.scene.add(o);
      }
      const t = performance.now() / 1000;
      for (const n of ['flame', 'inner']) { const fl = o.getObjectByName(n)!; fl.visible = f.lit; fl.scale.set(1, 0.85 + Math.sin(t * 9 + f.id) * 0.15, 1); }
    }
    const lit = g.fires.filter(f => f.lit).sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z))[0];
    if (lit) { this.fireLight.position.set(lit.x, r.heightAt(lit.x, lit.z) + 1, lit.z); this.fireLight.intensity = 6 + Math.sin(performance.now() / 90) * 0.8; } else this.fireLight.intensity = 0;
    for (const p of g.placed) {
      if (this.placedObjs.has(p.id)) continue;
      const o = buildMesh(p.kind);
      o.position.set(p.x, r.heightAt(p.x, p.z), p.z); o.rotation.y = p.rot ?? 0;
      this.placedObjs.set(p.id, o); this.scene.add(o);
    }
    // 建てる前の半透明の見本（置けるなら緑、置けないなら赤）
    const gp = g.ghostPos();
    if (g.ghost && gp) {
      const kind = RECIPES.find(x => x.id === g.ghost!.recipe)!.out as BuildKind;
      if (!this.ghostObj || this.ghostObj.userData.kind !== kind) {
        if (this.ghostObj) this.scene.remove(this.ghostObj);
        this.ghostObj = kind === 'campfire' ? campfireGhost() : buildMesh(kind);
        this.ghostObj.userData.kind = kind;
        this.ghostObj.traverse(m => { const mm = m as THREE.Mesh; if (mm.isMesh) mm.material = this.ghostMat; });
        const pad = new THREE.Mesh(new THREE.PlaneGeometry(BUILDS[kind].w, BUILDS[kind].d), this.ghostMat); pad.rotation.x = -Math.PI / 2; pad.position.y = 0.05; this.ghostObj.add(pad);
        this.scene.add(this.ghostObj);
      }
      const ok = !g.buildProblem(kind, gp.x, gp.z, gp.rot);
      this.ghostMat.color.set(ok ? 0x6fe07a : 0xe0533a);
      this.ghostObj.position.set(gp.x, r.heightAt(gp.x, gp.z), gp.z); this.ghostObj.rotation.y = gp.rot;
    } else if (this.ghostObj) { this.scene.remove(this.ghostObj); this.ghostObj = undefined; }
    // 地面に落ちている物（投げた槍・置いた物）：図鑑の共通IDのモデル（無ければ仮モデル）を置く
    const keep = new Set<object>();
    for (const t of g.thrown) {
      keep.add(t);
      let o = this.groundObjs.get(t);
      if (!o) {
        const it = ITEMS[t.item];
        o = new THREE.Group(); this.groundObjs.set(t, o); this.thrownGroup.add(o);
        const holder = o;
        void this.atlas.model(it.atlasId, t.item === 'spear' ? 1.8 : Math.max(0.15, Math.min(0.5, it.massKg))).then(m => { if (t.item === 'spear') { m.rotation.x = Math.PI / 2.1; m.position.y = 0.05; } holder.add(m); });
        o.position.set(t.x, r.heightAt(t.x, t.z) + 0.02, t.z); o.rotation.y = (t.x * 13.7) % 6.28;
      }
    }
    for (const [t, o] of this.groundObjs) if (!keep.has(t)) { this.thrownGroup.remove(o); this.groundObjs.delete(t); }
  }

  private lighting() {
    const w = this.game.weather, sun = w.sun, day = Math.max(0, Math.min(1, sun * 3 + 0.3));
    const rain = w.raining ? 0.55 : 1;
    this.sky.setRGB(0.08 + 0.6 * day, 0.1 + 0.75 * day, 0.2 + 0.75 * day).multiplyScalar(rain * 0.9 + 0.1);
    if (sun > -0.2 && sun < 0.25) this.sky.lerp(new THREE.Color(0xf0a070), 0.35 * (1 - Math.abs(sun - 0.02) / 0.23));
    this.renderer.setClearColor(this.sky);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(this.sky); fog.near = w.raining ? 60 : 300; fog.far = w.raining ? 900 : 6000;
    this.hemi.intensity = 0.3 + 0.85 * day * rain;
    this.amb.intensity = 0.18 + 0.3 * day;
    this.sun.intensity = 1.8 * day * rain;
    const ang = (w.hour - 6) / 12 * Math.PI;
    const p = this.game.player;
    this.sun.position.set(p.x + Math.cos(ang) * 60, p.y + Math.max(5, Math.sin(ang) * 80), p.z + 20);
    this.sun.target.position.set(p.x, p.y, p.z);
  }

  frame(dt: number) {
    const g = this.game, p = g.player;
    this.updateNear();
    this.hero.position.set(p.x, p.y, p.z);
    this.hero.rotation.y = p.facing;
    if (g.anim.t > 0) g.anim.t -= dt;
    let clip = 'Idle', speed = 1;
    if (!g.body.alive || g.sleeping) clip = 'Sleep';
    else if (g.anim.t > 0 && g.anim.name) clip = g.anim.name;
    else if (p.swimming) clip = 'Swim';
    else if (p.moving) { clip = p.running ? 'Run' : 'Walk'; speed = p.crouch ? 0.6 : 1; }
    this.play(clip, speed);
    this.hero.children[0].position.y = p.crouch && clip === 'Walk' ? -0.12 : 0;
    this.mixer?.update(dt);
    this.updateHeld();
    if (!this.gear) this.gear = new GearRig(this.scene, this.hero);
    this.gear.sync({ head: g.worn('head'), body: g.worn('body'), legs: g.worn('legs'), feet: g.worn('feet'), lhand: g.worn('lhand') });
    this.hero.updateMatrixWorld(true);
    this.gear.update(p.facing, !g.sleeping && g.body.alive);
    const target = new THREE.Vector3(p.x, p.y + (p.crouch ? 0.9 : 1.25), p.z);
    const cp = Math.cos(this.camPitch);
    const want = new THREE.Vector3(target.x - Math.sin(this.camYaw) * cp * this.camDist, target.y + Math.sin(this.camPitch) * this.camDist, target.z - Math.cos(this.camYaw) * cp * this.camDist);
    want.y = Math.max(want.y, g.region.heightAt(want.x, want.z) + 0.6, 0.4);
    this.camera.position.lerp(want, Math.min(1, dt * 10));
    this.camera.lookAt(target);
    this.sea.position.set(p.x, -0.05, p.z);
    this.rain.visible = g.weather.raining;
    if (this.rain.visible) {
      this.rain.position.set(this.camera.position.x, this.camera.position.y - 10, this.camera.position.z);
      const a = this.rain.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i += 2) { let y = a.getY(i) - dt * 18; if (y < 0) y += 20; a.setY(i, y); a.setY(i + 1, y - 0.6); }
      a.needsUpdate = true;
    }
    this.nodeTimer -= dt;
    this.refreshNodes(this.nodeTimer <= 0);
    if (this.nodeTimer <= 0) this.nodeTimer = 0.5;
    for (const [uid, t] of this.hitFx) { if (t - dt <= 0) this.hitFx.delete(uid); else this.hitFx.set(uid, t - dt); }
    for (const f of [...this.flights]) {
      f.t += dt; const k = Math.min(1, f.t / f.dur);
      f.obj.position.lerpVectors(f.from, f.to, k); f.obj.position.y += Math.sin(k * Math.PI) * f.from.distanceTo(f.to) * 0.12;
      f.obj.lookAt(f.to);
      if (k >= 1) { this.scene.remove(f.obj); this.flights.splice(this.flights.indexOf(f), 1); }
    }
    this.syncAnimals();
    this.syncStructures();
    this.lighting();
    this.renderer.render(this.scene, this.camera);
    this.frames++; if (dt > 1 / 28) this.slowFrames++;
    if (this.frames >= 120) {
      if (this.slowFrames > 60 && this.ratio > 0.75) { this.ratio = Math.max(0.75, this.ratio * 0.8); this.renderer.setPixelRatio(this.ratio); this.resize(); }
      this.frames = this.slowFrames = 0;
    }
  }
}

/** 建物の形（ローポリ）。向きは +Z が正面 */
const bm = (c: number) => new THREE.MeshLambertMaterial({ color: c, flatShading: true, side: THREE.DoubleSide });
function buildMesh(kind: BuildKind): THREE.Object3D {
  const o = new THREE.Group();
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
  }
  return o;
}
function campfireGhost() {
  const o = new THREE.Group();
  for (let i = 0; i < 7; i++) { const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.16, 0)); const a = i / 7 * Math.PI * 2; s.position.set(Math.cos(a) * 0.45, 0.08, Math.sin(a) * 0.45); o.add(s); }
  const f = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.5, 6)); f.position.y = 0.3; o.add(f);
  return o;
}

export interface ScreenPoint { x: number; y: number; front: boolean; behind?: boolean; nx?: number }
const blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18, depthWrite: false });
function blob(r: number) {
  const m = new THREE.Mesh(new THREE.CircleGeometry(r, 12), blobMat);
  m.rotation.x = -Math.PI / 2; m.position.y = 0.03; m.renderOrder = 1;
  return m;
}

function colored(geo: THREE.BufferGeometry, c: number, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) {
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
function nodeGeometry(k: NodeKind): THREE.BufferGeometry {
  switch (k) {
    case 'tree': return merge([colored(new THREE.CylinderGeometry(0.18, 0.28, 3, 6), 0x7a5232, 0, 1.5), colored(new THREE.IcosahedronGeometry(1.9, 0), 0x4f9a4a, 0, 4.2, 0, 1, 1.15, 1), colored(new THREE.IcosahedronGeometry(1.3, 0), 0x63b055, 0.5, 5.3, 0.3)]);
    case 'walnut_tree': return merge([colored(new THREE.CylinderGeometry(0.22, 0.32, 3.2, 6), 0x6e4a2e, 0, 1.6), colored(new THREE.IcosahedronGeometry(2.2, 0), 0x6aa848, 0, 4.4), colored(new THREE.IcosahedronGeometry(0.12, 0), 0x8a6a3a, 1.2, 3.8, 1.4), colored(new THREE.IcosahedronGeometry(0.12, 0), 0x8a6a3a, -1.3, 4, 0.9)]);
    case 'bush': return merge([colored(new THREE.IcosahedronGeometry(0.7, 0), 0x3f8a46, 0, 0.55, 0, 1, 0.8, 1), ...[0, 1, 2, 3, 4].map(i => colored(new THREE.IcosahedronGeometry(0.09, 0), 0x3b4fa8, Math.cos(i * 1.3) * 0.55, 0.6 + (i % 2) * 0.25, Math.sin(i * 1.3) * 0.55))]);
    case 'nettle': return merge([0, 1, 2, 3].map(i => colored(new THREE.ConeGeometry(0.12, 0.9, 4), 0x5f9c3c, Math.cos(i * 1.6) * 0.18, 0.45, Math.sin(i * 1.6) * 0.18)));
    case 'grass': return merge([0, 1, 2, 3, 4].map(i => colored(new THREE.ConeGeometry(0.07, 0.6, 3), 0xd2b86a, Math.cos(i * 1.3) * 0.2, 0.3, Math.sin(i * 1.3) * 0.2)));
    case 'stone': return colored(new THREE.DodecahedronGeometry(0.22, 0), 0x9c968c, 0, 0.12, 0, 1, 0.65, 1);
    case 'flint': return colored(new THREE.OctahedronGeometry(0.2, 0), 0x4a5a78, 0, 0.12, 0, 1, 0.7, 0.8);
    case 'boulder': return colored(new THREE.DodecahedronGeometry(1.4, 0), 0x8f897f, 0, 0.6, 0, 1, 0.75, 1);
  }
}
