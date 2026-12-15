// ポーチの3D表示：持ち物の画像（3Dモデルから描いたアイコン）と、指で回せる大きなプレビュー。
// モデルは図鑑の共通IDで Atlas から読む（GLB があれば図鑑のモデル、無ければ図鑑の造形基準の仮モデル）。
// 図鑑の GLB が対応表に追加されると、アイコンもプレビューも自動でそのモデルに変わる。
import * as THREE from 'three';
import type { Atlas } from './atlas';
import { GearRig } from './gear';
import { ITEMS, type ItemId, type Slot } from './data';

const ICON = 128;

export class PouchStage {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.01, 50);
  private holder = new THREE.Group();
  private icons = new Map<string, Promise<{ url: string; placeholder: boolean }>>();
  private current?: THREE.Object3D;
  private currentId = '';
  private yaw = 0.6; private pitch = 0.25; private spin = true;
  private dragging = false;
  private w = 300; private h = 300;
  private dist = 2.2;
  private rig?: GearRig;
  private pinch = 0;
  private pointers = new Map<number, { x: number; y: number }>();

  constructor(private atlas: Atlas) {
    this.canvas = document.createElement('canvas');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene.add(new THREE.HemisphereLight(0xfff9f2, 0xd9c8b0, 1.9));
    const sun = new THREE.DirectionalLight(0xfff4e6, 1.7); sun.position.set(2, 4, 3); this.scene.add(sun);
    this.scene.add(this.holder);
    // 指（マウス）で回す
    let last = { x: 0, y: 0 };
    const spread = () => { const p = [...this.pointers.values()]; return p.length < 2 ? 0 : Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };
    this.canvas.addEventListener('pointerdown', e => { this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); this.pinch = spread(); this.dragging = true; this.spin = false; last = { x: e.clientX, y: e.clientY }; this.canvas.setPointerCapture(e.pointerId); });
    this.canvas.addEventListener('wheel', e => { e.preventDefault(); this.zoomBy(e.deltaY > 0 ? 1.1 : 0.9); }, { passive: false });
    this.canvas.addEventListener('pointermove', e => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size >= 2) { const d = spread(); if (this.pinch > 0 && d > 0) this.zoomBy(this.pinch / d); this.pinch = d; return; } // 2本指でつまんで拡大・縮小
      if (!this.dragging) return; this.yaw += (e.clientX - last.x) * 0.012; this.pitch = Math.max(-0.6, Math.min(1.1, this.pitch + (e.clientY - last.y) * 0.008)); last = { x: e.clientX, y: e.clientY }; });
    const up = (e: PointerEvent) => { this.pointers.delete(e.pointerId); this.pinch = spread(); if (!this.pointers.size) this.dragging = false; };
    this.canvas.addEventListener('pointerup', up); this.canvas.addEventListener('pointercancel', up);
    this.canvas.style.touchAction = 'none';
  }

  /** モデルを箱に収まる大きさにして中央に置く */
  private fit(obj: THREE.Object3D) {
    const box = new THREE.Box3().setFromObject(obj), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    const k = 1 / Math.max(size.x, size.y, size.z, 1e-3);
    obj.scale.multiplyScalar(k);
    obj.position.sub(c.multiplyScalar(k));
  }
  private place(dist: number) {
    this.camera.position.set(Math.sin(this.yaw) * Math.cos(this.pitch) * dist, Math.sin(this.pitch) * dist, Math.cos(this.yaw) * Math.cos(this.pitch) * dist);
    this.camera.lookAt(0, 0, 0);
  }

  /** 図鑑ID のアイコン画像（data URL）。一度描いたら覚えておく */
  icon(atlasId: string): Promise<{ url: string; placeholder: boolean }> {
    const key = atlasId + ':' + (this.atlas.entries[atlasId]?.model ?? '');
    return this.iconOf(key, () => this.atlas.model(atlasId, 1));
  }
  /** 図鑑に無い物（建物など）を、同じ光・同じ角度で描いた画像。key ごとに一度だけ描く */
  iconOf(key: string, make: () => Promise<THREE.Object3D> | THREE.Object3D): Promise<{ url: string; placeholder: boolean }> {
    let p = this.icons.get(key);
    if (!p) {
      p = Promise.resolve(make()).then(obj => {
        const prev = this.current; if (prev) this.holder.remove(prev);
        const o = obj.clone(true); this.fit(o); this.holder.add(o);
        this.renderer.setSize(ICON, ICON, false); this.camera.aspect = 1; this.camera.updateProjectionMatrix();
        const y0 = this.yaw, p0 = this.pitch; this.yaw = 0.7; this.pitch = 0.35; this.place(2.3);
        this.renderer.render(this.scene, this.camera);
        const url = this.canvas.toDataURL('image/png');
        this.holder.remove(o); if (prev) this.holder.add(prev);
        this.yaw = y0; this.pitch = p0; this.resize(this.w, this.h);
        return { url, placeholder: !!obj.userData.placeholder };
      });
      this.icons.set(key, p);
    }
    return p;
  }

  /** 図鑑に無い物（建物など）を大きなプレビューに出す */
  showObject(key: string, make: () => THREE.Object3D) {
    if (key === this.currentId) return;
    this.currentId = key;
    if (this.current) this.holder.remove(this.current);
    const o = make(); this.fit(o);
    this.current = o; this.holder.add(o);
    this.yaw = 0.6; this.pitch = 0.3; this.spin = true; this.dist = 2.2;
  }

  /** 主人公の全身（身につけた物・手に持った物つき）。装備が変わったときだけ作り直す */
  async showHero(worn: Partial<Record<Slot, ItemId | null>>) {
    const key = 'hero:' + JSON.stringify(worn);
    if (key === this.currentId) return;
    this.currentId = key;
    const hero = await this.atlas.model('HERO', 1.6);
    if (this.currentId !== key) return;
    const g = new THREE.Group(); g.add(hero);
    const clip = ((hero.userData.animations ?? []) as THREE.AnimationClip[]).find(c => c.name === 'Idle');
    if (clip) { const mx = new THREE.AnimationMixer(hero.children[0]); mx.clipAction(clip).play(); mx.update(0.4); }
    g.updateMatrixWorld(true);
    this.rig?.dispose();
    const rig = new GearRig(g, hero); rig.sync(worn); rig.update(0); this.rig = rig;
    const held = worn.rhand;
    if (held) {
      const hand = hero.getObjectByName('RightHand');
      const it = ITEMS[held];
      const tool = await this.atlas.model(it.atlasId, it.holdM ?? 0.3);
      if (hand) { const p = hand.getWorldPosition(new THREE.Vector3()); tool.position.copy(p); tool.position.y -= (it.holdM ?? 0.3) * (held === 'spear' ? 0.35 : 0.2); tool.rotation.x = 0.15; g.add(tool); }
    }
    if (this.currentId !== key) return;
    if (this.current) this.holder.remove(this.current);
    this.fit(g); this.current = g; this.holder.add(g);
    this.yaw = 0.35; this.pitch = 0.12; this.spin = false; this.dist = 2.2;
  }

  /** 拡大・縮小（k < 1 で近づく） */
  zoomBy(k: number) { this.dist = Math.max(0.9, Math.min(4.5, this.dist * k)); }
  entry(atlasId: string) { return this.atlas.entries[atlasId]; }

  clear() { if (this.current) this.holder.remove(this.current); this.current = undefined; this.currentId = ''; }

  async show(atlasId: string) {
    if (atlasId === this.currentId) return;
    this.currentId = atlasId;
    const obj = await this.atlas.model(atlasId, 1);
    if (this.currentId !== atlasId) return;
    if (this.current) this.holder.remove(this.current);
    const o = obj.clone(true); this.fit(o);
    this.current = o; this.holder.add(o);
    this.yaw = 0.6; this.pitch = 0.25; this.spin = true; this.dist = 2.2;
  }

  resize(w: number, h: number) {
    this.w = Math.max(50, w); this.h = Math.max(50, h);
    this.renderer.setSize(this.w, this.h, false); this.camera.aspect = this.w / this.h; this.camera.updateProjectionMatrix();
  }

  frame(dt: number) {
    if (this.spin && !this.dragging) this.yaw += dt * 0.6;
    this.place(this.dist);
    this.renderer.render(this.scene, this.camera);
  }
}
