import { DISPLAY_RADIUS } from '../sim/constants';

/**
 * 視点の段階（Visual Phase 1）。カメラの注視点からの距離（描画単位、地球の半径 = DISPLAY_RADIUS）で決める。
 * 6 の顕微鏡は距離ではなく、地表の視点から入る別の画面（模式図）。
 */
export interface ZoomStage { id: number; key: string; icon: string; label: string; short: string; distance: number; tilt: number }

export const ZOOM_STAGES: ZoomStage[] = [
  { id: 1, key: 'space', icon: '🌍', label: '宇宙から見た地球', short: '宇宙', distance: DISPLAY_RADIUS * 2.2, tilt: 0 },
  { id: 2, key: 'continent', icon: '🗺️', label: '大陸全体', short: '大陸', distance: DISPLAY_RADIUS * 0.75, tilt: 0.25 },
  { id: 3, key: 'region', icon: '⛰️', label: '山脈や海岸などの地域', short: '地域', distance: DISPLAY_RADIUS * 0.14, tilt: 0.75 },
  { id: 4, key: 'landscape', icon: '🏞️', label: '地表の立体的な風景', short: '風景', distance: DISPLAY_RADIUS * 0.014, tilt: 1.15 },
  { id: 5, key: 'habitat', icon: '🦠', label: '生物が生活する環境', short: '生息地', distance: DISPLAY_RADIUS * 0.00035, tilt: 1.32 },
  { id: 6, key: 'micro', icon: '🔬', label: '微生物を観察する顕微鏡', short: '顕微鏡', distance: DISPLAY_RADIUS * 0.00035, tilt: 1.32 }
];

/** 距離の境目（この距離より近いと次の段階） */
const BOUNDS = [DISPLAY_RADIUS * 1.35, DISPLAY_RADIUS * 0.33, DISPLAY_RADIUS * 0.05, DISPLAY_RADIUS * 0.002];

/** 距離 → 段階（1〜5） */
export function stageOfDistance(d: number): number {
  let s = 1;
  for (const b of BOUNDS) if (d < b) s++;
  return s;
}

/** 段階の中での進み具合 0〜1（表示の切り替えをなめらかにするため） */
export function stageProgress(d: number): number {
  const s = stageOfDistance(d);
  const hi = s === 1 ? DISPLAY_RADIUS * 5 : BOUNDS[s - 2];
  const lo = s === 5 ? 0.012 : BOUNDS[s - 1];
  return Math.min(1, Math.max(0, Math.log(hi / d) / Math.log(hi / lo)));
}
