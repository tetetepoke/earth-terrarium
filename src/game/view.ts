// G1 の描画（Three.js）。ゲームの状態（game.ts）を読むだけで、状態の規則は持たない。
import * as THREE from 'three';
import type { Game } from './game';
import { N, SIZE, STEP, type NodeKind } from './world';
import { SPECIES } from './data';
import type { Atlas } from './atlas';
import type { Animal } from './ecology';

const VIEW_DIST = 150;

export class View {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(55, 1, 0.1, 400);
  hemi = new THREE.HemisphereLight(0xcfe8ff, 0x5a6b3a, 1.1);
  sun = new THREE.DirectionalLight(0xfff2d8, 1.6);
  amb = new THREE.AmbientLight(0xffffff, 0.3);
  private slowFrames = 0; private frames = 0; private ratio = Math.min(window.devicePixelRatio, 1.5);
  hero!: THREE.Object3D;
  heroParts: Record<string, THREE.Object3D> = {};
  camYaw = 0; camPitch = 0.32; camDist = 6;
  private animalObjs = new Map<number, THREE.Object3D>();
  private protos = new Map<string, THREE.Object3D>();
  private nodeMeshes = new Map<NodeKind, THREE.InstancedMesh>();
  private fireObjs = new Map<number, THREE.Group>();
  private placedObjs = new Map<number, THREE.Object3D>();
  private thrownGroup = new THREE.Group();
  private fireLight = new THREE.PointLight(0xffa040, 0, 14, 1.6);
  private rain: THREE.LineSegments;
  private nodeTimer = 0;
  private walkPhase = 0;
  private sky = new THREE.Color();
  placeholderIds = new Set<string>();

