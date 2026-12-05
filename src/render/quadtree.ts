import * as THREE from 'three';
import { NODE_SEGMENTS, type NodeKey, type NodeMesh } from './mesh-builder';
import { nodeCenterDir, type DisplaySettings, type RenderSource } from './terrain-sampler';
import type { MapMode } from './palette';
import { DISPLAY_RADIUS } from '../sim/constants';
import type { MeshRequest } from '../workers/mesh.worker';

/**
 * 6面の四分木による地形LOD。
 * - カメラに近いノードほど細かく分割する（距離／ノードの大きさで判定）
 * - 地平線の向こうと視錐台の外のノードは描かない
 * - メッシュはWorkerで非同期に作り、子が全部そろうまでは親を表示し続ける（穴を出さない）
 * - 使わなくなったメッシュは上限を超えたら古い順に破棄する（メモリ上限）
 */
interface Node {
  id: string; key: NodeKey;
  mesh: THREE.Mesh | null; water: THREE.Mesh | null;
  center: THREE.Vector3; radius: number;
  /** pending：作成依頼中、builtVersion：表示中メッシュの版（-1 はメッシュ無し） */
  pending: boolean; builtVersion: number;
  lastUsed: number; triangles: number;
}

export interface LodStats { visibleNodes: number; triangles: number; cachedNodes: number; pending: number; meshMs: number }

export class PlanetLOD {
  readonly group = new THREE.Group();
  private nodes = new Map<string, Node>();
  private workers: Worker[] = [];
  private nextWorker = 0;
  private generation = 0;
  /** メッシュの版。表示モードや表示設定が変わると上がる */
  private version = 0;
  private mode: MapMode = 'normal';
  private frame = 0;
  private pending = 0;
  private meshTimes: number[] = [];
  /** 細かさ（大きいほど細かい）。性能に応じて自動調整される */
  quality = 1;
  maxLevel = 12;
  maxCached = 640;
  /** 表示する三角形の上限（iPhone での安定動作のための予算）。超えると自動で粗くする */
  triangleBudget = 200_000;
  private budgetScale = 1;
  /** 地表の最も低い点の表示半径（地平線カリングの基準。誇張表示で地表が基準球より高い場合に対応） */
  minRadius = DISPLAY_RADIUS * 0.97;
  /** 地表（または海面）の最も高い点の表示半径 */
  maxRadius = DISPLAY_RADIUS * 1.03;
  onChange: () => void = () => {};
  readonly terrainMaterial: THREE.Material;
  readonly moltenMaterial: THREE.Material;
  readonly waterMaterial: THREE.Material;
  private molten = false;
  private frustum = new THREE.Frustum();
  private projScreen = new THREE.Matrix4();
  private sphere = new THREE.Sphere();

  constructor(workerCount: number) {
    for (let i = 0; i < workerCount; i++) {
      const w = new Worker(new URL('../workers/mesh.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = e => this.onBuilt(e.data);
      this.workers.push(w);
    }
    this.terrainMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.moltenMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.waterMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, transparent: true, opacity: 0.88, depthWrite: false });
  }

  setSource(source: RenderSource, display: DisplaySettings) {
    this.generation++;
    this.version++;
    this.molten = source.molten;
    this.clear();
    const msg: MeshRequest = { type: 'init', source, display, generation: this.generation };
    for (const w of this.workers) w.postMessage(msg);
    // 最初の6面（レベル0）と、その子（レベル1）を先に要求しておく
    for (let f = 0; f < 6; f++) {
      this.request(this.node({ f, level: 0, x: 0, y: 0 }));
      for (let q = 0; q < 4; q++) this.request(this.node({ f, level: 1, x: q & 1, y: q >> 1 }));
    }
    this.dispatch();
  }

  /** 表示モードの切り替え：表示中のメッシュは残したまま作り直し、届いたものから差し替える */
  setMode(mode: MapMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.version++;
    this.onChange();
  }

  /** 表示設定（誇張率など）を変えたとき：メッシュを作り直す */
  refresh(source: RenderSource, display: DisplaySettings) {
    this.generation++;
    this.version++;
    const msg: MeshRequest = { type: 'init', source, display, generation: this.generation };
    for (const w of this.workers) w.postMessage(msg);
    for (const n of this.nodes.values()) n.pending = false;
    this.pending = 0; this.inFlight = 0;
    this.onChange();
  }

