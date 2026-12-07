import { G, L_SUN, M_SUN, YEAR } from './constants';
import { latLonToDir, type Vec3 } from './cubesphere';
import type { Derived, PlanetParams } from './planet';

/**
 * 天体エンジン：太陽と月の位置を、時刻から解析的に求める（時間刻みに依存しない）。
 *
 * - 公転：ケプラー方程式 M = E − e sin E をニュートン法で解き、真近点角 ν と距離 r を得る
 * - 太陽の黄経 λ = ν + ϖ（ϖ：近日点の黄経。地球の値 282.94° を全惑星に使う＝仮定）
 * - 赤緯 δ = asin(sin ε sin λ)、赤経 α = atan2(cos ε sin λ, cos λ)（ε：地軸の傾き）
 * - 自転：恒星時 θ = 2π t / P_自転。太陽直下点の経度 = α − θ
 * - 月：黄道面上の円軌道（軌道傾斜 5.1° は省略＝近似）。周期は derive() の値
 * - 時刻 t = 0 は北半球の春分（λ = 0）、経度0の地点が真夜中になる向きから始める
 */
export const PERIHELION_LONGITUDE = 282.94 * Math.PI / 180;

export interface CelestialState {
  t: number;              // s（初期状態からの経過）
  meanAnomaly: number;
  trueAnomaly: number;
  distance: number;       // m（太陽までの距離）
  solarLongitude: number; // rad（0 = 北半球の春分、π/2 = 夏至）
  declination: number;    // rad
  subsolarLon: number;    // rad
  sunDir: Vec3;           // 惑星固定座標での太陽の方向（単位ベクトル）
  flux: number;           // W/m²（その時刻の太陽定数）
  moonDir: Vec3;
  moonPhase: number;      // 0 = 新月, 0.5 = 満月
}

export function solveKepler(M: number, e: number) {
  let E = e < 0.8 ? M : Math.PI;
  for (let i = 0; i < 30; i++) {
    const d = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-14) break;
  }
  return E;
}

function trueToMean(nu: number, e: number) {
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
  return E - e * Math.sin(E);
}

export function celestialAt(p: PlanetParams, d: Derived, t: number): CelestialState {
  const e = p.eccentricity, a = p.semiMajorAxis, eps = p.axialTilt * Math.PI / 180;
  // t = 0 で春分（λ = 0 → ν = −ϖ）になるよう平均近点角の初期値を決める
  const M0 = trueToMean(-PERIHELION_LONGITUDE, e);
  const n = 2 * Math.PI / d.orbitalPeriod;
  const M = wrap(M0 + n * t);
  const E = solveKepler(M, e);
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  const r = a * (1 - e * Math.cos(E));
  const lambda = wrap(nu + PERIHELION_LONGITUDE);
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  // 恒星時：t = 0 で春分点（α=0）が経度180°の真上 → 経度0は真夜中
  const theta = 2 * Math.PI * t / p.rotationPeriod + Math.PI;
  const subsolarLon = wrapPi(ra - theta);
  const sunDir = latLonToDir(dec * 180 / Math.PI, subsolarLon * 180 / Math.PI);
  const flux = p.starLuminosity * luminosityFactor(p, t / YEAR) / (4 * Math.PI * r * r);
  // 月（黄道面上の円軌道）：t = 0 で新月
  let moonDir: Vec3 = [0, 0, 1], phase = 0;
  if (p.moonMass > 0) {
    const Pm = 2 * Math.PI * Math.sqrt(p.moonDistance ** 3 / (G * (p.planetMass + p.moonMass)));
    const lm = wrap(lambda + 2 * Math.PI * t / Pm);
    const decM = Math.asin(Math.sin(eps) * Math.sin(lm));
    const raM = Math.atan2(Math.cos(eps) * Math.sin(lm), Math.cos(lm));
    moonDir = latLonToDir(decM * 180 / Math.PI, wrapPi(raM - theta) * 180 / Math.PI);
    phase = wrap(lm - lambda) / (2 * Math.PI);
  }
  return { t, meanAnomaly: M, trueAnomaly: nu, distance: r, solarLongitude: lambda, declination: dec, subsolarLon, sunDir, flux, moonDir, moonPhase: phase };
}

/**
 * 平衡潮汐の高さ [m]（月と太陽の起潮力による海面の理論的な盛り上がり、海の動きは含まない）
 * η = (m/M)(R⁴/d³)·P₂(cos ψ)、P₂(x) = (3x² − 1)/2（ψ：天体直下点からの角距離）
 */
export function equilibriumTide(p: PlanetParams, c: CelestialState, dir: Vec3) {
  const R = p.planetRadius, M = p.planetMass;
  const p2 = (x: number) => (3 * x * x - 1) / 2;
  const cm = dir[0] * c.moonDir[0] + dir[1] * c.moonDir[1] + dir[2] * c.moonDir[2];
  const cs = dir[0] * c.sunDir[0] + dir[1] * c.sunDir[1] + dir[2] * c.sunDir[2];
  const moon = p.moonMass > 0 ? (p.moonMass / M) * R ** 4 / p.moonDistance ** 3 * p2(cm) : 0;
  const sun = (p.starMass / M) * R ** 4 / c.distance ** 3 * p2(cs);
  return moon + sun;
}

/** 北半球の季節（太陽黄経から） */
export function seasonOf(lambda: number): { name: string; icon: string } {
  const q = Math.floor(wrap(lambda) / (Math.PI / 2));
  return [{ name: '春', icon: '🌸' }, { name: '夏', icon: '🌻' }, { name: '秋', icon: '🍁' }, { name: '冬', icon: '❄️' }][q];
}

export function wrap(x: number) { const t = 2 * Math.PI; return ((x % t) + t) % t; }
function wrapPi(x: number) { const w = wrap(x + Math.PI) - Math.PI; return w; }

/**
 * 恒星の進化による明るさの変化（Phase 1-10、46億年の長期計算のため）。太陽に似た恒星（質量が太陽の 0.8〜1.2 倍）だけ。
 * Gough (1981)：L(t) = L☉ / (1 + 0.4·(1 − t/4.57 Gyr))。初期条件の明るさ L₀ から開始時の恒星の年齢 a₀ を逆算し、
 * そこから simYears 進んだ明るさとの比を返す（他の恒星は 1 ＝ 変えない）
 */
/** 開始時の恒星（と惑星系）の年齢 [年]。太陽に似た恒星だけ（他は null）。明るさ L₀ から Gough (1981) を逆に解く */
export function initialSystemAge(p: PlanetParams): number | null {
  const m = p.starMass / M_SUN;
  if (m < 0.8 || m > 1.2) return null;
  const ratio = L_SUN / p.starLuminosity;
  return Math.min(1.5, Math.max(0, 1 - (ratio - 1) / 0.4)) * SUN_AGE;
}
export function luminosityFactor(p: PlanetParams, simYears: number) {
  const m = p.starMass / M_SUN;
  if (m < 0.8 || m > 1.2 || !(simYears > 0)) return 1;
  simYears = Math.round(simYears / 100) * 100; // 100年単位（保存→復元で時刻の丸めが違っても同じ値になるように）
  const ratio = L_SUN / p.starLuminosity; // = 1 + 0.4(1 − a₀/t☉)
  const a0 = Math.min(1.5, Math.max(0, 1 - (ratio - 1) / 0.4)) * SUN_AGE;
  const L = (age: number) => 1 / (1 + 0.4 * (1 - Math.min(age, 1.6 * SUN_AGE) / SUN_AGE));
  return L(a0 + simYears) / L(a0);
}
export const SUN_AGE = 4.57e9;
