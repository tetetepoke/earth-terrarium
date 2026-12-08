import { CubeSphereGrid, faceToDir, type Vec3 } from '../sim/cubesphere';
import { Noise3 } from '../sim/noise';
import { DISPLAY_RADIUS } from '../sim/constants';
import type { WorldState } from '../sim/world';

/**
 * 描画用の地形関数。メインスレッドと描画Workerで同じものを使う（継ぎ目が割れないように）。
 * 物理状態（セル値）を頂点値にして双線形補間し、そこに「表示だけの細部ノイズ」を足す。
 * 細部ノイズは物理状態を一切変えない（描画解像度を変えても歴史や物質収支は変わらない）。
 */
export interface RenderSource {
  N: number;
  seed: string;
  planetRadius: number;
  seaLevel: number | null;
  molten: boolean;
  frozen: boolean;
  cornerHeight: Float32Array;
  /** セルの高さ（陸・海の判定を物理セルと一致させるため） */
  cellHeight: Float32Array;
  cornerContinentality: Float32Array;
  cornerThickness: Float32Array;
  cornerSlope: Float32Array;
  chunkSize: number;
}

export interface DisplaySettings {
  /** 高さの誇張倍率（表示のみ） */
  exaggeration: number;
  /** 段々（テラス）表示の段差 [m]。0で無効 */
  terraceStep: number;
  /** 細部ノイズの強さ（0〜1.5） */
  detail: number;
}

export const DEFAULT_DISPLAY: DisplaySettings = { exaggeration: 20, terraceStep: 300, detail: 1 };

export function makeRenderSource(w: WorldState): RenderSource {
  const g = w.grid;
  return {
    N: g.N, seed: w.seed, planetRadius: w.params.planetRadius, seaLevel: w.seaLevel,
    molten: w.derived.molten, frozen: w.derived.waterPhase === 'ice',
    cornerHeight: g.toCorners(w.surfaceHeight),
    cellHeight: w.surfaceHeight.slice(),
    cornerContinentality: g.toCorners(w.continentality),
    cornerThickness: g.toCorners(w.crustThickness),
    cornerSlope: g.toCorners(w.slope),
    chunkSize: w.chunks.size
  };
}

export class TerrainSampler {
  readonly grid: CubeSphereGrid;
  private detailNoise: Noise3;
  private fineNoise: Noise3;
  constructor(readonly src: RenderSource, public display: DisplaySettings) {
    this.grid = new CubeSphereGrid(src.N);
    this.detailNoise = new Noise3(src.seed, 'display-detail');
    this.fineNoise = new Noise3(src.seed, 'display-fine');
  }

  /** 物理の高さ（補間のみ） */
  physicalHeight(f: number, s: number, t: number) { return this.grid.interpolate(this.src.cornerHeight, f, s, t); }

  /**
   * 表示用の高さ [m]（基準球から）。細部ノイズ込み。
   * level：四分木の深さ（深いほど細かい起伏まで足す。Visual Phase 1：地表の風景用の補完）。
   * 補完した起伏は描画だけのもので、シードと座標から決まる（同じ場所はいつも同じ形）。物理状態は変えない。
   */
  displayHeight(f: number, s: number, t: number, d: Vec3, level = 6) {
    const h = this.physicalHeight(f, s, t);
    if (this.src.molten) return h + 40 * this.display.detail * this.detailNoise.fbm(d[0] * 30, d[1] * 30, d[2] * 30, 3);
    const k = this.grid.interpolate(this.src.cornerContinentality, f, s, t);
    // 細部の振幅：大陸地殻ほど起伏が大きい（物理セルより細かい起伏の表示用の近似）
    const amp = (120 + 280 * k) * this.display.detail;
    const oct = 7 + Math.max(0, Math.min(5, level - 6));
    const n = this.detailNoise.fbm(d[0] * 48, d[1] * 48, d[2] * 48, oct, 2.1, 0.5);
    let out = h + amp * n;
    // 陸か海か：セルの中心付近は物理セルと必ず一致させる。セルの縁では、補間した高さ＋補完の起伏で
    // 海岸線をなめらかにする（格子の形の海岸線にならないように。陸か海かの判定は物理セルのまま）
    const sea = this.src.seaLevel;
    if (sea !== null && this.display.detail > 0) {
      const N = this.src.N;
      const x = (s + 1) / 2 * N, y = (t + 1) / 2 * N;
      const ex = Math.max(Math.abs(x - Math.floor(x) - 0.5), Math.abs(y - Math.floor(y) - 0.5)); // 0 中心 → 0.5 縁
      const ch = this.src.cellHeight[this.grid.cellAt(d[0], d[1], d[2])];
      const clamped = ch >= sea ? Math.max(out, sea + Math.min(80, (ch - sea) * 0.5 + 1)) : Math.min(out, sea - Math.min(80, (sea - ch) * 0.5 + 1));
      const free = smooth((ex - 0.18) / 0.3);
      out = clamped + (out - clamped) * free;
    } else if (sea !== null) {
      const ch = this.src.cellHeight[this.grid.cellAt(d[0], d[1], d[2])];
      if (ch >= sea) out = Math.max(out, sea + Math.min(80, (ch - sea) * 0.5 + 1));
      else out = Math.min(out, sea - Math.min(80, (sea - ch) * 0.5 + 1));
    }
    return out;
  }