  private key(k: NodeKey) { return `${k.f}/${k.level}/${k.x}/${k.y}`; }
  private node(k: NodeKey): Node {
    const id = this.key(k);
    let n = this.nodes.get(id);
    if (!n) {
      const d = nodeCenterDir(k.f, k.level, k.x, k.y);
      const arc = Math.PI / 2 / (1 << k.level) * DISPLAY_RADIUS;
      // まだメッシュが無いノードの境界球は、地表の高さの範囲をすべて含むように大きめにとる
      const mid = (this.minRadius + this.maxRadius) / 2;
      n = { id, key: k, mesh: null, water: null, center: new THREE.Vector3(d[0], d[1], d[2]).multiplyScalar(mid), radius: arc * 0.75 + (this.maxRadius - this.minRadius) / 2, pending: false, builtVersion: -1, lastUsed: 0, triangles: 0 };
      this.nodes.set(id, n);
    }
    return n;
  }

  private ready(n: Node) { return n.builtVersion >= 0; }
  private fresh(n: Node) { return n.builtVersion === this.version; }

  /** 作成待ちの候補（このフレームで必要になったもの）。カメラに近い順に、同時に投げる数を制限して送る */
  private wanted = new Map<string, { n: Node; priority: number }>();
  private inFlight = 0;
  private readonly maxInFlightPerWorker = 6;
  private camPos = new THREE.Vector3();

  private request(n: Node) {
    n.lastUsed = this.frame; // 必要とされたノードは破棄しない
    if (n.pending || this.fresh(n)) return;
    // 粗いノードほど優先（穴を出さないため）、同じ粗さなら近い順
    const priority = n.key.level * 1e6 + this.camPos.distanceTo(n.center);
    const prev = this.wanted.get(n.id);
    if (!prev || prev.priority > priority) this.wanted.set(n.id, { n, priority });
  }

  private dispatch() {
    const limit = this.maxInFlightPerWorker * this.workers.length;
    if (this.inFlight >= limit || this.wanted.size === 0) { this.wanted.clear(); return; }
    const list = [...this.wanted.values()].sort((a, b) => a.priority - b.priority);
    for (const { n } of list) {
      if (this.inFlight >= limit) break;
      if (n.pending || this.fresh(n)) continue;
      n.pending = true;
      this.inFlight++;
      const msg: MeshRequest = { type: 'build', id: n.id, key: n.key, mode: this.mode, generation: this.generation, version: this.version };
      this.workers[this.nextWorker++ % this.workers.length].postMessage(msg);
    }
    this.pending = list.length;
    this.wanted.clear();
  }

  private onBuilt(data: { id: string; generation: number; version: number; mesh: NodeMesh; ms: number }) {
    if (data.generation !== this.generation) return;
    const n = this.nodes.get(data.id);
    if (!n) return;
    if (n.pending) { n.pending = false; this.inFlight = Math.max(0, this.inFlight - 1); }
    if (data.version !== this.version) { this.onChange(); return; }
    this.meshTimes.push(data.ms); if (this.meshTimes.length > 60) this.meshTimes.shift();
    this.disposeMeshes(n);
    const m = data.mesh;
    n.mesh = makeMesh(m.terrain.positions, m.terrain.colors, this.molten ? this.moltenMaterial : this.terrainMaterial);
    n.mesh.position.set(m.center[0], m.center[1], m.center[2]);
    n.mesh.updateMatrix();
    if (m.water) {
      n.water = makeMesh(m.water.positions, m.water.colors, this.waterMaterial);
      n.water.position.copy(n.mesh.position);
      n.water.updateMatrix();
      n.water.renderOrder = 1;
    }
    n.center.set(m.center[0], m.center[1], m.center[2]);
    n.radius = m.radius;
    n.triangles = m.triangles;
    n.builtVersion = data.version;
    this.onChange();
  }

  private disposeMeshes(n: Node) {
    for (const m of [n.mesh, n.water]) if (m) { m.geometry.dispose(); this.group.remove(m); }
    n.mesh = null; n.water = null;
  }

  private clear() {
    for (const n of this.nodes.values()) this.disposeMeshes(n);
    this.nodes.clear();
    this.pending = 0; this.inFlight = 0; this.wanted.clear();
  }

  /** 毎フレーム：表示するノードを決める。戻り値は統計 */
  update(camera: THREE.PerspectiveCamera): LodStats {
    this.frame++;
    camera.updateMatrixWorld();
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    const cam = camera.position;
    this.camPos.copy(cam);
    const camDist = cam.length();
    const horizon = camDist > this.minRadius ? Math.acos(Math.min(1, this.minRadius / camDist)) : Math.PI / 2;
    const camDir = cam.clone().normalize();
    const visible: Node[] = [];
    const vh = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);

