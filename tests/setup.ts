import { afterEach } from 'vitest';
// 重い同期計算のテストが続くと、テストのワーカーが Vitest 本体との通信（onTaskUpdate）の返事を
// 受け取れず、60秒でタイムアウトする（CI の遅い環境で発生）。テストごとに1回イベントループへ戻す。
afterEach(() => new Promise<void>(r => setTimeout(r, 0)));
