// 図鑑とゲームの3Dモデルの共通化（Phase G1）。
// - 対応表 public/play/atlas/game-atlas.json のキーは立体図鑑の共通ID（A00003 など）。ゲームは ID でモデルを頼むだけ
// - GLB は必要になった時に1回だけ読み込む（遅延読み込み・キャッシュ）。起動時に図鑑全体は読まない
// - GLB が無い ID は、図鑑の造形基準（ローポリ・フラット・頂点カラー・黒い縦長の目と白い光点・口元クリーム色）に合わせた仮モデルを作り、
//   userData.placeholder = true を付ける。図鑑に GLB が追加されれば対応表を書き換えるだけで差し替わる
// - ?atlas=URL で図鑑側の atlas.json（{ entries: { ID: { model | glb | url } } } か [{ id, glb }]）を読むと、そちらが優先される
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';

export interface AtlasEntry { name: string; kind: string; model: string | null; status: 'official' | 'placeholder' | 'candidate' | 'design-approved'; source?: string; heightM?: number; note?: string; base?: string }

const loader = new GLTFLoader();
const cache = new Map<string, Promise<THREE.Object3D>>();

export class Atlas {
  entries: Record<string, AtlasEntry> = {};
  official: string | null = null;
  constructor(private base: string) {}

  async load(overrideUrl?: string | null) {
    const baseUrl = new URL(this.base, location.href);
    const res = await fetch(new URL('game-atlas.json', baseUrl));
    if (!res.ok) throw new Error(`game-atlas.json: HTTP ${res.status}`);
    const j = await res.json();
    if (!j || typeof j.entries !== 'object') throw new Error('game-atlas.json の形式が違います');
    for (const [id, e] of Object.entries(j.entries as Record<string, AtlasEntry>)) {
      if (!validEntry(e)) { console.warn('対応表の項目を読み飛ばしました', id); continue; }
      this.entries[id] = { ...e, base: baseUrl.href };
    }
    // 図鑑側の atlas.json：このサイトと同じ場所（オリジン）に公開されたものだけを読む。認証が必要な図鑑は読まない
    if (overrideUrl) {
      try {
        const url = new URL(overrideUrl, location.href);
        if (url.origin !== location.origin) throw new Error('別のサイトの atlas.json は読みません（公開済みの同じサイトの資産だけ）');
        const r = await fetch(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const o = await r.json();
        const list: [string, any][] = Array.isArray(o) ? o.map((x: any) => [x?.id, x]) : Object.entries(o?.entries ?? o ?? {});
        let n = 0;
        for (const [id, x] of list) {
          const model = x?.model ?? x?.glb ?? x?.url;
          if (typeof id !== 'string' || typeof model !== 'string') continue;
          const resolved = new URL(model, url);
          if (resolved.origin !== location.origin) continue;
          this.entries[id] = { ...(this.entries[id] ?? { name: typeof x.name === 'string' ? x.name : id, kind: 'animal' }), model: resolved.href, status: 'official', source: `図鑑 atlas.json（${url.pathname}）`, base: url.href };
          n++;
        }
        this.official = `${url.pathname}（${n}件）`;
      } catch (e) { console.warn('図鑑の atlas.json を読めませんでした', e); this.official = `読めませんでした：${(e as Error).message}`; }
    }
  }



  /** ID のモデル（クローン）。heightM に大きさをそろえ、正面を +Z に向ける。 */
  async model(id: string, heightM: number): Promise<THREE.Object3D> {
    const e = this.entries[id];
    let proto: Promise<THREE.Object3D>;
    if (e?.model) {
      const url = new URL(e.model, e.base ?? new URL(this.base, location.href)).href;
      if (!cache.has(url)) cache.set(url, loader.loadAsync(url).then(g => { const s = g.scene; s.userData.atlasId = id; s.userData.animations = g.animations; return s; }));
      // 読み込みに失敗したら仮モデルにし、失敗したことを記録する（画面の説明に「仮モデル」と出る）
      proto = cache.get(url)!.catch(err => { console.warn('モデルを読めませんでした', id, url, err); const ph = placeholder(id); ph.userData.loadError = String(err?.message ?? err); return ph; });
    } else {
      const key = 'ph:' + id;
      if (!cache.has(key)) cache.set(key, Promise.resolve(placeholder(id)));
      proto = cache.get(key)!;
    }
    const src = await proto;
    const obj = skeletonClone(src);
    // 大きさを実在の大きさにそろえる（図鑑のモデルは見た目の比率が違うので、全体の高さで合わせる）
    const box = new THREE.Box3().setFromObject(obj);
    const h = Math.max(1e-3, box.max.y - box.min.y);
    const wrap = new THREE.Group();
    obj.scale.multiplyScalar(heightM / h);
    obj.position.y = -box.min.y * heightM / h;
    wrap.add(obj);
    wrap.userData = { atlasId: id, placeholder: !!src.userData.placeholder, animations: src.userData.animations ?? [] };
    obj.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = false; m.frustumCulled = true; } });
    return wrap;
  }
}

