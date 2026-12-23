// 統合版（earth.html）の地球のデータを作る。科学エンジンで気候ができるまで進め、地球の状態だけを取り出す。値は書き換えない。
// 生まれた直後の惑星は気温が一様で雨も無いので、「現在の地球に近い惑星」を季節つきで数年、続けて年平均の気候で数千年進める。
// 使い方: npx vite-node scripts/build-earth-data.mts [シード] [年] [年平均の刻みの回数] [出力]
import { writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { ENGINE_VERSION } from '../src/sim/version';
import { YEAR } from '../src/sim/constants';

const [seed = 'TERRARIUM-1', years = '8', geo = '30', out = 'public/earth/earth-data.bin'] = process.argv.slice(2).filter(a => a !== '--');
const w = generateWorld(seed, presetById('modern')!.params), sim = new Simulation(w);
const t0 = Date.now(), log = (s: string) => console.log(((Date.now() - t0) / 1000).toFixed(0) + 's', s, 't=' + w.simTime.toFixed(2), 'T=' + (sim.thermal.stats().mean - 273.15).toFixed(2), 'O2=' + sim.chemistry.stats().composition.O2?.toFixed(4), 'CO2=' + sim.chemistry.stats().co2Ppm.toFixed(0));
const yr = SPEEDS.find(s => s.id === 'year')!, kyr = SPEEDS.find(s => s.id === 'kyr')!;
for (let y = 0; y < Number(years); y++) { sim.advance(YEAR, yr.dt); log('年'); }
for (let k = 0; k < Number(geo); k++) { sim.advance(kyr.dt, kyr.dt, Infinity, true); log('年平均'); }
// ---------- 地球のデータだけを取り出す（シミュレーションの続きに要る量・歴史・乱数は入れない） ----------
const chem = sim.chemistry.stats(), n = w.grid.cellCount, air = w.derived.surfacePressure;
const o2 = chem.composition.O2 ?? 0;
if (o2 * chem.surfacePressure < 15000) throw new Error(`酸素が足りません：${o2}`);
const take = (f: (c: number) => number, unit: number) => Float32Array.from({ length: n }, (_, c) => Math.round(f(c) / unit) * unit);
const fields: Record<string, Float32Array> = {
  height: take(c => w.surfaceHeight[c], 0.5), depth: take(c => w.waterDepth[c] > 0 ? Math.max(0.5, w.waterDepth[c]) : 0, 0.5),
  continentality: take(c => w.continentality[c], 0.01), thickness: take(c => w.crustThickness[c], 100), slope: take(c => w.slope[c], 0.0005),
  tempC: take(c => w.surfaceTemperature[c] - 273.15, 0.1), precipMm: take(c => w.precipMean[c] * YEAR, 1), cloud: take(c => w.cloud[c], 0.02),
  seaIce: take(c => w.seaIce[c], 0.05), snow: take(c => w.snow[c], 1), glacier: take(c => w.glacier[c], 1), lake: take(c => w.lake[c], 1),
  discharge: take(c => w.discharge[c], 1), soil: take(c => w.soilWater[c], 1)
};
const head = { kind: 'earth-terrarium/earth-data', version: 1, N: w.grid.N, seed: w.seed, planetRadius: w.params.planetRadius, seaLevel: w.seaLevel, chunkSize: w.chunks.size,
  surfacePressurePa: Math.round(air), o2: +o2.toFixed(4), pO2: Math.round(o2 * chem.surfacePressure), pCO2: +chem.pCO2.toFixed(1), engine: ENGINE_VERSION, simYears: Math.round(w.simTime),
  units: { height: 'm', depth: 'm', tempC: '海面の高さに直した気温・水温 ℃', precipMm: 'mm/年', discharge: 'kg/s', glacier: 'kg/m²', snow: 'kg/m²', lake: 'kg/m²' }, fields: Object.keys(fields) };
const hb = Buffer.from(JSON.stringify(head)), pad = (4 - (hb.length + 4) % 4) % 4, len = Buffer.alloc(4); len.writeUInt32LE(hb.length + pad);
const gz = gzipSync(Buffer.concat([len, hb, Buffer.alloc(pad, 32), ...Object.values(fields).map(a => Buffer.from(a.buffer))]), { level: 9 });
mkdirSync('public/earth', { recursive: true });
writeFileSync(out, gz);
console.log(head, (gz.length / 1e6).toFixed(2), 'MB');
