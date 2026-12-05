/// <reference lib="webworker" />
import { buildNodeMesh, type NodeKey } from '../render/mesh-builder';
import { TerrainSampler, type DisplaySettings, type RenderSource } from '../render/terrain-sampler';
import type { MapMode } from '../render/palette';

/**
 * 描画メッシュ生成Worker。物理状態は持たず、描画用の頂点値（RenderSource）だけを受け取る。
 * メインスレッドを止めずに、見えている範囲のノードだけを非同期に作る。
 */
export type MeshRequest =
  | { type: 'init'; source: RenderSource; display: DisplaySettings; generation: number }
  | { type: 'build'; id: string; key: NodeKey; mode: MapMode; generation: number; version: number };

let sampler: TerrainSampler | null = null;
let generation = -1;

self.onmessage = (e: MessageEvent<MeshRequest>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    sampler = new TerrainSampler(msg.source, msg.display);
    generation = msg.generation;
    return;
  }
  if (!sampler || msg.generation !== generation) return;
  const t0 = performance.now();
  const mesh = buildNodeMesh(sampler, msg.key, msg.mode);
  // subarray の元バッファごと送るため、長さ一致のコピーにする
  const terrain = { positions: mesh.terrain.positions.slice(), colors: mesh.terrain.colors.slice(), cells: mesh.terrain.cells.slice() };
  (self as unknown as Worker).postMessage({ type: 'built', id: msg.id, generation, version: msg.version, mesh: { ...mesh, terrain }, ms: performance.now() - t0 },
    [terrain.positions.buffer, terrain.colors.buffer, terrain.cells.buffer, ...(mesh.water ? [mesh.water.positions.buffer, mesh.water.colors.buffer, mesh.water.cells.buffer] : [])]);
};
