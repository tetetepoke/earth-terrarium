import { latLonToDir } from './cubesphere';
import { OXIDES } from './planet';
import { cellLatLon, elevationOf, type WorldState } from './world';
import { surfaceAlbedo } from './thermal';
import { ROCK_NAMES } from './tectonics';
import { LAPSE, moistCycleActive, saturatedColumn } from './atmosphere';
import { YEAR } from './constants';
import { seawaterDensity } from './ocean';
import { resourceIndex, type ResourceIndex } from './resources';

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
  cloud: Quantity;
  soilMoisture: Quantity;
  riverDischarge: Quantity;
  lakeDepth: Quantity;
  glacier: Quantity;
  groundwater: Quantity;
  seaTemperature: Quantity;
  salinity: Quantity;
  current: Quantity<{ speed: number; direction: number }>;
  seawaterDensity: Quantity;
  snowIce: Quantity;
  albedo: Quantity;
  minerals: Quantity<ResourceIndex>;
  fossilFuels: Quantity;
  sediment: Quantity;
  lastUpdate: Quantity;
}

const NOT_YET = (unit: string, phase: string): Quantity<never> => ({ value: null, unit, phase });

/** 風の速さと、吹いてくる方角（北 = 0°、東 = 90°） */
function windOf(w: WorldState, c: number) { return flowOf(w.wind, w, c, true); }
/** 接線ベクトルの速さと方角。from = true なら吹いてくる方角、false なら流れていく方角 */
function flowOf(v: Float32Array, w: WorldState, c: number, from: boolean) {
  const d = w.grid.center, x = d[c * 3], y = d[c * 3 + 1], z = d[c * 3 + 2];
  const vx = v[c * 3], vy = v[c * 3 + 1], vz = v[c * 3 + 2];
  const r = Math.hypot(x, z) || 1;
  const east = (vx * z - vz * x) / r;
  const north = vy * r - (vx * x + vz * z) * y / r;
  const speed = Math.hypot(vx, vy, vz);
  const s = from ? -1 : 1;
  return { speed, direction: (Math.atan2(s * east, s * north) * 180 / Math.PI + 360) % 360 };
}

export function createEnvironmentAPI(w: WorldState) {
  const moist = moistCycleActive(w);
  const wind = (c: number) => windOf(w, c);
  const DRY = 'Phase 1-4：水蒸気の多い高温の大気では未計算';
  function sampleCell(c: number): CellSample {
    const { lat, lon } = cellLatLon(w, c);
    const oxides: Record<string, number> = {};
    OXIDES.forEach((ox, k) => { oxides[ox] = w.rockOxides[c * OXIDES.length + k]; });
    const molten = w.surfaceState[c] === 1;
    const k = w.continentality[c];
    const ta = w.surfaceTemperature[c] - (w.waterDepth[c] > 0 ? 0 : LAPSE * Math.max(0, elevationOf(w, c)));
    const ws = saturatedColumn(ta);
    const land = w.waterDepth[c] <= 0 && !molten;
    const sea = w.waterDepth[c] > 0 && !molten;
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
      airTemperature: { value: ta, unit: 'K（地上、気温減率 6.5 K/km）' },
      pressure: { value: w.pressure[c], unit: 'Pa（海面更正）' },
      humidity: moist && isFinite(ws) ? { value: Math.min(100, 100 * w.vapor[c] / ws), unit: '%（気柱の相対湿度）' } : NOT_YET('%', DRY),
      wind: { value: wind(c), unit: 'm/s・度（吹いてくる方角、北=0）' },
      precipitation: moist ? { value: w.precipMean[c] * YEAR, unit: 'mm/年（1年の移動平均）' } : NOT_YET('mm/年', DRY),
      cloud: moist ? { value: w.cloud[c], unit: '0〜1' } : NOT_YET('', DRY),
      soilMoisture: w.waterDepth[c] > 0 || molten ? { value: null, unit: 'mm', phase: molten ? '融解中' : '海' } : { value: w.soilWater[c], unit: 'mm（最大 150）' },
      groundwater: land ? { value: w.groundwater[c], unit: 'mm（水柱）' } : { value: null, unit: 'mm', phase: molten ? '融解中' : '海' },
      riverDischarge: land ? { value: w.discharge[c] / 1000, unit: 'm³/s' } : { value: null, unit: 'm³/s', phase: '海' },
      lakeDepth: land ? { value: w.lake[c] / 1000, unit: 'm' } : { value: null, unit: 'm', phase: '海' },
      glacier: land ? { value: w.glacier[c] / 917, unit: 'm（氷の厚さ）' } : { value: null, unit: 'm', phase: '海' },
      seaTemperature: sea ? { value: w.surfaceTemperature[c], unit: 'K（混合層）' } : { value: null, unit: 'K', phase: molten ? '融解中' : '陸' },
      salinity: sea ? { value: w.salinity[c], unit: 'psu（‰）' } : { value: null, unit: 'psu', phase: molten ? '融解中' : '陸' },
      current: sea ? { value: flowOf(w.current, w, c, false), unit: 'm/s・度（流れていく方角、北=0）' } : { value: null, unit: 'm/s', phase: molten ? '融解中' : '陸' },
      seawaterDensity: sea ? { value: seawaterDensity(w.surfaceTemperature[c], w.salinity[c]), unit: 'kg/m³（線形の状態方程式）' } : { value: null, unit: 'kg/m³', phase: molten ? '融解中' : '陸' },
      snowIce: w.waterDepth[c] > 0 ? { value: w.seaIce[c], unit: 'm（海氷）' } : { value: w.snow[c], unit: 'mm（積雪の水当量）' },
      albedo: { value: surfaceAlbedo(w, c), unit: '' },
      minerals: molten ? { value: null, unit: '', phase: '融解中' } : { value: resourceIndex(w, c), unit: '有望度 0〜1（できる条件のそろい具合。量は計算しない）' },
      fossilFuels: NOT_YET('', 'Phase 2 生命（石炭・石油・天然ガス・縞状鉄鉱層は生物が必要）'),
      sediment: molten ? { value: null, unit: 'm', phase: '融解中' } : { value: w.sediment[c], unit: 'm（侵食・堆積で動いた岩くず。正 = たまった）' },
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
