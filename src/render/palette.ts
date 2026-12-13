/**
 * 表示モードごとの配色（ポップなローポリ用、写真風の色は使わない）。
 * 色はすべて物理量から決める。物理量が無いものは色で表現しない。
 */
export type MapMode = 'normal' | 'elevation' | 'crust' | 'thickness' | 'depth' | 'slope' | 'chunks' | 'temperature' | 'insolation' | 'plates' | 'geology' | 'crustAge' | 'rock' | 'rain' | 'pressure' | 'wind' | 'water' | 'current' | 'salinity' | 'erosion' | 'resources' | 'disasters' | 'organics' | 'reactions' | 'origin' | 'molecules' | 'protocells' | 'biomass' | 'oxygen' | 'iron' | 'bif' | 'uv' | 'aerobe' | 'deepO2' | 'nitrate' | 'tectonics' | 'o2flux' | 'photo' | 'landform' | 'habitat' | 'diversity';

export const MAP_MODES: { id: MapMode; label: string; legend: string }[] = [
  { id: 'normal', label: 'ふつう', legend: '岩石の種類と標高から着色（生命誕生前のため植生は無し）' },
  { id: 'elevation', label: '標高', legend: '海面基準の標高　深い海 → 浅い海 → 低地 → 高地' },
  { id: 'crust', label: '地殻', legend: '海洋地殻（玄武岩質）→ 大陸地殻（花崗岩〜安山岩質）' },
  { id: 'thickness', label: '地殻の厚さ', legend: '薄い（約5 km）→ 厚い（約50 km）' },
  { id: 'depth', label: '水深', legend: '浅い → 深い（陸は灰色）' },
  { id: 'slope', label: '傾斜', legend: '平ら → 急（物理セル間の勾配）' },
  { id: 'chunks', label: 'チャンク', legend: '物理計算のチャンク（8×8セル）とセルの区切り' }
];

export type RGB = [number, number, number];

function mix(a: RGB, b: RGB, t: number): RGB {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}
function ramp(stops: [number, RGB][], v: number): RGB {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) return mix(stops[i - 1][1], stops[i][1], (v - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  }
  return stops[stops.length - 1][1];
}
const hex = (h: number): RGB => [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];

// 地表（生命誕生前の岩石の色をポップに）
const BASALT = hex(0x6f6a86), BASALT_HI = hex(0x8c84a3);
const SAND = hex(0xf3d39b), TERRACOTTA = hex(0xe39a6a), ROCK = hex(0xb47f6e), PEAK = hex(0xe6d8e4);
const SEAFLOOR_SHALLOW = hex(0x8fb6c8), SEAFLOOR_DEEP = hex(0x4a5a8a);
export const WATER_SHALLOW = hex(0x6fe0ee), WATER_DEEP = hex(0x2f6fe0), ICE = hex(0xe8f6ff);
const MAGMA_DARK = hex(0x4a2335), MAGMA_HOT = hex(0xff7a2e), MAGMA_GLOW = hex(0xffd060);

export interface SurfaceAttrs {
  elevation: number;     // 海面基準 [m]（海が無ければ平均表面基準）
  continentality: number;
  thickness: number;     // m
  slope: number;         // 度
  underwater: boolean;
  molten: boolean;
  noise: number;         // -1..1 表示のゆらぎ
  chunkParity: number;   // 0/1
  cellParity: number;    // 0/1
}

export function surfaceColor(mode: MapMode, a: SurfaceAttrs): RGB {
  if (a.molten && mode === 'normal') {
    const t = a.noise * 0.5 + 0.5;
    return t > 0.62 ? mix(MAGMA_HOT, MAGMA_GLOW, (t - 0.62) * 3) : mix(MAGMA_DARK, MAGMA_HOT, Math.max(0, t - 0.35) * 2.5);
  }
  switch (mode) {
    case 'normal': {
      if (a.underwater) return mix(SEAFLOOR_SHALLOW, SEAFLOOR_DEEP, -a.elevation / 4500);
      const e = a.elevation;
      const felsic = ramp([[0, SAND], [500, TERRACOTTA], [1500, ROCK], [3200, PEAK]], e + a.noise * 120);
      const mafic = mix(BASALT, BASALT_HI, e / 2500);
      return mix(mafic, felsic, a.continentality * 1.4 - 0.2);
    }
    case 'elevation':
      return ramp([[-6000, hex(0x1d2f7a)], [-3000, hex(0x2f5fd0)], [-200, hex(0x7fd8f0)], [0, hex(0xa8e6a0)], [600, hex(0xf2e38a)], [1800, hex(0xe0935a)], [3500, hex(0x9a5a4a)], [5500, hex(0xffffff)]], a.elevation);
    case 'crust':
      return mix(hex(0x4f5fa8), hex(0xf0a064), a.continentality);
    case 'thickness':
      return ramp([[5000, hex(0x3b2f7a)], [15000, hex(0x2f8fb0)], [30000, hex(0x5fd08a)], [45000, hex(0xf6e05a)]], a.thickness);
    case 'depth':
      return a.underwater ? ramp([[0, hex(0xc8f4ff)], [1000, hex(0x6fd0f0)], [4000, hex(0x2f5fd0)], [7000, hex(0x16205a)]], -a.elevation) : hex(0xb8b4bc);
    case 'slope':
      return ramp([[0, hex(0xf6f2ff)], [0.5, hex(0xf6d47a)], [2, hex(0xf08a4a)], [6, hex(0xb02a4a)]], a.slope);
    case 'temperature':
    case 'insolation':
    case 'plates':
    case 'geology':
    case 'crustAge':
    case 'rock':
    case 'rain':
    case 'pressure':
    case 'wind':
    case 'water':
    case 'current':
    case 'salinity':
    case 'erosion':
    case 'resources':
    case 'disasters':
    case 'organics':
    case 'reactions':
    case 'origin':
    case 'molecules':
    case 'protocells':
    case 'biomass':
    case 'oxygen':
    case 'iron':
    case 'bif':
    case 'uv':
    case 'aerobe':
    case 'deepO2':
    case 'nitrate':
    case 'tectonics':
    case 'o2flux':
    case 'photo':
    case 'landform':
    case 'habitat':
    case 'diversity':
      return surfaceColor('normal', a); // 動く量はシェーダーで塗る（surface-material.ts）
    case 'chunks': {
      const base = a.chunkParity ? hex(0xf7c6d9) : hex(0xbfe3f7);
      return a.cellParity ? base : mix(base, hex(0x6a6a9a), 0.18);
    }
  }
}

export function waterColor(depth: number, frozen: boolean): RGB {
  if (frozen) return mix(ICE, hex(0xb8dcf2), depth / 6000);
  return ramp([[0, WATER_SHALLOW], [600, hex(0x45b6ec)], [3500, WATER_DEEP], [7000, hex(0x2449b8)]], depth);
}
