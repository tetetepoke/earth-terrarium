// Phase G1：フィールドの地形が科学エンジンから再現できること（ChatGPT レビュー #18-1）。
// 同じ種・プリセット・刻みで科学エンジンを動かし、generateRegion の結果が公開している地形データ（SHA-256）と一致するか確かめる。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildG1Snapshot } from '../src/game/snapshot-builder';

const snapFile = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('G1 環境スナップショットの再現', () => {
  it('記録：生成元・科学の版・種・単位・ハッシュ', () => {
    expect(snapFile.generatedFrom.script).toBe('scripts/build-g1-snapshot.mts');
    expect(snapFile.scienceVersion).toBeTruthy();
    expect(snapFile.seed).toBe('g1-first-steps');
    expect(snapFile.region.units.height).toContain('0.25');
    const h = readFileSync(new URL('../public/play/region-height.bin', import.meta.url)), w = readFileSync(new URL('../public/play/region-water-rock.bin', import.meta.url));
    expect(sha(h)).toBe(snapFile.region.sha256.height);
    expect(sha(w)).toBe(snapFile.region.sha256.waterRock);
  });
  it('科学エンジンから作り直すと、同じセル・同じ地形データになる', () => {
    const { snap, h16, wr } = buildG1Snapshot();
    expect(snap.cell).toBe(snapFile.cell);
    expect(snap.scienceVersion).toBe(snapFile.scienceVersion);
    expect(sha(new Uint8Array(h16.buffer))).toBe(snapFile.region.sha256.height);
    expect(sha(wr)).toBe(snapFile.region.sha256.waterRock);
  }, 300000);
});
