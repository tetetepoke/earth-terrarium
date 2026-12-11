/** 大陸の縮小の調査（Phase 2-11）：時代アーカイブから、大陸地殻の総量・陸の面積・海の体積・大陸の平均の厚さと標高を出す */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { restore } from '../src/sim/history';
import { Simulation } from '../src/sim/simulation';
import { elevationOf } from '../src/sim/world';
const unpack = (f: Record<string, { type: string; encoding?: string; base64?: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => { const raw = Buffer.from(v.base64 ?? '', 'base64'); return [k, { type: v.type, data: new Uint8Array(v.encoding === 'gzip' ? zlib.gunzipSync(raw) : raw) }]; }));
for (const file of process.argv.slice(2).filter(a => a !== '--')) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8')), e = j.eras ? j.eras[0].file : j;
  const w = restore(e.record, unpack(e.fields)).world, sim = new Simulation(w);
  const pl = sim.plates as unknown as { continentalVolume(): number; budget: Record<string, unknown> };
  let A = 0, L = 0, cA = 0, cTh = 0, cEl = 0, contCellsUnder = 0, ocV = 0;
  for (let c = 0; c < w.grid.cellCount; c++) {
    const a = w.area[c]; A += a; if (!(w.waterDepth[c] > 0)) L += a; else ocV += w.waterDepth[c] * a;
    if (w.continentality[c] >= 0.5) { cA += a; cTh += w.crustThickness[c] * a; cEl += elevationOf(w, c) * a; if (w.waterDepth[c] > 0) contCellsUnder += a; }
  }
  const cr = pl.budget.crust as Record<string, number> | undefined;
  console.log(`${(w.simTime / 1e9).toFixed(2)}Gyr 大陸地殻 ${(pl.continentalVolume() / 1e18).toFixed(3)}e18 m³・大陸性の面積 ${(cA / A * 100).toFixed(1)}%（うち海の下 ${(contCellsUnder / Math.max(1, cA) * 100).toFixed(0)}%）・陸 ${(L / A * 100).toFixed(1)}%・大陸の平均の厚さ ${(cTh / Math.max(1, cA) / 1000).toFixed(1)} km・平均の標高 ${(cEl / Math.max(1, cA)).toFixed(0)} m・海の体積 ${(ocV / 1e18).toFixed(3)}e18 m³・海水 ${(w.derived.liquidWaterMass / 1.4e21).toFixed(2)} 地球の海` +
    (cr ? ` | 累計 Gt/年：火山弧 ${(cr.arcM / w.simTime / 1e12).toFixed(1)} 沈み込み ${(cr.subductedM / w.simTime / 1e12).toFixed(1)} 前弧 ${(cr.forearcM / w.simTime / 1e12).toFixed(1)} 剥離(造山帯) ${(cr.delamOrogenM / w.simTime / 1e12).toFixed(1)} 剥離(他) ${(cr.delamOtherM / w.simTime / 1e12).toFixed(1)}` : ''));
}
