/**
 * 窒素の全収支の調査（Phase 2-11）：時代アーカイブ・PC 計算エンジンの保存から、窒素の量を貯蔵領域ごとに出し、
 * 元素の貯蔵領域（台帳）の大気の窒素と、大気化学エンジンの N₂（気圧のもと）を比べる（計算上の消失かどうか）。
 * npx vite-node scripts/n-audit.mts -- <era または checkpoint の json> [...]
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { restore } from '../src/sim/history';
import { Simulation } from '../src/sim/simulation';
import { LifeEngine } from '../src/life/engine';
import { ELEMENTS, RES_COUNT } from '../src/sim/elements';
const unpack = (f: Record<string, { type: string; encoding?: string; base64?: string; data?: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => { const raw = Buffer.from(v.base64 ?? v.data ?? '', 'base64'); return [k, { type: v.type, data: new Uint8Array(v.encoding === 'gzip' ? zlib.gunzipSync(raw) : raw) }]; }));
const NAMES = ['マントル', '海洋地殻', '大陸地殻', '堆積物', '海', '大気', '鉱床', '宇宙'];
const N = ELEMENTS.findIndex(e => e.symbol === 'N'), COLS = RES_COUNT + 1;
for (const file of process.argv.slice(2).filter(a => a !== '--')) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const src = j.eras ? j.eras[0].file : j;
  const w = restore(src.record, unpack(src.fields)).world;
  const sim = new Simulation(w);
  const life = new LifeEngine(w.grid.cellCount, w.area, unpack(src.life));
  const p = w.params, comp = p.atmosphereComposition as Record<string, number>;
  const nAtm = p.dryAtmosphereMass / w.derived.meanMolarMass;                     // mol（大気の分子の数）
  const n2kgN = (comp.N2 ?? 0) * nAtm * 0.0280134;                                // N₂ の質量 = 窒素原子の質量（N₂ 1 mol = N 2 mol = 28.0134 g）
  const ledger = Array.from({ length: COLS }, (_, r) => w.elements[N * COLS + r]);
  const lifeTot = life.totals() as unknown as Float64Array;
  console.log(`\n=== ${file.split('/').pop()}  t=${(w.simTime / 1e9).toFixed(2)} Gyr`);
  console.log(`気圧 ${(w.derived.surfacePressure / 1e5).toFixed(3)} bar（乾いた大気 ${p.dryAtmosphereMass.toExponential(3)} kg、平均分子量 ${(w.derived.meanMolarMass * 1000).toFixed(2)} g/mol、g ${w.derived.gravity?.toFixed?.(2)}）`);
  console.log(`組成：${Object.entries(comp).filter(([, x]) => x > 1e-7).map(([g, x]) => `${g} ${x.toExponential(2)}`).join('、')}`);
  console.log(`大気化学の N₂：${n2kgN.toExponential(3)} kg（窒素原子として）`);
  console.log(`台帳の大気の窒素：${ledger[5].toExponential(3)} kg　→ 差 ${(n2kgN - ledger[5]).toExponential(3)} kg（${((n2kgN - ledger[5]) / Math.max(1, ledger[5]) * 100).toFixed(1)}%）`);
  let sum = 0; for (let r = 0; r < RES_COUNT; r++) sum += ledger[r];
  console.log(`台帳：${NAMES.map((nm, r) => `${nm} ${ledger[r].toExponential(2)}`).join('、')}`);
  console.log(`台帳の合計 ${sum.toExponential(4)}、総量の基準 ${ledger[RES_COUNT].toExponential(4)}（差 ${((sum - ledger[RES_COUNT]) / ledger[RES_COUNT]).toExponential(1)}）`);
  console.log(`生命エンジンの物質の合計（mol、上位）：${Array.from(lifeTot).map((v, i) => [i, v] as const).filter(([, v]) => v > 0).slice(0, 12).map(([i, v]) => `${i}:${v.toExponential(2)}`).join(' ')}`);
}
