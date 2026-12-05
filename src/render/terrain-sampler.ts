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
  constructor(readonly src: RenderSource, public display: DisplaySettings) {
    this.grid = new CubeSphereGrid(src.N);
    this.detailNoise = new Noise3(src.seed, 'display-detail');
  }

  /** 物理の高さ（補間のみ） */
  physicalHeight(f: number, s: number, t: number) { return this.grid.interpolate(this.src.cornerHeight, f, s, t); }

  /** 表示用の高さ [m]（基準球から）。細部ノイズ込み */
  displayHeight(f: number, s: number, t: number, d: Vec3) {
    const h = this.physicalHeight(f, s, t);
    if (this.src.molten) return h + 40 * this.display.detail * this.detailNoise.fbm(d[0] * 30, d[1] * 30, d[2] * 30, 3);
    const k = this.grid.interpolate(this.src.cornerContinentality, f, s, t);
    // 細部の振幅：大陸地殻ほど起伏が大きい（物理セルより細かい起伏の表示用の近似）
    const amp = (120 + 280 * k) * this.display.detail;
    const n = this.detailNoise.fbm(d[0] * 48, d[1] * 48, d[2] * 48, 7, 2.1, 0.5);
    let out = h + amp * n;
    // 陸か海かは、その点を含む物理セルと必ず一致させる（表示の起伏で海岸線が物理とずれないように）
    const sea = this.src.seaLevel;
    if (sea !== null) {
      const ch = this.src.cellHeight[this.grid.cellAt(d[0], d[1], d[2])];
      if (ch >= sea) out = Math.max(out, sea + Math.min(80, (ch - sea) * 0.5 + 1));
      else out = Math.min(out, sea - Math.min(80, (sea - ch) * 0.5 + 1));
    }
    return out;
  }

  /** 高さ [m] → 表示半径 [描画単位] */
  radiusOf(h: number) {
    let hh = h;
    const step = this.display.terraceStep;
    const sea = this.src.seaLevel ?? -Infinity;
    if (step > 0 && !this.src.molten && h >= sea) {
      // 陸だけを段々にする（海面を基準に段をそろえ、海岸線が段の縁になる）。海底はなめらかなまま
      const base = Number.isFinite(sea) ? sea : 0;
      hh = base + Math.floor((h - base) / step) * step + step * 0.5;
    }
    return DISPLAY_RADIUS * (1 + this.display.exaggeration * hh / this.src.planetRadius);
  }

  seaRadius() {
    return this.src.seaLevel === null ? null : DISPLAY_RADIUS * (1 + this.display.exaggeration * this.src.seaLevel / this.src.planetRadius);
  }

  /** 単位方向の地表の表示半径（カメラのめり込み防止に使う） */
  surfaceRadiusAt(d: Vec3) {
    const f = faceOfDir(d);
    const st = stOnFace(f, d);
    const r = this.radiusOf(this.displayHeight(f, st[0], st[1], d));
    const sr = this.seaRadius();
    return sr !== null ? Math.max(r, sr) : r;
  }
}

import { dirToFace } from '../sim/cubesphere';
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