function validEntry(e: unknown): e is AtlasEntry {
  const x = e as AtlasEntry;
  return !!x && typeof x.name === 'string' && typeof x.kind === 'string' && (x.model === null || typeof x.model === 'string')
    && ['official', 'placeholder', 'candidate', 'design-approved'].includes(x.status) && (x.heightM === undefined || (typeof x.heightM === 'number' && x.heightM > 0));
}

// ---------- 仮モデル（図鑑の造形基準に合わせた簡単な形） ----------
const mats = new Map<number, THREE.MeshLambertMaterial>();
const mat = (c: number) => { if (!mats.has(c)) mats.set(c, new THREE.MeshLambertMaterial({ color: c, flatShading: true })); return mats.get(c)!; };
const INK = 0x211922, SPARK = 0xfffefa, CREAM = 0xfff1d6, EAR_IN = 0xfa9f8f, FOOT = 0x302735;

function ball(g: THREE.Group, c: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, detail = 1) {
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1, detail), mat(c));
  m.position.set(x, y, z); m.scale.set(rx, ry, rz); g.add(m); return m;
}
function cone(g: THREE.Group, c: number, x: number, y: number, z: number, r: number, h: number, rotX = 0, rotZ = 0) {
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6), mat(c)); m.position.set(x, y, z); m.rotation.set(rotX, 0, rotZ); g.add(m); return m;
}
/** 図鑑共通の目：黒い縦長の楕円体（縦横比1.21）と左上の白い光点 */
function eyes(g: THREE.Group, x: number, y: number, z: number, r: number) {
  for (const s of [-1, 1]) {
    ball(g, INK, s * x, y, z, r, r * 1.21, r * 0.8);
    ball(g, SPARK, s * x - r * 0.25, y + r * 0.45, z + r * 0.6, r * 0.32, r * 0.32, r * 0.32, 0);
  }
}
function legs(g: THREE.Group, c: number, w: number, d: number, h: number, r: number) {
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    ball(g, c, sx * w, h * 0.55, sz * d, r, h * 0.55, r);
    ball(g, FOOT, sx * w, r * 0.6, sz * d, r * 1.08, r * 0.6, r * 1.15);
  }
}

