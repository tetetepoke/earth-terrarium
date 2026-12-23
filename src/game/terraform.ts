// 整地（G2-10、2026-12-22 ユーザーの指示「一括整地・建築基礎の水平化」）。
// 範囲（1 m のます目）の床を同じ高さ（50 cm 刻み）にそろえる。高い所を削り、低い所を盛る。外側は段々に下げて／上げて、
// もとの斜面につなげる。削った土は盛り土に使い、余りは持ち物の「土」になる。足りなければ持っている土を使う。
// 地面の上書き（Region.dig）だけを変え、地球シミュレーターの地形データ・科学エンジンは変えない。
// 描画（three.js）には依存しない。
//
// 将来の発展：作業の速さは「働き手と道具」（EARTH_WORK）で決まる。鉄の農具・牛や馬・仲間への指示・重機は、
// この表に行を足し、作業（LevelJob）を誰が進めるかを広げれば入る。今は石器（掘り棒・石のシャベル）を使う本人だけ。

import { DIG, LEVEL_LIMIT, type Region } from './world';

/** 土 1 つ＝0.5 m³（1 m 四方を 50 cm 掘った量） */
export const SOIL_M3 = DIG.step;

/** 働き手と道具の速さ（m³／時間：削る量と盛る量の合計）。数値はゲーム用の目安（石器の手作業） */
export const EARTH_WORK: Record<string, { name: string; m3PerHour: number }> = {
  hand: { name: '素手', m3PerHour: 4 },
  dig_stick: { name: '掘り棒', m3PerHour: 8 },
  stone_shovel: { name: '石のシャベル', m3PerHour: 16 },
};

/** 一度に続けて作業する長さ（分）。残りは「整地を続ける」で進める */
export const JOB_CHUNK_MIN = 180;
/** 整地の範囲（m）の選び方 */
export const LEVEL_SIZES = [3, 5, 10, 20] as const;
export const LEVEL_FREE = { min: 1, max: 30 } as const;
/** 外周の斜面の傾き（高さ÷幅、0.8＝約 39°） */
export const RAMP_GRADE = 0.8;
/** 外周の斜面の幅の最大（m） */
export const RING_MAX = 4;

export interface LevelCell { i: number; j: number; from: number; to: number; ring: number; /** 外周の斜面：4 すみの高さ */ ramp?: [number, number, number, number] }
export interface LevelPlan {
  x0: number; z0: number; w: number; d: number;
  /** 床の高さ（50 cm 刻み） */
  target: number;
  /** 何もしないときのおすすめの高さ（削る土と盛る土が近くなる高さ） */
  auto: number;
  cells: LevelCell[];
  /** 整地できないます（理由つき）。1 つでもあると整地できない */
  blocked: { i: number; j: number; why: string }[];
  /** 削る量・盛る量（m³） */
  cutM3: number; fillM3: number;
  /** 余る土（正）・足りない土（負）の数（土 1 つ＝0.5 m³） */
  soilNet: number;
}


/** ますごとに、整地してよいかを調べる関数（ゲームが、木・岩・建物・水を見て決める） */
export type CellCheck = (i: number, j: number, inner: boolean) => string | null;

