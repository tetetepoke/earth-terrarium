import { latLonToDir } from './cubesphere';
import { OXIDES } from './planet';
import { cellLatLon, elevationOf, type WorldState } from './world';
import { cellAlbedo } from './thermal';
import { ROCK_NAMES } from './tectonics';

/**
 * 環境データの参照API。
 * 将来の生態系・文明エンジンは WorldState の配列を直接触らず、このAPIを通して環境を読む。
 * まだ計算していない量は value: null と、それを計算するフェーズを返す（推測値やダミーは返さない）。
 */
export type Quantity<T = number> = { value: T | null; unit: string; phase?: string };

export interface CellSample {
  id: number;
  chunkId: number;
  lat: number;
  lon: number;
  area: Quantity;
  elevation: Quantity;
  surfaceHeight: Quantity;
  crustThickness: Quantity;
  crustDensity: Quantity;
  crustType: Quantity<string>;
  continentality: Quantity;
  rockOxides: Quantity<Record<string, number>>;
  surfaceState: Quantity<string>;
  waterDepth: Quantity;
  slope: Quantity;
  plateId: Quantity;
  crustAge: Quantity;
  rockType: Quantity<string>;
  volcanism: Quantity;
  seismicity: Quantity;
  surfaceTemperature: Quantity;
  airTemperature: Quantity;
  pressure: Quantity;
  humidity: Quantity;
  wind: Quantity<{ speed: number; direction: number }>;
  precipitation: Quantity;
  groundwater: Quantity;
  seaTemperature: Quantity;
  salinity: Quantity;
  snowIce: Quantity;
  albedo: Quantity;
  minerals: Quantity;
  sediment: Quantity;
  lastUpdate: Quantity;
}

const NOT_YET = (unit: string, phase: string): Quantity<never> => ({ value: null, unit, phase });

export function createEnvironmentAPI(w: WorldState) {
  function sampleCell(c: number): CellSample {
    const { lat, lon } = cellLatLon(w, c);
    const oxides: Record<string, number> = {};
    OXIDES.forEach((ox, k) => { oxides[ox] = w.rockOxides[c * OXIDES.length + k]; });
    const molten = w.surfaceState[c] === 1;
    const k = w.continentality[c];
    return {
      id: c, chunkId: w.chunks.ofCell[c], lat, lon,
      area: { value: w.area[c], unit: 'm²' },
      elevation: { value: elevationOf(w, c), unit: w.seaLevel === null ? 'm（平均表面基準）' : 'm（海面基準）' },
      surfaceHeight: { value: w.surfaceHeight[c], unit: 'm（基準球から）' },
      crustThickness: { value: molten ? null : w.crustThickness[c], unit: 'm', phase: molten ? '融解中（地殻なし）' : undefined },
      crustDensity: { value: w.crustDensity[c], unit: 'kg/m³' },
      crustType: { value: molten ? 'マグマオーシャン' : k > 0.66 ? '大陸地殻' : k < 0.33 ? '海洋地殻' : '大陸縁辺（遷移帯）', unit: '' },
      continentality: { value: k, unit: '0〜1' },
      rockOxides: { value: oxides, unit: '質量%' },
      surfaceState: { value: molten ? '融解' : '固体', unit: '' },
      waterDepth: { value: w.waterDepth[c], unit: 'm' },
      slope: { value: w.slope[c], unit: '度' },
      plateId: { value: w.plateId[c] >= 0 ? w.plateId[c] : null, unit: '', phase: w.plateId[c] < 0 ? 'マグマオーシャン（プレートなし）' : undefined },
      crustAge: { value: w.crustAge[c], unit: '年' },
      rockType: { value: molten ? 'マグマ' : ROCK_NAMES[w.rockType[c]] ?? '—', unit: '' },
      volcanism: { value: w.volcanism[c], unit: '0〜1' },
      seismicity: { value: w.seismicity[c], unit: 'N·m/年' },
      surfaceTemperature: { value: w.surfaceTemperature[c], unit: 'K' },
      airTemperature: NOT_YET('K', 'Phase 1-4 大気・気象'),
      pressure: NOT_YET('Pa', 'Phase 1-4 大気・気象'),
      humidity: NOT_YET('%', 'Phase 1-4 大気・気象'),
      wind: NOT_YET('m/s', 'Phase 1-4 大気・気象'),
      precipitation: NOT_YET('mm/年', 'Phase 1-4 大気・気象'),
      groundwater: NOT_YET('m', 'Phase 1-5 水循環'),
      seaTemperature: NOT_YET('K', 'Phase 1-6 海洋'),
      salinity: NOT_YET('‰', 'Phase 1-6 海洋'),
      snowIce: w.waterDepth[c] > 0 ? { value: w.seaIce[c], unit: 'm（海氷）' } : NOT_YET('m', 'Phase 1-5 水循環（陸の雪・氷河）'),
      albedo: { value: cellAlbedo(w.params.surfaceAlbedo, w.seaIce[c]), unit: '' },
      minerals: NOT_YET('', 'Phase 1-8 鉱物・資源'),
      sediment: NOT_YET('m', 'Phase 1-8 風化・侵食'),
      lastUpdate: { value: w.lastUpdate[c], unit: '年' }
    };
  }
  return {
    cellAt(lat: number, lon: number) { const d = latLonToDir(lat, lon); return w.grid.cellAt(d[0], d[1], d[2]); },
    sample(lat: number, lon: number) { return sampleCell(this.cellAt(lat, lon)); },
    sampleCell,
    cellCount: w.grid.cellCount
  };
}
