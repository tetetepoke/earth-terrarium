// 人（仲間・住民）（G2-3）。Three.js と DOM を使わない（テストできる計算だけ）。
// - 人は世界の 2 km 四方ごとに、初めて近づいたときに決まった確率で暮らしている（種から決まる。無限に湧かない）
// - 一人ひとりに 個性（5つ）・気分・欲求（空腹・眠気・人恋しさ）・記憶・あなたへの信頼 がある
// - プレイヤーが何もしなくても、食べ物を探して食べ、夜は眠り、自分の野営地のまわりで暮らす
// - 食べ物・資材は世界の資源（木や茂みの残り・動物・物置）から取るだけで、無から作らない
import { ITEMS, type ItemId } from './data';
import { mulberry } from './rng';
import type { RomanceFields } from './romance';

export type Role = 'wild' | 'follow' | 'wait' | 'resident';
export type Job = 'gather' | 'farm' | 'hunt' | 'cook' | 'build' | 'herd' | null;
export type Skill = Exclude<Job, null>;
export type Doing = 'idle' | 'walk' | 'gather' | 'eat' | 'sleep' | 'follow' | 'wait' | 'work' | 'hunt' | 'deposit' | 'talk';

export interface Traits { kind: number; brave: number; curious: number; diligent: number; social: number }
export interface Memory { day: number; kind: 'met' | 'talk' | 'gift' | 'refused' | 'joined' | 'hunt' | 'fed' | 'hungry' | 'invite' | 'love'; note: string; trust: number }
/** 恋愛・家族の値（G2-7、romance.ts）も持つ */
export interface Person extends RomanceFields {
  id: number; name: string; sex: 'f' | 'm'; age: number;
  look: { skin: number; hair: number; cloth: number };
  traits: Traits;
  /** 気分 −1（落ちこむ）〜 1（うれしい） */
  mood: number;
  kcal: number; energy: number; social: number;
  /** 自分で持っている食べ物・資材 */
  bag: [ItemId, number][];
  trust: number; met: boolean;
  memories: Memory[];
  role: Role; job: Job;
  x: number; z: number; facing: number;
  /** 自分の野営地（住民になると集落の中） */
  homeX: number; homeZ: number;
  doing: Doing;
  /** 向かっている所 */
  tx?: number; tz?: number;
  /** 今の行動を考え直すまでの秒 */
  think: number;
  lastTalkDay: number; giftsDay: number; giftsToday: number;
  alive: boolean;
  /** 住んでいる建物（小屋・寝床の id）。無ければ住む所がない（G2-4） */
  bedId?: number;
  /** ほかの人との仲の良さ（人の id → −100〜100）（G2-4） */
  rel?: Record<number, number>;
  /** 仕事の腕前 0〜1（やるほど上がり、上手な人のそばで働くと早く覚える）（G2-4） */
  skill?: Partial<Record<Skill, number>>;
}

export const NAMES_F = ['ミオ', 'ユナ', 'ヒナ', 'アサ', 'サキ', 'ノア', 'リン', 'ハナ', 'ツキ', 'ルナ', 'ナギ', 'ソヨ'];
export const NAMES_M = ['カイ', 'リク', 'ハル', 'ソラ', 'トワ', 'ケン', 'ジン', 'タキ', 'ルカ', 'イオ', 'ヤマ', 'ホク'];
export const SKINS = [0xffcf9e, 0xf2b98a, 0xd99a6c, 0xb07a52, 0x8a5a3a];
export const HAIRS = [0x2a1a10, 0x4a2e1a, 0x6a4424, 0x1a1414, 0x8a6a3a, 0x3a3030];
export const CLOTHS = [0xffffff, 0xffe2c0, 0xd8f0c8, 0xc8dcf8, 0xf8d0d0, 0xe8e0a8];