    const visit = (n: Node): boolean => {
      // 地平線カリング：ノード中心の角度が地平線＋ノードの角半径を超えたら裏側
      const nodeAngle = Math.PI / 2 / (1 << n.key.level) * 0.75;
      const ang = camDir.angleTo(n.center);
      if (ang > horizon + nodeAngle + 0.06) return true;
      this.sphere.set(n.center, n.radius * 1.1);
      if (!this.frustum.intersectsSphere(this.sphere)) return true;
      n.lastUsed = this.frame;
      const dist = Math.max(1e-3, cam.distanceTo(n.center) - n.radius);
      // 画面上の大きさ：頂点間隔が画面で一定の割合を超えたら分割
      const arc = Math.PI / 2 / (1 << n.key.level) * DISPLAY_RADIUS;
      const screenSize = arc / NODE_SEGMENTS / (dist * vh);
      const wantSplit = n.key.level < this.maxLevel && screenSize > 0.018 / (this.quality * this.budgetScale);
      if (!this.fresh(n)) this.request(n);
      if (wantSplit) {
        const kids = [0, 1, 2, 3].map(q => this.node({ f: n.key.f, level: n.key.level + 1, x: n.key.x * 2 + (q & 1), y: n.key.y * 2 + (q >> 1) }));
        const needed = kids.filter(k => this.potentiallyVisible(k, camDir, horizon));
        for (const k of needed) this.request(k);
        if (needed.every(k => this.ready(k))) {
          const before = visible.length;
          let ok = true;
          for (const k of needed) ok = visit(k) && ok;
          if (ok) return true;
          visible.length = before; // 子の一部が描けないなら親で覆う
        }
      }
      if (this.ready(n)) { visible.push(n); return true; }
      return false;
    };
    for (let f = 0; f < 6; f++) visit(this.node({ f, level: 0, x: 0, y: 0 }));

    // 表示の切り替え
    const show = new Set(visible.map(n => n.id));
    let triangles = 0;
    for (const n of this.nodes.values()) {
      const on = show.has(n.id);
      for (const m of [n.mesh, n.water]) {
        if (!m) continue;
        if (on && m.parent !== this.group) this.group.add(m);
        if (!on && m.parent === this.group) this.group.remove(m);
      }
      if (on) { n.lastUsed = this.frame; triangles += n.triangles; }
    }
    // 三角形の予算：超えたら粗く、十分に余裕があれば細かく戻す（ゆっくり調整して表示がちらつかないように）
    if (triangles > this.triangleBudget) this.budgetScale = Math.max(0.35, this.budgetScale * 0.93);
    else if (triangles < this.triangleBudget * 0.6 && this.budgetScale < 1) this.budgetScale = Math.min(1, this.budgetScale * 1.03);
    this.dispatch();
    this.evict();
    const meshMs = this.meshTimes.length ? this.meshTimes.reduce((a, b) => a + b, 0) / this.meshTimes.length : 0;
    return { visibleNodes: visible.length, triangles, cachedNodes: this.nodes.size, pending: this.pending + this.inFlight, meshMs };
  }

  private potentiallyVisible(n: Node, camDir: THREE.Vector3, horizon: number) {
    const nodeAngle = Math.PI / 2 / (1 << n.key.level) * 0.75;
    if (camDir.angleTo(n.center) > horizon + nodeAngle + 0.06) return false;
    this.sphere.set(n.center, n.radius * 1.1);
    return this.frustum.intersectsSphere(this.sphere);
  }

  private evict() {
    if (this.nodes.size <= this.maxCached) return;
    const list = [...this.nodes.values()].filter(n => n.key.level > 1 && n.lastUsed < this.frame && !n.pending);
    list.sort((a, b) => a.lastUsed - b.lastUsed);
    for (const n of list.slice(0, this.nodes.size - this.maxCached)) { this.disposeMeshes(n); this.nodes.delete(n.id); }
  }

  /** 表示中の地形メッシュ（地点選択の当たり判定用） */
  pickables() { return this.group.children.filter(o => (o as THREE.Mesh).material !== this.waterMaterial) as THREE.Mesh[]; }

  dispose() { this.clear(); for (const w of this.workers) w.terminate(); }
}

function makeMesh(positions: Float32Array, colors: Uint8Array, material: THREE.Material) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, material);
  m.matrixAutoUpdate = false;
  return m;
}
