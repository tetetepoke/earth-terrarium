import * as THREE from 'three';
import { DISPLAY_RADIUS } from '../sim/constants';
import { PlanetLOD, type LodStats } from './quadtree';
import { GlobeCamera, attachControls } from './globe-camera';
import { TerrainSampler, type DisplaySettings, type RenderSource } from './terrain-sampler';
import type { MapMode } from './palette';

/**
 * 描画エンジン。シミュレーションの状態は読むだけで、書き換えない。
 * 照明は観察用の表示光（カメラに付いた光）で、物理的な太陽ではない（太陽は Phase 1-2）。
 */
export interface PerfStats extends LodStats { fps: number; frameMs: number; pixelRatio: number; heapMB: number | null; drawCalls: number }

export class PlanetView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly cam: GlobeCamera;
  readonly lod: PlanetLOD;
  private sampler: TerrainSampler | null = null;
  private source: RenderSource | null = null;
  private atmosphere: THREE.Mesh;
  private marker: THREE.Group;
  private dirty = true;
  private raf = 0;
  private frameTimes: number[] = [];
  private lastFrame = 0;
  private pixelRatio: number;
  private lowFpsSince = 0;
  private highFpsSince = 0;
  stats: PerfStats = { visibleNodes: 0, triangles: 0, cachedNodes: 0, pending: 0, meshMs: 0, fps: 0, frameMs: 0, pixelRatio: 1, heapMB: null, drawCalls: 0 };
  onPick: (dir: THREE.Vector3 | null) => void = () => {};
  onFrame: () => void = () => {};

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setClearColor(0x000000, 0);
    this.cam = new GlobeCamera(1);
    const workers = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
    this.lod = new PlanetLOD(workers);
    this.lod.onChange = () => { this.dirty = true; };
    this.scene.add(this.lod.group);
    // 表示光：空からの柔らかい光＋カメラの左上からの光
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6a5aa0, 1.6));
    const key = new THREE.DirectionalLight(0xfff6e8, 1.9);
    key.position.set(-0.6, 0.9, 0.5);
    this.cam.camera.add(key);
    key.target.position.set(0, 0, -1);
    this.cam.camera.add(key.target);
    this.scene.add(this.cam.camera);
    this.atmosphere = makeAtmosphere();
    this.scene.add(this.atmosphere);
    this.marker = makeMarker();
    this.marker.visible = false;
    this.scene.add(this.marker);
    attachControls(canvas, this.cam, (x, y) => this.pick(x, y));
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); cancelAnimationFrame(this.raf); });
    canvas.addEventListener('webglcontextrestored', () => { this.dirty = true; this.loop(); });
  }

  setPlanet(source: RenderSource, display: DisplaySettings, surfacePressure: number) {
    this.source = source;
    this.sampler = new TerrainSampler(source, display);
    this.cam.surfaceRadius = d => this.sampler!.surfaceRadiusAt(d);
    [this.lod.minRadius, this.lod.maxRadius] = this.radiusRange(source, display);
    this.lod.setSource(source, display);
    // 大気の見え方：地表気圧（物理量）に応じて濃さだけ変える（色・形は表示上の演出）
    const p = Math.max(1, surfacePressure);
    (this.atmosphere.material as THREE.ShaderMaterial).uniforms.strength.value = THREE.MathUtils.clamp(Math.log10(p / 100) / 3.5, 0.05, 1.1);
    (this.atmosphere.material as THREE.ShaderMaterial).uniforms.tint.value.set(source.molten ? 0xffc89a : 0x9fd8ff);
    this.marker.visible = false;
    this.cam.distance = this.cam.fitDistance();
    this.cam.changed = true;
    this.dirty = true;
  }

  setDisplay(display: DisplaySettings) {
    if (!this.source) return;
    this.sampler = new TerrainSampler(this.source, display);
    this.cam.surfaceRadius = d => this.sampler!.surfaceRadiusAt(d);
    [this.lod.minRadius, this.lod.maxRadius] = this.radiusRange(this.source, display);
    this.lod.refresh(this.source, display);
    this.cam.changed = true;
  }

  /** 表示される地表の半径の範囲（細部の起伏・段々・海面を含む余裕をもたせる） */
  private radiusRange(source: RenderSource, display: DisplaySettings): [number, number] {
    let lo = Infinity, hi = -Infinity;
    for (const h of source.cellHeight) { lo = Math.min(lo, h); hi = Math.max(hi, h); }
    if (source.seaLevel !== null) hi = Math.max(hi, source.seaLevel);
    const margin = 500 * display.detail + display.terraceStep + 100;
    const k = DISPLAY_RADIUS * display.exaggeration / source.planetRadius;
    return [DISPLAY_RADIUS + (lo - margin) * k, DISPLAY_RADIUS + (hi + margin) * k];
  }

  setMode(mode: MapMode) { this.lod.setMode(mode); this.dirty = true; }

  start() { this.lastFrame = performance.now(); this.loop(); }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = now - this.lastFrame;
    this.lastFrame = now;
    const moved = this.cam.update();
    if (moved) this.dirty = true;
    if (!this.dirty && this.stats.pending === 0) { this.idleStats(); return; }
    const lodStats = this.lod.update(this.cam.camera);
    this.updateMarkerScale();
    this.renderer.render(this.scene, this.cam.camera);
    this.dirty = lodStats.pending > 0 || this.cam.animating();
    this.frameTimes.push(dt); if (this.frameTimes.length > 40) this.frameTimes.shift();
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.stats = { ...lodStats, fps: 1000 / avg, frameMs: avg, pixelRatio: this.pixelRatio, heapMB: mem ? mem.usedJSHeapSize / 1048576 : null, drawCalls: this.renderer.info.render.calls };
    if (moved) this.adapt(avg, now);
    this.onFrame();
  };

  private idleStats() { /* 静止中は描画しない（電池と発熱の節約） */ }

  /** 処理能力に合わせた品質の自動調整（解像度とLODの細かさ） */
  private adapt(avgMs: number, now: number) {
    if (avgMs > 1000 / 40) {
      if (!this.lowFpsSince) this.lowFpsSince = now;
      this.highFpsSince = 0;
      if (now - this.lowFpsSince > 1500) {
        this.lowFpsSince = now;
        if (this.pixelRatio > 1) { this.pixelRatio = Math.max(1, this.pixelRatio - 0.25); this.renderer.setPixelRatio(this.pixelRatio); this.resize(); }
        else this.lod.quality = Math.max(0.5, this.lod.quality * 0.85);
      }
    } else if (avgMs < 1000 / 57) {
      if (!this.highFpsSince) this.highFpsSince = now;
      this.lowFpsSince = 0;
      if (now - this.highFpsSince > 4000) {
        this.highFpsSince = now;
        if (this.lod.quality < 1) this.lod.quality = Math.min(1, this.lod.quality / 0.85);
        else if (this.pixelRatio < Math.min(window.devicePixelRatio || 1, 2)) { this.pixelRatio = Math.min(2, this.pixelRatio + 0.25); this.renderer.setPixelRatio(this.pixelRatio); this.resize(); }
      }
    }
  }

  private resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.cam.camera.aspect = w / h;
    this.cam.camera.updateProjectionMatrix();
    this.cam.changed = true;
    this.dirty = true;
  }

  private raycaster = new THREE.Raycaster();
  private pick(x: number, y: number) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2((x - r.left) / r.width * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.cam.camera);
    const hits = this.raycaster.intersectObjects(this.lod.pickables(), false);
    let p: THREE.Vector3 | null = hits[0]?.point ?? null;
    if (!p) {
      const s = new THREE.Sphere(new THREE.Vector3(), DISPLAY_RADIUS);
      const out = new THREE.Vector3();
      p = this.raycaster.ray.intersectSphere(s, out) ? out : null;
    }
    if (!p) { this.onPick(null); return; }
    this.showMarker(p.clone().normalize());
    this.onPick(p.clone().normalize());
  }

  showMarker(dir: THREE.Vector3 | null) {
    if (!dir) { this.marker.visible = false; this.dirty = true; return; }
    const r = this.sampler ? this.sampler.surfaceRadiusAt([dir.x, dir.y, dir.z]) : DISPLAY_RADIUS;
    this.marker.position.copy(dir).multiplyScalar(r);
    this.marker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    this.marker.visible = true;
    this.dirty = true;
  }
  private updateMarkerScale() {
    if (!this.marker.visible) return;
    const d = this.cam.camera.position.distanceTo(this.marker.position);
    this.marker.scale.setScalar(Math.max(0.02, d * 0.035));
  }

  /** 選んだ地点へ地上視点で降りる */
  descendTo(dir: THREE.Vector3) { this.cam.flyTo(dir, 0.8, 1.15); this.dirty = true; }
  overview() { this.cam.flyTo(this.cam.up(), this.cam.fitDistance(), 0); }
}

function makeAtmosphere() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { strength: { value: 0.6 }, tint: { value: new THREE.Color(0x9fd8ff) } },
    vertexShader: `varying vec3 vN; varying vec3 vV;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform float strength; uniform vec3 tint; varying vec3 vN; varying vec3 vV;
      void main(){ float rim = 1.0 - abs(dot(vN, vV)); float a = pow(rim, 5.0) * strength * 0.8; gl_FragColor = vec4(tint, a); }`,
    transparent: true, side: THREE.BackSide, depthWrite: false, blending: THREE.AdditiveBlending
  });
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(DISPLAY_RADIUS * 1.03, 5), mat);
  m.renderOrder = 2;
  return m;
}

function makeMarker() {
  const g = new THREE.Group();
  const pin = new THREE.Mesh(new THREE.ConeGeometry(0.35, 1.2, 5), new THREE.MeshLambertMaterial({ color: 0xff5a7a, flatShading: true }));
  pin.rotation.x = Math.PI; pin.position.y = 0.6;
  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.45, 0), new THREE.MeshLambertMaterial({ color: 0xffd34a, flatShading: true }));
  head.position.y = 1.35;
  g.add(pin, head);
  return g;
}
