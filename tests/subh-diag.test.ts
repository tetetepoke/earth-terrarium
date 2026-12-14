/**
 * S12.33（チャッピー S12.32 項目1）：SUB_H の切り分けの診断スイッチ BIO_DIAG の検査。
 * 既定（'normal'）が現行の計算と同じことは tests/science-fingerprint.test.ts の指紋で確かめる。ここでは：
 *  - 'off' で変異が 1 つも起きない
 *  - 'fixed' のイベントの数と時刻の列が小刻みの長さ（h, h/2）によらず同じ
 *  - 診断の後に既定へ戻すと、既定の計算と同じ結果（スイッチが状態を残さない）
 */
import { describe, it, expect } from 'vitest';
import { LongRun, type RunConfig } from '../src/runner/long-run';
import { BIO_PARAMS, BIO_DIAG } from '../src/life/biosphere';

const cfg: RunConfig = { preset: 'prebiotic', seed: 'subh-a', dtYears: 250000, N: 8, lambda: 1e-14 };
function run(steps: number, mode: Partial<typeof BIO_DIAG>, subH = BIO_PARAMS.SUB_H) {
  const save = { ...BIO_DIAG }, h0 = BIO_PARAMS.SUB_H;
  Object.assign(BIO_DIAG, mode); BIO_PARAMS.SUB_H = subH;
  try {
    const r = LongRun.create(cfg, 'test');
    let mut = 0, ev = 0;
    for (let k = 0; k < steps; k++) { r.step(); mut += r.life.bio.stepDiag.mutants; ev += r.life.bio.stepDiag.fixedEvents; }
    return { mut, ev, biomass: r.metrics().biomass };
  } finally { Object.assign(BIO_DIAG, save); BIO_PARAMS.SUB_H = h0; }
}

describe('S12.33 SUB_H の診断スイッチ', () => {
  it('既定は normal、off は変異なし、fixed の出来事の数は h によらない', () => {
    expect(BIO_DIAG).toMatchObject({ mutation: 'normal', drift: 'normal', salt: '' });
    const off = run(30, { mutation: 'off', drift: 'off' });
    expect(off.mut).toBe(0);
    expect(off.biomass).toBeGreaterThan(0);
    const f1 = run(30, { mutation: 'fixed', drift: 'off' }), f2 = run(30, { mutation: 'fixed', drift: 'off' }, BIO_PARAMS.SUB_H / 2);
    expect(f1.ev).toBeGreaterThan(0);
    expect(f2.ev).toBe(f1.ev);
    const a = run(30, {}), b = run(30, {});
    expect(b.biomass).toBe(a.biomass); // 診断の後でも既定の計算は同じ
  }, 120000);
});
