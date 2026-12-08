import { faceToDir, type Vec3 } from '../sim/cubesphere';
import { surfaceColor, waterColor, type MapMode } from './palette';
import { nodeBounds, TerrainSampler } from './terrain-sampler';

/** 1ノードの格子分割数（ノード1辺の区間数） */
export const NODE_SEGMENTS = 16;

export interface NodeKey { f: number; level: number; x: number; y: number }
export interface MeshPart { positions: Float32Array; colors: Uint8Array; cells: Float32Array }
export interface NodeMesh {
  center: Vec3;        // 描画単位の中心（位置はこの点からの相対値）
  radius: number;      // 境界球の半径
  terrain: MeshPart;
  water: MeshPart | null;
  triangles: number;
}

/**
 * 四分木ノードのローポリ地形メッシュを作る。
 * フラットシェーディングのため三角形ごとに頂点を持ち（非インデックス）、色も三角形単位。
 * 位置はノード中心からの相対値にして、地上付近でも浮動小数点の精度を保つ。
 * LOD の境界のすき間は「スカート」（縁から内側へ垂らす帯）で隠す。
 */
export function buildNodeMesh(sampler: TerrainSampler, key: NodeKey, mode: MapMode): NodeMesh {
  const S = NODE_SEGMENTS, V = S + 1;
  const { s0, t0, size } = nodeBounds(key.level, key.x, key.y);
  const src = sampler.src;
  const g = sampler.grid;
  const sea = src.seaLevel;
  const seaR = sampler.seaRadius();
  const px = new Float64Array(V * V * 3);   // 表示位置
  const hgt = new Float32Array(V * V);      // 表示用の高さ [m]
  const cont = new Float32Array(V * V);
  const thick = new Float32Array(V * V);
  const slope = new Float32Array(V * V);
  const dirs = new Float64Array(V * V * 3);
  const d: Vec3 = [0, 0, 0];
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const k = j * V + i;
    const s = s0 + size * i / S, t = t0 + size * j / S;
    faceToDir(key.f, s, t, d);
    const h = sampler.displayHeight(key.f, s, t, d, key.level);
    const r = sampler.radiusAt(key.f, s, t, d, key.level, h);
    px[k * 3] = d[0] * r; px[k * 3 + 1] = d[1] * r; px[k * 3 + 2] = d[2] * r;
    dirs[k * 3] = d[0]; dirs[k * 3 + 1] = d[1]; dirs[k * 3 + 2] = d[2];
    hgt[k] = h;
    cont[k] = g.interpolate(src.cornerContinentality, key.f, s, t);
    thick[k] = g.interpolate(src.cornerThickness, key.f, s, t);
    slope[k] = g.interpolate(src.cornerSlope, key.f, s, t);
  }
  const cd = faceToDir(key.f, s0 + size / 2, t0 + size / 2);
  const cr = sampler.radiusAt(key.f, s0 + size / 2, t0 + size / 2, cd, key.level);
  const center: Vec3 = [cd[0] * cr, cd[1] * cr, cd[2] * cr];

  const tris = S * S * 2;
  const skirtTris = 4 * S * 2;
  const tp = new Float32Array((tris + skirtTris) * 9);
  const tc = new Uint8Array((tris + skirtTris) * 9);
  const tcell = new Float32Array((tris + skirtTris) * 3); // 頂点ごとの物理セル番号（動く量の表示用）
  const wp: number[] = [], wc: number[] = [], wcell: number[] = [];
  let tn = 0;
  const ref = sea ?? 0;
  const noise = (k: number) => { // 三角形ごとの色のゆらぎ（決定的）
    const x = Math.sin(dirs[k * 3] * 1271.3 + dirs[k * 3 + 1] * 3117.7 + dirs[k * 3 + 2] * 911.1) * 43758.5453;
    return (x - Math.floor(x)) * 2 - 1;
  };
  const N = src.N, csz = src.chunkSize;
  const emit = (a: number, b: number, c: number) => {
    const o = tn * 9;
    for (const [q, k] of [[0, a], [1, b], [2, c]] as const) {
      tp[o + q * 3] = px[k * 3] - center[0]; tp[o + q * 3 + 1] = px[k * 3 + 1] - center[1]; tp[o + q * 3 + 2] = px[k * 3 + 2] - center[2];
    }
    const h = (hgt[a] + hgt[b] + hgt[c]) / 3;
    const underwater = sea !== null && h < sea;
    // チャンク表示用：三角形の重心のセル番号
    const cx = (dirs[a * 3] + dirs[b * 3] + dirs[c * 3]), cy = (dirs[a * 3 + 1] + dirs[b * 3 + 1] + dirs[c * 3 + 1]), cz = (dirs[a * 3 + 2] + dirs[b * 3 + 2] + dirs[c * 3 + 2]);
    let chunkParity = 0, cellParity = 0;
    const cell = g.cellAt(cx, cy, cz);
    tcell[tn * 3] = cell; tcell[tn * 3 + 1] = cell; tcell[tn * 3 + 2] = cell;
    if (mode === 'chunks') {
      const f = g.faceOf(cell), { i, j } = g.ijOf(cell);
      chunkParity = (Math.floor(i / csz) + Math.floor(j / csz) + f) & 1;
      cellParity = (i + j) & 1;
      void N;
    }
    const col = surfaceColor(mode, {
      elevation: h - ref, continentality: (cont[a] + cont[b] + cont[c]) / 3, thickness: (thick[a] + thick[b] + thick[c]) / 3,
      slope: (slope[a] + slope[b] + slope[c]) / 3, underwater, molten: src.molten,
      // マグマの模様は空間的になめらかな高さの揺らぎ（表示用ノイズ、振幅約40 m）から作る
      noise: src.molten ? Math.max(-1, Math.min(1, (h - (src.seaLevel ?? 0)) / 40)) : noise(a), chunkParity, cellParity
    });
    // フラットな面でも少し明暗をつけてローポリ感を出す
    const shade = 0.96 + 0.08 * noise(c);
    for (let q = 0; q < 3; q++) {
      tc[o + q * 3] = clamp255(col[0] * shade); tc[o + q * 3 + 1] = clamp255(col[1] * shade); tc[o + q * 3 + 2] = clamp255(col[2] * shade);
    }
    tn++;
    if (seaR !== null && Math.min(hgt[a], hgt[b], hgt[c]) < sea!) {
      const depth = sea! - h;
      const wcol = waterColor(Math.max(0, depth), src.frozen);
      for (const k of [a, b, c]) {
        wp.push(dirs[k * 3] * seaR - center[0], dirs[k * 3 + 1] * seaR - center[1], dirs[k * 3 + 2] * seaR - center[2]);
        wc.push(clamp255(wcol[0]), clamp255(wcol[1]), clamp255(wcol[2]));
        wcell.push(cell);
      }
    }
  };
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const k00 = j * V + i, k10 = k00 + 1, k01 = k00 + V, k11 = k01 + 1;
    if (((i + j) & 1) === 0) { emit(k00, k10, k11); emit(k00, k11, k01); }
    else { emit(k00, k10, k01); emit(k10, k11, k01); }
  }
  // スカート：縁の頂点から内側（中心方向）へ垂らす
  const skirtDepth = Math.max(0.3, 6 * size); // 描画単位
  const edges: [number, number][] = [];
  for (let i = 0; i < S; i++) {
    edges.push([i, i + 1]);                               // t = t0
    edges.push([S * V + i + 1, S * V + i]);               // t = t1
    edges.push([(i + 1) * V, i * V]);                     // s = s0
    edges.push([i * V + S, (i + 1) * V + S]);             // s = s1
  }
  for (const [a, b] of edges) {
    const o = tn * 9;
    const pa = [px[a * 3] - center[0], px[a * 3 + 1] - center[1], px[a * 3 + 2] - center[2]];
    const pb = [px[b * 3] - center[0], px[b * 3 + 1] - center[1], px[b * 3 + 2] - center[2]];
    const qa = [pa[0] - dirs[a * 3] * skirtDepth, pa[1] - dirs[a * 3 + 1] * skirtDepth, pa[2] - dirs[a * 3 + 2] * skirtDepth];
    const qb = [pb[0] - dirs[b * 3] * skirtDepth, pb[1] - dirs[b * 3 + 1] * skirtDepth, pb[2] - dirs[b * 3 + 2] * skirtDepth];
    const quad = [pa, qa, pb, pb, qa, qb];
    for (let q = 0; q < 6; q++) { tp[o + q * 3] = quad[q][0]; tp[o + q * 3 + 1] = quad[q][1]; tp[o + q * 3 + 2] = quad[q][2]; }
    // スカートの色は縁の頂点の地表色を少し暗くしたもの
    const sc = surfaceColor(mode, {
      elevation: hgt[a] - ref, continentality: cont[a], thickness: thick[a], slope: slope[a],
      underwater: sea !== null && hgt[a] < sea, molten: src.molten, noise: noise(a), chunkParity: 0, cellParity: 1
    });
    for (let q = 0; q < 6; q++) { tc[o + q * 3] = clamp255(sc[0] * 0.8); tc[o + q * 3 + 1] = clamp255(sc[1] * 0.8); tc[o + q * 3 + 2] = clamp255(sc[2] * 0.8); }
    const ca = g.cellAt(dirs[a * 3], dirs[a * 3 + 1], dirs[a * 3 + 2]);
    tcell.fill(ca, tn * 3, tn * 3 + 6);
    tn += 2;
  }
  let radius = 0;
  for (let q = 0; q < tn * 3; q++) radius = Math.max(radius, Math.hypot(tp[q * 3], tp[q * 3 + 1], tp[q * 3 + 2]));
  for (let q = 0; q < wp.length; q += 3) radius = Math.max(radius, Math.hypot(wp[q], wp[q + 1], wp[q + 2]));
  return {
    center, radius,
    terrain: { positions: tp.subarray(0, tn * 9), colors: tc.subarray(0, tn * 9), cells: tcell.subarray(0, tn * 3) },
    water: wp.length ? { positions: Float32Array.from(wp), colors: Uint8Array.from(wc), cells: Float32Array.from(wcell) } : null,
    triangles: tn + wp.length / 9
  };
}

/** 色（sRGB 0..1）→ 頂点色のバイト。three.js は頂点色を線形色として扱うため、ここで線形へ変換する */
function clamp255(v: number) {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return Math.round(c * 255);
}
