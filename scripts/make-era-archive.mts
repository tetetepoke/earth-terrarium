/**
 * 時代アーカイブ（観察専用）を作る（Phase 2-11）：長期計算（scripts/gyr-run.mts）の途中保存 ckpt を、時代ごとにまとめる。
 * npx vite-node scripts/make-era-archive.mts -- <出力.json> <preset> <seed> <dtYears> <ckpt1.json> [ckpt2.json …]
 * 物理量・生命のバイト列は gzip にして base64（アプリの保存ファイルと同じ形）。アプリでは計算を進めず、保存もしない
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { ENGINE_VERSION } from '../src/sim/version';
import { ERA_ARCHIVE_KIND } from '../src/storage/era-archive';
const [out, preset, seed, dtY, ...files] = process.argv.slice(2).filter(a => a !== '--');
const pack = (f: Record<string, { type: string; data: string }>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, encoding: 'gzip', base64: zlib.gzipSync(Buffer.from(v.data, 'base64'), { level: 9 }).toString('base64') }]));
const fmt = (y: number) => y >= 1e8 ? `${(y / 1e8).toFixed(1)}億年` : `${(y / 1e4).toFixed(0)}万年`;
const eras = files.map(file => {
  const ck = JSON.parse(fs.readFileSync(file, 'utf8'));
  const t = ck.record.simTime ?? ck.record.snapshots?.[ck.record.snapshots.length - 1]?.time ?? 0;
  return { time: t, label: `${fmt(t)}（${preset}・${seed}）`, file: { record: ck.record, fields: pack(ck.fields), ...(ck.life ? { life: pack(ck.life) } : {}), view: { speed: null } } };
});
fs.writeFileSync(out, JSON.stringify({ app: 'EARTH TERRARIUM', kind: ERA_ARCHIVE_KIND, observationOnly: true, version: 1, source: { preset, seed, dtYears: Number(dtY), engineVersion: ENGINE_VERSION, generatedAt: new Date().toISOString(), note: '長期計算の途中保存から作った観察専用のデータ。アプリでは計算を進めない' }, eras }));
console.log(`${out}: ${eras.length} eras, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
