/** 処理速度の計測（Node.js）。npm run bench */
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { makeRenderSource, TerrainSampler, DEFAULT_DISPLAY } from '../src/render/terrain-sampler';
import { buildNodeMesh } from '../src/render/mesh-builder';
import { encodeFields, physicsHash } from '../src/sim/history';
import { gzipSync } from 'node:zlib';

const p = presetById('modern')!.params;
console.log('| 計算解像度 | セル数 | 生成時間 (ms) | 物理状態 (KB) | 保存 gzip (KB) |');
console.log('|---|---|---|---|---|');
for (const N of [32, 48, 64, 96]) {
  generateWorld('warm', { ...p, gridResolution: N });
  const times: number[] = [];
  let w;
  for (let i = 0; i < 3; i++) { const t = performance.now(); w = generateWorld('bench', { ...p, gridResolution: N }); times.push(performance.now() - t); }
  const f = encodeFields(w!);
  const raw = Object.values(f).reduce((a, b) => a + b.data.byteLength, 0);
  const gz = Object.values(f).reduce((a, b) => a + gzipSync(b.data).byteLength, 0);
  console.log(`| ${N}×${N}×6 | ${w!.grid.cellCount.toLocaleString()} | ${Math.min(...times).toFixed(0)} | ${(raw / 1024).toFixed(0)} | ${(gz / 1024).toFixed(0)} |`);
  void physicsHash;
}
const w = generateWorld('bench', p);
const s = new TerrainSampler(makeRenderSource(w), DEFAULT_DISPLAY);
for (const level of [0, 4, 8, 12]) {
  const t = performance.now(); let tris = 0;
  for (let i = 0; i < 20; i++) tris = buildNodeMesh(s, { f: i % 6, level, x: 0, y: 0 }, 'normal').triangles;
  console.log(`ノードメッシュ レベル${level}: ${((performance.now() - t) / 20).toFixed(2)} ms/ノード（${tris} 三角形）`);
}
