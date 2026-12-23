// 統合版の地球のデータ（public/earth/earth-data.bin）。動かない地球の状態だけで、シミュレーションは入っていない。
// 形：gzip（[u32 見出しの長さ][見出し JSON][Float32 × セル数 × 項目]）。作り方：scripts/build-earth-data.mts
import { CubeSphereGrid } from '../sim/cubesphere';
import type { RenderSource } from '../render/terrain-sampler';
import type { Air, CellEnv } from '../atlas/habitat';

export interface EarthHead { kind: string; version: number; N: number; seed: string; planetRadius: number; seaLevel: number; chunkSize: number; surfacePressurePa: number; o2: number; pO2: number; pCO2: number; fields: string[] }
const FIELDS = ['height', 'depth', 'continentality', 'thickness', 'slope', 'tempC', 'precipMm', 'cloud', 'seaIce', 'snow', 'glacier', 'lake', 'discharge', 'soil'] as const;
export type FieldName = typeof FIELDS[number];

/** 標高 1 m あたりの気温の低下 [K]（科学エンジンの LAPSE と同じ） */
const LAPSE = 0.0065;

export class Earth {
  readonly grid: CubeSphereGrid;
  readonly air: Air;
  private coast: Uint8Array;
  constructor(readonly head: EarthHead, readonly f: Record<FieldName, Float32Array>) {
    this.grid = new CubeSphereGrid(head.N);
    this.air = { pO2: head.pO2, pCO2: head.pCO2 };
    const n = this.grid.cellCount;
    this.coast = new Uint8Array(n);
    for (let c = 0; c < n; c++) if (f.depth[c] <= 0) for (let k = 0; k < 4; k++) if (f.depth[this.grid.neighbors[c * 4 + k]] > 0) this.coast[c] = 1;
  }
  get cells() { return this.grid.cellCount; }
  env(c: number): CellEnv {
    const f = this.f, depthM = f.depth[c], elevM = depthM > 0 ? 0 : Math.max(0, f.height[c] - this.head.seaLevel);
    return { tempC: f.tempC[c] - LAPSE * elevM, precipMm: f.precipMm[c], elevM, depthM, fresh: f.discharge[c] > 10 || f.lake[c] > 0, coast: !!this.coast[c], ice: f.glacier[c] > 50 };
  }
  renderSource(): RenderSource {
    const g = this.grid, f = this.f, h = this.head;
    return { N: h.N, seed: h.seed, planetRadius: h.planetRadius, seaLevel: h.seaLevel, molten: false, frozen: false, cornerHeight: g.toCorners(f.height), cellHeight: f.height.slice(),
      cornerContinentality: g.toCorners(f.continentality), cornerThickness: g.toCorners(f.thickness), cornerSlope: g.toCorners(f.slope), chunkSize: h.chunkSize };
  }
}

export function parseEarth(buf: ArrayBuffer): Earth {
  const len = new DataView(buf).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))) as EarthHead;
  if (head.kind !== 'earth-terrarium/earth-data' || head.version !== 1) throw new Error('地球のデータの形が違います');
  const n = head.N * head.N * 6, f = {} as Record<FieldName, Float32Array>;
  if (buf.byteLength !== 4 + len + n * 4 * head.fields.length) throw new Error('地球のデータの大きさが違います');
  head.fields.forEach((k, i) => { f[k as FieldName] = new Float32Array(buf, 4 + len + i * n * 4, n); });
  for (const k of FIELDS) if (!f[k]) throw new Error(`地球のデータに ${k} がありません`);
  return new Earth(head, f);
}
