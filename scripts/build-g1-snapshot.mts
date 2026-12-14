// Phase G1（先行プレイ版）の環境スナップショットとフィールドの地形を書き出す。
// 中身は src/game/snapshot-builder.ts（科学エンジンを読むだけ）。
// 使い方: npx vite-node scripts/build-g1-snapshot.mts
import { writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { buildG1Snapshot } from '../src/game/snapshot-builder';

const { snap, region, h16, wr } = buildG1Snapshot();
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
region.sha256 = { height: sha(new Uint8Array(h16.buffer)), waterRock: sha(wr) };
let gitSha = 'unknown'; try { gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* */ }
snap.generatedFrom.gitSha = gitSha;
mkdirSync(new URL('../public/play/', import.meta.url), { recursive: true });
writeFileSync(new URL('../public/play/region-height.bin', import.meta.url), Buffer.from(h16.buffer));
writeFileSync(new URL('../public/play/region-water-rock.bin', import.meta.url), Buffer.from(wr.buffer));
writeFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), JSON.stringify(snap, null, 1));
console.log(JSON.stringify({ cell: snap.cell, sha256: region.sha256 }, null, 1));
