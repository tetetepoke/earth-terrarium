// 図鑑とゲームの3Dモデルの共通化（Phase G1）。
// - 対応表 public/play/atlas/game-atlas.json のキーは立体図鑑の共通ID（A00003 など）。ゲームは ID でモデルを頼むだけ
// - GLB は必要になった時に1回だけ読み込む（遅延読み込み・キャッシュ）。起動時に図鑑全体は読まない
// - GLB が無い ID は、図鑑の造形基準（ローポリ・フラット・頂点カラー・黒い縦長の目と白い光点・口元クリーム色）に合わせた仮モデルを作り、
//   userData.placeholder = true を付ける。図鑑に GLB が追加されれば対応表を書き換えるだけで差し替わる
// - ?atlas=URL で図鑑側の atlas.json（{ entries: { ID: { model | glb | url } } } か [{ id, glb }]）を読むと、そちらが優先される
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { clothingIcon } from './gear';
import { nodeGeometry } from './node-geo';
import { ITEMS, type ItemId } from './data';
import { speciesById, PLANT_CATALOG, PLANT_FOODS, type SpeciesDef } from './catalog';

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
  if (id.startsWith('G1-') || id.startsWith('G3-')) return itemPlaceholder(id);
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
  } else if (speciesById(id)) { // 動物カタログの種：体のつくり（body）と色から共通の形で作る
    generic(g, speciesById(id)!);
  } else { // 不明な ID：灰色の箱に目（図鑑のモデル待ち）
    ball(g, 0xb0aaa0, 0, 0.5, 0, 0.4, 0.4, 0.4); eyes(g, 0.13, 0.55, 0.35, 0.04);
  }
  g.userData.placeholder = true;
  return g;
}

const hex = (c: string | undefined, d: number) => c ? parseInt(c.replace('#', ''), 16) : d;

/**
 * 動物カタログの種の仮モデル（図鑑のGLBが届くまで）。体のつくり body ごとの共通の形に、カタログの色（体・腹）を塗る。
 * 大きさは atlas.model が肩の高さに合わせるので、ここでは形の比率だけを決める。正面は +Z。
 */