export function placeholder(id: string): THREE.Object3D {
  const g = new THREE.Group();
  if (id === 'HERO') return hero();
  if (id === 'A00003') { // シカ：茶色、白い尻、細い脚、小さな角
    const body = 0xa8683a;
    legs(g, body, 0.17, 0.3, 0.55, 0.06);
    ball(g, body, 0, 0.72, 0, 0.26, 0.24, 0.45);
    ball(g, CREAM, 0, 0.68, -0.42, 0.1, 0.12, 0.06);
    ball(g, body, 0, 0.95, 0.38, 0.11, 0.24, 0.11);
    ball(g, body, 0, 1.12, 0.5, 0.17, 0.15, 0.17);
    ball(g, CREAM, 0, 1.06, 0.66, 0.09, 0.07, 0.08);
    ball(g, INK, 0, 1.09, 0.73, 0.025, 0.02, 0.02, 0);
    eyes(g, 0.085, 1.16, 0.64, 0.028);
    for (const s of [-1, 1]) { const e = ball(g, body, s * 0.17, 1.22, 0.46, 0.09, 0.04, 0.05); e.rotation.z = s * 0.4; ball(g, EAR_IN, s * 0.17, 1.22, 0.49, 0.06, 0.025, 0.02); cone(g, 0x6b4a2e, s * 0.07, 1.33, 0.46, 0.025, 0.18, 0, -s * 0.3); }
  } else if (id === 'A00025') { // ウサギ：灰褐色、長い耳、白い尾
    const body = 0xb49a7e;
    ball(g, body, 0, 0.3, -0.02, 0.28, 0.27, 0.34);
    ball(g, CREAM, 0, 0.28, -0.34, 0.1, 0.1, 0.08);
    ball(g, body, 0, 0.55, 0.22, 0.22, 0.2, 0.2);
    ball(g, CREAM, 0, 0.5, 0.39, 0.1, 0.07, 0.06);
    ball(g, 0xe58c8c, 0, 0.53, 0.44, 0.022, 0.016, 0.016, 0);
    eyes(g, 0.11, 0.6, 0.37, 0.032);
    for (const s of [-1, 1]) { ball(g, body, s * 0.08, 0.85, 0.16, 0.06, 0.24, 0.035); ball(g, EAR_IN, s * 0.08, 0.86, 0.19, 0.035, 0.18, 0.012); ball(g, FOOT, s * 0.14, 0.05, 0.18, 0.07, 0.05, 0.1); ball(g, body, s * 0.16, 0.1, -0.12, 0.09, 0.09, 0.17); }
  } else if (id === 'A00042') { // イノシシ：こげ茶、鼻づら、牙、背中のたてがみ
    const body = 0x5a4636;
    legs(g, 0x463427, 0.2, 0.32, 0.35, 0.08);
    ball(g, body, 0, 0.6, 0, 0.34, 0.32, 0.52);
    for (let i = 0; i < 5; i++) cone(g, 0x3b2c22, 0, 0.9 - Math.abs(i - 2) * 0.03, 0.3 - i * 0.15, 0.05, 0.14);
    ball(g, body, 0, 0.62, 0.5, 0.26, 0.24, 0.24);
    ball(g, 0x8a6c5a, 0, 0.56, 0.74, 0.12, 0.1, 0.1);
    ball(g, 0xd59a8a, 0, 0.56, 0.84, 0.08, 0.07, 0.03, 0);
    for (const s of [-1, 1]) { cone(g, CREAM, s * 0.1, 0.52, 0.76, 0.02, 0.1, 0, s * 0.6); ball(g, body, s * 0.17, 0.84, 0.48, 0.08, 0.08, 0.04); }
    eyes(g, 0.12, 0.7, 0.66, 0.03);
  } else { // 不明な ID：灰色の箱に目（図鑑のモデル待ち）
    ball(g, 0xb0aaa0, 0, 0.5, 0, 0.4, 0.4, 0.4); eyes(g, 0.13, 0.55, 0.35, 0.04);
  }
  g.userData.placeholder = true;
  return g;
}

/** 角の丸い箱（主人公の積み木のような顔・体に使う） */
function rbox(g: THREE.Object3D, c: number, x: number, y: number, z: number, w: number, h: number, d: number, round = 0.25) {
  const geo = new THREE.BoxGeometry(1, 1, 1, 3, 3, 3);
  const p = geo.attributes.position as THREE.BufferAttribute, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const q = v.clone().multiplyScalar(2); // −1〜1
    const n = q.clone().normalize();
    const k = round;
    v.set(THREE.MathUtils.lerp(q.x, n.x * 1.15, k * Math.abs(q.y * q.z)), THREE.MathUtils.lerp(q.y, n.y * 1.15, k * Math.abs(q.x * q.z)), THREE.MathUtils.lerp(q.z, n.z * 1.15, k * Math.abs(q.x * q.y))).multiplyScalar(0.5);
    p.setXYZ(i, v.x * w, v.y * h, v.z * d);
  }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat(c)); m.position.set(x, y, z); g.add(m); return m;
}

/**
 * 主人公（ユーザー承認の「主人公キャラクターデザイン案（C案ベース）」docs/visual/hero-design-c.png）。
 * G1 は「何も持たない人間」の始まりなので、成長と時代の変化の「原始時代（布・毛皮）」の服装で再現している。
 * 茶色のはねた髪、積み木のような大きな頭、黒い縦長の目、片方の肩を出した茶色の布の服（すそはぎざぎざ・腰ひもの結び目）、はだし。
 * ゲーム側でデザイン画から作った暫定のモデルで、図鑑側の正式な主人公GLBが届けば HERO の対応表を差し替える。
 */