  constructor(canvasHost: HTMLElement, private game: Game, private atlas: Atlas) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    canvasHost.append(this.renderer.domElement);
    this.scene.fog = new THREE.Fog(0xbfe0f0, 40, VIEW_DIST);
    this.scene.add(this.amb, this.hemi, this.sun, this.sun.target, this.fireLight, this.thrownGroup);
    this.buildTerrain();
    this.buildNodes();
    // 雨（カメラのまわりだけの線）
    const rp = new Float32Array(600 * 6);
    for (let i = 0; i < 600; i++) { const x = (Math.random() - 0.5) * 40, y = Math.random() * 20, z = (Math.random() - 0.5) * 40; rp.set([x, y, z, x + 0.05, y - 0.6, z], i * 6); }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xaac4dd, transparent: true, opacity: 0.55 }));
    this.rain.visible = false; this.scene.add(this.rain);
    this.resize();
  }

  async loadModels() {
    this.hero = await this.atlas.model('HERO', this.atlas.entries.HERO?.heightM ?? 1.6);
    this.hero.traverse(o => { if (o.name) this.heroParts[o.name] = o; });
    this.scene.add(this.hero);
    this.scene.add(blob(this.hero, 0.45));
    // 動物の種ごとに1回だけ読み込み（遅延・キャッシュ）
    await Promise.all(SPECIES.map(async sp => {
      const m = await this.atlas.model(sp.atlasId, sp.heightM * 1.35);
      if (m.userData.placeholder) this.placeholderIds.add(sp.atlasId);
      this.protos.set(sp.id, m);
    }));
    if (this.hero.userData.placeholder) this.placeholderIds.add('HERO');
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  private buildTerrain() {
    const r = this.game.region;
    const geo = new THREE.PlaneGeometry(SIZE, SIZE, N - 1, N - 1).toNonIndexed();
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    const grass = new THREE.Color(0x8cc063), forest = new THREE.Color(0x6a9a4a), rock = new THREE.Color(0xa9a08f), sand = new THREE.Color(0xd8c690), c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) pos.setY(i, r.heightAt(pos.getX(i), pos.getZ(i)));
    for (let t = 0; t < pos.count; t += 3) {
      const ys = [pos.getY(t), pos.getY(t + 1), pos.getY(t + 2)];
      const cx = (pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2)) / 3, cz = (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2)) / 3, cy = (ys[0] + ys[1] + ys[2]) / 3;
      const steep = (Math.max(...ys) - Math.min(...ys)) / STEP;
      const n = Math.sin(cx * 0.05) * Math.cos(cz * 0.043);
      if (cy < r.waterLevel + 0.6 || r.nearWater(cx, cz, 3)) c.copy(sand);
      else if (steep > 0.55) c.copy(rock);
      else c.copy(grass).lerp(forest, 0.5 + 0.5 * n);
      c.offsetHSL(0, 0, (Math.random() - 0.5) * 0.03);
      for (let k = 0; k < 3; k++) col.set([c.r, c.g, c.b], (t + k) * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    this.scene.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
    // 池の水面と小川
    const waterMat = new THREE.MeshLambertMaterial({ color: 0x4aa3c8, transparent: true, opacity: 0.82 });
    const pond = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), waterMat);
    pond.rotation.x = -Math.PI / 2; pond.position.y = r.waterLevel; this.scene.add(pond);
    const quads: number[] = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      if (r.water[j * N + i] !== 2) continue;
      const x = i * STEP - SIZE / 2, z = j * STEP - SIZE / 2, y = r.height[j * N + i] + 0.35, h = STEP * 0.8;
      quads.push(x - h, y, z - h, x - h, y, z + h, x + h, y, z + h, x - h, y, z - h, x + h, y, z + h, x + h, y, z - h);
    }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(quads, 3)); sg.computeVertexNormals();
    this.scene.add(new THREE.Mesh(sg, waterMat));
  }

  private buildNodes() {
    const r = this.game.region;
    const kinds: NodeKind[] = ['tree', 'walnut_tree', 'bush', 'nettle', 'grass', 'stone', 'flint', 'boulder'];
    for (const k of kinds) {
      const list = r.nodes.filter(n => n.kind === k);
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(nodeGeometry(k), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), list.length);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      list.forEach((n, i) => { q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), n.rot); s.setScalar(n.scale); p.set(n.x, r.heightAt(n.x, n.z) - 0.05, n.z); mesh.setMatrixAt(i, m.compose(p, q, s)); });
      mesh.userData.list = list;
      this.nodeMeshes.set(k, mesh); this.scene.add(mesh);
    }
  }

  /** 採りつくした石・草などを隠す（0.5秒ごと） */
  private refreshNodes() {
    const r = this.game.region;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    for (const [k, mesh] of this.nodeMeshes) {
      if (k === 'tree' || k === 'walnut_tree' || k === 'boulder') continue;
      const list = mesh.userData.list as typeof r.nodes;
      list.forEach((n, i) => {
        const left = Object.values(n.stock).reduce((a, b) => a + Math.floor(b), 0);
        const full = Object.values(n.max).reduce((a, b) => a + b, 0);
        const sc = left < 1 ? (k === 'bush' || k === 'nettle' ? n.scale * 0.55 : 0) : n.scale * (k === 'bush' ? 0.75 + 0.25 * left / full : 1);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), n.rot); s.setScalar(sc); p.set(n.x, r.heightAt(n.x, n.z) - 0.05, n.z);
        mesh.setMatrixAt(i, m.compose(p, q, s));
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private syncAnimals() {
    const g = this.game, px = g.player.x, pz = g.player.z;
    const alive = new Set<number>();
    for (const a of g.eco.animals) {
      alive.add(a.uid);
      const near = Math.hypot(a.x - px, a.z - pz) < VIEW_DIST;
      let o = this.animalObjs.get(a.uid);
      if (!o && near) {
        const proto = this.protos.get(a.sp.id); if (!proto) continue;
        o = proto.clone(true); o.add(blob(null, a.sp.heightM * 0.5));
        this.animalObjs.set(a.uid, o); this.scene.add(o);
      }
      if (!o) continue;
      o.visible = near;
      if (!near) continue;
      this.poseAnimal(o, a);
    }
    for (const [uid, o] of this.animalObjs) if (!alive.has(uid) || g.eco.animals.find(a => a.uid === uid)?.butchered) { this.scene.remove(o); this.animalObjs.delete(uid); }
  }
  private poseAnimal(o: THREE.Object3D, a: Animal) {
    const y = this.game.region.heightAt(a.x, a.z);
    o.position.set(a.x, y + (a.state !== 'dead' && a.speed > 0.5 ? Math.abs(Math.sin(performance.now() / 1000 * a.speed * 2.2)) * 0.06 * a.sp.heightM : 0), a.z);
    o.rotation.set(0, Math.PI / 2 - a.heading, a.state === 'dead' ? Math.PI / 2 : 0);
    if (a.state === 'dead') o.position.y += a.sp.heightM * 0.3;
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
      const o = new THREE.Group();
      if (p.kind === 'bed') {
        const pad = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.18, 1.9), new THREE.MeshLambertMaterial({ color: 0xc08a3a, flatShading: true })); pad.position.y = 0.09; o.add(pad);
        for (let i = 0; i < 8; i++) { const l = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), new THREE.MeshLambertMaterial({ color: i % 2 ? 0xd9a040 : 0xb5642c, flatShading: true })); l.scale.y = 0.3; l.position.set((Math.random() - 0.5) * 0.7, 0.2, (Math.random() - 0.5) * 1.6); o.add(l); }
      } else {
        const geo = new THREE.CylinderGeometry(0.01, 1.6, 1.8, 3, 1, false); geo.rotateX(Math.PI / 2); geo.rotateZ(Math.PI);
        const roof = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x7a9a4a, flatShading: true, side: THREE.DoubleSide })); roof.position.y = 0.8; o.add(roof);
      }
      o.position.set(p.x, r.heightAt(p.x, p.z), p.z); o.rotation.y = g.player.facing;
      this.placedObjs.set(p.id, o); this.scene.add(o);
    }
    // 投げた槍・石
    this.thrownGroup.clear();
    for (const t of g.thrown) {
      const m = t.item === 'spear' ? new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2, 5), new THREE.MeshLambertMaterial({ color: 0x8a6a40 })) : new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), new THREE.MeshLambertMaterial({ color: 0x9a948a, flatShading: true }));
      if (t.item === 'spear') m.rotation.z = Math.PI / 2.2;
      m.position.set(t.x, r.heightAt(t.x, t.z) + 0.1, t.z); this.thrownGroup.add(m);
    }
  }

  private lighting() {
    const w = this.game.weather, sun = w.sun, day = Math.max(0, Math.min(1, sun * 3 + 0.3));
    const rain = w.raining ? 0.55 : 1;
    this.sky.setRGB(0.08 + 0.6 * day, 0.1 + 0.75 * day, 0.2 + 0.75 * day).multiplyScalar(rain * 0.9 + 0.1);
    if (sun > -0.2 && sun < 0.25) this.sky.lerp(new THREE.Color(0xf0a070), 0.35 * (1 - Math.abs(sun - 0.02) / 0.23));
    this.renderer.setClearColor(this.sky);
    (this.scene.fog as THREE.Fog).color.copy(this.sky);
    (this.scene.fog as THREE.Fog).far = w.raining ? 90 : VIEW_DIST;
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
    // 主人公
    this.hero.position.set(p.x, p.y, p.z);
    this.hero.rotation.y = p.facing;
    const body = this.heroParts.body;
    if (body) {
      this.walkPhase += dt * (p.moving ? (p.running ? 13 : 8) : 0);
      const sw = p.moving ? Math.sin(this.walkPhase) * (p.running ? 0.9 : 0.55) : 0;
      if (this.heroParts.legL) { this.heroParts.legL.rotation.x = sw; this.heroParts.legR.rotation.x = -sw; this.heroParts.armL.rotation.x = -sw; this.heroParts.armR.rotation.x = sw; }
      body.position.y = p.crouch ? -0.22 : p.moving ? Math.abs(Math.sin(this.walkPhase)) * 0.04 : 0;
      body.rotation.x = p.crouch ? 0.35 : p.running ? 0.15 : 0;
      if (g.sleeping || !g.body.alive) { this.hero.rotation.z = Math.PI / 2; this.hero.position.y += 0.25; } else this.hero.rotation.z = 0;
    }
    // カメラ（主人公の後ろから。地面にめり込まない）
    const target = new THREE.Vector3(p.x, p.y + (p.crouch ? 0.9 : 1.3), p.z);
    const cp = Math.cos(this.camPitch);
    const want = new THREE.Vector3(target.x - Math.sin(this.camYaw) * cp * this.camDist, target.y + Math.sin(this.camPitch) * this.camDist, target.z - Math.cos(this.camYaw) * cp * this.camDist);
    want.y = Math.max(want.y, g.region.heightAt(want.x, want.z) + 0.6);
    this.camera.position.lerp(want, Math.min(1, dt * 10));
    this.camera.lookAt(target);
    // 雨
    this.rain.visible = g.weather.raining;
    if (this.rain.visible) {
      this.rain.position.set(this.camera.position.x, this.camera.position.y - 10, this.camera.position.z);
      const a = this.rain.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i += 2) { let y = a.getY(i) - dt * 18; if (y < 0) y += 20; a.setY(i, y); a.setY(i + 1, y - 0.6); }
      a.needsUpdate = true;
    }
    this.nodeTimer -= dt;
    if (this.nodeTimer <= 0) { this.nodeTimer = 0.5; this.refreshNodes(); }
    this.syncAnimals();
    this.syncStructures();
    this.lighting();
    this.renderer.render(this.scene, this.camera);
    // 端末が重いときは解像度を下げる（2秒ごとに判定）
    this.frames++; if (dt > 1 / 28) this.slowFrames++;
    if (this.frames >= 120) {
      if (this.slowFrames > 60 && this.ratio > 0.75) { this.ratio = Math.max(0.75, this.ratio * 0.8); this.renderer.setPixelRatio(this.ratio); this.resize(); }
      this.frames = this.slowFrames = 0;
    }
  }

  /** 画面上の位置（ラベル用） */
  project(x: number, y: number, z: number) {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight, front: v.z < 1 };
  }
}

const blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18, depthWrite: false });
function blob(parent: THREE.Object3D | null, r: number) {
  const m = new THREE.Mesh(new THREE.CircleGeometry(r, 12), blobMat);
  m.rotation.x = -Math.PI / 2; m.position.y = 0.03; m.renderOrder = 1;
  if (parent) parent.add(m);
  return m;
}

// ---------- 木・草・石の形（頂点カラーのローポリ） ----------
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
