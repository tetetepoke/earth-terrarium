// 効果音（Web Audio で合成。音声ファイルは使わない）。iPhone は最初のタッチで音を有効にする。
let ctx: AudioContext | null = null;
export function unlockAudio() {
  try {
    if (!ctx) ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch { ctx = null; }
}
function tone(freq: number, dur: number, type: OscillatorType, vol: number, slide = 0, delay = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.02);
}
function noise(dur: number, vol: number, hp = 800, delay = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay, n = Math.floor(ctx.sampleRate * dur), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = b; f.type = 'highpass'; f.frequency.value = hp; g.gain.value = vol;
  s.connect(f).connect(g).connect(ctx.destination); s.start(t);
}
export const sfx = {
  throw() { noise(0.22, 0.25, 1800); },
  hit() { tone(180, 0.18, 'square', 0.25, 0.5); noise(0.08, 0.3, 400); },
  kill() { tone(520, 0.12, 'triangle', 0.25); tone(660, 0.12, 'triangle', 0.25, 0, 0.11); tone(880, 0.25, 'triangle', 0.25, 0, 0.22); },
  miss() { tone(300, 0.15, 'sine', 0.12, 0.7); },
  pick() { tone(700, 0.08, 'triangle', 0.15); },
  butcher() { noise(0.25, 0.2, 600); tone(240, 0.2, 'triangle', 0.15, 0.8, 0.05); },
};
export function buzz(ms: number) { try { navigator.vibrate?.(ms); } catch { /* */ } }
