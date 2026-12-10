import { fromFileJSON, type SaveData } from './save-store';

/**
 * 時代アーカイブ（Phase 2-11）：計算済みの地球を、いくつかの時代の保存として1つのファイルにまとめたもの。観察専用。
 * - ふつうの保存ファイル（toFileJSON）とは kind で区別し、ふつうの読み込み（fromFileJSON）では開けない
 * - アプリはこのデータで計算を進めず、Dropbox にも保存しない（main.ts の観察専用モード）
 * - 作り方：scripts/make-era-archive.mts（長期計算の途中保存 ckpt から）
 */
export const ERA_ARCHIVE_KIND = 'era-archive';
export interface EraArchiveSource { preset: string; seed: string; dtYears: number; engineVersion: string; generatedAt: string; note?: string }
export interface EraEntry { time: number; label: string; data: SaveData }
export interface EraArchive { source: EraArchiveSource; eras: EraEntry[] }

export function isEraArchiveJSON(j: unknown): boolean {
  const o = j as { app?: string; kind?: string; observationOnly?: boolean };
  return !!o && o.app === 'EARTH TERRARIUM' && o.kind === ERA_ARCHIVE_KIND && o.observationOnly === true;
}

export function parseEraArchive(text: string): EraArchive {
  const j = JSON.parse(text);
  if (!isEraArchiveJSON(j)) throw new Error('時代アーカイブ（観察専用）のファイルではありません');
  if (!Array.isArray(j.eras) || j.eras.length === 0) throw new Error('時代アーカイブに時代がありません');
  const eras: EraEntry[] = (j.eras as { time: number; label: string; file: Record<string, unknown> }[]).map(e => ({
    time: Number(e.time), label: String(e.label ?? ''), data: fromFileJSON(JSON.stringify({ app: 'EARTH TERRARIUM', ...e.file }))
  }));
  eras.sort((a, b) => a.time - b.time);
  return { source: j.source as EraArchiveSource, eras };
}

/** 複数の時代アーカイブ（PC 計算エンジンの時代ごとのファイルなど）を1つにまとめる。同じ時刻・同じラベルは1つにし、時刻の順に並べる */
export function mergeEraArchives(parts: EraArchive[]): EraArchive {
  if (!parts.length) throw new Error('時代アーカイブがありません');
  const seen = new Set<string>(), eras: EraEntry[] = [];
  for (const p of parts) for (const e of p.eras) { const k = `${e.time}|${e.label}`; if (!seen.has(k)) { seen.add(k); eras.push(e); } }
  eras.sort((a, b) => a.time - b.time);
  return { source: parts[0].source, eras };
}
