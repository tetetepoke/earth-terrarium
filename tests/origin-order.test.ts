/**
 * S12.38（チャッピー S12.37 項目1）：自己複製系の発生の創始の順序の回帰テスト。
 * 発生は刻みの終わりの時刻 t に、生物圏の積分（bio.step）の後で創始する（SCIENCE_VERSION S12.4）。確かめること：
 *  - 誕生の刻みの中で、創始された系統は増えも減りもしない（最初の誕生の刻みの後、セルの生物量 = 創始の B0 の和。丸めの誤差 1e-12 まで）
 *  - 誕生より前に絶滅した系統が無い（絶滅の時刻 ≥ 誕生の時刻）
 *  - 旧順序（BIO_DIAG.originOrder = 'before'）は誕生の刻みを積分するので、上の等式が成り立たない（テストが順序の違いを検出できる）
 */
import { describe, it, expect } from 'vitest';
import { LongRun, type RunConfig } from '../src/runner/long-run';
import { BIO_DIAG, type OriginEvent } from '../src/life/biosphere';

const cfg: RunConfig = { preset: 'prebiotic', seed: 'subh-a', dtYears: 250000, N: 8, lambda: 1e-14 };

function firstBirth(order: 'after' | 'before', extra = 0, maxSteps = 60) {
  const save = { ...BIO_DIAG };
  const log: OriginEvent[] = [];
  Object.assign(BIO_DIAG, { originOrder: order, originLog: log });
  try {
    const r = LongRun.create(cfg, 'test');
    const bio = r.life.bio, n = r.life.n;
    const total = () => { let s = 0; for (let c = 0; c < n; c++) s += bio.cellTotal(c); return s; };
    for (let k = 0; k < maxSteps; k++) {
      const had = total() > 0, n0 = log.length;
      r.step();
      const born = log.slice(n0).filter(e => (e.id ?? 0) > 0);
      if (!had && born.length > 0) {
        const want = new Map<number, number>();
        for (const e of born) want.set(e.cell, (want.get(e.cell) ?? 0) + (e.b0 ?? 0));
        const diffs = [...want].map(([c, b]) => ({ c, got: bio.cellTotal(c), want: b }));
        const t = born[0].t, simTime = r.world.simTime;
        for (let q = 0; q < extra; q++) r.step(); // 誕生より前の絶滅の検査のため、その後も進める
        return { step: k, diffs, t, simTime, tree: bio.tree() };
      }
    }
    return null;
  } finally { Object.assign(BIO_DIAG, save); }
}

describe('S12.38 発生の創始の順序', () => {
  it('既定は after：誕生の刻みで創始系統は積分されない・誕生より前の絶滅なし', () => {
    expect(BIO_DIAG.originOrder).toBe('after');
    const a = firstBirth('after', 40);
    expect(a).not.toBeNull();
    expect(a!.t).toBe(a!.simTime); // 誕生の記録は刻みの終わりの時刻
    for (const d of a!.diffs) expect(Math.abs(d.got - d.want)).toBeLessThanOrEqual(1e-12 * d.want); // 丸めの誤差だけ
    const ext = a!.tree.filter(x => x.extinct !== null);
    expect(ext.length).toBeGreaterThan(0); // 絶滅が起きる長さを進めている
    for (const x of ext) expect(x.extinct!).toBeGreaterThanOrEqual(x.born);
  }, 120000);
  it("旧順序 'before' では誕生の刻みを積分する（違いを検出できる）", () => {
    const b = firstBirth('before');
    expect(b).not.toBeNull();
    console.log('before の誕生の刻みの生物量 / B0：', b!.diffs.map(d => d.got / d.want));
    expect(b!.diffs.some(d => Math.abs(d.got - d.want) > 1e-6 * d.want)).toBe(true);
  }, 120000);
});
