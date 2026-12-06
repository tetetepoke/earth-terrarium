import type { WorldState } from './world';
import type { HistoryEvent } from './history';

/**
 * 地球の歴史の時系列（Phase 1-10）。保存のたびに、地球全体の代表の量を1点ずつ記録する。
 * - 点の数は最大 MAX_POINTS。超えたら古い方の半分を1つおきに間引く（最近ほど細かく、昔ほど粗く残る）
 * - 大陸の分布は低い解像度（16×16×6 セル、1ビット/セル）で、MAP_EVERY 年ごとに1枚（大陸の移動の履歴）
 * - 大きな出来事（災害・気候の変化）は種類ごとに数を数え、目立つもの（MAX_EVENTS 件）を残す
 * どの値も計算した量そのもので、補間や推定で作った点は入れない。
 */
export interface TimelinePoint {
  t: number;      // 年
  T: number;      // 全球平均気温 K
  sea: number;    // 陸の水による海面の変化 m
  co2: number;    // ppm
  o2: number;     // 乾燥大気の酸素のモル分率
  ocean: number;  // 海洋面積の割合
  ice: number;    // 陸の氷 kg
  precip: number; // 全球の降水 mm/年
  heat: number;   // 内部の熱流量 TW
  deposits: number; // 鉱床の数
  cu: number;     // 鉱床の銅 kg
}
export interface TimelineMap { t: number; bits: string } // base64、16×16×6 セル
export interface Timeline { points: TimelinePoint[]; maps: TimelineMap[]; events: HistoryEvent[]; counts: Record<string, number> }

export const MAX_POINTS = 4000;
export const MAX_EVENTS = 1000;
export const MAP_N = 16;

export function emptyTimeline(): Timeline { return { points: [], maps: [], events: [], counts: {} }; }

/** 1点を加える（同じ時刻なら置き換え） */
export function addPoint(tl: Timeline, p: TimelinePoint) {
  const last = tl.points[tl.points.length - 1];
  if (last && Math.abs(last.t - p.t) < 1e-6) tl.points[tl.points.length - 1] = p;
  else if (!last || p.t > last.t) tl.points.push(p);
  else { tl.points = tl.points.filter(q => q.t < p.t); tl.points.push(p); } // 過去へ戻った（読み込み直し）：それより後を捨てる
  if (tl.points.length > MAX_POINTS) {
    const half = Math.floor(tl.points.length / 2);
    tl.points = [...tl.points.slice(0, half).filter((_, i) => i % 2 === 0), ...tl.points.slice(half)];
  }
}

/** 大陸の分布の地図（その時刻の大陸らしさ > 0.5 のセル） */
export function continentMap(w: WorldState): string {
  const bits = new Uint8Array(Math.ceil(6 * MAP_N * MAP_N / 8));
  let k = 0;
  for (let f = 0; f < 6; f++) for (let j = 0; j < MAP_N; j++) for (let i = 0; i < MAP_N; i++, k++) {
    const u = (i + 0.5) / MAP_N * 2 - 1, v = (j + 0.5) / MAP_N * 2 - 1;
    const d = faceDir(f, u, v);
    const c = w.grid.cellAt(d[0], d[1], d[2]);
    if (w.continentality[c] > 0.5 && w.waterDepth[c] <= 0) bits[k >> 3] |= 1 << (k & 7);
  }
  return b64(bits);
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64(b: Uint8Array) {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '=');
  }
  return s;
}
/** 地図のビット列（base64）→ セルごとの 0/1 */
export function decodeMap(s: string): Uint8Array {
  const out = new Uint8Array(6 * MAP_N * MAP_N);
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i += 4) {
    const n = (B64.indexOf(s[i]) << 18) | (B64.indexOf(s[i + 1]) << 12) | ((s[i + 2] === '=' ? 0 : B64.indexOf(s[i + 2])) << 6) | (s[i + 3] === '=' ? 0 : B64.indexOf(s[i + 3]));
    bytes.push((n >> 16) & 255); if (s[i + 2] !== '=') bytes.push((n >> 8) & 255); if (s[i + 3] !== '=') bytes.push(n & 255);
  }
  for (let k = 0; k < out.length; k++) out[k] = (bytes[k >> 3] >> (k & 7)) & 1;
  return out;
}
function faceDir(f: number, u: number, v: number): [number, number, number] {
  const m: [number, number, number][] = [[1, -v, -u], [-1, -v, u], [u, 1, v], [u, -1, -v], [u, -v, 1], [-u, -v, -1]];
  const d = m[f], l = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** 地図を加える（前の地図から mapEvery 年以上たっていれば） */
export function addMap(tl: Timeline, w: WorldState, mapEvery: number) {
  const last = tl.maps[tl.maps.length - 1];
  if (last && w.simTime - last.t < mapEvery && w.simTime >= last.t) return;
  if (last && w.simTime < last.t) tl.maps = tl.maps.filter(m => m.t < w.simTime);
  tl.maps.push({ t: w.simTime, bits: continentMap(w) });
  if (tl.maps.length > 400) tl.maps = tl.maps.filter((_, i) => i % 2 === 0 || i === tl.maps.length - 1);
}

const IMPORTANT: Record<string, (e: HistoryEvent) => number> = {
  impact: e => 10 + (e.magnitude ?? 0), iceAgeStart: () => 9, iceAgeEnd: () => 9, cooling: e => 6 + Math.abs(e.magnitude ?? 0), warming: e => 6 + Math.abs(e.magnitude ?? 0),
  seaRise: e => 5 + Math.abs(e.magnitude ?? 0) / 10, seaFall: e => 5 + Math.abs(e.magnitude ?? 0) / 10, eruption: e => (e.magnitude ?? 0), earthquake: e => (e.magnitude ?? 0) - 3,
  tsunami: () => 5, cyclone: e => (e.magnitude ?? 0), storm: () => 2, flood: () => 2, drought: () => 2
};
/** 出来事を数え、目立つものを残す */
export function addEvents(tl: Timeline, events: HistoryEvent[]) {
  for (const e of events) {
    if (!(e.kind in IMPORTANT)) continue;
    tl.counts[e.kind] = (tl.counts[e.kind] ?? 0) + 1;
    tl.events.push(e);
  }
  if (tl.events.length > MAX_EVENTS) {
    const score = (e: HistoryEvent) => IMPORTANT[e.kind]?.(e) ?? 0;
    const keep = [...tl.events].sort((a, b) => score(b) - score(a)).slice(0, MAX_EVENTS);
    const set = new Set(keep);
    tl.events = tl.events.filter(e => set.has(e));
  }
}

/** いまの地球から1点を作る */
export function samplePoint(w: WorldState, extra: { co2Ppm: number; o2: number; precip: number; heatFlowW: number; deposits: number; cuKg: number }): TimelinePoint {
  let T = 0, A = 0, ice = 0;
  for (let c = 0; c < w.grid.cellCount; c++) { T += w.surfaceTemperature[c] * w.area[c]; A += w.area[c]; ice += w.glacier[c] * w.area[c]; }
  return {
    t: w.simTime, T: T / A, sea: w.waterOffset[0] / 1025 / Math.max(1, w.stats.oceanArea), co2: extra.co2Ppm, o2: extra.o2, ocean: w.stats.oceanFraction,
    ice, precip: extra.precip, heat: extra.heatFlowW / 1e12, deposits: extra.deposits, cu: extra.cuKg
  };
}
