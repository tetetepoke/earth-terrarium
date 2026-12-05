import { describe, expect, it } from 'vitest';
import { CubeSphereGrid, dirToFace, faceToDir, unwarp, warp, latLonToDir, dirToLatLon } from '../src/sim/cubesphere';
import { buildChunks } from '../src/sim/world';

describe('キューブスフィア格子', () => {
  it('warp と unwarp は互いに逆関数', () => {
    for (let s = -1; s <= 1; s += 0.01) expect(Math.abs(unwarp(warp(s)) - s)).toBeLessThan(1e-12);
  });
  it('tan(πs/4) を0.15%以内で近似する', () => {
    for (let s = -1; s <= 1; s += 0.01) expect(Math.abs(warp(s) - Math.tan(Math.PI * s / 4))).toBeLessThan(0.0015);
  });
  it('面座標 → 方向 → 面座標 が往復する（極・経度180度を含む）', () => {
    for (let f = 0; f < 6; f++) for (let s = -1; s <= 1; s += 0.125) for (let t = -1; t <= 1; t += 0.125) {
      const d = faceToDir(f, s, t);
      const r = dirToFace(d[0], d[1], d[2]);
      const back = faceToDir(r.f, r.s, r.t);
      expect(Math.hypot(back[0] - d[0], back[1] - d[1], back[2] - d[2])).toBeLessThan(1e-12);
    }
    for (const [lat, lon] of [[90, 0], [-90, 0], [0, 180], [0, -179.999], [89.9999, 123], [-45, 180]]) {
      const d = latLonToDir(lat, lon);
      const ll = dirToLatLon(d[0], d[1], d[2]);
      expect(Math.abs(ll.lat - lat)).toBeLessThan(1e-9);
      if (Math.abs(lat) < 89) expect(Math.abs(((ll.lon - lon + 540) % 360) - 180)).toBeLessThan(1e-6);
    }
  });

  for (const N of [16, 32, 64]) {
    const g = new CubeSphereGrid(N);
    it(`N=${N}: セル面積の合計は 4π`, () => {
      const sum = g.solidAngle.reduce((a, b) => a + b, 0);
      expect(Math.abs(sum - 4 * Math.PI) / (4 * Math.PI)).toBeLessThan(1e-12);
    });
    it(`N=${N}: 面積の最大/最小比は等角キューブスフィア並み（1.45未満）`, () => {
      let mn = Infinity, mx = 0;
      for (const a of g.solidAngle) { mn = Math.min(mn, a); mx = Math.max(mx, a); }
      expect(mx / mn).toBeLessThan(1.45);
    });
    it(`N=${N}: 隣接関係は対称で、隣は互いに近い`, () => {
      for (let c = 0; c < g.cellCount; c++) for (let q = 0; q < 4; q++) {
        const d = g.neighbors[c * 4 + q];
        expect(d).not.toBe(c);
        const back = [0, 1, 2, 3].map(k => g.neighbors[d * 4 + k]);
        expect(back).toContain(c);
        const dx = g.center[c * 3] - g.center[d * 3], dy = g.center[c * 3 + 1] - g.center[d * 3 + 1], dz = g.center[c * 3 + 2] - g.center[d * 3 + 2];
        expect(Math.hypot(dx, dy, dz)).toBeLessThan(2.2 * Math.PI / 2 / N);
      }
    });
    it(`N=${N}: セル中心の位置から自分のセル番号が引ける`, () => {
      for (let c = 0; c < g.cellCount; c++) expect(g.cellAt(g.center[c * 3], g.center[c * 3 + 1], g.center[c * 3 + 2])).toBe(c);
    });
    it(`N=${N}: 頂点は8つの立方体の角で3セル、それ以外は4セルが共有`, () => {
      let three = 0;
      for (let k = 0; k < g.cornerCount; k++) {
        const cnt = [0, 1, 2, 3].filter(q => g.cornerCells[k * 4 + q] >= 0).length;
        if (cnt === 3) three++; else expect(cnt).toBe(4);
      }
      expect(three).toBe(8);
      expect(g.cornerCount).toBe(6 * N * N + 2); // オイラーの多面体定理 V = F + 2（E = 2F の四角形分割）
    });
  }

  it('面の境界をまたぐ補間が連続する', () => {
    const g = new CubeSphereGrid(32);
    const vals = new Float32Array(g.cellCount).map((_, c) => Math.sin(c * 0.37) * 100);
    const corners = g.toCorners(vals);
    // 同じ3次元点を、境界を共有する2つの面から評価して一致を確かめる
    for (let k = 0; k < 2000; k++) {
      const f = k % 6, t = -1 + (k * 0.0137 % 2);
      const d = faceToDir(f, 1, t);
      const v1 = g.interpolate(corners, f, 1, t);
      // 隣の面へ微小に押し出した点
      const e = 1e-9;
      const F = [d[0] * (1 + 0), d[1], d[2]];
      const r = dirToFace(F[0], F[1], F[2]);
      // 隣の面からの値を得るため、辺上で同じ点を別の面に割り当てる
      for (let f2 = 0; f2 < 6; f2++) {
        if (f2 === f) continue;
        const n = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]][f2];
        const dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
        const best = Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2]));
        if (Math.abs(dn - best) > 1e-12) continue;
        const r2 = dirToFaceOn(f2, d);
        const v2 = g.interpolate(corners, f2, r2.s, r2.t);
        expect(Math.abs(v1 - v2)).toBeLessThan(1e-3 + e);
      }
      expect(r.f).toBeGreaterThanOrEqual(0);
    }
  });

  it('チャンクは全セルを覆い、隣接は面の境界をまたいでも対称', () => {
    const g = new CubeSphereGrid(64);
    const ch = buildChunks(g, 8);
    expect(ch.count).toBe(6 * 8 * 8);
    const counts = new Int32Array(ch.count);
    for (const k of ch.ofCell) counts[k]++;
    for (const c of counts) expect(c).toBe(64);
    for (let k = 0; k < ch.count; k++) {
      const list = ch.neighborList.slice(ch.neighborStart[k], ch.neighborStart[k + 1]);
      expect(list.length).toBe(4);
      for (const m of list) expect(Array.from(ch.neighborList.slice(ch.neighborStart[m], ch.neighborStart[m + 1]))).toContain(k);
    }
  });
});

import { FACES, unwarp as uw } from '../src/sim/cubesphere';
function dirToFaceOn(f: number, d: number[]) {
  const F = FACES[f];
  const dn = d[0] * F.n[0] + d[1] * F.n[1] + d[2] * F.n[2];
  const a = (d[0] * F.u[0] + d[1] * F.u[1] + d[2] * F.u[2]) / dn;
  const b = (d[0] * F.v[0] + d[1] * F.v[1] + d[2] * F.v[2]) / dn;
  return { s: Math.max(-1, Math.min(1, uw(a))), t: Math.max(-1, Math.min(1, uw(b))) };
}