/** 範囲 [x0, x0+w) × [z0, z0+d) を target（無ければおすすめ）の高さにそろえる計画 */
export function planLevel(r: Region, x0: number, z0: number, w: number, d: number, check: CellCheck, target?: number, ring = true, soft?: (i: number, j: number) => boolean): LevelPlan {
  const hs: number[] = [];
  for (let j = z0; j < z0 + d; j++) for (let i = x0; i < x0 + w; i++) hs.push(r.cellHeight(i, j));
  hs.sort((a, b) => a - b);
  // 床の高さは 50 cm 刻みにしない（もとの地面にいちばん近い高さで平らにする。刻みにそろえると、ほぼ平らな所でも
  // 床が最大 25 cm 上下して、まわりに小さな斜面ができていた。2026-12-23「ちょっとした斜面ができるので変」）
  const auto = Math.round(hs[Math.floor(hs.length / 2)] * 100) / 100;
  const T = target === undefined ? auto : Math.round(target * 100) / 100;
  const cells: LevelCell[] = [], blocked: LevelPlan['blocked'] = [];
  const limit = (i: number, j: number, to: number) => {
    const nat = r.digLevel(i, j), dd = to - nat;
    return dd < -LEVEL_LIMIT.maxCut - 1e-6 ? `深すぎる（${LEVEL_LIMIT.maxCut} m まで）` : dd > LEVEL_LIMIT.maxFill + 1e-6 ? `高すぎる（${LEVEL_LIMIT.maxFill} m まで）` : null;
  };
  // 川・湖のそば・水路のとなりで、水面より低くすると水が入ってしまう（家が水につかる）ので、そこはできない
  const flood = (i: number, j: number, to: number) => {
    let sf = r.waterNearCell(i + 0.5, j + 0.5) ?? -Infinity;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const c = r.canal.get(r.digKey(i + di, j + dj)); if (c !== undefined && c > sf) sf = c; }
    return to <= sf + 0.05 ? '低すぎて水が入る（もっと高く）' : null;
  };
  for (let j = z0; j < z0 + d; j++) for (let i = x0; i < x0 + w; i++) {
    const why = check(i, j, true) ?? limit(i, j, T) ?? flood(i, j, T);
    // soft なます（建物のまわりの余白）は、できなければそこだけ残す
    if (why === '' || (why && soft?.(i, j))) continue;
    if (why) { blocked.push({ i, j, why }); continue; }
    cells.push({ i, j, from: r.cellHeight(i, j), to: T, ring: 0 });
  }
  // 外周：なめらかな斜面（ramp）で、もとの地面へつなぐ。すみの高さ＝T＋（もとの高さ−T）×（平らな所からの距離÷斜面の幅）。
  // となりのますと同じすみの高さになるので、段なしでつながる。斜面の幅 R は、高さの差が大きいほど広く（傾き 45° 以下、最大 RING_MAX m）
  if (ring) {
    let maxDiff = 0;
    for (let j = z0 - 1; j <= z0 + d; j++) for (let i = x0 - 1; i <= x0 + w; i++) {
      if (i >= x0 && i < x0 + w && j >= z0 && j < z0 + d) continue;
      maxDiff = Math.max(maxDiff, Math.abs(r.cellHeight(i, j) - T));
    }
    const R = Math.min(RING_MAX, Math.max(1, Math.ceil(maxDiff / RAMP_GRADE - 1e-6)));
    if (maxDiff > 0.05) {
      const dist = (x: number, z: number) => Math.max(x0 - x, x - (x0 + w), z0 - z, z - (z0 + d), 0);
      // つなぐ先は「今の地面」：もとの地面か、前に整地した床・掘った所の高さ（すみの、範囲から遠い側のますで調べる）。
      // 前の床とも段なしでつながる（2026-12-24「段差」）
      const cx0 = x0 + w / 2, cz0 = z0 + d / 2;
      const surf = (x: number, z: number) => r.heightAt(x + Math.sign(x - cx0) * 0.01, z + Math.sign(z - cz0) * 0.01);
      // 斜面の幅は、すみごとの高さの差から（傾き RAMP_GRADE、最大 R）。差の小さい所は狭いので、となりの床を広く削らない
      const hc = (x: number, z: number) => { const sv = surf(x, z), Rl = Math.min(R, Math.max(1, Math.ceil(Math.abs(sv - T) / RAMP_GRADE - 1e-6))), t = Math.min(1, dist(x, z) / Rl); return T + (sv - T) * t; };
      for (let j = z0 - R; j < z0 + d + R; j++) for (let i = x0 - R; i < x0 + w + R; i++) {
        if (i >= x0 && i < x0 + w && j >= z0 && j < z0 + d) continue;
        const c: [number, number, number, number] = [hc(i, j), hc(i + 1, j), hc(i, j + 1), hc(i + 1, j + 1)];
        const from = r.cellHeight(i, j), mid = (c[0] + c[1] + c[2] + c[3]) / 4;
        // 水路のますは上書きしない。前に整地した床のふちは、その床の高さへ向かう斜面になる
        if (r.canal.has(r.digKey(i, j)) || Math.abs(mid - from) < 0.05) continue;
        if (check(i, j, false) || Math.min(...c) - r.digLevel(i, j) < -LEVEL_LIMIT.maxCut || Math.max(...c) - r.digLevel(i, j) > LEVEL_LIMIT.maxFill || flood(i, j, Math.min(...c))) continue;
        cells.push({ i, j, from, to: mid, ring: Math.ceil(dist(i + 0.5, j + 0.5)), ramp: c });
      }
    }
  }
  let cutM3 = 0, fillM3 = 0;
  for (const c of cells) { const dz = c.to - c.from; if (dz < 0) cutM3 -= dz; else fillM3 += dz; }
  return { x0, z0, w, d, target: T, auto, cells, blocked, cutM3, fillM3, soilNet: Math.floor((cutM3 - fillM3) / SOIL_M3 + 1e-6) };
}

