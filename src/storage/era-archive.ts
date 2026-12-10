import { fromFileJSON, type SaveData } from './save-store';

/**
 * 時代アーカイブ（Phase 2-11）：計算済みの地球を、いくつかの時代の保存として1つのファイルにまとめたもの。観察専用。
 * - ふつうの保存ファイル（toFileJSON）とは kind で区別し、ふつうの読み込み（fromFileJSON）では開けない
 * - アプリはこのデータで計算を進めず、Dropbox にも保存しない（main.ts の観察専用モード）
 * - 作り方：scripts/make-era-archive.mts（長期計算の途中保存 ckpt から）
 */
export const ERA_ARCHIVE_KIND = 'era-archive';
export interface EraArchiveSource { preset: string; seed: string; dtYears: number; engineVersion: string; generatedAt: string; note?: string }
export interface EraEntry { time: number; label: string; data: SaveData; earth?: string; info?: Record<string, number> }
export interface EraArchive { source: EraArchiveSource; eras: EraEntry[] }

export function isEraArchiveJSON(j: unknown): boolean {
  const o = j as { app?: string; kind?: string; observationOnly?: boolean };
  return !!o && o.app === 'EARTH TERRARIUM' && o.kind === ERA_ARCHIVE_KIND && o.observationOnly === true;
}

export function parseEraArchive(text: string): EraArchive {
  const j = JSON.parse(text);
  if (!isEraArchiveJSON(j)) throw new Error('時代アーカイブ（観察専用）のファイルではありません');
  if (!Array.isArray(j.eras) || j.eras.length === 0) throw new Error('時代アーカイブに時代がありません');
  const eras: EraEntry[] = (j.eras as { time: number; label: string; earth?: string; metrics?: Record<string, number>; file: Record<string, unknown> }[]).map(e => ({
    time: Number(e.time), label: String(e.label ?? ''), earth: e.earth, info: e.metrics, data: fromFileJSON(JSON.stringify({ app: 'EARTH TERRARIUM', ...e.file }))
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

/** PC 計算エンジンの時代のファイル名（00500Myr-life.json）から、時刻と出来事の名前を読む（中身を読む前の一覧用） */
export const ERA_KEY_LABELS: Record<string, string> = {
  formation: '地球形成期', ocean: '海洋', life: '生命の誕生', photosynthesis: '酸素を出す光合成', 'o2-1e-5': 'O₂ が 10⁻⁵ を超えた', 'o2-1e-3': 'O₂ が 10⁻³ を超えた',
  'o2-1e-2': 'O₂ が 1% を超えた', 'o2-1e-1': 'O₂ が 10% を超えた', 'co2-half': 'CO₂ が半分に', 'co2-tenth': 'CO₂ が 1/10 に', 'ch4-1e-4': 'CH₄ が 100 ppm を超えた',
  'land-15': '陸が 15% を超えた', 'land-25': '陸が 25% を超えた', final: '計算の終わり'
};
export function eraFromFileName(name: string): { time: number; key: string; label: string } | null {
  const m = /^(\d+)Myr-(.+)\.json$/.exec(name);
  if (!m) return null;
  const key = m[2], snow = /^snowball-(\d+)$/.exec(key);
  const label = ERA_KEY_LABELS[key] ?? (snow ? `全球凍結（${snow[1]} 回目）` : key.startsWith('user-') ? '指定した年代' : key.startsWith('manual-') ? '手動で保存' : key);
  return { time: Number(m[1]) * 1e6, key, label };
}
