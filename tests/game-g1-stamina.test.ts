// G1-alpha.13：スタミナ（息）と長い時間の疲労を分けた計算のテスト（描画なし）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { STAMINA, stepStamina, staminaRate, staminaMax, needStage, canRun, spendStamina, type StaminaInput, type StaminaHolder } from '../src/game/stamina';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = () => new Game(env, regionFromBuffers(env, H, WR), 1);

const base: StaminaInput = { mode: 'walk', grade: 0, loadKg: 3, kcal: 1500, water: 2, fatigue: 20 };
const DT = 1 / 60;
/** 条件 i で、条件 until を満たすまでの秒（最大 limit 秒） */
function secondsUntil(b: StaminaHolder, i: StaminaInput, until: (b: StaminaHolder) => boolean, limit = 600) {
  let t = 0; while (!until(b) && t < limit) { stepStamina(b, DT, i); t += DT; } return t;
}
const fresh = (): StaminaHolder => ({ stamina: 100, winded: false, staminaIdle: 99 });

describe('スタミナ（暫定の調整目標）', () => {
  it('平地を歩いても減らない（10分歩いても満タン）', () => {
    const b = fresh(); for (let t = 0; t < 600; t += DT) stepStamina(b, DT, base);
    expect(b.stamina).toBe(100);
  });
  it('平地を走り続けると 60〜90 秒で使い切る', () => {
    const b = fresh(); const t = secondsUntil(b, { ...base, mode: 'run' }, x => x.stamina <= 0);
    expect(t).toBeGreaterThanOrEqual(60); expect(t).toBeLessThanOrEqual(90);
    expect(b.winded).toBe(true); expect(canRun(b)).toBe(false);
  });
  it('立ち止まると 10〜15 秒で全回復する（0 から）', () => {
    const b: StaminaHolder = { stamina: 0, winded: true, staminaIdle: 0 };
    const t = secondsUntil(b, { ...base, mode: 'rest' }, x => x.stamina >= 100);
    expect(t).toBeGreaterThanOrEqual(10); expect(t).toBeLessThanOrEqual(15);
  });
  it('走るのをやめて歩くと少しずつ回復し、35 まで戻ると息切れが解ける', () => {
    const b: StaminaHolder = { stamina: 0, winded: true, staminaIdle: 0 };
    const walk = { ...base, mode: 'walk' as const };
    const t35 = secondsUntil(b, walk, x => !x.winded);
    expect(b.stamina).toBeGreaterThanOrEqual(STAMINA.recoverTo); expect(t35).toBeGreaterThan(8);
    const tFull = secondsUntil(b, walk, x => x.stamina >= 100);
    expect(t35 + tFull).toBeGreaterThan(25); expect(t35 + tFull).toBeLessThan(50);   // 立ち止まるより遅い
  });
  it('上り坂・重い荷物・泳ぎで消費が変わる', () => {
    const run = (o: Partial<StaminaInput>) => -staminaRate({ ...base, mode: 'run', ...o });
    expect(run({ grade: 0.2 })).toBeGreaterThan(run({}) * 1.4);
    expect(run({ grade: -0.2 })).toBeLessThan(run({}));
    expect(run({ loadKg: 35 })).toBeGreaterThan(run({}) * 1.5);
    expect(staminaRate({ ...base, mode: 'swim' })).toBeLessThan(0);
    expect(-staminaRate({ ...base, mode: 'swimFast' })).toBeGreaterThan(-staminaRate({ ...base, mode: 'swim' }));
    // ゆるい坂は歩いても減らず、急な上り坂だけ歩きでも息が上がる
    expect(staminaRate({ ...base, grade: 0.15 })).toBeGreaterThan(0);
    expect(staminaRate({ ...base, grade: 0.4 })).toBeLessThan(0);
  });
  it('空腹・脱水は段階的に効く（消費が増え、回復が遅くなる）', () => {
    expect([needStage(1500, 2), needStage(500, 2), needStage(100, 2), needStage(0, 2)]).toEqual([0, 1, 2, 3]);
    expect(needStage(1500, 0.5)).toBe(1); expect(needStage(1500, 0)).toBe(3);
    const drains = [1500, 500, 100, 0].map(k => -staminaRate({ ...base, mode: 'run', kcal: k }));
    const regens = [1500, 500, 100, 0].map(k => staminaRate({ ...base, mode: 'rest', kcal: k }));
    for (let i = 1; i < 4; i++) { expect(drains[i]).toBeGreaterThan(drains[i - 1]); expect(regens[i]).toBeLessThan(regens[i - 1]); }
  });
  it('長い時間の疲労とは別：疲労 70 までは最大値が変わらず、100 でも 75% は残る', () => {
    expect(staminaMax(10, 0)).toBe(100); expect(staminaMax(70, 0)).toBe(100);
    expect(staminaMax(100, 0)).toBeCloseTo(75, 5);
    // 疲労は消費の速さを変えない
    expect(staminaRate({ ...base, mode: 'run', fatigue: 90 })).toBe(staminaRate({ ...base, mode: 'run', fatigue: 10 }));
  });
  it('一度に使う（火おこし・攻撃）と、0 になったら息切れ', () => {
    const b = fresh(); spendStamina(b, 25); expect(b.stamina).toBe(75); expect(b.winded).toBe(false);
    spendStamina(b, 200); expect(b.stamina).toBe(0); expect(b.winded).toBe(true);
  });
});