/** かかる分（働き手と道具の速さから） */
export const levelMinutes = (p: Pick<LevelPlan, 'cutM3' | 'fillM3'>, tool: string) => Math.ceil((p.cutM3 + p.fillM3) / (EARTH_WORK[tool]?.m3PerHour ?? EARTH_WORK.dig_stick.m3PerHour) * 60);

/** 進めている整地の作業（保存する）。cells は [i, j, 高さ] の残り。削るますを先、盛るますを後に並べる */
export interface LevelJob {
  id: number; x: number; z: number;
  cells: number[][];
  /** 削った土のうち、まだ数えていない端数（m³） */
  acc: number;
  /** 終わったら建てる建物（材料は始めたときに使った） */
  then?: { kind: string; x: number; z: number; rot: number };
  /** 直している建物の番号 */
  fix?: number;
  /** はじめの量（進み具合の表示） */
  total: number;
}

export function makeJob(id: number, plan: LevelPlan, x: number, z: number): LevelJob {
  const cut = plan.cells.filter(c => c.to < c.from), fill = plan.cells.filter(c => c.to >= c.from);
  // 平らにするますも、4 すみが同じ高さの「斜面のます」として持つ（50 cm 刻みでない高さにできる）
  const cells = [...cut, ...fill].map(c => [c.i, c.j, c.to, ...(c.ramp ?? [c.to, c.to, c.to, c.to])]);
  return { id, x, z, cells, acc: 0, total: cells.length };
}

/** 作業を minutes 分だけ進める。soil：持っている土の数（使った・増えた分を返す）。
 *  返り値：使った分・増えた土（負なら使った）・足りなくて止まったか */
export function workJob(r: Region, job: LevelJob, minutes: number, tool: string, soil: number): { used: number; soilDelta: number; needSoil: number } {
  const rate = (EARTH_WORK[tool]?.m3PerHour ?? EARTH_WORK.dig_stick.m3PerHour) / 60;
  let budget = minutes * rate, used = 0, acc = job.acc, have = soil, delta = 0, needSoil = 0;
  const done: number[][] = [];
  while (job.cells.length && budget > 1e-9) {
    const cell = job.cells[0], [i, j, to] = cell, from = r.cellHeight(i, j), dz = to - from, vol = Math.abs(dz);
    if (dz > 0) {
      // 盛る：削った土の端数と持っている土を使う
      const need = Math.max(0, Math.ceil((vol - acc) / SOIL_M3 - 1e-6));
      if (need > have) { needSoil = need - have; break; }
      have -= need; delta -= need; acc = acc + need * SOIL_M3 - vol;
    } else acc += vol;
    budget -= vol; used += vol / rate;
    done.push(cell); job.cells.shift();
  }
  // 削った土の端数を土にする（作業が終わったら残りも 1 つに切り上げずに切り捨て）
  const whole = Math.floor(acc / SOIL_M3 + 1e-6); delta += whole; acc -= whole * SOIL_M3;
  job.acc = acc;
  r.setLevels(done);
  return { used: Math.ceil(used), soilDelta: delta, needSoil };
}
