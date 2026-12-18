// 恋愛・家族（G2-7）。Three.js と DOM を使わない（テストできる計算だけ）。
// - 大人どうし（登場する人はみな 18 歳以上）が、おたがいの気持ちで決める。断る・別れるのも本人の自由
// - あなたへの「好き」（affection）は、仲良し（信頼 50 以上）になってから、話す・贈る・いっしょに過ごすことで少しずつ育つ
// - 交際 → いっしょに暮らす → 結婚 の順。どれも相手が受け入れたときだけ進む
// - 気にかけないと気持ちはさめていき、30 を下回ると相手から別れを告げる
// - 住民どうしも、仲が良く、相性が合う人どうしは自然に付き合い、いっしょに暮らし、結婚する
// - 子ども・世代交代は次の段階（G2-8）。ここでは扱わない
import type { Person } from './people';
import { relOf } from './people';

export type BondStage = 'dating' | 'living' | 'married';
export interface Bond { with: number | 'player'; stage: BondStage; since: number }
export interface RomanceFields {
  /** あなたへの「好き」 0〜100 */
  affection?: number;
  /** 交際・同居・結婚の相手 */
  bond?: Bond;
  /** ほかの人への「好き」（人の id → 0〜100） */
  love?: Record<number, number>;
  /** あなたが最後に気にかけた日（話す・贈る） */
  caredDay?: number;
  /** 気持ちを伝えて断られた日（その日はもう一度は言えない） */
  askedDay?: number;
}
type P = Person & RomanceFields;

