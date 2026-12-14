// G1 の地域（約 480 m 四方）の地形・水・資源。Three.js と DOM を使わない。
// 土台の環境（気温・降水・標高・傾斜・岩石）は科学エンジンのスナップショット（public/play/env-snapshot.json）から読む。
// 地域の細部（起伏・小川・池・木や石の位置）は種から決まるノイズで作った推定で、実際の地形の再現ではない（src/sim/regional.ts と同じ考え方）。
import { fbm, mulberry, hashStr } from './rng';

export interface EnvSnapshot {
  seed: string; elevation: number; slope: number; rock: string; rockId: number;
  surfaceTemperatureC: number; precipitationMmPerYear: number; soilWaterMm: number;
  cloud: number | null; windMs: number | null; lat: number; lon: number;
  preset: { id: string; name: string; era: string }; note: string; engineVersion: string; cell: number;
}

export type NodeKind = 'tree' | 'walnut_tree' | 'bush' | 'nettle' | 'grass' | 'stone' | 'flint' | 'boulder';
export interface ResourceNode {
  id: number; kind: NodeKind; x: number; z: number; r: number; // 当たりの半径 m
  stock: Record<string, number>; max: Record<string, number>; regrowPerDay: Record<string, number>;
  scale: number; rot: number;
}

export const SIZE = 480, STEP = 4, N = SIZE / STEP + 1;

export class Region {
  readonly height = new Float32Array(N * N);
  readonly water = new Uint8Array(N * N);   // 0 陸、1 池、2 小川
  readonly waterLevel: number;
  readonly nodes: ResourceNode[] = [];
  readonly spawn: { x: number; z: number };
  readonly relief: number;
  readonly forest: number;

