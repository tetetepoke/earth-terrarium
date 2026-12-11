// 検証用：時代のファイルから続けて、元素の台帳の海の窒素の変化と生命エンジンの中の窒素の変化（と生物の交換の内訳）を比べる。使い方：npx vite-node scripts/n-ledger-check.mts -- <時代のファイル> <刻みの数>
import fs from 'node:fs';
import { LongRun, CHECKPOINT_FORMAT, type Checkpoint } from '../src/runner/long-run';
import { SCIENCE_VERSION } from '../src/sim/version';
import { ELEMENTS, RES, RES_COUNT } from '../src/sim/elements';
import { SPECIES } from '../src/life/species';
import zlib from 'node:zlib';
const unpackFields = (f: Record<string, { type: string; encoding?: string; base64?: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => { const raw = Buffer.from(v.base64 ?? '', 'base64'); return [k, { type: v.type, data: new Uint8Array(v.encoding === 'gzip' ? zlib.gunzipSync(raw) : raw) }]; }));
const [file, steps] = process.argv.slice(2).filter(a => a !== '--');
const j = JSON.parse(fs.readFileSync(file, 'utf8')), e = j.eras[0];
const config = { preset: 'prebiotic', seed: 's1', dtYears: 1e6, N: 16, lambda: 1e-14 };
const ckp: Checkpoint = { format: CHECKPOINT_FORMAT, version: 1, meta: { engineVersion: j.source.engineVersion, scienceVersion: SCIENCE_VERSION, commit: '', config, simTime: e.time, steps: Math.round(e.time / 1e6), rng: { world: null, plates: null, life: null }, hash: '', savedAt: '' }, record: e.file.record, fields: unpackFields(e.file.fields), life: unpackFields(e.file.life) };
const run = LongRun.restore(ckp, 'x');
const Ni = ELEMENTS.findIndex(x => x.symbol === 'N'), COLS = RES_COUNT + 1;
const st = () => { const eng = run.life as any, bio = eng.bio; const tot = eng.totals(); let chemN = 0; SPECIES.forEach((sp: any, k: number) => { chemN += tot[k] * (sp.atoms.N ?? 0); });
  const BL = bio.ledger;
  return { led: run.world.elements[Ni * COLS + RES.OCEAN] / 0.0140067, life: bio.inventory()[2] + chemN, bioEnv: BL[0 + 2] - BL[6 + 2], bioChem: BL[12 + 2] - BL[18 + 2] }; };
let mir = 0;
const orig = run.sim.applyLifeExchange.bind(run.sim);
(run.sim as any).applyLifeExchange = (f: any, dt: number) => { mir += -2 * (f.n2 ?? 0) - (f.bury?.[2] ?? 0) + (f.nchem ? f.nchem[0] - f.nchem[1] - f.nchem[2] - f.nchem[3] : 0); return orig(f, dt); };
const engNet = () => { const L = (run.life as any).ledger; return L[0 + 2] - L[6 + 2]; };
let a = st(), m0 = 0, e0 = engNet();
for (let i = 0; i < Number(steps); i++) { run.step(); if (i % 3 === 2) { const b = st(); console.log(`${(run.world.simTime/1e9).toFixed(3)} dLedger ${((b.led-a.led)).toExponential(2)} dLife ${(b.life-a.life).toExponential(2)} bioEnvNet ${(b.bioEnv-a.bioEnv).toExponential(2)} bioChemNet ${(b.bioChem-a.bioChem).toExponential(2)} (mol N) mirror ${(mir-m0).toExponential(2)} engNet ${(engNet()-e0).toExponential(2)} err ${(run.life as any).conservationError().toExponential(1)}`); a = b; m0 = mir; e0 = engNet(); } }