export const LOVE = {
  /** 「好き」が育ちはじめる信頼 */
  trust: 50,
  /** 気持ちを伝えられる「好き」 */
  confess: 60,
  /** いっしょに暮らす（交際から 2 日以上） */
  live: 75, liveDays: 2,
  /** 結婚（交際から 5 日以上） */
  marry: 90, marryDays: 5,
  /** これを下回ると別れを告げる */
  breakup: 30,
  /** 気にかけない日が続くと、1日にこれだけさめる（3日目から） */
  decay: 3,
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export const affectionOf = (p: P) => p.affection ?? 0;
/** 「好き」を増やす（信頼が 50 に届くまでは育たない） */
export function addAffection(p: P, d: number) {
  if (d > 0 && p.trust < LOVE.trust) return 0;
  const before = affectionOf(p); p.affection = clamp(before + d, 0, 100); return p.affection - before;
}
/** 話した・贈った（1日に一度、気にかけたことになる） */
export function cared(p: P, day: number, d: number) { p.caredDay = day; return addAffection(p, d); }

export const BOND_LABEL: Record<BondStage, string> = { dating: '交際中', living: 'いっしょに暮らしている', married: '結婚している' };
export function heartLabel(a: number) { return a >= LOVE.marry ? '大好き' : a >= LOVE.live ? 'とても好き' : a >= LOVE.confess ? '好き' : a >= 30 ? '気になる' : a > 0 ? '少し気になる' : '—'; }

/** あなたと交際できる状態か（理由つき）。相手が決めるのは confess で */
export function confessBlock(p: P): string | null {
  if (p.bond?.with === 'player') return 'もう付き合っている';
  if (p.bond) return 'ほかに大切な人がいる';
  if (p.trust < LOVE.trust) return 'まだそこまで親しくない';
  return null;
}
/** 気持ちを伝える。相手の「好き」・気分で、受け入れるか決める（断られても大きくは下がらない） */
export function confess(p: P, day: number, rnd: () => number): { ok: boolean; line: string } {
  const block = confessBlock(p); if (block) return { ok: false, line: block };
  if (p.askedDay === day) return { ok: false, line: 'その話は、また今度にしよう' };
  const a = affectionOf(p);
  const chance = a < LOVE.confess ? 0 : clamp(0.55 + (a - LOVE.confess) / 40 + p.mood * 0.2, 0, 1);
  if (rnd() < chance) {
    p.bond = { with: 'player', stage: 'dating', since: day }; p.mood = clamp(p.mood + 0.3, -1, 1); p.affection = clamp(a + 5, 0, 100);
    return { ok: true, line: p.traits.brave > 0.5 ? 'うん…わたしも同じ気持ちだった' : 'うれしい…よろしくね' };
  }
  p.askedDay = day; p.affection = clamp(a - 3, 0, 100);
  return { ok: false, line: a < 30 ? 'ごめん、そういうふうには見ていなかった' : 'ありがとう。でも、今は友だちでいたい' };
}
/** いっしょに暮らそう（交際 2 日以上・「好き」75 以上・あなたの家が集落の小屋） */
export function livingBlock(p: P, day: number, hasHome: boolean): string | null {
  if (p.bond?.with !== 'player') return '付き合ってから';
  if (p.bond.stage !== 'dating') return 'もういっしょに暮らしている';
  if (!hasHome) return '集落の中に、あなたの家（簡易住居）が要る';
  if (day - p.bond.since < LOVE.liveDays) return `付き合って${LOVE.liveDays}日たってから`;
  if (affectionOf(p) < LOVE.live) return 'もう少し時間がほしいみたい';
  return null;
}
export function moveIn(p: P, day: number, hasHome: boolean): { ok: boolean; line: string } {
  const b = livingBlock(p, day, hasHome); if (b) return { ok: false, line: b };
  p.bond!.stage = 'living'; p.mood = clamp(p.mood + 0.2, -1, 1);
  return { ok: true, line: 'うん、いっしょに暮らそう' };
}
/** 結婚を申し込む（交際 5 日以上・「好き」90 以上） */
export function marryBlock(p: P, day: number): string | null {
  if (p.bond?.with !== 'player') return '付き合ってから';
  if (p.bond.stage === 'married') return 'もう結婚している';
  if (day - p.bond.since < LOVE.marryDays) return `付き合って${LOVE.marryDays}日たってから`;
  if (affectionOf(p) < LOVE.marry) return 'もう少し、ふたりの時間を重ねてから';
  return null;
}
export function marry(p: P, day: number): { ok: boolean; line: string } {
  const b = marryBlock(p, day); if (b) return { ok: false, line: b };
  p.bond!.stage = 'married'; p.mood = 1;
  return { ok: true, line: 'はい。これからもずっと、いっしょに' };
}

/** 1日ぶん：気にかけない日が続くとさめる。30 を下回ると別れを告げる */
export function bondDay(p: P, day: number): 'breakup' | null {
  if (p.bond?.with !== 'player') return null;
  const gap = day - (p.caredDay ?? p.bond.since);
  if (gap >= 3) p.affection = clamp(affectionOf(p) - LOVE.decay * (p.bond.stage === 'married' ? 0.5 : 1), 0, 100);
  if (affectionOf(p) < LOVE.breakup) { p.bond = undefined; p.mood = clamp(p.mood - 0.3, -1, 1); return 'breakup'; }
  return null;
}

// ---------- 住民どうし ----------
/** 2人の相性 0〜1（2人の id と世界の種から決まる。同じ2人なら同じ値） */
export function affinity(a: Person, b: Person, seed: number) {
  const lo = Math.min(a.id, b.id), hi = Math.max(a.id, b.id);
  let h = (seed ^ (lo * 374761393) ^ (hi * 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export const loveOf = (p: P, q: Person) => p.love?.[q.id] ?? 0;
export interface RomanceEvent { type: 'dating' | 'living' | 'married' | 'breakup'; a: number; b: number | 'player' }

/**
 * 住民どうしの1日：仲が良く（60 以上）相性の合う（0.5 以上）2人は、おたがいを好きになっていく。
 * どちらも相手がいないとき、2人とも 60 を超えたら交際、4日・80 で同居、8日・90 で結婚。
 */
export function npcRomanceDay(people: Person[], day: number, seed: number): RomanceEvent[] {
  const ev: RomanceEvent[] = [], ps = people.filter(p => p.alive && p.role === 'resident') as P[];
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const a = ps[i], b = ps[j], aff = affinity(a, b, seed);
    const friends = Math.min(relOf(a, b), relOf(b, a));
    if (friends < 60 || aff < 0.5) continue;
    const g = 2 + (aff - 0.5) * 8 + (a.mood + b.mood);
    a.love = a.love ?? {}; b.love = b.love ?? {};
    a.love[b.id] = clamp(loveOf(a, b) + g, 0, 100); b.love[a.id] = clamp(loveOf(b, a) + g, 0, 100);
    const la = loveOf(a, b), lb = loveOf(b, a);
    if (!a.bond && !b.bond && la >= 60 && lb >= 60) { a.bond = { with: b.id, stage: 'dating', since: day }; b.bond = { with: a.id, stage: 'dating', since: day }; ev.push({ type: 'dating', a: a.id, b: b.id }); }
    else if (a.bond?.with === b.id && b.bond?.with === a.id) {
      const days = day - a.bond.since;
      if (a.bond.stage === 'dating' && days >= 4 && la >= 80 && lb >= 80) { a.bond.stage = b.bond.stage = 'living'; ev.push({ type: 'living', a: a.id, b: b.id }); }
      else if (a.bond.stage === 'living' && days >= 8 && la >= 90 && lb >= 90) { a.bond.stage = b.bond.stage = 'married'; a.mood = b.mood = 1; ev.push({ type: 'married', a: a.id, b: b.id }); }
    }
  }
  return ev;
}
