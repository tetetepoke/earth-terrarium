// 地図の記録（G2-1）：家・目印・探索した範囲。描画は map-view.ts。セーブに入る。
// 地形は地球シミュレーターが作った地域（Region）そのものを使い、地図用の別の地形は作らない。

export type PinIcon = '📍' | '⭐' | '🦌' | '🫐' | '🪨' | '💧' | '⚠️';
export const PIN_ICONS: PinIcon[] = ['📍', '⭐', '🦌', '🫐', '🪨', '💧', '⚠️'];
export interface Pin { id: number; x: number; z: number; icon: PinIcon }
export interface Home { x: number; z: number; /** 建てた家（小屋）の id。場所だけのときは無し */ placedId?: number }

/** 探索の記録の細かさ：地域を 256×256 のます目に分ける（1 ます＝地域の幅 ÷ 256、約 300 m） */
export const FOG_N = 256;
/** 歩いた所のまわり、この半径 m を「探索した」とする */
export const REVEAL_R = 220;

export class MapState {
  home: Home | null = null;
  pins: Pin[] = [];
  explored = new Uint8Array(FOG_N * FOG_N);
  private nextPin = 1;
  /** 探索した範囲が変わった回数（描き直しの合図） */
  rev = 0;
  constructor(readonly extent: number) {}

  private cellOf(x: number, z: number) {
    const s = (2 * this.extent) / FOG_N;
    return [Math.floor((x + this.extent) / s), Math.floor((z + this.extent) / s)] as const;
  }
  /** (x, z) のまわり r m を探索済みにする。新しく増えたますの数を返す */
  reveal(x: number, z: number, r = REVEAL_R): number {
    const s = (2 * this.extent) / FOG_N, [ci, cj] = this.cellOf(x, z), k = Math.ceil(r / s);
    let added = 0;
    for (let j = cj - k; j <= cj + k; j++) for (let i = ci - k; i <= ci + k; i++) {
      if (i < 0 || j < 0 || i >= FOG_N || j >= FOG_N) continue;
      const cx = (i + 0.5) * s - this.extent, cz = (j + 0.5) * s - this.extent;
      if (Math.hypot(cx - x, cz - z) > r + s * 0.71) continue;
      const n = j * FOG_N + i; if (!this.explored[n]) { this.explored[n] = 1; added++; }
    }
    if (added) this.rev++;
    return added;
  }
  isExplored(x: number, z: number) { const [i, j] = this.cellOf(x, z); return i >= 0 && j >= 0 && i < FOG_N && j < FOG_N && !!this.explored[j * FOG_N + i]; }
  exploredCount() { let n = 0; for (const v of this.explored) n += v; return n; }

  addPin(x: number, z: number, icon: PinIcon = '📍'): Pin { const p = { id: this.nextPin++, x, z, icon }; this.pins.push(p); return p; }
  removePin(id: number) { this.pins = this.pins.filter(p => p.id !== id); }
  setHome(x: number, z: number, placedId?: number) { this.home = placedId === undefined ? { x, z } : { x, z, placedId }; }

  /** 家への直線の向きと距離。dir は北から時計回りのラジアン（地図の上が北、x 東・z 南） */
  homeVector(x: number, z: number) {
    if (!this.home) return null;
    const dx = this.home.x - x, dz = this.home.z - z;
    return { dist: Math.hypot(dx, dz), dir: Math.atan2(dx, -dz) };
  }

  save() { return { v: 1, home: this.home, pins: this.pins, nextPin: this.nextPin, explored: packBits(this.explored) }; }
  load(s: unknown) {
    const d = s as Partial<ReturnType<MapState['save']>> | undefined;
    if (!d || d.v !== 1) return;
    const ok = (p: { x: number; z: number } | null | undefined) => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);
    this.home = ok(d.home) ? d.home! : null;
    this.pins = (d.pins ?? []).filter(p => ok(p) && PIN_ICONS.includes(p.icon));
    this.nextPin = Math.max(d.nextPin ?? 1, ...this.pins.map(p => p.id + 1));
    if (typeof d.explored === 'string') { const b = unpackBits(d.explored, FOG_N * FOG_N); if (b) this.explored = b; }
    this.rev++;
  }
}

/** 0/1 の並びを 8 個ずつ 1 バイトにまとめて base64 にする（256×256 → 約 11 KB の文字） */
export function packBits(a: Uint8Array): string {
  const out = new Uint8Array(Math.ceil(a.length / 8));
  for (let i = 0; i < a.length; i++) if (a[i]) out[i >> 3] |= 1 << (i & 7);
  let s = ''; for (let i = 0; i < out.length; i += 4096) s += String.fromCharCode(...out.subarray(i, i + 4096));
  return btoa(s);
}
export function unpackBits(b64: string, n: number): Uint8Array | null {
  try {
    const s = atob(b64); if (s.length * 8 < n) return null;
    const a = new Uint8Array(n);
    for (let i = 0; i < n; i++) a[i] = (s.charCodeAt(i >> 3) >> (i & 7)) & 1;
    return a;
  } catch { return null; }
}
