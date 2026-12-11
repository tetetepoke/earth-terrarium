/**
 * 版の管理（Phase 2-11 で整理）。
 * - ENGINE_VERSION：アプリ・エンジン全体の版（表示・不具合の報告用）。科学計算に関係しない更新でも上がる
 * - SCIENCE_VERSION：**科学計算の結果が変わる**変更で必ず上げる（同じ初期条件・刻み・乱数の種から計算した数値が1ビットでも変わるなら上げる）。
 *   長期計算の続き（PC 計算エンジン）は SCIENCE_VERSION が同じときだけ引き継ぐ。違えば SCIENCE_HISTORY の理由を表示して最初から計算する
 *   （無理に引き継ぐと、2つの版の計算が混ざって再現できない結果になるため）。
 *   tests/science-fingerprint.test.ts が、決まった短い計算のハッシュを SCIENCE_VERSION ごとに記録して確かめる（版を上げずに結果を変えると失敗する）
 * - SAVE_FORMAT_VERSION：保存ファイルの形の版（形の変更は、科学計算が同じなら移行して読める）
 */
export const ENGINE_VERSION = '1.25.0';
export const SCIENCE_VERSION = 'S11.2';
export const SAVE_FORMAT_VERSION = 1;

/** 科学計算の版の履歴（新しい順）。再計算が必要な理由として表示する */
export const SCIENCE_HISTORY: { version: string; engine: string; date: string; reason: string }[] = [
  { version: 'S11.2', engine: '1.25.0〜', date: '2026-12-11', reason: '窒素の帳簿の修正：海の窒素に滞留時間（1万年）がかかって生命の窒素と別に堆積物→マントルへ移り、脱窒の N₂ が大気に戻らなかった（大気 1.3 → 0.12 気圧の原因）。化学進化のたまりの NH₃ の分解・紫外線・熱水と熱水の NH₃・不足分の窒素・岩石から海に入る窒素を元素の台帳とつなぐ。マントルの窒素の放出をマントルの窒素の量に比例。生物圏があるときリンの非生物的な除去を自生リン灰石の分だけに' },
  { version: 'S11.1', engine: '1.23.0〜', date: '2026-12-10', reason: 'Phase 2-11：大陸衝突・剥離・堆積物の行き先・侵食の質量保存・窒素と炭素の深い循環・CO の光化学、保存→復元の再現性の修正（温室効果の光学的厚さの更新の時点が変わった）' }
];

/** 2つの科学計算の版のあいだの変更の理由（古い版 → 新しい版） */
export function scienceChanges(from: string, to = SCIENCE_VERSION): string[] {
  const i = SCIENCE_HISTORY.findIndex(h => h.version === to), j = SCIENCE_HISTORY.findIndex(h => h.version === from);
  if (i < 0) return [];
  const upto = j < 0 ? SCIENCE_HISTORY.length : j;
  return SCIENCE_HISTORY.slice(i, upto).map(h => `${h.version}（${h.date}）：${h.reason}`);
}
