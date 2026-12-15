/**
 * S12.37（チャッピー S12.36 項目2）：独立 C/H/N/O/S 台帳の実装の第 1 段（試作：炭素だけ）。
 *
 * 目的：環境の元素の台帳（src/sim/minerals.ts の 8 貯蔵庫と「総量の基準」）を使わずに、各エンジンが実際に持っている在庫と、
 * 系の境界を越える流れの累積だけから炭素の保存を測る。台帳の基準は生命との交換のたびに動き、C は海水・大気に生物の分も含めて
 * 数えるので二重計上になる（scripts/lib/global-budget.ts の説明）。ここではその台帳を一切使わない。
 *
 * 境界（系の内側の在庫）：
 *  - 大気の CO₂（w.carbon[0] kg → mol）・海の交換できる炭素（R − 大気、R = carbon[0] / 大気の割合）・大気の CH₄・CO（組成 × 大気の mol）
 *  - 堆積物の有機炭素（w.chemState[0]：生命が埋めた分。酸化的風化の元）
 *  - 生命エンジンの分子の C・生物圏の在庫の C（Biosphere.inventory）
 *  - 生物の CH₄ の「流れの途中」：生命が出した CH₄ は平滑化した速さ bioCH4Source として次の刻みの大気化学で足される。
 *    次の刻みの長さが今と同じ dt なら、まだ大気に入っていない量は bioCH4Source × dt（漸化式が同じ：仮定は dt が一定）
 * 境界の外との流れ（累積。符号は系へ入る向きを +）：
 *  + 火山の CO₂ の放出（w.carbon[2]：累計 kg。マントル・沈み込みの戻りは系の外として扱う＝内部移送とは数えない）
 *  − ケイ酸塩・海底の風化で炭酸塩へ（Chemistry.weathering × dt。炭酸塩の在庫はモデルに無いので外へ出たとする）
 *  + 非生物の CH₄ の放出（Chemistry.photo.ch4Source × dt）
 *  − 菱鉄鉱の埋没（Biosphere の累計 siderite、FeCO₃ の C は Fe と 1:1）
 * 二重計上の回避：生命が埋めた有機炭素は w.chemState[0] と環境の台帳の堆積物の両方に入る（applyLifeExchange）。ここでは
 * chemState[0] だけを数え、台帳の堆積物は数えない。菱鉄鉱の C は台帳の堆積物にだけ入るので、生物圏の累計で外へ出たと数える。
 *
 * 残差 = 在庫の合計 −（初期の在庫の合計 + 入った累計 − 出た累計）。0 でなければ、境界の経路の数え漏れか、エンジンの
 * 保存しない式（打ち切り・割合の変化での R の変化など）がある。この段では合否を判定せず、どの経路が閉じていないかを測る。
 * H・N・O・S（H の散逸・H-α・FeCO₃ の 1:1:3 の O・水の H₂O）は次の段。
 */
export const M_CO2 = 0.0440095; // kg/mol

export interface CStocks { atmCO2: number; oceanC: number; atmCH4: number; atmCO: number; sedOrgC: number; lifeEngine: number; biosphere: number; ch4InFlight: number }
export interface CFlows { volcanic: number; weathering: number; abioticCH4: number; siderite: number }
export const sumStocks = (s: CStocks) => s.atmCO2 + s.oceanC + s.atmCH4 + s.atmCO + s.sedOrgC + s.lifeEngine + s.biosphere + s.ch4InFlight;
/** 外との正味の累積（入 − 出） */
export const netFlow = (f: CFlows) => f.volcanic + f.abioticCH4 - f.weathering - f.siderite;

export const STOCK_KEYS = ['atmCO2', 'oceanC', 'atmCH4', 'atmCO', 'sedOrgC', 'lifeEngine', 'biosphere', 'ch4InFlight'] as const;
export const FLOW_KEYS = ['volcanic', 'weathering', 'abioticCH4', 'siderite'] as const;

/**
 * S12.38（チャッピー S12.37 項目4）：在庫・流れの検査。S12.37 の版は {...s0, ...s} で同じキーの s0 を s で上書きして
 * s0 の非有限・負を見逃し、負も s だけを見ていた。ここでは初期・現在・流れを別々に、欠損キー・余分なキー・非有限・負を判定する。
 */
function checkRecord(label: string, rec: object, keys: readonly string[]) {
  const r = rec as Record<string, unknown>;
  for (const k of keys) {
    if (!(k in r)) throw new Error(`${label} のキー ${k} が欠損`);
    const v = r[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${label} の ${k} が非有限（${String(v)}）`);
    if (v < 0) throw new Error(`${label} の ${k} が負（${v}）`);
  }
  for (const k of Object.keys(r)) if (!keys.includes(k)) throw new Error(`${label} に未知のキー ${k}`);
}

/**
 * 炭素の残差（mol）と相対残差（初期の在庫の合計に対して）。在庫・流れの欠損・非有限・負と、合計の overflow は例外。
 * 初期の在庫の合計が 0 のときは相対残差を定義しない（rel = null、relDefined = false。絶対残差 abs で判定する）。
 */
export function carbonResidual(s0: CStocks, s: CStocks, flows: CFlows) {
  checkRecord('初期の在庫', s0, STOCK_KEYS);
  checkRecord('在庫', s, STOCK_KEYS);
  checkRecord('累積の流れ', flows, FLOW_KEYS);
  const T0 = sumStocks(s0), T = sumStocks(s), net = netFlow(flows), expect = T0 + net;
  for (const [k, v] of [['初期の在庫の合計', T0], ['在庫の合計', T], ['正味の流れ', net], ['期待値', expect]] as const)
    if (!Number.isFinite(v)) throw new Error(`${k} が overflow（${v}）`);
  const abs = T - expect;
  if (!Number.isFinite(abs)) throw new Error(`残差が overflow（${abs}）`);
  const relDefined = T0 > 0;
  return { total0: T0, total: T, expected: expect, abs, rel: relDefined ? abs / T0 : null, relDefined };
}