function hero(): THREE.Object3D {
  const g = new THREE.Group();
  const skin = 0xf3c9a4, hair = 0x7a4a2a, hairDark = 0x5e3820, cloth = 0x9a6a3e, clothDark = 0x7a5230, belt = 0x6a4428;
  const body = new THREE.Group(); body.name = 'body'; g.add(body);
  // 胴と服
  rbox(body, skin, 0, 0.7, 0, 0.36, 0.34, 0.24, 0.5);
  rbox(body, cloth, 0, 0.64, 0, 0.4, 0.32, 0.28, 0.5);
  for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; const c = cone(body, i % 2 ? clothDark : cloth, Math.sin(a) * 0.17, 0.47, Math.cos(a) * 0.12, 0.06, 0.1, Math.PI, 0); c.rotation.y = a; }
  const strap = rbox(body, cloth, 0.07, 0.84, 0.0, 0.1, 0.24, 0.29, 0.5); strap.rotation.z = -0.5; // 左肩から右わきへ
  rbox(body, belt, 0, 0.6, 0, 0.42, 0.05, 0.3, 0.5);
  rbox(body, belt, 0.06, 0.58, 0.155, 0.07, 0.06, 0.03, 0.5); rbox(body, belt, 0.08, 0.52, 0.155, 0.03, 0.08, 0.02, 0.3);
  // 頭（体と同じくらい大きい）
  const head = new THREE.Group(); head.name = 'head'; head.position.y = 1.24; head.scale.setScalar(1.22); body.add(head);
  rbox(head, skin, 0, 0, 0, 0.58, 0.52, 0.5, 0.55);
  for (const s of [-1, 1]) rbox(head, skin, s * 0.3, -0.02, 0, 0.06, 0.12, 0.1, 0.6); // 耳
  // 目：黒い縦長（図鑑の目と同じ縦横比 1.21 よりやや縦長のデザイン画に合わせる）と白い光点
  for (const s of [-1, 1]) { ball(head, INK, s * 0.12, -0.02, 0.25, 0.035, 0.065, 0.02); ball(head, SPARK, s * 0.12 - 0.012, 0.02, 0.268, 0.011, 0.011, 0.006, 0); }
  ball(head, 0xf6aaa0, -0.2, -0.1, 0.235, 0.045, 0.025, 0.01, 0); ball(head, 0xf6aaa0, 0.2, -0.1, 0.235, 0.045, 0.025, 0.01, 0);
  // 髪：頭を包む帽子状＋はねた房
  rbox(head, hair, 0, 0.13, -0.03, 0.62, 0.32, 0.56, 0.6);
  rbox(head, hair, 0, -0.02, -0.18, 0.6, 0.42, 0.22, 0.5);
  for (const [x, z, h] of [[-0.2, 0.22, 0.14], [-0.06, 0.25, 0.16], [0.08, 0.25, 0.15], [0.21, 0.22, 0.13]]) { const c = cone(head, hair, x, 0.13, z, 0.07, h, Math.PI, 0); c.rotation.x = Math.PI - 0.35; }
  for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; const c = cone(head, i % 3 ? hair : hairDark, Math.sin(a) * 0.22, 0.3, Math.cos(a) * 0.2 - 0.03, 0.08, 0.2); c.rotation.set(Math.cos(a) * 0.7, 0, -Math.sin(a) * 0.7); }
  for (let i = 0; i < 4; i++) { const c = cone(head, hair, (i - 1.5) * 0.14, -0.12, -0.28, 0.07, 0.18, Math.PI, 0); c.rotation.x = Math.PI + 0.4; }
  // 腕と脚（短く角の丸い形）、はだし
  for (const s of [-1, 1]) {
    const arm = new THREE.Group(); arm.name = s < 0 ? 'armL' : 'armR'; arm.position.set(s * 0.25, 0.82, 0); body.add(arm);
    rbox(arm, skin, 0, -0.13, 0, 0.11, 0.3, 0.12, 0.6);
    const leg = new THREE.Group(); leg.name = s < 0 ? 'legL' : 'legR'; leg.position.set(s * 0.1, 0.46, 0); body.add(leg);
    rbox(leg, skin, 0, -0.2, 0, 0.14, 0.4, 0.15, 0.5);
    rbox(leg, skin, 0, -0.42, 0.03, 0.15, 0.06, 0.2, 0.6);
  }
  g.userData.placeholder = true; // 正式データ（HERO_C_primitive.glb）が読めない時だけ使う代わりの形
  g.userData.designRef = 'docs/visual/hero-design-c.png';
  return g;
}
