import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { FACES, unwarp, faceToDir, dirToFace } from '../src/sim/cubesphere';
import { makeRenderSource, TerrainSampler, DEFAULT_DISPLAY } from '../src/render/terrain-sampler';
import { buildNodeMesh, NODE_SEGMENTS } from '../src/render/mesh-builder';

const w = generateWorld('render', { ...presetById('modern')!.params, gridResolution: 32 });
const sampler = new TerrainSampler(makeRenderSource(w), DEFAULT_DISPLAY);

function stOn(f: number, d: number[]) {
  const F = FACES[f];
  const dn = d[0] * F.n[0] + d[1] * F.n[1] + d[2] * F.n[2];
  return [unwarp((d[0] * F.u[0] + d[1] * F.u[1] + d[2] * F.u[2]) / dn), unwarp((d[0] * F.v[0] + d[1] * F.v[1] + d[2] * F.v[2]) / dn)];
}

describe('描画用の地形', () => {
  it('立方体の面の境界（チャンク境界）で高さが一致する', () => {
    let checked = 0;
    for (let f = 0; f < 6; f++) for (const edge of [-1, 1]) for (let k = 0; k <= 200; k++) {
      const t = -1 + 2 * k / 200;
      const d = faceToDir(f, edge, t);
      const h1 = sampler.displayHeight(f, edge, t, d);
      for (let f2 = 0; f2 < 6; f2++) {
        if (f2 === f) continue;
        const F = FACES[f2];
        const dn = d[0] * F.n[0] + d[1] * F.n[1] + d[2] * F.n[2];
        if (dn <= 0 || Math.abs(dn - Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2]))) > 1e-12) continue;
        const [s2, t2] = stOn(f2, d);
        const h2 = sampler.displayHeight(f2, Math.max(-1, Math.min(1, s2)), Math.max(-1, Math.min(1, t2)), d);
        expect(Math.abs(h1 - h2)).toBeLessThan(0.01);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });
  it('表示上の陸と海は物理セルの陸と海に一致する', () => {
    let mismatch = 0, n = 0;
    for (let c = 0; c < w.grid.cellCount; c += 7) {
      const d = [w.grid.center[c * 3], w.grid.center[c * 3 + 1], w.grid.center[c * 3 + 2]] as [number, number, number];
      const r = dirToFace(...d);
      const h = sampler.displayHeight(r.f, r.s, r.t, d);
      if ((h >= w.seaLevel!) !== (w.surfaceHeight[c] >= w.seaLevel!)) mismatch++;
      n++;
    }
    expect(mismatch).toBe(0);
    expect(n).toBeGreaterThan(500);
  });
  it('ノードのメッシュに NaN が無く、隣のノードと縁の頂点が一致する', () => {
    const a = buildNodeMesh(sampler, { f: 0, level: 3, x: 2, y: 5 }, 'normal');
    const b = buildNodeMesh(sampler, { f: 0, level: 3, x: 3, y: 5 }, 'normal');
    for (const m of [a, b]) for (const v of m.terrain.positions) expect(Number.isFinite(v)).toBe(true);
    // a の右端（s=s1）と b の左端（s=s0）の頂点の絶対位置を集めて比べる
    // 頂点の絶対位置（float32 の相対座標なので 1e-3 描画単位の誤差を許す）
    const pts = (m: typeof a) => { const out: number[][] = []; const p = m.terrain.positions; for (let i = 0; i < NODE_SEGMENTS * NODE_SEGMENTS * 6 * 3; i += 3) out.push([p[i] + m.center[0], p[i + 1] + m.center[1], p[i + 2] + m.center[2]]); return out; };
    const uniq = (l: number[][]) => l.filter((x, i) => l.findIndex(y => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 1e-3) === i);
    const pa = uniq(pts(a)), pb = uniq(pts(b));
    const shared = pa.filter(x => pb.some(y => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 1e-3)).length;
    expect(shared).toBe(NODE_SEGMENTS + 1);
  });
  it('表示設定（誇張・段々・細部）を変えても物理状態は変わらない', async () => {
    const { physicsHash } = await import('../src/sim/history');
    const before = physicsHash(w);
    const s2 = new TerrainSampler(makeRenderSource(w), { exaggeration: 50, terraceStep: 0, detail: 1.5 });
    buildNodeMesh(s2, { f: 2, level: 4, x: 1, y: 7 }, 'slope');
    expect(physicsHash(w)).toBe(before);
  });
});
