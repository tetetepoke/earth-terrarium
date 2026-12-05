/** 数値の表示（日本語・SI単位） */
export function num(v: number, digits = 3) {
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '—';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e7 || a < 1e-3)) {
    const e = Math.floor(Math.log10(a));
    const m = v / 10 ** e;
    return `${m.toFixed(Math.max(0, digits - 1))}×10${sup(e)}`;
  }
  return v.toLocaleString('ja-JP', { maximumSignificantDigits: Math.max(digits, Math.ceil(Math.log10(a + 1))) > 6 ? 6 : Math.max(digits, 1), maximumFractionDigits: a < 10 ? digits - 1 : a < 100 ? 1 : 0 });
}
function sup(e: number) { return String(e).replace(/[-0-9]/g, c => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(c)]); }
export function fixed(v: number, d = 1) { return Number.isFinite(v) ? v.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'; }
export function pct(v: number, d = 1) { return `${fixed(v * 100, d)} %`; }
export function km(m: number, d = 1) { return `${fixed(m / 1000, d)} km`; }
export function metres(m: number) { return `${Math.round(m).toLocaleString('ja-JP')} m`; }
export function latlon(lat: number, lon: number) {
  return `${fixed(Math.abs(lat), 2)}°${lat >= 0 ? 'N' : 'S'}　${fixed(Math.abs(lon), 2)}°${lon >= 0 ? 'E' : 'W'}`;
}
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else e.setAttribute(k, v); }
  for (const c of children) e.append(c);
  return e;
}
export function escapeHtml(s: string) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)); }
