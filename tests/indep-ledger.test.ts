/**
 * S12.37（チャッピー S12.36 項目2）：独立台帳の第 1 段（炭素の試作）の勘定の回帰テスト（scripts/lib/indep-ledger.ts）。
 * 在庫の合計と境界の流れの累積から残差を出すこと、非有限・負の在庫と流れを拒否すること。
 */
import { describe, it, expect } from 'vitest';
import { carbonResidual, sumStocks, netFlow, type CStocks } from '../scripts/lib/indep-ledger';

const S = (o: Partial<CStocks> = {}): CStocks => ({ atmCO2: 10, oceanC: 100, atmCH4: 1, atmCO: 0, sedOrgC: 0, lifeEngine: 0, biosphere: 0, ch4InFlight: 0, ...o });
const F0 = { volcanic: 0, weathering: 0, abioticCH4: 0, siderite: 0 };

describe('S12.37 独立台帳（炭素）', () => {
  it('内部の移動だけなら残差 0', () => {
    const r = carbonResidual(S(), S({ atmCO2: 5, biosphere: 3, sedOrgC: 2 }), F0);
    expect(r.abs).toBe(0); expect(r.total0).toBe(111);
  });
  it('境界の流れ（火山 +・風化 −・非生物の CH₄ +・菱鉄鉱 −）を数える', () => {
    const f = { volcanic: 20, weathering: 5, abioticCH4: 2, siderite: 3 };
    expect(netFlow(f)).toBe(14);
    expect(carbonResidual(S(), S({ atmCO2: 24 }), f).abs).toBe(0);
    // 数え漏れの流れは残差に出る
    expect(carbonResidual(S(), S({ atmCO2: 24 }), { ...f, siderite: 0 }).abs).toBe(-3);
  });
  it('流れの途中の CH₄ も在庫に数える', () => {
    expect(sumStocks(S({ ch4InFlight: 4 }))).toBe(115);
  });
  it('非有限・負の在庫と流れを拒否する', () => {
    expect(() => carbonResidual(S(), S({ oceanC: NaN }), F0)).toThrow(/非有限/);
    expect(() => carbonResidual(S(), S({ biosphere: -1 }), F0)).toThrow(/負/);
    expect(() => carbonResidual(S(), S(), { ...F0, weathering: -1 })).toThrow(/流れ/);
  });
});
