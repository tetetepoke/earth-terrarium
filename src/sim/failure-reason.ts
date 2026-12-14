/**
 * 例外の理由を、空でない文字列にする（S12.27・S12.28）。
 * - 理由が空（message = ''）でも「理由の無い例外（型）」にする（空文字の理由で保存の禁止の判定をすり抜けないように）
 * - 理由の文字列化そのもの（message の getter・toString・Symbol.toPrimitive）が例外を投げても、例外を外へ出さずに固定の文字列を返す
 *   （チャッピー S12.27 項目2：例外理由の文字列化が失敗しても broken が確実に立つように）
 * sim/・runner/・pc/ で共通に使う（DOM・three に依存しない）
 */
export function failureReason(e: unknown): string {
  let name = 'unknown';
  try { name = e instanceof Error ? String(e.name) : typeof e; } catch { /* 名前も取れない */ }
  let m: string;
  try { m = e instanceof Error ? String(e.message) : String(e); }
  catch { return `理由を文字列にできない例外（${name}）`; }
  return m && m.trim() ? m : `理由の無い例外（${name}）`;
}