  /** 補完した起伏の量 [m]（科学エンジンの地形との差。表示の区別に使う） */
  detailOf(f: number, s: number, t: number, d: Vec3, level = 6) { return this.displayHeight(f, s, t, d, level) - this.physicalHeight(f, s, t); }

  /** 高さ [m] → 表示半径 [描画単位] */
  radiusOf(h: number) {
    let hh = h;
    const step = this.display.terraceStep;
    const sea = this.src.seaLevel ?? -Infinity;
    if (step > 0 && !this.src.molten && h >= sea) {
      // 陸だけを段々にする（海面を基準に段をそろえ、海岸線が段の縁になる）。海底はなめらかなまま
      const base = Number.isFinite(sea) ? sea : 0;
      // やわらかい段々（Visual Phase 1）：段の縁を急な斜面にして、垂直の壁を作らない（連続な関数なので LOD の継ぎ目も割れない）
      const x = (h - base) / step, fl = Math.floor(x), fr = x - fl;
      const u = fr < 0.3 ? 0 : fr > 0.7 ? 1 : ((fr - 0.3) / 0.4) ** 2 * (3 - 2 * (fr - 0.3) / 0.4);
      hh = base + (fl + u) * step;
    }
    return DISPLAY_RADIUS * (1 + this.display.exaggeration * hh / this.src.planetRadius);
  }

  /**
   * 表示半径 [描画単位]：科学エンジンの地形（補間）＋表示用の細部（段々は大きな形だけにかける）＋
   * 地表の風景用の細かな起伏（Visual Phase 1。深い四分木だけ。段々にしない）。
   * 細かな起伏はシードと座標から決まる表示用の補完で、物理状態には入らない。
   */
  radiusAt(f: number, s: number, t: number, d: Vec3, level: number, h?: number) {
    const hh = h ?? this.displayHeight(f, s, t, d, level);
    return this.radiusOf(hh) + this.fineRelief(d, level, hh);
  }

  /** 地表の風景用の細かな起伏 [描画単位]（四分木の深さ 9 から少しずつ現れる） */
  fineRelief(d: Vec3, level: number, h: number) {
    const k = this.display.detail * Math.max(0, Math.min(1, (level - 8) / 3));
    if (k <= 0 || this.src.molten) return 0;
    const sea = this.src.seaLevel;
    // 海岸の近くは 0（陸と海の境を変えない）。海の底は小さく
    const coast = sea === null ? 1 : h >= sea ? Math.min(1, (h - sea) / 60) : -Math.min(1, (sea - h) / 200) * 0.4;
    if (coast === 0) return 0;
    const r = 1 - Math.abs(this.fineNoise.fbm(d[0] * 1600, d[1] * 1600, d[2] * 1600, 3, 2.2, 0.5));
    const n = 0.1 * (r * r - 0.35) + 0.025 * this.fineNoise.fbm(d[0] * 9000, d[1] * 9000, d[2] * 9000, 3, 2.1, 0.5);
    return k * Math.abs(coast) * (coast > 0 ? n + 0.035 : n * 0.5);
  }

  seaRadius() {
    return this.src.seaLevel === null ? null : DISPLAY_RADIUS * (1 + this.display.exaggeration * this.src.seaLevel / this.src.planetRadius);
  }

  /** 単位方向の地表の表示半径（カメラのめり込み防止に使う） */
  surfaceRadiusAt(d: Vec3, level = 14) {
    const f = faceOfDir(d);
    const st = stOnFace(f, d);
    const r = this.radiusAt(f, st[0], st[1], d, level);
    const sr = this.seaRadius();
    return sr !== null ? Math.max(r, sr) : r;
  }
}

import { dirToFace } from '../sim/cubesphere';
function smooth(x: number) { const u = x < 0 ? 0 : x > 1 ? 1 : x; return u * u * (3 - 2 * u); }
function faceOfDir(d: Vec3) { return dirToFace(d[0], d[1], d[2]).f; }
function stOnFace(_f: number, d: Vec3): [number, number] { const r = dirToFace(d[0], d[1], d[2]); return [r.s, r.t]; }

/** 四分木ノードの範囲（面座標） */
export function nodeBounds(level: number, x: number, y: number) {
  const size = 2 / (1 << level);
  return { s0: -1 + x * size, t0: -1 + y * size, size };
}

export function nodeCenterDir(f: number, level: number, x: number, y: number): Vec3 {
  const b = nodeBounds(level, x, y);
  return faceToDir(f, b.s0 + b.size / 2, b.t0 + b.size / 2);
}