describe('ゲームに組み込んだときの時間の扱い', () => {
  it('ゲーム内の時刻（1秒＝1分）ではなく実時間の秒で進む：1分ふつうに歩いても減らない', () => {
    const g = newGame(); const P = g.player;
    P.moving = true; P.running = false;
    for (let t = 0; t < 60; t += DT) g.step(DT);
    expect(g.body.stamina).toBe(100);
  });
  it('走って20秒で約27減る（以前は9秒で使い切っていた）', () => {
    const g = newGame(); const P = g.player;
    P.moving = true; P.running = true; P.grade = 0;
    for (let t = 0; t < 20; t += DT) g.step(DT);
    expect(g.body.stamina).toBeGreaterThan(65); expect(g.body.stamina).toBeLessThan(80);
  });
  it('作業でまとめて進む時間（extraMin）は息を増やしも減らしもしない', () => {
    const g = newGame(); g.body.stamina = 40;
    g.step(0, 30, 'work');
    expect(g.body.stamina).toBe(40);
  });
  it('古いセーブ（winded が無い）も読めて、息の状態は安全な値になる', () => {
    const g = newGame(); g.body.stamina = 12; const data = JSON.parse(JSON.stringify(g.save()));
    delete data.body.winded; delete data.body.staminaIdle;
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.body.stamina).toBe(12); expect(h.body.winded).toBe(false); expect(h.player.grade).toBe(0);
  });
});

import { gaitFor, MOVE } from '../src/game/movement';
describe('スティックの倒し具合で速さが変わる（G1-alpha.15：走るボタンなし）', () => {
  it('少し倒す＝ゆっくり、半分＝歩く、端まで倒す＝走る。倒すほど速い', () => {
    expect(gaitFor(0.1, true, false, false)).toEqual({ speed: 0, gait: 'idle' });
    const sp = [0.2, 0.4, 0.6, 0.7, 0.8, 0.9, 0.95, 1].map(m => gaitFor(m, true, false, false));
    for (let i = 1; i < sp.length; i++) expect(sp[i].speed).toBeGreaterThan(sp[i - 1].speed - 1e-9);
    expect(sp[0].gait).toBe('walk'); expect(sp[0].speed).toBeLessThan(1.2);
    expect(gaitFor(0.7, true, false, false)).toEqual({ speed: MOVE.walk, gait: 'walk' });
    expect(gaitFor(1, true, false, false)).toEqual({ speed: MOVE.sprint, gait: 'sprint' });
    expect(gaitFor(0.85, true, false, false).gait).not.toBe('sprint');   // 端の手前は小走りまで（息を使わない）
  });
  it('息切れ中は端まで倒しても小走り。B・Shift でも走れない', () => {
    expect(gaitFor(1, false, false, false)).toEqual({ speed: MOVE.jog, gait: 'jog' });
    expect(gaitFor(1, false, false, false, true).gait).toBe('jog');
    expect(gaitFor(0.5, true, false, false, true).gait).toBe('sprint');   // B・Shift は倒し具合に関係なく走る
  });
  it('しゃがみ・泳ぎ：しゃがむと走らない、泳ぎは B・Shift のときだけ速く泳ぐ', () => {
    expect(gaitFor(1, true, true, false).gait).toBe('crouch');
    expect(gaitFor(1, true, false, true).gait).toBe('swim');
    expect(gaitFor(1, true, false, true, true).gait).toBe('swimFast');
  });
  it('小走りは平地では息を使わず（ゆっくり戻る）、坂では少し使う', () => {
    expect(staminaRate({ ...base, mode: 'jog' })).toBeGreaterThan(0);
    expect(staminaRate({ ...base, mode: 'jog' })).toBeLessThan(staminaRate({ ...base, mode: 'walk' }));
    expect(staminaRate({ ...base, mode: 'jog', grade: 0.25 })).toBeLessThan(0);
  });
  it('端まで倒して走り続けると 60〜90 秒で息切れし、そのあとは小走りで進める', () => {
    const b = fresh(); let t = 0;
    while (t < 200) { const g = gaitFor(1, canRun(b), false, false); if (g.gait !== 'sprint') break; stepStamina(b, DT, { ...base, mode: 'run' }); t += DT; }
    expect(t).toBeGreaterThanOrEqual(60); expect(t).toBeLessThanOrEqual(90);
    expect(gaitFor(1, canRun(b), false, false).gait).toBe('jog');
  });
});

describe('水の中で息切れしたとき（G2-alpha.4）', () => {
  it('止まって浮くと息がゆっくり戻り（約75秒で全回復）、息切れも解ける', () => {
    const b: StaminaHolder = { stamina: 0, winded: true, staminaIdle: 0 };
    const t = secondsUntil(b, { ...base, mode: 'float' }, x => x.stamina >= 100);
    expect(t).toBeGreaterThan(60); expect(t).toBeLessThan(90); expect(b.winded).toBe(false);
  });
  it('ゲームの中：泳いでいて止まると float として計算される', () => {
    const g = newGame(); const P = g.player;
    P.swimming = true; P.moving = false; g.body.stamina = 10; g.body.winded = true;
    for (let t = 0; t < 30; t += DT) g.step(DT);
    expect(g.body.stamina).toBeGreaterThan(40);
    P.moving = true; const s0 = g.body.stamina;
    for (let t = 0; t < 10; t += DT) g.step(DT);
    expect(g.body.stamina).toBeLessThan(s0);
  });
});
