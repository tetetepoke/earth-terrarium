import * as THREE from 'three';
import { DISPLAY_RADIUS } from '../sim/constants';
import { PlanetLOD, type LodStats } from './quadtree';
import { GlobeCamera, attachControls } from './globe-camera';
import { TerrainSampler, type DisplaySettings, type RenderSource } from './terrain-sampler';
import type { MapMode } from './palette';
import { FieldTexture, makeSurfaceMaterial, FIELD_WIDTH } from './surface-material';
import { makeAtmosphereRim, makeCloudLayer, makeSkyDome } from './sky';
import { stageOfDistance, ZOOM_STAGES } from './zoom-stages';
import { HabitatLayer } from './habitat-layer';
import { GroundFauna, type FaunaSource } from './ground-fauna';
import { GroundFlora } from './ground-flora';
import type { Flora } from '../earth/flora';
import { Scenery, type SceneryLife } from './scenery';

/** 動く量で色をつける表示モード（メッシュを作り直さずシェーダーで塗る） */
export const FIELD_MODES: Partial<Record<MapMode, number>> = { temperature: 1, insolation: 2, plates: 3, geology: 4, crustAge: 5, rock: 6, rain: 7, pressure: 8, wind: 9, water: 10, current: 11, salinity: 12, erosion: 13, resources: 14, disasters: 15, organics: 16, reactions: 17, origin: 18, molecules: 19, protocells: 20, biomass: 21, oxygen: 22, iron: 23, bif: 24, uv: 25, aerobe: 26, deepO2: 27, nitrate: 28, tectonics: 29, o2flux: 30, photo: 31, landform: 32 };

export interface SkyState { sunDir: [number, number, number]; moonDir: [number, number, number]; moonPhase: number; hasMoon: boolean }

