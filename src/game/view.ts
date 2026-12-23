// G1 の描画（Three.js）。ゲームの状態（game.ts）を読むだけで、状態の規則は持たない。
// 地形は科学エンジンの地域の地形（world.ts の Region）を、近く（細かい網・約1.8 km 四方）と遠く（粗い網・地域全体）の2枚で描く。
import * as THREE from 'three';
import type { Game } from './game';
import type { NodeKind, ResourceNode, Region } from './world';
import { nodeGeometry } from './node-geo';
import { ITEMS, BUILDS, RECIPES, type BuildKind } from './data';
import type { Atlas } from './atlas';
import { GearRig } from './gear';
import { buildMesh, cropMesh } from './structures';
import { CLOTHS, HAIRS, SKINS } from './people';
import type { PersonWork } from './people-sim';
import { RIVER_BANK, RIVER_FREEBOARD } from './world';
import type { Animal } from './ecology';
import type { SpeciesDef } from './catalog';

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
  /** 資源の描画：植物の種類（石は形）ごとに1つのインスタンス描画 */
  private nodeMeshes = new Map<string, THREE.InstancedMesh>();
  private nodeGeos = new Map<string, THREE.BufferGeometry>();
  private nodeMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  private nodeCenter = { x: 1e9, z: 1e9 };
  private shown: ResourceNode[] = [];
  private fireObjs = new Map<number, THREE.Group>();
  private placedObjs = new Map<number, THREE.Object3D>();
  /** 人（G2-3）：近くの人だけ作る。主人公と同じ人間のモデルを、肌・髪・服の色を変えて使う */
  private personObjs = new Map<number, PersonObj>();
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
    for (const k of ['stone', 'flint', 'boulder'] as NodeKind[]) this.nodeGeos.set(k, nodeGeometry(k));
    for (const p of this.game.region.localPlants) this.nodeGeos.set(p.gid, nodeGeometry(p.form, p));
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
    // この土地の動物のモデルだけを読む（カタログの全種は読まない）。ほかの種は画面に出たときに読み込む
    await Promise.all(this.game.eco.local.filter(sp => sp.huntable).map(sp => this.protoFor(sp)));
    if (this.hero.userData.placeholder) this.placeholderIds.add('HERO');
  }

  private protoLoading = new Map<string, Promise<void>>();
  /** 種のモデル（図鑑のGLB、無ければ仮モデル）を一度だけ読み込む */
  private protoFor(sp: SpeciesDef) {
    if (!this.protoLoading.has(sp.id)) this.protoLoading.set(sp.id, this.atlas.model(sp.atlasId, sp.heightM * 1.35).then(m => {
      if (m.userData.placeholder) this.placeholderIds.add(sp.atlasId);
      this.protos.set(sp.id, m);
    }));
    return this.protoLoading.get(sp.id)!;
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
  /** 掘った所のまわりのマスの川・湖の水面（1 m ごと）。掘ったますは除く（水路の水は別に描く） */
  private fineWater(r: Region, xa: number, za: number, xb: number, zb: number, w: number[]) {
    const cuts = (a: number, b: number) => { const o = [a]; for (let k = Math.floor(a) + 1; k < b; k++) o.push(k); o.push(b); return o; };
    const X = cuts(xa, xb), Z = cuts(za, zb), sf = (x: number, z: number) => r.rawHeightAt(x, z) - RIVER_FREEBOARD;
    const lake = r.naturalWaterAt((xa + xb) / 2, (za + zb) / 2) === 'lake' ? r.waterSurfaceAt((xa + xb) / 2, (za + zb) / 2)! : null;
    for (let j = 0; j < Z.length - 1; j++) for (let i = 0; i < X.length - 1; i++) {
      const a0 = X[i], a1 = X[i + 1], b0 = Z[j], b1 = Z[j + 1];
      if (r.dig.has(r.digKey(Math.floor((a0 + a1) / 2), Math.floor((b0 + b1) / 2)))) continue;
      if (lake !== null) { w.push(a0, lake, b0, a0, lake, b1, a1, lake, b1, a0, lake, b0, a1, lake, b1, a1, lake, b0); continue; }
      if (Math.max(r.riverMask(a0, b0), r.riverMask(a1, b0), r.riverMask(a0, b1), r.riverMask(a1, b1)) <= RIVER_BANK) continue;
      w.push(a0, sf(a0, b0), b0, a0, sf(a0, b1), b1, a1, sf(a1, b1), b1, a0, sf(a0, b0), b0, a1, sf(a1, b1), b1, a1, sf(a1, b0), b0);
    }
  }
  /** 掘った所のまわりのマスを 1 m のます目で描く。ますの高さ＝もとの地面＋掘った差。差のある境目に垂直な壁 */
  private fineCell(r: Region, xa: number, za: number, xb: number, zb: number, pos: number[], col: number[], c: THREE.Color, Yc: [number, number, number, number]) {
    const cuts = (a: number, b: number) => { const o = [a]; for (let k = Math.floor(a) + 1; k < b; k++) o.push(k); o.push(b); return o; };
    const X = cuts(xa, xb), Z = cuts(za, zb), soil = new THREE.Color(0x7a5536), wall = new THREE.Color(0x5e4029);
    const quad = (p: number[][], cc: THREE.Color) => { const [a, b, e, f] = p; pos.push(...a, ...b, ...e, ...a, ...e, ...f); for (let k = 0; k < 6; k++) col.push(cc.r, cc.g, cc.b); };
    // さわっていない地面は、まわりの粗い網と同じ高さ（マスのすみの高さを直線でつなぐ）で描く。
    // 1 m ごとのもとの高さで描くと、となりの粗い網のマスとの境目に段やすき間ができ、整地した所のまわりがガタガタに見えた（2026-12-23）
    const nat = (px: number, pz: number) => { const u = (px - xa) / (xb - xa), v = (pz - za) / (zb - za); return (Yc[0] * (1 - u) + Yc[1] * u) * (1 - v) + (Yc[2] * (1 - u) + Yc[3] * u) * v; };
    const dug = (px: number, pz: number) => r.isShaped(Math.floor(px), Math.floor(pz));
    // 外周の斜面のすみで、さわっていないますに接するすみは、そのますと同じ高さ（nat）にそろえる（段なしでつながる）
    const rampCorner = (i: number, j: number, ci: number, cj: number, v: number) => {
      const X0 = i + ci, Z0 = j + cj, c0 = r.ramp.get(r.digKey(i, j));
      if (c0 && c0[0] === c0[1] && c0[0] === c0[2] && c0[0] === c0[3]) return v; // 平らなますは平らのまま
      for (const [di, dj] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) if (!r.isShaped(X0 + di, Z0 + dj)) return nat(X0, Z0);
      return v;
    };
    // ますの中の点 (px, pz) の高さ：掘った床は水平、斜面のますはすみから、ほかはもとの地面
    const top = (cx: number, cz: number, px: number, pz: number) => {
      const i = Math.floor(cx), j = Math.floor(cz), k = r.digKey(i, j);
      if (r.dig.has(k)) return r.heightAt(cx, cz);
      const c = r.ramp.get(k);
      if (c) {
        const a = rampCorner(i, j, 0, 0, c[0]), b = rampCorner(i, j, 1, 0, c[1]), e = rampCorner(i, j, 0, 1, c[2]), f = rampCorner(i, j, 1, 1, c[3]);
        const u = Math.min(1, Math.max(0, px - i)), v = Math.min(1, Math.max(0, pz - j)); return (a * (1 - u) + b * u) * (1 - v) + (e * (1 - u) + f * u) * v;
      }
      return nat(px, pz);
    };
    for (let j = 0; j < Z.length - 1; j++) for (let i = 0; i < X.length - 1; i++) {
      const x0 = X[i], x1 = X[i + 1], z0 = Z[j], z1 = Z[j + 1], cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const h = (x: number, z: number) => top(cx, cz, x, z);
      // 色：掘った・盛った・整地した床は同じ土の色（ますごとに色を変えるとまだらに見える）。斜面とさわっていない地面はふつうの地面の色
      // 整地した平らなます（4 すみが同じ高さ）も土の色
      const rp = r.ramp.get(r.digKey(Math.floor(cx), Math.floor(cz)));
      // 整地の外周の斜面も土の色（少し明るく）。床と斜面で色が分かれて、斜面が床を横切る帯に見えないように
      if (r.dig.has(r.digKey(Math.floor(cx), Math.floor(cz))) || (rp && rp[0] === rp[1] && rp[0] === rp[2] && rp[0] === rp[3])) c.copy(soil); else if (rp) c.copy(soil).offsetHSL(0, -0.05, 0.05); else this.colorAt(r, cx, cz, h(cx, cz), 0, c);
      quad([[x0, h(x0, z0), z0], [x0, h(x0, z1), z1], [x1, h(x1, z1), z1], [x1, h(x1, z0), z0]], c);
      // 壁：境目で、となりのますの方が高ければ、こちら側に垂直な壁を立てる（両面）
      const side = (ax: number, az: number, bx: number, bz: number, nx: number, nz: number) => {
        if (!dug(cx, cz) && !dug(nx, nz)) return;
        const ha = h(ax, az), hb = h(bx, bz), na = top(nx, nz, ax, az), nb = top(nx, nz, bx, bz);
        if (na <= ha + 0.05 && nb <= hb + 0.05) return;
        const w = [[ax, ha, az], [ax, Math.max(ha, na), az], [bx, Math.max(hb, nb), bz], [bx, hb, bz]];
        quad(w, wall); quad([w[3], w[2], w[1], w[0]], wall);
      };
      if (Number.isInteger(x1)) side(x1, z0, x1, z1, x1 + 0.01, cz);
      if (Number.isInteger(x0)) side(x0, z0, x0, z1, x0 - 0.01, cz);
      if (Number.isInteger(z1)) side(x0, z1, x1, z1, cx, z1 + 0.01);
      if (Number.isInteger(z0)) side(x0, z0, x1, z0, cx, z0 - 0.01);
    }
  }
  /** 近くの網：遠くの網のマスにそろえた 3×3 マス、12 m 間隔。縁にはすき間を隠す「すそ」を付ける */
  private updateNear() {
    const r = this.game.region, p = this.game.player, st = r.step * FAR_STRIDE;
    const ci = Math.floor((p.x + r.extent) / st), cj = Math.floor((p.z + r.extent) / st);
    const key = `${ci},${cj}:${r.digVer}`;
    if (key === this.nearKey) return;
    this.nearKey = key;
    const h0 = Math.floor(NEAR_CELLS / 2);
    const x0 = (ci - h0) * st - r.extent, z0 = (cj - h0) * st - r.extent, size = NEAR_CELLS * st;
    const n = Math.ceil(size / NEAR_RES), d = size / n;
    const pos: number[] = [], col: number[] = [], c = new THREE.Color();
    const Y: number[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) Y.push(r.baseHeightAt(x0 + i * d, z0 + j * d));
    const y = (i: number, j: number) => Y[j * (n + 1) + i];
    // 掘った・盛った所（G2-8）：そのまわり 1 m にかかるマスは、1 m のます目で細かく描く（穴の壁は垂直）
    const fine = new Set<number>();
    for (const k of [...r.dig.keys(), ...r.ramp.keys()]) {
      const di = Math.floor(k / 2_000_001) - 1_000_000, dj = (k % 2_000_001) - 1_000_000;
      const a0 = Math.floor((di - 1 - x0) / d), a1 = Math.floor((di + 2 - x0) / d), b0 = Math.floor((dj - 1 - z0) / d), b1 = Math.floor((dj + 2 - z0) / d);
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) if (a >= 0 && b >= 0 && a < n && b < n) fine.add(b * n + a);
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const xa = x0 + i * d, za = z0 + j * d, xb = xa + d, zb = za + d;
      if (fine.has(j * n + i)) { this.fineCell(r, xa, za, xb, zb, pos, col, c, [y(i, j), y(i + 1, j), y(i, j + 1), y(i + 1, j + 1)]); continue; }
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
    // 掘った水路の水面（1 m のますごと、G2-8）
    for (const [k, lv] of r.canal) {
      const i = Math.floor(k / 2_000_001) - 1_000_000, j = (k % 2_000_001) - 1_000_000;
      if (i < x0 || j < z0 || i > x0 + size || j > z0 + size) continue;
      const s2 = lv - 0.03; w.push(i, s2, j, i, s2, j + 1, i + 1, s2, j + 1, i, s2, j, i + 1, s2, j + 1, i + 1, s2, j);
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const xa = x0 + i * d, za = z0 + j * d, cx = xa + d / 2, cz = za + d / 2;
      // 掘った所のまわりのマス：川・湖の水面を 1 m ごとに描き、掘ったますには描かない
      // （水面の板が地面の下に広がっていて、川のそばの穴に、つながっていない水が見えていた。2026-12-19）
      if (fine.has(j * n + i)) { this.fineWater(r, xa, za, xa + d, za + d, w); continue; }
      const kind = r.naturalWaterAt(cx, cz);
      if (kind === 'lake') { const s = r.waterSurfaceAt(cx, cz)!; w.push(xa, s, za, xa, s, za + d, xa + d, s, za + d, xa, s, za, xa + d, s, za + d, xa + d, s, za); continue; }
      // 川：角ごとの水面の高さ（下流へなめらかに下がる）。岸の外では地面の下に隠れる
      if (Math.max(r.riverMask(xa, za), r.riverMask(xa + d, za), r.riverMask(xa, za + d), r.riverMask(xa + d, za + d)) <= RIVER_BANK) continue;
      const sf = (x: number, z: number) => r.rawHeightAt(x, z) - RIVER_FREEBOARD;
      const s00 = sf(xa, za), s01 = sf(xa, za + d), s11 = sf(xa + d, za + d), s10 = sf(xa + d, za);
      w.push(xa, s00, za, xa, s01, za + d, xa + d, s11, za + d, xa, s00, za, xa + d, s11, za + d, xa + d, s10, za);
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
    const by = new Map<string, ResourceNode[]>();
    const stumps: ResourceNode[] = [];
    for (const n of this.shown) { if (n.felled) { stumps.push(n); continue; } const key = n.plant ?? n.kind; if (!by.has(key)) by.set(key, []); by.get(key)!.push(n); }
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
        const kind = n.kind;
        const sc = kind === 'tree' || kind === 'fruit_tree' || kind === 'palm' || kind === 'boulder' ? n.scale : left < 1 ? (kind === 'bush' || kind === 'herb' ? n.scale * 0.55 : 0) : n.scale * (kind === 'bush' ? 0.75 + 0.25 * left / full : 1);
        q.setFromAxisAngle(up, n.rot); s.setScalar(sc); v.set(n.x, r.heightAt(n.x, n.z) - 0.05, n.z);
        mesh!.setMatrixAt(i, m.compose(v, q, s));
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
    // 切り株（G2-8）
    if (!this.stumpMesh || this.stumpMesh.instanceMatrix.count < stumps.length) {
      if (this.stumpMesh) { this.scene.remove(this.stumpMesh); this.stumpMesh.dispose(); }
      const geo = new THREE.CylinderGeometry(0.24, 0.3, 0.42, 7); geo.translate(0, 0.21, 0);
      this.stumpMesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0x8a6038, flatShading: true }), Math.max(16, stumps.length * 2));
      this.stumpMesh.frustumCulled = false; this.scene.add(this.stumpMesh);
    }
    this.stumpMesh.count = stumps.length;
    stumps.forEach((n, i) => { q.setFromAxisAngle(up, n.rot); s.setScalar(n.scale); v.set(n.x, r.heightAt(n.x, n.z) - 0.05, n.z); this.stumpMesh!.setMatrixAt(i, m.compose(v, q, s)); });
    this.stumpMesh.instanceMatrix.needsUpdate = true;
  }
  private stumpMesh?: THREE.InstancedMesh;
  private structDig = -1;

  // ---------- 丸太（G2-8） ----------
  private logMesh?: THREE.InstancedMesh;
  private logVer = -1;
  private logGhostObj?: THREE.Mesh;
  /** 掘り棒を持っているとき、掘る 1 m 四方を囲う枠（掘れる＝緑・掘れない＝赤）。2026-12-19 ユーザーの要望 */
  private digMarker?: THREE.Group;
  /** 整地のプレビュー（G2-10）：整地後の床の高さに、半透明の緑（外周の段はうすい緑）、できないますは赤 */
  private levelObj?: THREE.Mesh;
  private levelKey = '';
  private syncLevelPreview() {
    const g = this.game;
    let plan = g.levelPlan();
    if (!plan && g.ghost?.level) { const r0 = RECIPES.find(x => x.id === g.ghost!.recipe), at = g.ghostPos(); if (r0 && at && !['campfire', 'fence', 'trap'].includes(r0.out)) plan = g.buildLevelPlan(r0.out as BuildKind, at.x, at.z, at.rot); }
    if (!plan) { if (this.levelObj) this.levelObj.visible = false; this.levelKey = ''; return; }
    const key = `${plan.x0},${plan.z0},${plan.w},${plan.d},${plan.target},${plan.cells.length},${plan.blocked.length},${g.region.digVer}`;
    if (key !== this.levelKey) {
      this.levelKey = key;
      const pos: number[] = [], col: number[] = [], r = g.region;
      // y は [左下, 右下, 左上, 右上]（外周の斜面は傾いた四角）
      const quad = (i: number, j: number, y: number[], c: number[]) => { pos.push(i, y[0], j, i, y[2], j + 1, i + 1, y[3], j + 1, i, y[0], j, i + 1, y[3], j + 1, i + 1, y[1], j); for (let k = 0; k < 6; k++) col.push(...c); };
      for (const c of plan.cells) quad(c.i, c.j, (c.ramp ?? [c.to, c.to, c.to, c.to]).map(v => v + 0.06), c.ring ? [0.6, 0.92, 0.65] : [0.3, 0.85, 0.4]);
      for (const b of plan.blocked) { const y = r.cellHeight(b.i, b.j) + 0.08; quad(b.i, b.j, [y, y, y, y], [0.9, 0.3, 0.22]); }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      // 四角を 0.92 m に縮める（すき間が 1 m の目盛りになる）
      const P = geo.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < P.count; k++) { const x = P.getX(k), z = P.getZ(k), cx = Math.floor(x) + 0.5, cz = Math.floor(z) + 0.5; P.setX(k, cx + (x - cx) * 0.92); P.setZ(k, cz + (z - cz) * 0.92); }
      if (!this.levelObj) { this.levelObj = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide })); this.levelObj.renderOrder = 4; this.levelObj.frustumCulled = false; this.scene.add(this.levelObj); }
      else { this.levelObj.geometry.dispose(); this.levelObj.geometry = geo; }
    }
    this.levelObj!.visible = true;
  }
  private syncDigMarker() {
    const g = this.game;
    if (g.held() !== 'dig_stick' || !g.body.alive) { if (this.digMarker) this.digMarker.visible = false; return; }
    if (!this.digMarker) {
      this.digMarker = new THREE.Group();
      // 枠は太さ 8 cm の帯（線は 1 ピクセルにしかならないため）。穴の中でも見えるように奥行きを無視して描く
      const line = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Array(16 * 6 * 3).fill(0), 3)), new THREE.MeshBasicMaterial({ color: 0x6fe07a, depthTest: false, transparent: true, opacity: 0.95, side: THREE.DoubleSide }));
      const fill = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Array(6 * 3).fill(0), 3)), new THREE.MeshBasicMaterial({ color: 0x6fe07a, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }));
      line.renderOrder = fill.renderOrder = 5; line.frustumCulled = fill.frustumCulled = false;
      this.digMarker.add(fill, line); this.scene.add(this.digMarker);
    }
    const t = g.digTarget(), x0 = t.x - 0.5, z0 = t.z - 0.5, r = g.region;
    const y = (x: number, z: number) => r.heightAt(Math.min(Math.max(x, x0 + 0.01), x0 + 0.99), Math.min(Math.max(z, z0 + 0.01), z0 + 0.99)) + 0.06;
    // 枠：辺ごとに4点（地面の起伏に沿わせる）
    const pts: number[] = [], P = [[0, 0], [1, 0], [1, 1], [0, 1]], W = 0.08;
    for (let e = 0; e < 4; e++) for (let k = 0; k < 4; k++) {
      const a = P[e], b = P[(e + 1) % 4], dx = b[0] - a[0], dz = b[1] - a[1], nx = -dz, nz = dx; // 内側の向き
      const q = (f: number, w: number) => { const x = x0 + a[0] + dx * f + nx * w, z = z0 + a[1] + dz * f + nz * w; return [x, y(x, z), z]; };
      const o0 = q(k / 4, 0), o1 = q((k + 1) / 4, 0), i0 = q(k / 4, W), i1 = q((k + 1) / 4, W);
      pts.push(...o0, ...o1, ...i1, ...o0, ...i1, ...i0);
    }
    const [fill, line] = this.digMarker.children as [THREE.Mesh, THREE.Mesh];
    (line.geometry.attributes.position as THREE.BufferAttribute).set(pts); line.geometry.attributes.position.needsUpdate = true;
    const c = (i: number, j: number) => [x0 + i, y(x0 + i, z0 + j), z0 + j];
    (fill.geometry.attributes.position as THREE.BufferAttribute).set([...c(0, 0), ...c(0, 1), ...c(1, 1), ...c(0, 0), ...c(1, 1), ...c(1, 0)]); fill.geometry.attributes.position.needsUpdate = true;
    const ok = !g.digProblem(t.x, t.z, -1) || (g.inv.count('soil') > 0 && !g.digProblem(t.x, t.z, 1));
    const col = ok ? 0x6fe07a : 0xe0533a;
    (line.material as THREE.MeshBasicMaterial).color.setHex(col); (fill.material as THREE.MeshBasicMaterial).color.setHex(col);
    this.digMarker.visible = true;
  }
  private falls: { o: THREE.Object3D; t: number; dir: number }[] = [];
  private logGeo() {
    // 円柱（軸は Y、長さ 1）。木口（両端）は明るい色、側面は樹皮の色
    const g = new THREE.CylinderGeometry(1, 1, 1, 8).toNonIndexed(); const n = g.attributes.normal, c: number[] = [];
    for (let i = 0; i < n.count; i++) { const cap = Math.abs(n.getY(i)) > 0.9, k = cap ? [0.85, 0.7, 0.48] : [0.48, 0.33, 0.2]; c.push(...k); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); return g;
  }
  private logMatrix(l: { x: number; y: number; z: number; yaw: number; pitch: number; len: number; r: number }, m: THREE.Matrix4) {
    const cp = Math.cos(l.pitch), axis = new THREE.Vector3(Math.sin(l.yaw) * cp, Math.sin(l.pitch), Math.cos(l.yaw) * cp).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    return m.compose(new THREE.Vector3(l.x, l.y, l.z), q, new THREE.Vector3(l.r, l.len, l.r));
  }
  private syncLogs(dt: number) {
    const g = this.game, m = new THREE.Matrix4();
    if (this.logVer !== g.logsVer) {
      this.logVer = g.logsVer;
      if (!this.logMesh || this.logMesh.instanceMatrix.count < g.logs.length) {
        if (this.logMesh) { this.scene.remove(this.logMesh); this.logMesh.dispose(); }
        this.logMesh = new THREE.InstancedMesh(this.logGeo(), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), Math.max(32, g.logs.length * 2));
        this.logMesh.frustumCulled = false; this.scene.add(this.logMesh);
      }
      this.logMesh.count = g.logs.length;
      g.logs.forEach((l, i) => this.logMesh!.setMatrixAt(i, this.logMatrix(l, m)));
      this.logMesh.instanceMatrix.needsUpdate = true;
    }
    // 置く前の見本（置けるなら緑、置けないなら赤）
    const gl = g.ghostLog();
    if (gl) {
      if (!this.logGhostObj) { this.logGhostObj = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8), this.ghostMat); this.scene.add(this.logGhostObj); }
      this.logGhostObj.visible = true;
      this.logMatrix(gl, m).decompose(this.logGhostObj.position, this.logGhostObj.quaternion, this.logGhostObj.scale);
      this.ghostMat.color.set(g.logProblem(gl) ? 0xe0533a : 0x6fe07a);
    } else if (this.logGhostObj) this.logGhostObj.visible = false;
    // 切り倒した木が倒れる（1.6 秒）
    for (const e of g.fellEvents.splice(0)) {
      const o = new THREE.Group(), trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.26, e.h, 7), new THREE.MeshLambertMaterial({ color: 0x7a5232, flatShading: true }));
      trunk.position.y = e.h / 2; o.add(trunk);
      const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(e.h * 0.28, 0), new THREE.MeshLambertMaterial({ color: 0x4f8a3e, flatShading: true })); crown.position.y = e.h; o.add(crown);
      o.position.set(e.x, this.game.region.heightAt(e.x, e.z) + 0.4, e.z); o.rotation.order = 'YXZ'; o.rotation.y = e.dir;
      this.scene.add(o); this.falls.push({ o, t: 0, dir: e.dir });
    }
    for (const f of [...this.falls]) {
      f.t += dt; const k = Math.min(1, f.t / 1.6);
      f.o.rotation.x = Math.PI / 2 * k * k;
      if (f.t > 2.6) { this.scene.remove(f.o); this.falls.splice(this.falls.indexOf(f), 1); }
    }
  }

  private syncPeople(dt: number) {
    const g = this.game, P = g.player, r = g.region;
    for (const p of g.people.people) {
      const d = Math.hypot(p.x - P.x, p.z - P.z);
      let e = this.personObjs.get(p.id);
      if (!p.alive || d > 220) { if (e && !e.loading) { this.scene.remove(e.o); this.personObjs.delete(p.id); } continue; }
      if (!e) {
        const ent: PersonObj = { o: new THREE.Group(), acts: new Map(), cur: '', label: nameSprite(p.name), loading: true };
        this.personObjs.set(p.id, ent);
        void this.atlas.model('HERO', (this.atlas.entries.HERO?.heightM ?? 1.6) * (p.sex === 'f' ? 0.96 : 1.02)).then(m => {
          m.traverse(o => { const mesh = o as THREE.Mesh; if (!mesh.isMesh) return; const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(mt => { const c = (mt as THREE.MeshStandardMaterial).clone(); const n = c.name;
            if (n === 'Skin') c.color.setHex(SKINS[p.look.skin]); else if (n === 'Hair') c.color.setHex(HAIRS[p.look.hair]); else if (n === 'Paint') c.color.setHex(CLOTHS[p.look.cloth]); return c; });
            mesh.material = Array.isArray(mesh.material) ? mats : mats[0]; });
          m.add(blob(0.4)); ent.label.position.y = 2.05; m.add(ent.label);
          const clips = (m.userData.animations ?? []) as THREE.AnimationClip[];
          if (clips.length) { ent.mixer = new THREE.AnimationMixer(m.children[0]); for (const c of clips) ent.acts.set(c.name, ent.mixer.clipAction(c)); }
          ent.o = m; ent.loading = false; this.scene.add(m);
        });
        e = ent;
      }
      if (e.loading) continue;
      const w = p as PersonWork, swim = r.depthAt(p.x, p.z) > 1.1;
      const y = swim ? r.waterSurfaceAt(p.x, p.z)! - 1.05 : r.heightAt(p.x, p.z);
      e.o.position.set(p.x, y, p.z); e.o.rotation.y = p.facing;
      e.label.visible = p.met && d < 30;
      const busyAnim = w.anim && (w.animUntil ?? 0) > g.now ? w.anim : '';
      const clip = busyAnim || (swim ? 'Swim' : w.moving ? (p.doing === 'follow' && d > 8 ? 'Run' : 'Walk') : p.doing === 'sleep' ? 'Sleep' : p.doing === 'eat' ? 'Eat' : 'Idle');
      if (clip !== e.cur) {
        const next = e.acts.get(clip), prev = e.acts.get(e.cur);
        if (next) { next.reset(); if (clip === 'Sleep') { next.setLoop(THREE.LoopOnce, 1); next.clampWhenFinished = true; } else next.setLoop(THREE.LoopRepeat, Infinity); next.play(); if (prev) prev.crossFadeTo(next, 0.25, false); }
        e.cur = clip;
      }
      if (d < 120) e.mixer?.update(dt);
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
        const proto = this.protos.get(a.sp.id); if (!proto) { void this.protoFor(a.sp); continue; }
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
        o = buildMesh('campfire');
        o.position.set(f.x, r.heightAt(f.x, f.z), f.z); this.fireObjs.set(f.id, o); this.scene.add(o);
      }
      const t = performance.now() / 1000;
      for (const n of ['flame', 'inner']) { const fl = o.getObjectByName(n)!; fl.visible = f.lit; fl.scale.set(1, 0.85 + Math.sin(t * 9 + f.id) * 0.15, 1); }
    }
    const lit = g.fires.filter(f => f.lit).sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z))[0];
    if (lit) { this.fireLight.position.set(lit.x, r.heightAt(lit.x, lit.z) + 1, lit.z); this.fireLight.intensity = 6 + Math.sin(performance.now() / 90) * 0.8; } else this.fireLight.intensity = 0;
    // 地面を掘った・整地したら、建物と焚き火を地面の高さに置き直す（浮いたり埋まったりしない）
    if (this.structDig !== r.digVer) {
      this.structDig = r.digVer;
      for (const p of g.placed) { const o = this.placedObjs.get(p.id); if (o) o.position.y = r.heightAt(p.x, p.z); }
      for (const f of g.fires) { const o = this.fireObjs.get(f.id); if (o) o.position.y = r.heightAt(f.x, f.z); }
    }
    for (const p of g.placed) {
      let o = this.placedObjs.get(p.id);
      if (!o) {
        o = buildMesh(p.kind);
        o.position.set(p.x, r.heightAt(p.x, p.z), p.z); o.rotation.y = p.rot ?? 0;
        this.placedObjs.set(p.id, o); this.scene.add(o);
      }
      // 畑の作物：育ち具合が 10% 変わったときだけ作り直す
      if (p.kind === 'farm') {
        const key = p.crop ? `${p.crop.kind}:${Math.min(10, Math.floor(p.crop.growth * 10))}` : '';
        if (o.userData.crop !== key) {
          const old = o.getObjectByName('crop'); if (old) o.remove(old);
          if (p.crop) { const c = cropMesh(p.crop.kind, p.crop.growth); c.name = 'crop'; o.add(c); }
          o.userData.crop = key;
        }
      }
    }
    // 建てる前の半透明の見本（置けるなら緑、置けないなら赤）
    const gp = g.ghostPos();
    if (g.ghost && gp) {
      const kind = RECIPES.find(x => x.id === g.ghost!.recipe)!.out as BuildKind;
      if (!this.ghostObj || this.ghostObj.userData.kind !== kind) {
        if (this.ghostObj) this.scene.remove(this.ghostObj);
        this.ghostObj = buildMesh(kind);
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
    else if (p.moving) {
      // 歩き方に合わせて動作と速さを変える（スティックの倒し具合で速さが変わるため）
      const v = p.speed || 1.9;
      if (p.gait === 'sprint' || p.gait === 'jog') { clip = 'Run'; speed = Math.max(0.7, Math.min(1.4, v / 6 + 0.2)); }
      else { clip = 'Walk'; speed = p.crouch ? 0.6 : Math.max(0.45, Math.min(1.35, v / 2.1)); }
    }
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
    want.y = Math.max(want.y, g.region.heightAt(want.x, want.z) + 0.6, (g.region.waterSurfaceAt(want.x, want.z) ?? -1e9) + 0.6, 0.4);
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
    this.syncPeople(dt);
    this.syncStructures();
    this.syncLogs(dt);
    this.syncDigMarker();
    this.syncLevelPreview();
    this.lighting();
    this.renderer.render(this.scene, this.camera);
    this.frames++; if (dt > 1 / 28) this.slowFrames++;
    if (this.frames >= 120) {
      if (this.slowFrames > 60 && this.ratio > 0.75) { this.ratio = Math.max(0.75, this.ratio * 0.8); this.renderer.setPixelRatio(this.ratio); this.resize(); }
      this.frames = this.slowFrames = 0;
    }
  }
}

export interface ScreenPoint { x: number; y: number; front: boolean; behind?: boolean; nx?: number }
const blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18, depthWrite: false });
function blob(r: number) {
  const m = new THREE.Mesh(new THREE.CircleGeometry(r, 12), blobMat);
  m.rotation.x = -Math.PI / 2; m.position.y = 0.03; m.renderOrder = 1;
  return m;
}


/** 名前の札（近くの、知っている人の頭の上） */
function nameSprite(name: string): THREE.Sprite {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const x = c.getContext('2d')!; x.font = '800 34px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  const w = Math.min(250, x.measureText(name).width + 34);
  x.fillStyle = 'rgba(36,30,24,.78)'; x.beginPath(); x.roundRect((256 - w) / 2, 8, w, 48, 22); x.fill();
  x.fillStyle = '#fff4d0'; x.fillText(name, 128, 33);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
  s.scale.set(1.7, 0.425, 1); s.renderOrder = 10; s.visible = false;
  return s;
}

interface PersonObj { o: THREE.Object3D; mixer?: THREE.AnimationMixer; acts: Map<string, THREE.AnimationAction>; cur: string; label: THREE.Sprite; loading?: boolean }