/** 人が暮らしているか決める区画 m。初めて近づいた区画で、この確率で 1〜2 人 */
export const PCELL = 2000, PEOPLE_CHANCE = 0.45;
/** 人を動かす距離（これより遠い人は時間だけ進め、位置は動かさない） */
export const PEOPLE_ACTIVE = 600;
export const TALK_R = 3.2;
/** 仲間に誘える信頼 */
export const RECRUIT_TRUST = 50;
export const MAX_MEMORIES = 24;
const DAY = 1440;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const bagCount = (p: Person, id: ItemId) => p.bag.find(b => b[0] === id)?.[1] ?? 0;
export function bagAdd(p: Person, id: ItemId, n: number) { const e = p.bag.find(b => b[0] === id); if (e) e[1] += n; else p.bag.push([id, n]); }
export function bagRemove(p: Person, id: ItemId, n = 1) { const e = p.bag.find(b => b[0] === id); if (!e || e[1] < n) return false; e[1] -= n; if (!e[1]) p.bag = p.bag.filter(b => b[1] > 0); return true; }
export const bagSize = (p: Person) => p.bag.reduce((s, b) => s + b[1], 0);

/** 区画 (ci, cj) に暮らす人を、種から決める（同じ種・同じ区画なら必ず同じ人） */
export function peopleForCell(seed: number, ci: number, cj: number, nextId: number, placeOk: (x: number, z: number) => boolean): Person[] {
  const rnd = mulberry((seed * 73856093) ^ (ci * 19349663) ^ (cj * 83492791));
  if (rnd() > PEOPLE_CHANCE) return [];
  const n = rnd() < 0.3 ? 2 : 1, out: Person[] = [];
  // 野営地：区画の中の乾いた平らな所（見つからなければ誰もいない）
  let hx = 0, hz = 0, ok = false;
  for (let k = 0; k < 30 && !ok; k++) { hx = (ci + 0.15 + rnd() * 0.7) * PCELL; hz = (cj + 0.15 + rnd() * 0.7) * PCELL; ok = placeOk(hx, hz); }
  if (!ok) return [];
  for (let k = 0; k < n; k++) {
    const sex: 'f' | 'm' = rnd() < 0.5 ? 'f' : 'm', names = sex === 'f' ? NAMES_F : NAMES_M;
    const t = (): number => Math.round(rnd() * 100) / 100;
    const traits: Traits = { kind: t(), brave: t(), curious: t(), diligent: t(), social: t() };
    out.push({
      id: nextId + k, name: names[Math.floor(rnd() * names.length)], sex, age: 18 + Math.floor(rnd() * 22),
      look: { skin: Math.floor(rnd() * SKINS.length), hair: Math.floor(rnd() * HAIRS.length), cloth: Math.floor(rnd() * CLOTHS.length) },
      traits, mood: 0.1, kcal: 1200 + rnd() * 800, energy: 70, social: 50,
      bag: [['berries', 2 + Math.floor(rnd() * 5)]], trust: 0, met: false, memories: [],
      role: 'wild', job: null,
      x: hx + (k ? 2 : 0), z: hz + (k ? 1.5 : 0), facing: rnd() * 6.28, homeX: hx, homeZ: hz,
      doing: 'idle', think: rnd() * 3, lastTalkDay: -1, giftsDay: -1, giftsToday: 0, alive: true,
    });
  }
  return out;
}

export function remember(p: Person, m: Memory) { p.memories.push(m); if (p.memories.length > MAX_MEMORIES) p.memories.splice(0, p.memories.length - MAX_MEMORIES); }
function addTrust(p: Person, d: number) { p.trust = clamp(p.trust + d, 0, 100); }

/** 初めて会ったとき */
export function meet(p: Person, day: number) {
  if (p.met) return;
  p.met = true; p.trust = Math.round(8 + p.traits.kind * 15 + p.traits.social * 10);
  remember(p, { day, kind: 'met', note: '初めて会った', trust: p.trust });
}

/** 話す（1日に一度だけ信頼が上がる。人恋しいほど上がる） */
export function talk(p: Person, day: number): number {
  if (p.lastTalkDay === day) { p.social = clamp(p.social + 5, 0, 100); return 0; }
  p.lastTalkDay = day;
  const d = Math.round(3 + p.traits.social * 4 + (1 - p.social / 100) * 4);
  addTrust(p, d); p.social = clamp(p.social + 30, 0, 100); p.mood = clamp(p.mood + 0.1, -1, 1);
  remember(p, { day, kind: 'talk', note: '話をした', trust: d });
  return d;
}