function generic(g: THREE.Group, sp: SpeciesDef) {
  const c = hex(sp.color[0], 0xa89070), c2 = hex(sp.color[1], CREAM);
  const quad = (o: { leg: number; body: [number, number, number]; neck: number; head: number; snout: number; ears: 'up' | 'round' | 'long' | 'none'; tail: number; horn?: boolean; trunk?: boolean; mane?: boolean }) => {
    const L = o.leg, [bw, bh, bl] = o.body, y = L + bh * 0.8;
    legs(g, c, bw * 0.6, bl * 0.65, L + bh * 0.3, Math.max(0.05, bw * 0.28));
    ball(g, c, 0, y, 0, bw, bh, bl);
    ball(g, c2, 0, y - bh * 0.45, 0, bw * 0.75, bh * 0.5, bl * 0.75);
    const hy = y + o.neck, hz = bl * 0.95 + o.head * 0.4;
    if (o.neck > 0.15) ball(g, c, 0, y + o.neck * 0.5, bl * 0.85, o.head * 0.45, o.neck * 0.6, o.head * 0.45);
    if (o.mane) ball(g, c2, 0, hy, hz - o.head * 0.3, o.head * 1.35, o.head * 1.3, o.head * 1.1);
    ball(g, c, 0, hy, hz, o.head, o.head * 0.95, o.head);
    ball(g, CREAM, 0, hy - o.head * 0.3, hz + o.head * 0.7, o.head * 0.45, o.head * 0.35, o.snout);
    ball(g, INK, 0, hy - o.head * 0.15, hz + o.head * 0.62 + o.snout * 0.9, o.head * 0.12, o.head * 0.09, o.head * 0.08, 0);
    eyes(g, o.head * 0.42, hy + o.head * 0.15, hz + o.head * 0.78, o.head * 0.14);
    for (const s of [-1, 1]) {
      if (o.ears === 'up') { cone(g, c, s * o.head * 0.55, hy + o.head * 0.95, hz - o.head * 0.1, o.head * 0.28, o.head * 0.6, 0, -s * 0.25); }
      if (o.ears === 'round') { ball(g, c, s * o.head * 0.7, hy + o.head * 0.75, hz - o.head * 0.15, o.head * 0.28, o.head * 0.28, o.head * 0.12); ball(g, EAR_IN, s * o.head * 0.7, hy + o.head * 0.75, hz - o.head * 0.08, o.head * 0.17, o.head * 0.17, o.head * 0.05); }
      if (o.ears === 'long') { ball(g, c, s * o.head * 0.35, hy + o.head * 1.3, hz - o.head * 0.2, o.head * 0.22, o.head * 0.8, o.head * 0.12); ball(g, EAR_IN, s * o.head * 0.35, hy + o.head * 1.3, hz - o.head * 0.13, o.head * 0.13, o.head * 0.6, o.head * 0.05); }
      if (o.horn) cone(g, 0x6b4a2e, s * o.head * 0.35, hy + o.head * 1.1, hz - o.head * 0.1, o.head * 0.1, o.head * 0.9, 0, -s * 0.2);
    }
    if (o.trunk) { const t = ball(g, c, 0, hy - o.head * 0.9, hz + o.head * 1.0, o.head * 0.22, o.head * 1.0, o.head * 0.22); t.rotation.x = 0.25; for (const s of [-1, 1]) ball(g, c, s * o.head * 1.0, hy, hz - o.head * 0.3, o.head * 0.1, o.head * 0.9, o.head * 0.7); }
    if (o.tail > 0) { const t = ball(g, c, 0, y + bh * 0.2, -bl * 1.05 - o.tail * 0.4, bw * 0.15, bw * 0.15, o.tail); t.rotation.x = -0.5; }
  };
  switch (sp.body) {
    case 'deer': quad({ leg: 0.55, body: [0.22, 0.22, 0.45], neck: 0.35, head: 0.15, snout: 0.09, ears: 'up', tail: 0.06, horn: sp.massKg > 20 }); break;
    case 'horse': quad({ leg: 0.65, body: [0.25, 0.26, 0.55], neck: 0.45, head: 0.15, snout: 0.15, ears: 'up', tail: 0.35, mane: false }); break;
    case 'tall': quad({ leg: 1.0, body: [0.25, 0.27, 0.48], neck: sp.massKg > 600 ? 1.4 : 0.5, head: 0.15, snout: 0.12, ears: 'up', tail: 0.3, horn: true }); break;
    case 'big': quad({ leg: 0.6, body: [0.5, 0.45, 0.7], neck: 0.1, head: 0.35, snout: 0.15, ears: sp.id === 'elephant' ? 'none' : 'round', tail: 0.2, trunk: sp.id === 'elephant' }); break;
    case 'pig': quad({ leg: 0.25, body: [0.3, 0.28, 0.5], neck: 0.05, head: 0.24, snout: 0.2, ears: 'up', tail: 0.08 }); break;
    case 'cat': quad({ leg: 0.35, body: [0.22, 0.2, 0.48], neck: 0.15, head: 0.2, snout: 0.07, ears: 'round', tail: 0.45, mane: sp.id === 'lion' }); break;
    case 'dog': case 'fox': quad({ leg: 0.38, body: [0.2, 0.2, 0.42], neck: 0.18, head: 0.17, snout: 0.15, ears: 'up', tail: 0.35 }); break;
    case 'bear': quad({ leg: 0.3, body: [0.42, 0.4, 0.55], neck: 0.1, head: 0.28, snout: 0.12, ears: 'round', tail: 0.05 }); break;
    case 'weasel': quad({ leg: 0.12, body: [0.18, 0.15, 0.48], neck: 0.05, head: 0.16, snout: 0.08, ears: 'round', tail: 0.3 }); break;
    case 'rabbit': quad({ leg: 0.08, body: [0.25, 0.25, 0.3], neck: 0.15, head: 0.2, snout: 0.06, ears: 'long', tail: 0.06 }); break;
    case 'small': quad({ leg: 0.06, body: [0.25, 0.22, 0.35], neck: 0.1, head: 0.2, snout: 0.07, ears: 'round', tail: 0.25 }); break;
    case 'kangaroo': quad({ leg: 0.25, body: [0.22, 0.35, 0.3], neck: 0.4, head: 0.14, snout: 0.1, ears: 'long', tail: 0.5 }); break;
    case 'turtle': { ball(g, c, 0, 0.3, 0, 0.5, 0.3, 0.6); ball(g, c2, 0, 0.12, 0, 0.45, 0.1, 0.55); ball(g, c2, 0, 0.25, 0.65, 0.18, 0.16, 0.2); eyes(g, 0.08, 0.3, 0.8, 0.035); for (const sx of [-1, 1]) for (const sz of [-1, 1]) ball(g, c2, sx * 0.4, 0.08, sz * 0.4, 0.1, 0.08, 0.12); break; }
    case 'reptile': case 'snake': { const n = sp.body === 'snake' ? 6 : 3; for (let i = 0; i < n; i++) ball(g, c, Math.sin(i) * 0.1, 0.15, 0.3 - i * 0.35, 0.2 - i * 0.02, 0.13, 0.25); ball(g, c, 0, 0.18, 0.55, 0.18, 0.13, 0.25); ball(g, c2, 0, 0.08, 0.1, 0.18, 0.05, 0.5); eyes(g, 0.1, 0.27, 0.7, 0.035); if (sp.body === 'reptile') for (const sx of [-1, 1]) for (const sz of [-1, 1]) ball(g, c, sx * 0.25, 0.06, sz * 0.25 + 0.1, 0.07, 0.07, 0.09); break; }
    case 'amph': { ball(g, c, 0, 0.3, 0, 0.45, 0.3, 0.45); ball(g, c2, 0, 0.18, 0.15, 0.35, 0.15, 0.3); eyes(g, 0.2, 0.58, 0.3, 0.08); for (const s of [-1, 1]) { ball(g, c, s * 0.42, 0.12, -0.2, 0.18, 0.12, 0.3); ball(g, c, s * 0.25, 0.1, 0.35, 0.1, 0.1, 0.12); } break; }
    case 'primate': { legs(g, c, 0.16, 0.2, 0.35, 0.08); ball(g, c, 0, 0.55, 0, 0.26, 0.3, 0.32); ball(g, c2, 0, 0.5, 0.12, 0.18, 0.2, 0.2); ball(g, c, 0, 0.92, 0.25, 0.22, 0.21, 0.2); ball(g, c2, 0, 0.88, 0.4, 0.15, 0.13, 0.07); eyes(g, 0.08, 0.94, 0.43, 0.035); for (const s of [-1, 1]) ball(g, c2, s * 0.22, 0.95, 0.24, 0.07, 0.08, 0.04); if (sp.id !== 'gorilla') { const t = ball(g, c, 0, 0.6, -0.5, 0.05, 0.05, 0.3); t.rotation.x = -0.7; } break; }
    case 'bird': { const leg = sp.heightM > 0.8 ? 0.55 : 0.2; for (const s of [-1, 1]) { ball(g, 0x7a6048, s * 0.1, leg * 0.5, 0, 0.025, leg * 0.5, 0.025); ball(g, 0x7a6048, s * 0.1, 0.02, 0.05, 0.05, 0.02, 0.08); } ball(g, c, 0, leg + 0.2, 0, 0.22, 0.2, 0.3); ball(g, c2, 0, leg + 0.15, 0.08, 0.16, 0.14, 0.2); const nk = sp.heightM > 0.8 ? 0.4 : 0.15; ball(g, c, 0, leg + 0.25 + nk * 0.5, 0.25, 0.06, nk * 0.6, 0.06); ball(g, c, 0, leg + 0.3 + nk, 0.3, 0.13, 0.13, 0.13); cone(g, 0xe0b040, 0, leg + 0.28 + nk, 0.48, 0.045, 0.16, Math.PI / 2); eyes(g, 0.07, leg + 0.33 + nk, 0.4, 0.03); const t = ball(g, c, 0, leg + 0.22, -0.35, 0.14, 0.05, 0.18); t.rotation.x = 0.4; break; }
    default: ball(g, c, 0, 0.5, 0, 0.4, 0.4, 0.4); ball(g, c2, 0, 0.35, 0.2, 0.3, 0.2, 0.2); eyes(g, 0.13, 0.55, 0.35, 0.04);
  }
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

// ---------- 持ち物の仮モデル（図鑑の食材・素材・道具の GLB が届くまで。同じ ID の GLB が対応表に入れば自動で差し替わる） ----------
function cyl(g: THREE.Group, c: number, x: number, y: number, z: number, r0: number, r1: number, h: number, rx = 0, rz = 0, seg = 6) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, seg), mat(c)); m.position.set(x, y, z); m.rotation.set(rx, 0, rz); g.add(m); return m;
}
function box(g: THREE.Group, c: number, x: number, y: number, z: number, w: number, h: number, d: number, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(c)); m.position.set(x, y, z); m.rotation.set(0, ry, rz); g.add(m); return m;
}
export function itemPlaceholder(id: string): THREE.Object3D {
  const plant = PLANT_CATALOG.find(p => p.id === id);
  if (plant || id === 'G1-R001') { const m = new THREE.Mesh(plant ? nodeGeometry(plant.form, plant) : nodeGeometry('boulder'), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })); const g = new THREE.Group(); g.add(m); g.userData.placeholder = true; return g; }
  if (id.startsWith('G1-A')) { const it = Object.values(ITEMS).find(x => x.atlasId === id); if (it) return clothingIcon(it.id as ItemId); }
  // 植物の食材（G3-F…）と、その焼いた物（…C）：植物カタログの実の色で、小さな山（焼いた物は平たい石の上で焦げ色）
  const food = PLANT_FOODS.find(f => f.id === id || f.id + 'C' === id);
  if (food) {
    const g = new THREE.Group(), cooked = id.endsWith('C');
    const pl = PLANT_CATALOG.find(p => p.parts.some(x => x.item === food.item));
    let c = hex(pl?.colors.fruit ?? undefined, 0xb08a58);
    if (cooked) { c = new THREE.Color(c).multiplyScalar(0.6).getHex(); ball(g, 0x8a847a, 0, 0.05, 0, 0.45, 0.06, 0.38, 0); }
    const big = food.massKg >= 0.25;
    for (let i = 0; i < (big ? 1 : 6); i++) ball(g, c, big ? 0 : Math.cos(i * 1.1) * 0.15 * (i ? 1 : 0), (cooked ? 0.1 : 0) + (big ? 0.22 : 0.12 + (i % 3) * 0.06), big ? 0 : Math.sin(i * 1.1) * 0.15 * (i ? 1 : 0), big ? 0.32 : 0.11, big ? 0.2 : 0.1, big ? 0.22 : 0.11, 1);
    g.userData.placeholder = true; return g;
  }
  const g = new THREE.Group();
  const WOOD = 0x8a6038, DRY = 0xb08a58, CORD = 0xc9b07a, STONE = 0x9c968c, FLINT = 0x4a5a78;
  switch (id) {
    case 'G1-M001': { const r = ball(g, STONE, 0, 0.32, 0, 0.42, 0.3, 0.36, 0); r.rotation.y = 0.5; ball(g, 0xb4aea4, -0.12, 0.5, 0.1, 0.16, 0.08, 0.12, 0); break; } // 石
    case 'G1-M002': { const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.4, 0), mat(FLINT)); m.scale.set(1, 0.75, 0.8); m.position.y = 0.3; g.add(m); const h = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), mat(0x7f92b4)); h.position.set(0.12, 0.45, 0.15); g.add(h); break; } // チャート
    case 'G1-M003': { const geo = new THREE.ConeGeometry(0.22, 0.75, 3); geo.scale(1, 1, 0.25); const m = new THREE.Mesh(geo, mat(0x5b6d90)); m.position.y = 0.38; m.rotation.z = 0.15; g.add(m); break; } // 石の刃
    case 'G1-M004': { cyl(g, 0x6d5a35, 0, 0.4, 0, 0.05, 0.07, 0.9, 0, 0.5); for (const [x, y] of [[0.22, 0.62], [-0.05, 0.45], [0.32, 0.8]]) ball(g, 0x5aa04a, x, y, 0.05, 0.13, 0.06, 0.09, 0); cyl(g, 0x6d5a35, 0.12, 0.55, 0, 0.025, 0.03, 0.35, 0, -0.6); break; } // 生木の枝
    case 'G1-M005': { cyl(g, DRY, 0, 0.4, 0, 0.05, 0.065, 0.9, 0, 0.55); cyl(g, DRY, 0.15, 0.6, 0, 0.025, 0.03, 0.3, 0, -0.4); break; } // 枯れ枝
    case 'G1-M006': { for (let i = 0; i < 7; i++) cyl(g, 0x7cae58, (i - 3) * 0.035, 0.42, (i % 2) * 0.03, 0.012, 0.012, 0.85, 0, (i - 3) * 0.05, 4); cyl(g, CORD, 0, 0.42, 0, 0.13, 0.13, 0.05, 0, 0, 8); break; } // 繊維
    case 'G1-M013': case 'G1-M014': { const L = id === 'G1-M013' ? 1.1 : 0.6; cyl(g, 0x8a6038, 0, 0.17, 0, 0.16, 0.16, L, 0, Math.PI / 2, 8); for (const s of [-1, 1]) cyl(g, 0xd9b47a, s * L / 2, 0.17, 0, 0.15, 0.15, 0.02, 0, Math.PI / 2, 8); break; } // 丸太
    case 'G1-M015': { const m = ball(g, 0x7a5536, 0, 0.2, 0, 0.45, 0.25, 0.4, 0); m.rotation.y = 0.4; ball(g, 0x5e4029, 0.12, 0.34, 0.05, 0.18, 0.1, 0.16, 0); break; } // 土
    case 'G1-T006': { cyl(g, WOOD, 0, 0.75, 0, 0.03, 0.035, 1.0, 0, 0); const b = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.28, 0.04), mat(0x8f8a80)); b.position.set(0, 0.14, 0); g.add(b); cyl(g, 0x8a6a45, 0, 0.3, 0, 0.04, 0.04, 0.06, 0, 0); break; } // 石のシャベル
    case 'G1-T005': { cyl(g, WOOD, 0, 0.55, 0, 0.035, 0.045, 1.1, 0, 0.08); const tip = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.18, 5), mat(0x3b2a1c)); tip.position.set(0.04, -0.03, 0); tip.rotation.z = Math.PI; g.add(tip); break; } // 掘り棒
    case 'G1-M007': { const t = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.05, 5, 12), mat(CORD)); t.rotation.x = Math.PI / 2; t.position.y = 0.06; g.add(t); const t2 = t.clone(); t2.position.y = 0.15; t2.scale.setScalar(0.85); g.add(t2); const t3 = t.clone(); t3.position.y = 0.24; t3.scale.setScalar(0.7); g.add(t3); break; } // ひも
    case 'G1-M008': { const geo = new THREE.CylinderGeometry(0.35, 0.35, 0.8, 8, 1, true, 0, Math.PI * 0.8); const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x7a5232, flatShading: true, side: THREE.DoubleSide })); m.rotation.z = Math.PI / 2; m.position.y = 0.3; g.add(m); break; } // 樹皮
    case 'G1-M009': { for (let i = 0; i < 9; i++) { const c = cone(g, i % 2 ? 0xd8bf72 : 0xc9aa5a, Math.cos(i) * 0.1, 0.4, Math.sin(i) * 0.1, 0.035, 0.85); c.rotation.z = Math.cos(i * 1.7) * 0.25; } cyl(g, 0x9a7a3a, 0, 0.32, 0, 0.12, 0.12, 0.06, 0, 0, 8); break; } // 枯れ草
    case 'G1-M010': { for (let i = 0; i < 5; i++) { const l = ball(g, [0xd9a040, 0xb5642c, 0xc98a2e][i % 3], Math.cos(i * 1.3) * 0.2, 0.05 + i * 0.05, Math.sin(i * 1.3) * 0.2, 0.22, 0.03, 0.13, 0); l.rotation.y = i; } break; } // 落ち葉
    case 'G1-M011': { const geo = new THREE.CircleGeometry(0.5, 9); const pos = geo.attributes.position as THREE.BufferAttribute; for (let i = 1; i < pos.count; i++) pos.setXY(i, pos.getX(i) * (0.8 + (i % 3) * 0.15), pos.getY(i) * (0.7 + (i % 2) * 0.2)); const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x9a6a40, flatShading: true, side: THREE.DoubleSide })); m.rotation.x = -Math.PI / 2.6; m.position.y = 0.32; g.add(m); ball(g, 0xd8b088, 0, 0.36, 0.08, 0.18, 0.02, 0.14, 0); break; } // 毛皮
    case 'G1-M012': { cyl(g, 0xf3ead8, 0, 0.3, 0, 0.05, 0.05, 0.6, 0, Math.PI / 2.3); for (const sx of [-1, 1]) { ball(g, 0xf3ead8, sx * 0.3, 0.37 - sx * 0.07, 0.05, 0.08, 0.08, 0.08, 0); ball(g, 0xf3ead8, sx * 0.3, 0.37 - sx * 0.07, -0.06, 0.08, 0.08, 0.08, 0); } break; } // 骨
    case 'G1-F001': { for (let i = 0; i < 7; i++) ball(g, i % 3 ? 0x3b4fa8 : 0x5266c4, Math.cos(i * 0.9) * 0.14 * (i ? 1 : 0), 0.18 + (i % 3) * 0.1, Math.sin(i * 0.9) * 0.14 * (i ? 1 : 0), 0.11, 0.11, 0.11, 1); ball(g, 0x4f9a4a, 0.05, 0.48, 0, 0.16, 0.03, 0.08, 0); break; } // ベリー
    case 'G1-F002': { ball(g, 0x9a6a3a, 0, 0.3, 0, 0.3, 0.27, 0.27, 1); for (let i = 0; i < 4; i++) { const r = ball(g, 0x7a5028, Math.cos(i * 1.6) * 0.18, 0.3 + Math.sin(i * 2.1) * 0.12, 0.2, 0.06, 0.02, 0.04, 0); r.rotation.z = i; } break; } // クルミ
    case 'G1-F003': case 'G1-F004': { const raw = id === 'G1-F003'; const meat = ball(g, raw ? 0xc0504a : 0x8a4a24, 0, 0.28, 0, 0.42, 0.22, 0.3, 1); meat.rotation.z = 0.15; ball(g, raw ? 0xf2d6cc : 0xb07040, -0.2, 0.38, 0.1, 0.16, 0.07, 0.12, 0); cyl(g, 0xf3ead8, 0.42, 0.33, 0, 0.05, 0.05, 0.35, 0, Math.PI / 2.2); ball(g, 0xf3ead8, 0.6, 0.38, 0, 0.08, 0.08, 0.08, 0); if (!raw) for (const x of [-0.15, 0.05]) box(g, 0x5a2e14, x, 0.48, 0, 0.04, 0.02, 0.4); break; } // 生肉・焼いた肉
    case 'G1-F005': case 'G1-T003': { const water = id === 'G1-F005'; box(g, 0x7a5232, 0, 0.18, 0, 0.6, 0.06, 0.45); for (const [x, z, w, d] of [[0.3, 0, 0.06, 0.45], [-0.3, 0, 0.06, 0.45], [0, 0.22, 0.6, 0.06], [0, -0.22, 0.6, 0.06]] as const) box(g, 0x6b4a2e, x, 0.32, z, w, 0.3, d); cyl(g, CORD, 0.3, 0.38, 0, 0.04, 0.04, 0.5, Math.PI / 2, 0, 5); if (water) box(g, 0x4aa3d8, 0, 0.4, 0, 0.54, 0.04, 0.4); break; } // 水・樹皮の入れ物
    case 'G1-T001': { cyl(g, WOOD, 0, 0.45, 0, 0.04, 0.05, 1.0, 0, 0.25); const h = ball(g, STONE, -0.1, 0.85, 0, 0.22, 0.13, 0.1, 0); h.rotation.z = 0.25; cyl(g, CORD, -0.12, 0.85, 0, 0.065, 0.065, 0.16, 0, 0.25, 6); break; } // 石斧
    case 'G1-T002': { cyl(g, WOOD, 0, 0.75, 0, 0.03, 0.035, 1.5, 0, 0); const tip = cone(g, 0x5b6d90, 0, 1.62, 0, 0.07, 0.28); tip.scale.z = 0.4; cyl(g, CORD, 0, 1.47, 0, 0.045, 0.045, 0.1, 0, 0, 6); break; } // 石槍
    case 'G1-T004': { box(g, DRY, 0, 0.05, 0, 0.7, 0.06, 0.16); cyl(g, DRY, 0.1, 0.45, 0, 0.025, 0.025, 0.8, 0, 0); ball(g, 0x3a2a20, 0.1, 0.09, 0, 0.04, 0.02, 0.04, 0); break; } // 火きり棒
    // 料理：木の葉の皿（共通）に盛る
    case 'G1-F006': { cyl(g, WOOD, 0, 0.32, 0, 0.025, 0.025, 1.0, 0, Math.PI / 2.2); for (const x of [-0.2, 0.08, 0.34]) { const m = ball(g, 0x8a4a24, x, 0.34, 0, 0.13, 0.11, 0.11, 0); m.rotation.y = x; } break; } // 肉の串焼き
    case 'G1-F007': case 'G1-F008': case 'G1-F009': case 'G1-F010': case 'G1-F011': case 'G1-F012': {
      const leaf = ball(g, 0x5a9a48, 0, 0.05, 0, 0.55, 0.04, 0.42, 0); leaf.rotation.y = 0.3;
      const meat = (x: number, z: number) => { const m = ball(g, 0x8a4a24, x, 0.2, z, 0.25, 0.13, 0.18, 1); m.rotation.y = x * 3; };
      const berries = (x: number, z: number, cooked: boolean) => { for (let i = 0; i < 5; i++) ball(g, cooked ? 0x4a2f6a : 0x3b4fa8, x + Math.cos(i * 1.3) * 0.08, 0.14 + (i % 2) * 0.05, z + Math.sin(i * 1.3) * 0.08, 0.06, 0.06, 0.06, 0); };
      const nuts = (x: number, z: number) => { for (let i = 0; i < 4; i++) ball(g, 0x8a5a2a, x + Math.cos(i * 1.6) * 0.09, 0.13, z + Math.sin(i * 1.6) * 0.09, 0.07, 0.06, 0.06, 0); };
      if (id === 'G1-F007') { meat(0, 0); berries(0.05, 0.02, true); }
      if (id === 'G1-F008') { meat(0, 0); for (let i = 0; i < 6; i++) ball(g, 0xc89a5a, Math.cos(i) * 0.15, 0.31, Math.sin(i) * 0.1, 0.035, 0.02, 0.035, 0); }
      if (id === 'G1-F009') { meat(-0.15, 0); berries(0.25, 0.15, true); nuts(0.25, -0.15); }
      if (id === 'G1-F010') { nuts(0, 0); nuts(0.12, 0.1); }
      if (id === 'G1-F011') { berries(0, 0, true); berries(0.12, 0.08, true); }
      if (id === 'G1-F012') { meat(-0.12, 0.05); berries(0.2, -0.05, true); nuts(0.05, -0.2); ball(g, 0x6a4a2a, 0.15, 0.2, 0.15, 0.12, 0.08, 0.1, 0); }
      break;
    }
    default: ball(g, 0xb0aaa0, 0, 0.3, 0, 0.3, 0.3, 0.3, 1);
  }
  g.userData.placeholder = true;
  return g;
}
