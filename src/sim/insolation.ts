import type { CelestialState } from './celestial';
import type { CubeSphereGrid } from './cubesphere';

/**
 * 日射量（大気上端、W/m²）。
 * - 瞬間値：Q = F · max(0, n·s)（F：その時刻の太陽定数、n：地面の向き、s：太陽の方向）
 * - 日平均：Q̄ = (F/π)·(h₀ sinφ sinδ + cosφ cosδ sin h₀)、cos h₀ = −tanφ tanδ（極夜・白夜を含む）
 *   （Berger 1978 などで使われる標準式。1日の間の距離と赤緯の変化は無視）
 */
export function instantInsolation(grid: CubeSphereGrid, c: CelestialState, out: Float32Array) {
  const s = c.sunDir, g = grid.center;
  for (let i = 0; i < grid.cellCount; i++) {
    const mu = g[i * 3] * s[0] + g[i * 3 + 1] * s[1] + g[i * 3 + 2] * s[2];
    out[i] = mu > 0 ? c.flux * mu : 0;
  }
  return out;
}

export function dailyMeanInsolation(grid: CubeSphereGrid, c: CelestialState, out: Float32Array) {
  const g = grid.center, sd = Math.sin(c.declination), cd = Math.cos(c.declination);
  for (let i = 0; i < grid.cellCount; i++) {
    const sphi = Math.max(-1, Math.min(1, g[i * 3 + 1]));
    const cphi = Math.sqrt(Math.max(0, 1 - sphi * sphi));
    const x = cphi < 1e-9 ? (sphi * sd > 0 ? -1 : 1) : -(sphi / cphi) * (sd / cd);
    const h0 = x <= -1 ? Math.PI : x >= 1 ? 0 : Math.acos(x);
    out[i] = c.flux / Math.PI * (h0 * sphi * sd + cphi * cd * Math.sin(h0));
  }
  return out;
}