/** 食べ物をあげる。おなかが空いているほど喜ぶ。1日に3回まで信頼が上がる */
export function gift(p: Person, id: ItemId, day: number): number {
  const kcal = foodKcal(id);
  if (p.giftsDay !== day) { p.giftsDay = day; p.giftsToday = 0; }
  bagAdd(p, id, 1);
  const hungry = p.kcal < 900 ? 1 : p.kcal < 1500 ? 0.5 : 0.2;
  const d = p.giftsToday < 3 ? Math.max(1, Math.round((2 + kcal / 100) * (0.6 + hungry) * (0.7 + p.traits.kind * 0.3 + 0.3))) : 0;
  p.giftsToday++;
  addTrust(p, d); p.mood = clamp(p.mood + (kcal > 0 ? 0.15 : 0.05), -1, 1);
  remember(p, { day, kind: 'gift', note: `${ITEMS[id].name}をもらった`, trust: d });
  return d;
}
export const foodKcal = (id: ItemId) => ITEMS[id]?.food?.kcal ?? 0;

/** 仲間に誘う。信頼・気分・人恋しさ・好奇心で決まる。断られると少し信頼が下がる */
export function invite(p: Person, day: number, rnd: () => number): { ok: boolean; why: string } {
  if (p.role !== 'wild') return { ok: true, why: 'もう仲間' };
  const need = RECRUIT_TRUST - p.traits.social * 10 - p.traits.curious * 5;
  if (p.trust < need) {
    addTrust(p, -2); p.mood = clamp(p.mood - 0.05, -1, 1);
    remember(p, { day, kind: 'refused', note: '仲間に誘われたが断った', trust: -2 });
    return { ok: false, why: p.trust < need - 20 ? 'まだあなたのことをよく知らない' : 'もう少し考えたい' };
  }
  if (p.mood < -0.4 && rnd() < 0.6) return { ok: false, why: '今は気分が乗らない' };
  p.role = 'follow'; p.mood = clamp(p.mood + 0.2, -1, 1); addTrust(p, 5);
  remember(p, { day, kind: 'joined', note: '仲間になった', trust: 5 });
  return { ok: true, why: '' };
}

/** 気分を表す絵 */
export function moodIcon(p: Person) { return p.mood > 0.5 ? '😄' : p.mood > 0.15 ? '🙂' : p.mood > -0.2 ? '😐' : p.mood > -0.55 ? '😟' : '😢'; }
/** 今いちばんの欲求 */
export function topNeed(p: Person): { icon: string; text: string } | null {
  if (p.kcal < 600) return { icon: '🍖', text: 'おなかがすいた' };
  if (p.role === 'resident' && p.bedId === undefined) return { icon: '🏚️', text: '住む所がない' };
  if (p.energy < 20) return { icon: '💤', text: 'ねむい' };
  if (p.social < 20) return { icon: '💬', text: 'だれかと話したい' };
  return null;
}
export function trustLabel(t: number) { return t >= 80 ? '親友' : t >= RECRUIT_TRUST ? '仲良し' : t >= 30 ? '顔見知り' : t > 0 ? '知り合ったばかり' : 'まだ知らない'; }
export function traitIcons(t: Traits) {
  const top = (Object.entries(t) as [keyof Traits, number][]).sort((a, b) => b[1] - a[1]).slice(0, 2);
  const L: Record<keyof Traits, string> = { kind: '💗 やさしい', brave: '🦁 勇敢', curious: '🔍 好奇心', diligent: '🛠️ 働き者', social: '💬 話好き' };
  return top.map(([k]) => L[k]);
}

