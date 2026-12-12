import { describe, expect, it } from 'vitest';
import { startupMark, startupRecord } from '../src/startup-timing';

describe('起動の時間の計測（表示だけ）', () => {
  it('同じ段階は最初の1回だけ記録し、時刻は増える', () => {
    startupMark('a'); startupMark('b'); startupMark('a');
    const m = startupRecord().marks;
    expect(m.map(x => x.name)).toEqual(['a', 'b']);
    expect(m[1].t).toBeGreaterThanOrEqual(m[0].t);
  });
});
