// 気候から決める植生（統合版。表示用の目安）。気温と雨の量から、緑の濃さ・色・草木の種類を決める。
import type { CellEnv } from '../atlas/habitat';
export type TreeKind = 'broad' | 'conifer' | 'palm' | 'acacia' | 'cactus';
export interface Flora { name: string; color: [number, number, number]; cover: number; trees: number; tree: TreeKind; grass: number; grassColor: number }

const F = (name: string, hex: number, cover: number, trees: number, tree: TreeKind, grass: number, grassColor: number): Flora =>
  ({ name, color: [(hex >> 16 & 255) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255], cover, trees, tree, grass, grassColor });
const BIOMES = {
  ice: F('氷の大地', 0xf4f8ff, 0, 0, 'conifer', 0, 0),
  tundra: F('ツンドラ', 0x9aa878, 0.75, 0, 'conifer', 0.35, 0xa8b070),
  taiga: F('針葉樹の森', 0x4f8a5a, 0.9, 0.5, 'conifer', 0.4, 0x6a9a58),
  forest: F('落葉樹の森', 0x5fae4a, 0.92, 0.48, 'broad', 0.55, 0x74b84c),
  rain: F('熱帯の森', 0x2f9446, 0.95, 0.62, 'palm', 0.6, 0x4aa850),
  savanna: F('サバンナ', 0xc8bc58, 0.88, 0.1, 'acacia', 0.75, 0xd8c050),
  steppe: F('草原', 0xa8c060, 0.88, 0.04, 'broad', 0.8, 0xb0c458),
  desert: F('砂漠', 0xecc988, 0.85, 0.05, 'cactus', 0.05, 0xc8b070)
};
/** 気候の分け方：Whittaker の気温×降水の図をおおまかにした区切り */
export function floraAt(e: CellEnv): Flora | null {
  if (e.depthM > 0) return null;
  const t = e.tempC, p = e.precipMm ?? 0;
  if (e.ice || t < -12) return BIOMES.ice;
  if (t < -3) return p < 120 ? { ...BIOMES.tundra, cover: 0.4, grass: 0.1 } : BIOMES.tundra;
  if (p < (t > 15 ? 300 : 200)) return BIOMES.desert;
  if (t < 4) return p < 350 ? BIOMES.steppe : BIOMES.taiga;
  if (t < 18) return p < 550 ? BIOMES.steppe : BIOMES.forest;
  return p < 1300 ? BIOMES.savanna : BIOMES.rain;
}
