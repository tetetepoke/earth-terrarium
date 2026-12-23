// 図鑑用の「気候のできた現在の地球」を作る（統合版）。科学エンジンをそのまま進めるだけで、値は書き換えない。
// 生まれた直後の惑星は気温が一様で雨も無いので、「現在の地球に近い惑星」を季節つきで数年、続けて年平均の気候で数千年進めた状態を保存ファイルにする。
// 使い方: npx vite-node scripts/build-atlas-earth.mts [シード] [年] [年平均の刻みの回数] [出力]
import { writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { generateWorld } from '../src/sim/world';
import { newRecord, encodeFields, physicsHash } from '../src/sim/history';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { stampRecord, recordTimeline } from '../src/storage/world-payload';
import { packFields, toFileJSON } from '../src/storage/save-store';
import { ENGINE_VERSION } from '../src/sim/version';
import { YEAR } from '../src/sim/constants';

const [seed = 'TERRARIUM-1', years = '8', geo = '30', out = 'public/atlas/earth.bin'] = process.argv.slice(2).filter(a => a !== '--');
const w = generateWorld(seed, presetById('modern')!.params), rec = newRecord(w), sim = new Simulation(w);
const t0 = Date.now(), log = (s: string) => console.log(((Date.now() - t0) / 1000).toFixed(0) + 's', s, 't=' + w.simTime.toFixed(2), 'T=' + (sim.thermal.stats().mean - 273.15).toFixed(2), 'O2=' + sim.chemistry.stats().composition.O2?.toFixed(4), 'CO2=' + sim.chemistry.stats().co2Ppm.toFixed(0));
const yr = SPEEDS.find(s => s.id === 'year')!, kyr = SPEEDS.find(s => s.id === 'kyr')!;
for (let y = 0; y < Number(years); y++) { sim.advance(YEAR, yr.dt); log('年'); }
for (let k = 0; k < Number(geo); k++) { sim.advance(kyr.dt, kyr.dt, Infinity, true); log('年平均'); }
const fields = encodeFields(w);
stampRecord(rec, w.simTime, w.rng, fields);
rec.snapshots[rec.snapshots.length - 1].hash = physicsHash(w);
recordTimeline(rec, sim);
const json = toFileJSON({ record: rec, fields: await packFields(fields), view: { presetId: 'modern', speed: 'x1000' } });
const gz = gzipSync(json, { level: 9 });
mkdirSync('public/atlas', { recursive: true });
writeFileSync(out, gz);
console.log('engine', ENGINE_VERSION, 'json', (json.length / 1e6).toFixed(1), 'MB gz', (gz.length / 1e6).toFixed(1), 'MB');