  constructor(readonly env: EnvSnapshot) {
    const s = hashStr(env.seed + ':g1');
    // 起伏：全球の傾斜と岩石で大きさを決める（regional.ts と同じ向き：大陸地殻の花崗岩はやや険しい）
    const rough = env.rockId === 2 || env.rockId === 3 ? 1 : env.rockId === 4 ? 0.4 : 0.7;
    this.relief = Math.min(45, 10 + 30 * Math.min(1, env.slope)) * rough;
    // 森の割合：年降水量と気温から（乾燥地は草原、湿潤な温帯は森）
    this.forest = Math.max(0.08, Math.min(0.8, (env.precipitationMmPerYear - 350) / 1300)) * (env.surfaceTemperatureC < 3 ? 0.3 : 1);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = i * STEP - SIZE / 2, z = j * STEP - SIZE / 2;
      const n = fbm(x / 160, z / 160, s, 5);
      const ridge = 1 - Math.abs(fbm(x / 90 + 7, z / 90, s + 99, 4));
      this.height[j * N + i] = this.relief * (0.75 * n + 0.25 * (ridge * ridge - 0.35));
    }
    // 池：中心付近でいちばん低い所を掘り下げる
    let low = { i: N >> 1, j: N >> 1, h: Infinity };
    for (let j = N * 0.3 | 0; j < N * 0.7; j++) for (let i = N * 0.3 | 0; i < N * 0.7; i++) { const h = this.height[j * N + i]; if (h < low.h) low = { i, j, h }; }
    const pondR = 26;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const d = Math.hypot(i - low.i, j - low.j) * STEP;
      if (d < pondR * 1.8) { const k = Math.max(0, 1 - d / (pondR * 1.8)); this.height[j * N + i] -= 4 * k * k; }
    }
    this.waterLevel = low.h - 1.2;
    // 小川：地域の北の縁から池へ、谷に沿って下る（傾斜の急な方へ）
    const rnd = mulberry(s);
    let ci = Math.floor(N * (0.25 + rnd() * 0.5)), cj = 0;
    for (let k = 0; k < N * 3 && Math.hypot(ci - low.i, cj - low.j) * STEP > pondR * 0.8; k++) {
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = ci + di, jj = cj + dj; if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
        const idx = jj * N + ii; const carve = di === 0 && dj === 0 ? 1.6 : 0.9;
        this.height[idx] = Math.min(this.height[idx], this.surfaceAtIdx(idx) - carve);
        if (di === 0 && dj === 0) this.water[idx] = 2;
      }
      // 池の方向へ、少しふらつきながら進む
      const ang = Math.atan2(low.j - cj, low.i - ci) + (fbm(k * 0.15, 3, s + 5, 2)) * 0.9;
      ci = Math.max(0, Math.min(N - 1, Math.round(ci + Math.cos(ang))));
      cj = Math.max(0, Math.min(N - 1, Math.round(cj + Math.sin(ang))));
    }
    for (let idx = 0; idx < N * N; idx++) {
      if (this.height[idx] < this.waterLevel) this.water[idx] = 1;
      else if (this.water[idx] === 2) this.height[idx] = Math.max(this.waterLevel + 0.05, this.height[idx]);
    }
    this.spawn = this.findSpawn(low.i, low.j, pondR);
    this.placeNodes(s);
  }

  private surfaceAtIdx(idx: number) { return this.height[idx]; }

  /** 地面の高さ（双線形補間）。 */
  heightAt(x: number, z: number) {
    const fx = Math.max(0, Math.min(N - 1.001, (x + SIZE / 2) / STEP)), fz = Math.max(0, Math.min(N - 1.001, (z + SIZE / 2) / STEP));
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
    const a = this.height[j * N + i], b = this.height[j * N + i + 1], c = this.height[(j + 1) * N + i], d = this.height[(j + 1) * N + i + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  /** その場所の水（なし null、池 'pond'、小川 'stream'）。 */
  waterAt(x: number, z: number): 'pond' | 'stream' | null {
    const i = Math.round((x + SIZE / 2) / STEP), j = Math.round((z + SIZE / 2) / STEP);
    if (i < 0 || j < 0 || i >= N || j >= N) return null;
    const w = this.water[j * N + i];
    return w === 1 ? 'pond' : w === 2 ? 'stream' : null;
  }
  /** 近くに飲める水があるか（半径 r m）。 */
  nearWater(x: number, z: number, r = 2.5) {
    for (let a = 0; a < 8; a++) for (const d of [0, r * 0.5, r]) { const w = this.waterAt(x + Math.cos(a * Math.PI / 4) * d, z + Math.sin(a * Math.PI / 4) * d); if (w) return w; }
    return null;
  }
  inBounds(x: number, z: number, m = 6) { return Math.abs(x) < SIZE / 2 - m && Math.abs(z) < SIZE / 2 - m; }

  private findSpawn(pi: number, pj: number, pondR: number) {
    for (let a = 0; a < 32; a++) {
      const ang = a * 0.7, d = pondR + 14 + a * 0.5;
      const x = (pi * STEP - SIZE / 2) + Math.cos(ang) * d, z = (pj * STEP - SIZE / 2) + Math.sin(ang) * d;
      if (!this.waterAt(x, z) && this.inBounds(x, z, 20)) return { x, z };
    }
    return { x: 0, z: 0 };
  }

  private placeNodes(seed: number) {
    const rnd = mulberry(seed ^ 0x9e3779b9);
    let id = 0;
    const area = SIZE * SIZE;
    const counts: Record<NodeKind, number> = {
      tree: Math.round(area / 170 * this.forest), walnut_tree: Math.round(area / 170 * this.forest * 0.04),
      bush: Math.round(140 * (0.4 + this.forest)), nettle: Math.round(150 * (0.4 + this.forest)), grass: Math.round(260 * (1.1 - this.forest * 0.6)),
      stone: 170, flint: 34, boulder: Math.round(30 + this.relief),
    };
    const ok = (x: number, z: number, r: number) => this.inBounds(x, z, 4) && !this.waterAt(x, z) && !this.nearWater(x, z, r) && Math.hypot(x - this.spawn.x, z - this.spawn.z) > 3;
    for (const kind of Object.keys(counts) as NodeKind[]) {
      for (let k = 0, tries = 0; k < counts[kind] && tries < counts[kind] * 20; tries++) {
        const x = (rnd() - 0.5) * SIZE, z = (rnd() - 0.5) * SIZE;
        // 森はまとまって生える（ノイズで濃淡）。フリントは小川の近く・高い所の岩場に多い
        const dens = fbm(x / 70, z / 70, seed + 3, 3);
        if ((kind === 'tree' || kind === 'walnut_tree') && dens < 0.3 - this.forest * 0.9 + (rnd() - 0.5) * 0.3) continue;
        if (kind === 'grass' && dens > 0.25) continue;
        if (kind === 'flint' && !(this.nearWater(x, z, 14) || this.heightAt(x, z) > this.relief * 0.35) && rnd() > 0.15) continue;
        const r = kind === 'tree' || kind === 'walnut_tree' ? 0.45 : kind === 'boulder' ? 1.3 : 0;
        if (!ok(x, z, kind === 'flint' ? 0.5 : 1.5)) continue;
        this.nodes.push(this.makeNode(id++, kind, x, z, r, rnd));
        k++;
      }
    }
  }

  private makeNode(id: number, kind: NodeKind, x: number, z: number, r: number, rnd: () => number): ResourceNode {
    const S: Record<NodeKind, [Record<string, number>, Record<string, number>]> = {
      tree: [{ branch: 2, dry_branch: 3, leaves: 6, bark: 2 }, { branch: 0.5, dry_branch: 1, leaves: 2, bark: 0.3 }],
      walnut_tree: [{ walnut: 6, branch: 2, dry_branch: 3, leaves: 6, bark: 2 }, { walnut: 1.5, branch: 0.5, dry_branch: 1, leaves: 2, bark: 0.3 }],
      bush: [{ berries: 5, branch: 1 }, { berries: 2, branch: 0.3 }],
      nettle: [{ fiber: 4 }, { fiber: 1.5 }],
      grass: [{ dry_grass: 4 }, { dry_grass: 2 }],
      stone: [{ stone: 2 }, {}],
      flint: [{ flint: 2 }, {}],
      boulder: [{}, {}],
    };
    const [stock, regrow] = S[kind];
    return { id, kind, x, z, r, stock: { ...stock }, max: { ...stock }, regrowPerDay: regrow, scale: 0.75 + rnd() * 0.6, rot: rnd() * Math.PI * 2 };
  }

  /** 植物の再生（日数ぶん）。石は増えない。 */
  regrow(days: number) {
    for (const n of this.nodes) for (const k in n.regrowPerDay) n.stock[k] = Math.min(n.max[k], (n.stock[k] ?? 0) + n.regrowPerDay[k] * days);
  }
}