/** 話しかけたときの最初のひとこと（個性・気分・欲求・記憶で変わる） */
export function greeting(p: Person, day: number): string {
  if (!p.met) return p.traits.brave > 0.6 ? 'だれだ？…ひとりで来たのか' : p.traits.kind > 0.6 ? 'こんにちは。このあたりは初めて？' : '……（じっとこちらを見ている）';
  const need = topNeed(p);
  if (need?.icon === '🍖') return 'おなかがすいて力が出ない…';
  if (need?.icon === '💤') return 'ふぁ…ねむい…';
  const g = [...p.memories].reverse().find(m => m.kind === 'gift' && day - m.day <= 3);
  if (g) return `この前は${g.note.replace('をもらった', '')}をありがとう`;
  if (p.role === 'follow') return p.traits.brave > 0.5 ? '次はどこへ行く？' : 'そばにいるよ';
  if (p.role === 'resident') return p.job ? `${JOB_LABEL[p.job]}、がんばってるよ` : 'ここでの暮らし、悪くないね';
  if (p.trust >= RECRUIT_TRUST) return 'また会えてうれしい';
  return p.mood > 0.2 ? 'やあ、いい天気だね' : 'ああ、あなたか';
}
export const JOB_LABEL: Record<Exclude<Job, null>, string> = { gather: '採集', farm: '畑仕事', hunt: '狩り', cook: '料理', build: '建築', herd: '牧畜' };
export const JOB_ICON: Record<Exclude<Job, null>, string> = { gather: '🧺', farm: '🌱', hunt: '🏹', cook: '🍖', build: '🔨', herd: '🐐' };
/** 仕事の腕前（無ければ個性から決まる最初の値） */
export function skillOf(p: Person, s: Skill) { return p.skill?.[s] ?? Math.round((0.1 + (s === 'hunt' ? p.traits.brave : s === 'cook' ? p.traits.kind : p.traits.diligent) * 0.25) * 100) / 100; }
/** 腕前を上げる（上限 1） */
export function learn(p: Person, s: Skill, d: number) { p.skill = p.skill ?? {}; p.skill[s] = Math.min(1, skillOf(p, s) + d); }
export const relOf = (p: Person, q: Person) => p.rel?.[q.id] ?? 0;
export function befriend(p: Person, q: Person, d: number) { p.rel = p.rel ?? {}; q.rel = q.rel ?? {}; p.rel[q.id] = Math.max(-100, Math.min(100, relOf(p, q) + d)); q.rel[p.id] = Math.max(-100, Math.min(100, relOf(q, p) + d)); }

// ---------------- 暮らし（欲求と時間） ----------------
/** ゲーム内の dtMin 分ぶん、欲求を進める（位置は動かさない）。夜は眠る */
export function stepNeeds(p: Person, dtMin: number, hour: number) {
  const night = hour >= 21.5 || hour < 5.5;
  p.kcal = Math.max(0, p.kcal - 2000 / DAY * dtMin * (p.doing === 'sleep' ? 0.7 : 1));
  if (p.doing === 'sleep') p.energy = Math.min(100, p.energy + 100 / (7 * 60) * dtMin);
  else p.energy = Math.max(0, p.energy - 100 / (16 * 60) * dtMin);
  p.social = Math.max(0, p.social - 100 / (2 * DAY) * dtMin);
  // 気分：空腹・眠気・孤独で下がり、満ちていればゆっくり上がる
  const want = (p.kcal < 600 ? -0.5 : 0.2) + (p.energy < 20 ? -0.3 : 0) + (p.social < 20 ? -0.2 : 0) + (p.role === 'resident' && p.bedId === undefined ? -0.25 : 0);
  p.mood += (clamp(want, -1, 1) - p.mood) * Math.min(1, dtMin / 240);
  // 起きる・眠る
  if (night && p.doing !== 'sleep' && p.role !== 'follow' && p.doing !== 'talk') { p.doing = 'sleep'; p.tx = p.homeX; p.tz = p.homeZ; }
  else if (!night && p.doing === 'sleep' && p.energy > 60) p.doing = 'idle';
  // 飢え：一日以上何も食べられないと弱る（強制的に死なせはしないが、気分が大きく下がる）
}

/** 持っている食べ物で一番カロリーの多い物を食べる。食べたら true */
export function eatFromBag(p: Person): boolean {
  const foods = p.bag.filter(([id]) => foodKcal(id) > 0).sort((a, b) => foodKcal(b[0]) - foodKcal(a[0]));
  if (!foods.length) return false;
  const id = foods[0][0]; bagRemove(p, id, 1); p.kcal = Math.min(2600, p.kcal + foodKcal(id));
  return true;
}