/**
 * 描画エンジン。シミュレーションの状態は読むだけで、書き換えない。
 * 照明は観察用の表示光（カメラに付いた光）で、物理的な太陽ではない（太陽の位置は setSunlight で別に受け取る）。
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
  private skyDome: THREE.Mesh;
  private clouds: THREE.Mesh | null = null;
  /** 大気の水の循環が計算されている（雲量がある）か */
  private cloudsActive = false;
  /** 大気の濃さの表示の強さ（地表気圧から） */
  private airStrength = 0.6;
  private startTime = performance.now();
  /** いまの視点の段階（1〜5）。変わると onStage を呼ぶ */
  stage = 1;
  readonly scenery = new Scenery();
  onStage: (stage: number) => void = () => {};
  private marker: THREE.Group;
  private dirty = true;
  private raf = 0;
  private frameTimes: number[] = [];
  private lastFrame = 0;
  private pixelRatio: number;
  private lowFpsSince = 0;
  private highFpsSince = 0;
  stats: PerfStats = { visibleNodes: 0, triangles: 0, cachedNodes: 0, pending: 0, meshMs: 0, fps: 0, frameMs: 0, pixelRatio: 1, heapMB: null, drawCalls: 0 };
  private field: FieldTexture | null = null;
  private terrainMat: THREE.ShaderMaterial | null = null;
  private waterMat: THREE.ShaderMaterial | null = null;
  private keyLight: THREE.DirectionalLight;
  private sunSprite: THREE.Sprite;
  private moonMesh: THREE.Mesh;
  private sky: SkyState | null = null;
  private volcanoes: THREE.InstancedMesh;
  private gems: THREE.InstancedMesh;
  private arrows: THREE.InstancedMesh;
  private arrowCells: number[] = [];
  private mode: MapMode = 'normal';
  /** 雲を表示する（表示の設定） */
  showClouds = true;
  /** 天体の太陽で照らす（昼と夜）。速すぎるときは自動で観察用の光にする */
  sunlight = true;
  onPick: (dir: THREE.Vector3 | null) => void = () => {};
  onFrame: () => void = () => {};
  /** 図鑑の表示の層（統合版）。使うまで作らない */
  private habitat: HabitatLayer | null = null;
  private habitatOn = false;
  onPickFigure: (id: string) => void = () => {};
  private readonly fauna = new GroundFauna();
  /** 地面に降りたとき（段階5）だけ見える図鑑の動物。null で出さない */
  setFauna(s: FaunaSource | null) { this.fauna.reset(); this.fauna.source = s; if (!this.fauna.group.parent) this.scene.add(this.fauna.group); this.dirty = true; }
  /** 植生（統合版だけ）：陸の色と、地面に降りたときの草木。シミュレーターでは使わない */
  private flora: GroundFlora | null = null;
  setFlora(at: (cell: number) => Flora | null) {
    if (!this.field || !this.terrainMat || !this.sampler) return;
    const g = this.sampler.grid, n = g.cellCount, a = new Float32Array(n * 4);
    for (let c = 0; c < n; c++) {
      const f0 = at(c); if (!f0) continue;
      // となりのセルとまぜて、境目をなめらかに
      let r = 0, gr = 0, b = 0, cov = 0, w = 0;
      for (const [k, m] of [[c, 2], ...[0, 1, 2, 3].map(i => [g.neighbors[c * 4 + i], 1])]) { const f = at(k); if (!f) continue; r += f.color[0] * m; gr += f.color[1] * m; b += f.color[2] * m; cov += f.cover * m; w += m; }
      a.set([r / w, gr / w, b / w, cov / w], c * 4);
    }
    this.field.updateLife(a); this.terrainMat.uniforms.uFlora.value = 1;
    this.flora ??= new GroundFlora(); this.flora.source = at; this.flora.reset(); this.scene.add(this.flora.group); this.dirty = true;
  }
  get faunaCount() { return this.fauna.count; }
  /** 注視点の太陽の高さ（sin）。太陽が無ければ 1 */
  sunHeight() { return this.sky ? this.cam.up().dot(new THREE.Vector3(...this.sky.sunDir)) : 1; }
  /** 図鑑の種に合うセルの印を地球に重ねる（null で消す）。状態は変えない */
  setHabitat(h: { cells: ArrayLike<number>; scores: ArrayLike<number> } | null) {
    this.habitatOn = !!h;
    if (h && this.sampler) {
      const grid = this.sampler.grid, at = (d: [number, number, number]) => this.sampler!.surfaceRadiusAt(d);
      if (!this.habitat) { this.habitat = new HabitatLayer(grid.cellCount); this.scene.add(this.habitat.group); }
      this.habitat.setCells(h.cells, h.scores, grid.center, at);
    }
    this.dirty = true;
  }

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setClearColor(0x000000, 0);
    this.cam = new GlobeCamera(1);
    const workers = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
    this.lod = new PlanetLOD(workers);
    this.lod.onChange = () => { this.dirty = true; };
    this.scene.add(this.lod.group);
    // 目印や月を照らす光（地表は専用シェーダーで照らす）
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6a5aa0, 0.9));
    this.keyLight = new THREE.DirectionalLight(0xfff6e8, 2.2);
    this.scene.add(this.keyLight, this.keyLight.target);
    this.scene.add(this.cam.camera);
    this.sunSprite = makeSun();
    this.moonMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshLambertMaterial({ color: 0xd8d0e8, flatShading: true }));
    this.sunSprite.visible = false; this.moonMesh.visible = false;
    this.scene.add(this.sunSprite, this.moonMesh);
    // 火山の印（ローポリの小さな山、頂上が赤い）
    const cone = new THREE.ConeGeometry(0.5, 1, 6); cone.translate(0, 0.5, 0);
    const colors = new Float32Array(cone.attributes.position.count * 3);
    for (let i = 0; i < cone.attributes.position.count; i++) {
      const top = cone.attributes.position.getY(i) > 0.7;
      colors.set(top ? [1, 0.35, 0.15] : [0.55, 0.38, 0.36], i * 3);
    }
    cone.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.volcanoes = new THREE.InstancedMesh(cone, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), 150);
    this.volcanoes.count = 0;
    this.volcanoes.frustumCulled = false;
    this.scene.add(this.volcanoes);
    // 鉱床の印（ローポリの宝石。資源の地図のときだけ表示）
    this.gems = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.5, 0), new THREE.MeshLambertMaterial({ flatShading: true }), 600);
    this.gems.count = 0; this.gems.frustumCulled = false; this.gems.visible = false;
    this.scene.add(this.gems);
    // 風の矢印（平たいローポリの矢印。風モードのときだけ表示）
    this.arrows = new THREE.InstancedMesh(makeArrow(), new THREE.MeshBasicMaterial({ color: 0x1d2a55, side: THREE.DoubleSide }), 1600);
    this.arrows.count = 0; this.arrows.frustumCulled = false; this.arrows.visible = false;
    this.scene.add(this.arrows);
    this.atmosphere = makeAtmosphereRim();
    this.scene.add(this.atmosphere);
    this.skyDome = makeSkyDome();
    this.scene.add(this.skyDome);
    this.lod.maxLevel = 14;
    this.scene.add(this.scenery.group);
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
    this.field?.texture.dispose(); this.terrainMat?.dispose(); this.waterMat?.dispose();
    this.field = new FieldTexture(source.cellHeight.length);
    this.terrainMat = makeSurfaceMaterial(this.field, false);
    this.waterMat = makeSurfaceMaterial(this.field, true);
    this.waterMat.uniforms.uLifeTint.value = this.lifeTint ? 1 : 0;
    this.terrainMat.uniforms.uEmissive.value = source.molten ? 0.9 : 0;
    this.terrainMat.uniforms.uNightGlow.value = source.molten ? 0 : 1;
    this.lod.terrainMaterial = this.terrainMat;
    // 雲の層（大気エンジンの雲量で塗る面を決める）
    if (this.clouds) { this.scene.remove(this.clouds); this.clouds.geometry.dispose(); (this.clouds.material as THREE.Material).dispose(); }
    const grid = this.sampler.grid;
    this.clouds = makeCloudLayer(source.seed, (x, y, z) => grid.cellAt(x, y, z), this.field.atmTexture, new THREE.Vector2(FIELD_WIDTH, this.field.height));
    this.clouds.scale.setScalar(this.sampler.radiusOf((source.seaLevel ?? 0) + 2500));
    this.clouds.visible = false; this.cloudsActive = false;
    this.scene.add(this.clouds);
    this.lod.waterMaterial = this.waterMat;
    this.sky = null;
    this.lod.setSource(source, display);
    // 大気の見え方：地表気圧（物理量）に応じて濃さだけ変える（色・形は表示上の演出）
    const p = Math.max(1, surfacePressure);
    this.airStrength = THREE.MathUtils.clamp(Math.log10(p / 100) / 3.5, 0.05, 1.1);
    (this.atmosphere.material as THREE.ShaderMaterial).uniforms.strength.value = this.airStrength;
    (this.skyDome.material as THREE.ShaderMaterial).uniforms.uStrength.value = this.airStrength;
    (this.skyDome.material as THREE.ShaderMaterial).uniforms.uTint.value.set(source.molten ? 0xffb07a : 0x8fc8ff);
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

  setMode(mode: MapMode) {
    const fm = FIELD_MODES[mode] ?? 0;
    for (const m of [this.terrainMat, this.waterMat]) if (m) m.uniforms.uMode.value = fm;
    if (this.waterMat) this.waterMat.uniforms.uOpacity.value = fm ? 1 : 0.9;
    this.lod.setMode(fm ? 'normal' : mode);
    this.mode = mode;
    this.arrows.visible = mode === 'wind' || mode === 'current' || mode === 'plates' || mode === 'tectonics';
    this.gems.visible = mode === 'resources';
    (this.arrows.material as THREE.MeshBasicMaterial).color.set(mode === 'current' ? 0xf4f8ff : mode === 'plates' || mode === 'tectonics' ? 0xffffff : 0x1d2a55);
    this.arrows.count = 0;
    if ((mode === 'plates' || mode === 'tectonics') && this.plateVel && this.lastCenters) this.placeArrows(this.plateVel, this.lastCenters, null, 0.08);
    this.dirty = true;
  }

  /** Phase 2-8：地殻・プレートの量（プレートの動きの矢印・境界・還流・山脈の形成） */
  private plateVel: Float32Array | null = null;
  private lastCenters: Float64Array | null = null;
  updateTectonics(t: { velocity: Float32Array; boundary: Uint8Array; convergentRole: Uint8Array; recycleRate: Float32Array; thickenRate: Float32Array; arcRate: Float32Array; landform?: Uint8Array }, centers: Float64Array) {
    this.field?.updateTectonics(t.boundary, t.convergentRole, t.recycleRate, t.thickenRate, t.arcRate, t.landform);
    this.plateVel = t.velocity; this.lastCenters = centers;
    if (this.mode === 'plates' || this.mode === 'tectonics') this.placeArrows(t.velocity, centers, null, 0.08);
    this.dirty = true;
  }

  /** 資源の有望度（セル×4）と災害（セル×4）を表示に反映する */
  updateResources(field: Float32Array) { this.field?.updateResources(field); this.dirty = true; }
  updateDisasters(field: Float32Array) { this.field?.updateDisasters(field); this.dirty = true; }
  updateLife(field: Float32Array) { this.field?.updateLife(field); this.dirty = true; }

  /** 陸の水（積雪・氷河・湖・川・土壌の水分）を表示に反映する */
  updateWater(snow: ArrayLike<number>, glacier: ArrayLike<number>, lake: ArrayLike<number>, discharge: ArrayLike<number>, soil: ArrayLike<number>) {
    this.field?.updateWater(snow, glacier, lake, discharge, soil);
    this.dirty = true;
  }

  /** 大気の量（降水・雲・気圧・風）を表示に反映する。雲が null なら雲は出さない（水の循環が未計算の大気） */
  updateAtmosphere(precipMean: ArrayLike<number>, cloud: ArrayLike<number> | null, pressure: ArrayLike<number>, wind: ArrayLike<number>, ps: number, centers: Float64Array) {
    this.field?.updateAtm(precipMean, cloud, pressure, wind, ps);
    this.cloudsActive = cloud !== null;
    if (this.mode === 'wind') this.placeArrows(wind, centers, null, 10);
    this.dirty = true;
  }

  /** 海流（海流モードのときは矢印）と塩分 */
  updateOcean(current: ArrayLike<number>, salinity: ArrayLike<number>, depth: ArrayLike<number>, centers: Float64Array, erosion?: ArrayLike<number>, sediment?: ArrayLike<number>) {
    this.field?.updateOcean(current, salinity, erosion, sediment);
    if (this.mode === 'current') this.placeArrows(current, centers, depth, 0.03);
    this.dirty = true;
  }

  /** 間引いたセルに矢印を置く（長さは速さ / full で決める）。depth があれば海のセルだけ */
  private placeArrows(wind: ArrayLike<number>, centers: Float64Array, depth: ArrayLike<number> | null, full: number) {
    if (this.sampler) {
      const n = centers.length / 3;
      if (this.arrowCells.length === 0) {
        // 間引いたセル（各面で4セルおきに1つ）
        const N = Math.round(Math.sqrt(n / 6)), step = Math.max(1, Math.round(N / 16));
        for (let f = 0; f < 6; f++) for (let j = step >> 1; j < N; j += step) for (let i = step >> 1; i < N; i += step) this.arrowCells.push(f * N * N + j * N + i);
      }
      const m = this.arrows, tmp = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), P = new THREE.Vector3();
      let k = 0;
      for (const c of this.arrowCells) {
        if (k >= 1600) break;
        Y.set(centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]);
        Z.set(wind[c * 3], wind[c * 3 + 1], wind[c * 3 + 2]);
        const s = Z.length();
        if (s < 0.03 * full || (depth && depth[c] <= 0)) continue;
        Z.divideScalar(s);
        X.crossVectors(Y, Z).normalize();
        const len = 20 + Math.min(1, s / full) * 32;
        P.copy(Y).multiplyScalar(this.sampler.surfaceRadiusAt([Y.x, Y.y, Y.z]) + 8);
        tmp.makeBasis(X.multiplyScalar(len * 0.55), Y, Z.multiplyScalar(len)).setPosition(P);
        m.setMatrixAt(k++, tmp);
      }
      m.count = k;
      m.instanceMatrix.needsUpdate = true;
    }
    this.dirty = true;
  }

  /** シミュレーションの最新状態（地表温度・海氷・日射量・太陽と月の向き）を表示に反映する */
  setSimState(temp: ArrayLike<number>, ice: ArrayLike<number>, insol: ArrayLike<number>, sky: SkyState) {
    this.field?.update(temp, ice, insol);
    this.sky = sky;
    this.dirty = true;
  }

  setSunlight(v: boolean) { this.sunlight = v; this.dirty = true; }
  /** 注視点のセルの生命（生命エンジンの計算値）。地表の風景の微生物の数と色に使う */
  setSceneryLife(life: SceneryLife | null) { if (this.scenery.setLife(life)) this.dirty = true; }
  /** いつもの表示で水に生命の量の色をつけるか（生命の表示の量がバイオマスのときだけ） */
  setLifeTint(on: boolean) { if (this.waterMat) this.waterMat.uniforms.uLifeTint.value = on ? 1 : 0; this.lifeTint = on; this.dirty = true; }
  private lifeTint = false;
  /** 注視点の単位ベクトル */
  focusDir() { return this.cam.up(); }

  /** 地形が変わったとき（プレートの移動）：メッシュを作り直し、地質の量と火山の印を更新する */
  updateTerrain(source: RenderSource, display: DisplaySettings, geo: { plate: ArrayLike<number>; volcanism: ArrayLike<number>; seismicity: ArrayLike<number>; age: ArrayLike<number>; rock: ArrayLike<number> }, centers: Float64Array) {
    this.source = source;
    this.sampler = new TerrainSampler(source, display);
    this.cam.surfaceRadius = d => this.sampler!.surfaceRadiusAt(d);
    [this.lod.minRadius, this.lod.maxRadius] = this.radiusRange(source, display);
    this.terrainMat && (this.terrainMat.uniforms.uEmissive.value = source.molten ? 0.9 : 0);
    this.lod.refresh(source, display);
    this.field?.updateGeo(geo.plate, geo.volcanism, geo.seismicity, geo.age, geo.rock);
    // 活動中の火山（陸上・浅い海の火山弧とホットスポット）に小さな山の印を立てる（最大150）
    const list: number[] = [];
    for (let c = 0; c < geo.volcanism.length; c++) if (geo.volcanism[c] > 0.6) list.push(c);
    list.sort((a, b) => geo.volcanism[b] - geo.volcanism[a]);
    const m = this.volcanoes, tmp = new THREE.Object3D();
    m.count = Math.min(150, list.length);
    for (let k = 0; k < m.count; k++) {
      const c = list[k];
      const d = new THREE.Vector3(centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]);
      tmp.position.copy(d).multiplyScalar(this.sampler.surfaceRadiusAt([d.x, d.y, d.z]));
      tmp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
      tmp.scale.setScalar(5 + geo.volcanism[c] * 4);
      tmp.updateMatrix();
      m.setMatrixAt(k, tmp.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
    this.cam.changed = true;
    this.dirty = true;
  }

  /**
   * 鉱床の印：list は [セル, 種類, できた時刻, 最後, 深さ, 厚さ, 金属×6] × 件数。
   * 地下 5 km 以内の鉱床で、金属の量が多いものから最大600個。色は種類（銅＝オレンジ、熱水＝青緑、砂金＝黄、塩＝白、アルミ＝赤茶）
   */
  updateDeposits(list: Float32Array, centers: Float64Array) {
    if (!this.sampler) return;
    const COLORS = [0xff8a3d, 0x2fc6b3, 0xffd400, 0xf4f4f4, 0xb5523b];
    const items: [number, number, number][] = [];
    for (let j = 0; j < list.length; j += 12) {
      if (list[j + 4] > 5000) continue; // 地下 5 km より深いものは印にしない
      let m = 0; for (let k = 0; k < 6; k++) m += list[j + 6 + k];
      const t = list[j + 1];
      // 種類ごとに量の桁が違うので、種類の代表の量で割って比べる
      const scale = [1e9, 1e8, 1e7, 1e15, 1e12][t] ?? 1e9;
      items.push([list[j], t, m / scale]);
    }
    items.sort((a, b) => b[2] - a[2]);
    const g = this.gems, tmp = new THREE.Object3D(), col = new THREE.Color();
    g.count = Math.min(600, items.length);
    for (let k = 0; k < g.count; k++) {
      const [c, t, v] = items[k];
      const d = new THREE.Vector3(centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]);
      tmp.position.copy(d).multiplyScalar(this.sampler.surfaceRadiusAt([d.x, d.y, d.z]) + 2);
      tmp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
      tmp.scale.setScalar(5 + Math.min(6, Math.log10(1 + v) * 2));
      tmp.updateMatrix();
      g.setMatrixAt(k, tmp.matrix);
      g.setColorAt(k, col.setHex(COLORS[t] ?? 0xffffff));
    }
    g.instanceMatrix.needsUpdate = true;
    if (g.instanceColor) g.instanceColor.needsUpdate = true;
    this.dirty = true;
  }

  /** 噴火（災害エンジンが記録した噴火）の場所に、噴煙の玉を数秒間のぼらせる */
  showEruption(dir: THREE.Vector3, magnitude: number) {
    const r = this.sampler ? this.sampler.surfaceRadiusAt([dir.x, dir.y, dir.z], 8) : DISPLAY_RADIUS;
    const n = 14, g = new THREE.Group();
    const mats: THREE.MeshLambertMaterial[] = [];
    const geo = new THREE.IcosahedronGeometry(1, 0);
    const up = dir.clone().normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(up).normalize();
    if (side.lengthSq() < 0.5) side.set(1, 0, 0);
    const side2 = up.clone().cross(side);
    for (let i = 0; i < n; i++) {
      const m = new THREE.MeshLambertMaterial({ color: i < 3 ? 0xff7a3a : 0x8a8494, flatShading: true, transparent: true, opacity: 0.9 });
      mats.push(m);
      const puff = new THREE.Mesh(geo, m);
      puff.userData = { k: i / n, a: Math.random() * 6.28 };
      g.add(puff);
    }
    this.scene.add(g);
    const t0 = performance.now(), size = 3 + Math.max(0, magnitude - 4) * 2.5;
    const anim = () => {
      const t = (performance.now() - t0) / 4000;
      if (t >= 1) { this.scene.remove(g); geo.dispose(); mats.forEach(m => m.dispose()); this.dirty = true; return; }
      g.children.forEach(o => {
        const { k, a } = o.userData as { k: number; a: number };
        const life = Math.min(1, Math.max(0, t * 1.6 - k * 0.6));
        const h = life * size * 6;
        o.position.copy(up).multiplyScalar(r + h).addScaledVector(side, Math.cos(a) * life * size).addScaledVector(side2, Math.sin(a) * life * size);
        o.scale.setScalar(size * (0.3 + life));
        ((o as THREE.Mesh).material as THREE.MeshLambertMaterial).opacity = 0.9 * (1 - life) * (life > 0 ? 1 : 0);
      });
      this.dirty = true;
      requestAnimationFrame(anim);
    };
    anim();
  }

  /** 大きな地震の場所に、広がる輪を数秒間表示する */
  showQuake(dir: THREE.Vector3, magnitude: number) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 24), new THREE.MeshBasicMaterial({ color: 0xffe14a, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    const r = this.sampler ? this.sampler.surfaceRadiusAt([dir.x, dir.y, dir.z]) : DISPLAY_RADIUS;
    ring.position.copy(dir).multiplyScalar(r + 1);
    ring.lookAt(dir.clone().multiplyScalar(r * 2));
    this.scene.add(ring);
    const t0 = performance.now(), size = 10 + (magnitude - 7) * 12;
    const anim = () => {
      const t = (performance.now() - t0) / 2500;
      if (t >= 1) { this.scene.remove(ring); ring.geometry.dispose(); (ring.material as THREE.Material).dispose(); this.dirty = true; return; }
      ring.scale.setScalar(size * (0.3 + t));
      (ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - t);
      this.dirty = true;
      requestAnimationFrame(anim);
    };
    anim();
  }

  /** 光の向きと太陽・月の表示位置（太陽と月は向きだけが物理量。距離と大きさは見やすさのための表示） */
  private updateSky() {
    const cam = this.cam.camera;
    const view = new THREE.Vector3(-0.6, 0.9, 0.5).normalize().applyQuaternion(cam.quaternion);
    const useSun = this.sunlight && !!this.sky;
    // 雲は宇宙から見るときだけ（地上に近づくと薄くする）
    // 雲は別の層（makeCloudLayer）で描くので、地表の色には混ぜない
    for (const m of [this.terrainMat, this.waterMat]) if (m) m.uniforms.uCloud.value = 0;
    const d = this.cam.distance;
    const showCloudLayer = this.showClouds && this.cloudsActive && this.mode === 'normal';
    if (this.clouds) {
      this.clouds.visible = showCloudLayer;
      const cu = (this.clouds.material as THREE.ShaderMaterial).uniforms;
      cu.uActive.value = showCloudLayer ? 1 : 0;
      cu.uSunlight.value = this.sunlight && this.sky ? 1 : 0;
      if (this.sky) cu.uSunDir.value.set(...this.sky.sunDir);
      cu.uViewLight.value.copy(view);
      // 地域より近いときは雲を少し薄くして地表を見やすく
      const below = this.cam.camera.position.length() < this.clouds.scale.x;
      cu.uOpacity.value = below ? 0.85 : 0.86 * THREE.MathUtils.smoothstep(d, DISPLAY_RADIUS * 0.25, DISPLAY_RADIUS * 0.9);
      if (cu.uOpacity.value < 0.01) this.clouds.visible = false;
    }
    // 地上の空：高度が低いほど見える。遠景のかすみ：大気の厚さと高度から
    const alt = this.cam.camera.position.length() - DISPLAY_RADIUS;
    const skyAlpha = 1 - THREE.MathUtils.smoothstep(alt, 15, 140);
    const su = (this.skyDome.material as THREE.ShaderMaterial).uniforms;
    su.uAlpha.value = skyAlpha;
    su.uUp.value.copy(this.cam.camera.position).normalize();
    su.uSunDir.value.copy(this.sky && this.sunlight ? new THREE.Vector3(...this.sky.sunDir) : view);
    this.skyDome.visible = skyAlpha > 0.001;
    this.skyDome.position.copy(this.cam.camera.position);
    this.skyDome.scale.setScalar(this.cam.camera.far * 0.7);
    const haze = this.airStrength * 0.0016 * THREE.MathUtils.clamp(40 / (alt + 4), 0.02, 1);
    const wave = this.stage >= 4 ? Math.min(0.004, d * 0.002) : 0;
    const t = (performance.now() - this.startTime) / 1000;
    for (const m of [this.terrainMat, this.waterMat]) if (m) { m.uniforms.uHazeDensity.value = haze; m.uniforms.uTime.value = t; m.uniforms.uWaveAmp.value = wave; }
    const au = (this.atmosphere.material as THREE.ShaderMaterial).uniforms;
    au.uSunlight.value = this.sunlight && this.sky ? 1 : 0;
    if (this.sky) au.uSunDir.value.set(...this.sky.sunDir);
    const sun = this.sky ? new THREE.Vector3(...this.sky.sunDir) : view;
    for (const m of [this.terrainMat, this.waterMat]) {
      if (!m) continue;
      m.uniforms.uSunlight.value = useSun ? 1 : 0;
      m.uniforms.uSunDir.value.copy(sun);
      m.uniforms.uViewLight.value.copy(view);
    }
    const lightDir = useSun ? sun : view;
    this.keyLight.position.copy(lightDir).multiplyScalar(5000);
    this.keyLight.target.position.set(0, 0, 0);
    this.sunSprite.visible = useSun;
    this.moonMesh.visible = !!this.sky?.hasMoon;
    if (this.sky) {
      const far = cam.far * 0.92;
      this.sunSprite.position.copy(cam.position).addScaledVector(sun, far);
      this.sunSprite.scale.setScalar(far * 0.09);
      const md = new THREE.Vector3(...this.sky.moonDir);
      this.moonMesh.position.copy(cam.position).addScaledVector(md, far * 0.85);
      this.moonMesh.scale.setScalar(far * 0.85 * 0.018);
    }
  }

  start() { this.lastFrame = performance.now(); this.loop(); }
  /** 高速計算モード：3D の描画を止める（再開すると元どおり描く） */
  setPaused(paused: boolean) {
    if (paused) { cancelAnimationFrame(this.raf); this.raf = 0; }
    else if (!this.raf) { this.dirty = true; this.start(); }
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = now - this.lastFrame;
    this.lastFrame = now;
    const moved = this.cam.update();
    if (moved) this.dirty = true;
    const st = stageOfDistance(this.cam.distance);
    if (st !== this.stage) { this.stage = st; this.onStage(st); }
    if (this.stage >= 4) this.dirty = true; // 地表に近いときは水面が動くので毎フレーム描く
    this.scenery.update(this.cam.up(), this.stage >= 5 ? 5 : 0, this.sampler);
    if (!this.dirty && this.stats.pending === 0) { this.idleStats(); return; }
    this.updateSky();
    const lodStats = this.lod.update(this.cam.camera);
    this.updateMarkerScale();
    this.habitat?.update(this.stage, this.habitatOn);
    this.flora?.update(this.cam.up(), this.stage >= 5, this.sampler, this.cam.camera.position);
    this.fauna.update(this.cam.up(), this.stage >= 5, this.sampler, now, this.cam.animating());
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
    const fig = this.fauna.pick(this.raycaster);
    if (fig) { this.onPickFigure(fig); return; }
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
  /** 動物に会う目線で降りる（低く、地平線の方を見る） */
  landAt(dir: THREE.Vector3) { this.cam.flyTo(dir, 0.42, 1.27); this.dirty = true; }
  overview() { this.cam.flyTo(this.cam.up(), this.cam.fitDistance(), 0); }
  /** 視点の段階（1〜5）へなめらかに移動する。dir があればその地点へ */
  flyToStage(stage: number, dir?: THREE.Vector3) {
    const z = ZOOM_STAGES[Math.max(0, Math.min(4, stage - 1))];
    const d = stage === 1 ? Math.max(z.distance, this.cam.fitDistance()) : z.distance;
    this.cam.flyTo(dir ?? this.cam.up(), d, z.tilt);
    this.dirty = true;
  }
}

function makeSun() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 6, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,235,1)'); grad.addColorStop(0.25, 'rgba(255,224,120,0.95)');
  grad.addColorStop(0.5, 'rgba(255,170,60,0.35)'); grad.addColorStop(1, 'rgba(255,150,40,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthWrite: false, transparent: true }));
  s.renderOrder = -1;
  return s;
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

/** 風の矢印：長さ1（+Z 向き）、幅1の平たい矢印 */
function makeArrow() {
  const v = [-0.12, 0, -0.5, 0.12, 0, -0.5, 0.12, 0, 0.15, -0.12, 0, -0.5, 0.12, 0, 0.15, -0.12, 0, 0.15, -0.5, 0, 0.15, 0.5, 0, 0.15, 0, 0, 0.5];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  return g;
}
