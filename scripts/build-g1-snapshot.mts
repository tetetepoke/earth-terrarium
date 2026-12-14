// Phase G1（先行プレイ版）用の環境スナップショットを作る。
// 科学エンジン（src/sim）をそのまま使い、「現在の地球に近い惑星」プリセットを生成して少し進め、
// 人が暮らせる陸のセル（気温・降水・標高）を1つ選んで、その環境の値を public/play/env-snapshot.json に書き出す。
// ※ この環境は比較・検証用プリセットから作ったもので、生命や人類が自然に発生した結果ではない（ゲーム画面にも明記する）。
// 使い方: npx vite-node scripts/build-g1-snapshot.mts
import { writeFileSync, mkdirSync } from 'node:fs';
import { generateWorld, elevationOf, cellLatLon } from '../src/sim/world';
import { presetById, cloneParams } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { ROCK_NAMES } from '../src/sim/tectonics';
import { ENGINE_VERSION } from '../src/sim/version';
import { generateRegion } from '../src/sim/regional';

const SEED = 'g1-first-steps';
const preset = presetById('modern')!;
const w = generateWorld(SEED, cloneParams(preset.params));
const sim = new Simulation(w);
const STEPS = 160, DT = 6 * 3600; // 40日：川の流量（水循環エンジン）が立ち上がるまで
// 降水の長期平均（precipMean）は生成直後は立ち上がっていないので、進めた期間の降水の平均を自分で取る
const precipAcc = new Float64Array(w.grid.cellCount);
for (let i = 0; i < STEPS; i++) { sim.step(DT); for (let c = 0; c < precipAcc.length; c++) precipAcc[c] += w.precipitation[c] / STEPS; }

const YEAR_S = 31557600;
type Cand = { c: number; T: number; P: number; e: number; score: number };
const cands: Cand[] = [];
for (let c = 0; c < w.grid.cellCount; c++) {
  if (w.waterDepth[c] > 0) continue;
  const T = w.surfaceTemperature[c] - 273.15;
  const P = precipAcc[c] * YEAR_S;
  const e = elevationOf(w, c);
  if (T < 10 || T > 24 || e > 900 || e < 5) continue;
  // 真水が飲めるように、科学エンジンの川（流量 50 m³/s 超で地域の地形に川が通る）か湖があるセルに限る。
  // 温帯の湿った低地を優先（降水が多いほど、気温が17℃に近いほど高い）。海に面していれば加点
  const Q = w.discharge[c] / 1000, lake = w.lake[c] / 1000;
  if (Q <= 50 && lake <= 0.05) continue;
  const coast = [0, 1, 2, 3].some(q => w.waterDepth[w.grid.neighbors[c * 4 + q]] > 0);
  cands.push({ c, T, P, e, score: Math.log1p(P) - Math.abs(T - 17) * 0.15 + (coast ? 0.5 : 0) + Math.log1p(Q) * 0.1 });
}
if (!cands.length) throw new Error('人が暮らせる陸のセルが見つからない');
cands.sort((a, b) => b.score - a.score);
const pick = cands[0];
const c = pick.c;
const { lat, lon } = cellLatLon(w, c);
const nb = [0, 1, 2, 3].map(q => w.grid.neighbors[c * 4 + q]);
const snap = {
  kind: 'earth-terrarium/g1-env-snapshot',
  note: '比較・検証用プリセット「現在の地球に近い惑星」から科学エンジンで生成した環境。生命・人類が自然に発生した結果ではない。',
  engineVersion: ENGINE_VERSION,
  seed: SEED,
  preset: { id: preset.id, name: preset.name, era: preset.era },
  spinUp: { steps: STEPS, dtSeconds: DT },
  cell: c,
  lat, lon,
  elevation: pick.e,
  neighborElevations: nb.map(j => elevationOf(w, j)),
  slope: w.slope[c],
  rock: ROCK_NAMES[w.rockType[c]] ?? String(w.rockType[c]),
  rockId: w.rockType[c],
  surfaceTemperatureC: pick.T,
  precipitationMmPerYear: pick.P,
  precipitationNote: `科学エンジンで${STEPS * DT / 86400}日進めた間の降水の平均を年あたりに換算（季節は含まない）`,
  soilWaterMm: w.soilWater[c],
  riverDischargeM3s: w.discharge[c] / 1000,
  lakeDepthM: w.lake[c] / 1000,
  sedimentM: w.sediment[c],
  pressurePa: w.pressure?.[c] ?? null,
  windMs: w.wind ? Math.hypot(w.wind[c * 3] ?? 0, w.wind[c * 3 + 1] ?? 0, w.wind[c * 3 + 2] ?? 0) : null,
  cloud: w.cloud?.[c] ?? null,
  candidates: cands.length,
  region: null as unknown,
};
// 地域の地形：科学エンジンの generateRegion（src/sim/regional.ts）を、そのまま細かい点の数で呼ぶ（ゲーム専用の地形は作らない）
const SIZE = 1025;
const reg = generateRegion(w, c, SIZE);
// 高さ：0.25 m 単位の Int16（±8 km）。水と岩石：1バイト（下位2ビット＝水 0陸1海2湖3川、上位＝岩石の番号）
const h16 = new Int16Array(SIZE * SIZE), wr = new Uint8Array(SIZE * SIZE);
for (let i = 0; i < SIZE * SIZE; i++) { h16[i] = Math.max(-32768, Math.min(32767, Math.round(reg.height[i] * 4))); wr[i] = (reg.water[i] & 3) | (reg.rock[i] << 2); }
mkdirSync(new URL('../public/play/', import.meta.url), { recursive: true });
writeFileSync(new URL('../public/play/region-height.bin', import.meta.url), Buffer.from(h16.buffer));
writeFileSync(new URL('../public/play/region-water-rock.bin', import.meta.url), Buffer.from(wr.buffer));
let counts = [0, 0, 0, 0]; for (const v of reg.water) counts[v]++;
// 湖面：湖の点の高さの最大（湖は低い所から満たしてあるので、満たした水位に近い）
let lakeLevel = -Infinity; for (let i = 0; i < SIZE * SIZE; i++) if (reg.water[i] === 2) lakeLevel = Math.max(lakeLevel, reg.height[i]);
const region = { size: SIZE, spacing: reg.spacing, heightScale: 0.25, river: reg.river, caves: reg.caves, meanHeight: reg.meanHeight, waterCounts: { land: counts[0], sea: counts[1], lake: counts[2], river: counts[3] }, lakeLevel: Number.isFinite(lakeLevel) ? lakeLevel : null, files: { height: 'region-height.bin', waterRock: 'region-water-rock.bin' }, source: 'src/sim/regional.ts generateRegion(world, cell, 1025)' };
snap.region = region;
writeFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), JSON.stringify(snap, null, 1));
console.log(JSON.stringify(snap, null, 1));
