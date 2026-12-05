/** FNV-1a（32bit）でバイト列を要約する。再現性テストと保存データの整合性確認に使う */
export function fnv1a(arrays: ArrayBufferView[], seed = 2166136261) {
  let h = seed >>> 0;
  for (const a of arrays) {
    const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619); }
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
