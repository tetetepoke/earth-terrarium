/**
 * 長期計算の共通部分（Phase 2-11）：環境エンジン（src/sim/）と生命エンジン（src/life/）を同じ順で進める。
 * PC 計算エンジン（pc/earth-pc.ts）・長期計算のスクリプト（scripts/）が同じこのコードを使う（科学計算のコードを複製しない）。
 * - DOM・Three.js・Node.js の機能を使わない（バイト列の圧縮・ファイルは呼ぶ側で）
 * - 同じエンジンの版・初期条件・時間刻み・乱数の種なら、同じ結果になる（保存→復元を挟んでも）
 */
import { generateWorld, type WorldState } from '../sim/world';
import { presetById } from '../sim/planet';
import { Simulation } from '../sim/simulation';
import { newRecord, encodeFields, restore, physicsHash, type WorldlineRecord } from '../sim/history';
import { LifeEngine } from '../life/engine';
import { lifeInputs } from '../life/adapter';
import { HYPOTHESES } from '../life/hypotheses';
import { METABOLISMS } from '../life/biosphere';
import { ENGINE_VERSION, SCIENCE_VERSION, scienceChanges } from '../sim/version';

export type Fields = Record<string, { type: string; data: Uint8Array }>;
export const YEAR_S = 31557600;
export const CHECKPOINT_FORMAT = 'earth-terrarium/long-run-checkpoint';

export interface RunConfig {
  preset: string;      // planet.ts のプリセット
  seed: string;        // 乱数の種
  dtYears: number;     // 時間刻み [年]
  N: number;           // 格子の細かさ（gridResolution）
  lambda: number;      // 生命誕生の係数 Λ（すべての仮説）
}
export const DEFAULT_RUN: Omit<RunConfig, 'preset' | 'seed'> = { dtYears: 1e6, N: 16, lambda: 1e-14 };

/** 保存データに書く情報：エンジンの版・コミット・初期条件・時間刻み・乱数の状態 */
export interface RunMeta {
  engineVersion: string;
  /** 科学計算の版（無い保存は 1.23.0 の途中の版：科学計算の版が分からないので引き継がない） */
  scienceVersion?: string;
  commit: string;
  config: RunConfig;
  simTime: number;
  steps: number;
  rng: { world: unknown; plates: number[] | null; life: number[] | null };
  hash: string;
  savedAt: string;
  /** 時代の検出の状態（続きから計算しても同じ時代を二度記録しないため） */
  eras?: EraState;
}
export interface Checkpoint { format: typeof CHECKPOINT_FORMAT; version: 1; meta: RunMeta; record: WorldlineRecord; fields: Fields; life: Fields }

export interface Metrics {
  t: number; T: number; ice: number; co2: number; o2: number; ch4: number; n2: number; pressure: number;
  oceanFraction: number; landFraction: number; continentalArea: number;
  biomass: number; lineages: number; oxyphoto: number;
}

const OXY = METABOLISMS.findIndex(m => m.key === 'oxyphoto');

export class LongRun {
  steps = 0;
  private constructor(readonly config: RunConfig, readonly world: WorldState, readonly sim: Simulation, readonly life: LifeEngine, readonly commit: string) {}

  static create(config: RunConfig, commit = 'unknown') {
    const p = presetById(config.preset);
    if (!p) throw new Error(`プリセットがありません：${config.preset}`);
    const w = generateWorld(config.seed, { ...p.params, gridResolution: config.N });
    const life = new LifeEngine(w.grid.cellCount, w.area);
    const r = new LongRun(config, w, new Simulation(w), life, commit);
    r.setLambda();
    return r;
  }
  static restore(ck: Checkpoint, commit = 'unknown') {
    if (ck.format !== CHECKPOINT_FORMAT) throw new Error('長期計算の保存データではありません');
    ck = migrateCheckpoint(ck);
    const w = restore(ck.record, ck.fields).world;
    const life = new LifeEngine(w.grid.cellCount, w.area, ck.life);
    const r = new LongRun(ck.meta.config, w, new Simulation(w), life, commit);
    r.steps = ck.meta.steps;
    r.setLambda();
    return r;
  }
  /** scripts/gyr-run.mts の途中保存（{ record, fields, life }）から続ける */
  static fromGyrCheckpoint(ck: { record: WorldlineRecord; fields: Fields; life: Fields }, config: RunConfig, commit = 'unknown') {
    return LongRun.restore({ format: CHECKPOINT_FORMAT, version: 1, meta: { engineVersion: ck.record.engineVersion, scienceVersion: SCIENCE_VERSION, commit: 'gyr-run', config, simTime: ck.record.simTime, steps: Math.round(ck.record.simTime / config.dtYears), rng: { world: null, plates: null, life: null }, hash: '', savedAt: '' }, record: ck.record, fields: ck.fields, life: ck.life }, commit);
  }
  private setLambda() { for (let h = 0; h < HYPOTHESES.length; h++) this.life.setLambda(h, this.config.lambda); }

  /** 1刻み：環境（地質の速さ）→ 生命 → 生命から環境への交換（scripts/gyr-run.mts と同じ順） */
  step() {
    const dt = this.config.dtYears * YEAR_S;
    this.sim.stepGeo(dt);
    this.life.step(dt, lifeInputs(this.sim));
    this.sim.applyLifeExchange(this.life.drainExchange(), this.config.dtYears);
    this.steps++;
  }

  metrics(): Metrics {
    const w = this.world, n = w.grid.cellCount;
    const comp = this.sim.chemistry.stats().composition as Record<string, number>;
    let A = 0, T = 0, L = 0, cA = 0;
    for (let c = 0; c < n; c++) { const a = w.area[c]; A += a; T += w.surfaceTemperature[c] * a; if (!(w.waterDepth[c] > 0)) L += a; if (w.continentality[c] >= 0.5) cA += a; }
    const b = this.life.bio.summary(false);
    return {
      t: w.simTime, T: T / A - 273.15, ice: this.sim.thermal.stats().iceFraction, co2: comp.CO2 ?? 0, o2: comp.O2 ?? 0, ch4: comp.CH4 ?? 0, n2: comp.N2 ?? 0,
      pressure: w.derived.surfacePressure, oceanFraction: w.stats.oceanFraction ?? 0, landFraction: L / A, continentalArea: cA / A,
      biomass: b.biomass, lineages: b.lineages, oxyphoto: OXY >= 0 ? (b.byMode[OXY] ?? 0) : 0
    };
  }

  /** 異常の確認（温度・元素の保存）。問題があれば説明を返す */
  health(): string | null {
    const w = this.world;
    for (let c = 0; c < w.grid.cellCount; c++) { const t = w.surfaceTemperature[c]; if (!Number.isFinite(t)) return `温度が数値でなくなりました（セル ${c}）`; if (t < 20 || t > 5000) return `温度が極端な値になりました（${Math.round(t)} K）`; }
    const el = this.sim.minerals.initialized ? this.sim.minerals.conservationError() : 0;
    if (!(el < 1e-6)) return `元素の総量がずれました（相対誤差 ${el.toExponential(2)}）`;
    const le = Math.max(this.life.conservationError(), this.life.bio.conservationError());
    if (!(le < 1e-6)) return `生命エンジンの元素の保存の誤差 ${le.toExponential(1)}`;
    return null;
  }

  checkpoint(eras?: EraState): Checkpoint {
    const w = this.world;
    const record = newRecord(w); record.simTime = w.simTime;
    const meta: RunMeta = {
      engineVersion: ENGINE_VERSION, scienceVersion: SCIENCE_VERSION, commit: this.commit, config: { ...this.config }, simTime: w.simTime, steps: this.steps,
      rng: { world: record.rng, plates: (this.sim.plates as unknown as { rng: { state(): number[] } }).rng?.state?.() ?? null, life: this.life.bio.rngState() },
      hash: physicsHash(w), savedAt: new Date().toISOString(), eras
    };
    return { format: CHECKPOINT_FORMAT, version: 1, meta, record, fields: encodeFields(w), life: this.life.encode() };
  }
}

/**
 * 科学計算の版を記録する前の PC 計算エンジン（1.23.0）のうち、科学計算が S11.1 と同じだと確かめたビルド（エンジンの版@コミット）。
 * dd6fd79・f1d87d2 は保存→復元の再現性の修正を含み、それ以降 src/sim・src/life・src/runner の科学計算を変えていない（tests/science-fingerprint.test.ts）
 */
const KNOWN_SCIENCE: Record<string, string> = { '1.23.0@dd6fd79': 'S11.1', '1.23.0@f1d87d2': 'S11.1' };

/** 保存ファイルの形の移行（形だけの変更。科学計算の値は変えない）。いまは版1だけ */
export function migrateCheckpoint(ck: Checkpoint): Checkpoint {
  if ((ck.version as number) > 1) throw new Error(`新しい版の PC 計算エンジンで保存されたデータです（形式 ${ck.version}）。PC 計算エンジンを更新してください`);
  return ck;
}

/**
 * 続きから計算してよいか。科学計算の版・初期条件・刻みが同じときだけ（エンジンの版が違っても、科学計算に関係しない更新なら続けてよい）。
 * 引き継げないときは理由（再計算が必要な変更の一覧を含む）を返す。科学的な再現性を守るため、版の違う計算を混ぜない
 */
export function compatible(meta: RunMeta, config: RunConfig): string | null {
  const c = meta.config;
  if (c.preset !== config.preset || c.seed !== config.seed || c.dtYears !== config.dtYears || c.N !== config.N || c.lambda !== config.lambda) return '初期条件・時間刻みが違います';
  const sv = meta.scienceVersion ?? KNOWN_SCIENCE[`${meta.engineVersion}@${meta.commit}`];
  if (!sv) return `科学計算の版の記録が無い保存です（エンジン ${meta.engineVersion}）。科学計算が同じか確かめられないので引き継ぎません`;
  if (sv !== SCIENCE_VERSION) {
    const ch = scienceChanges(sv);
    return `科学計算の版が違います（保存 ${sv}、いま ${SCIENCE_VERSION}）。再計算が必要な変更：${ch.length ? ch.join(' ／ ') : '（記録なし）'}`;
  }
  return null;
}

// ───────── 時代の検出（計算結果から。特定の年代に起こさない） ─────────
export interface EraEvent { key: string; label: string; time: number; detail: string }
export interface EraState { done: string[]; snowballArmed: boolean; snowballs: number; co2Start: number | null; userYears: number[] }

export function newEraState(userYears: number[] = []): EraState {
  return { done: [], snowballArmed: true, snowballs: 0, co2Start: null, userYears: [...userYears].sort((a, b) => a - b) };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
/** 指標から、新しく起きた出来事を返す（状態 s を更新する） */
export function detectEras(m: Metrics, s: EraState): EraEvent[] {
  const out: EraEvent[] = [];
  // 最初の呼び出し：すでに満たしている「超えた」出来事は、超えたのではないので記録しない（開始時点の値として扱う）
  const first = s.co2Start === null;
  const once = (key: string, cond: boolean, label: string, detail: string, crossing = true) => {
    if (!cond || s.done.includes(key)) return;
    s.done.push(key);
    if (first && crossing) return;
    out.push({ key, label, time: m.t, detail });
  };
  s.co2Start ??= m.co2;
  once('formation', true, '地球形成期（計算の開始）', `気温 ${m.T.toFixed(1)} ℃、海 ${pct(m.oceanFraction)}`, false);
  once('ocean', m.oceanFraction >= 0.05, first ? '海洋形成期（開始時点で海がある）' : '海洋の形成', `海が表面の ${pct(m.oceanFraction)}`, false);
  once('life', m.biomass > 0, '生命の誕生', `生物量 ${m.biomass.toExponential(2)} mol C、系統 ${m.lineages}`);
  once('photosynthesis', m.oxyphoto > 0, '酸素を出す光合成の生物の誕生', `酸素発生型の生物量 ${m.oxyphoto.toExponential(2)} mol C`);
  for (const [k, x] of [['o2-1e-5', 1e-5], ['o2-1e-3', 1e-3], ['o2-1e-2', 1e-2], ['o2-1e-1', 0.1]] as const) once(k, m.o2 >= x, `大気の変化：O₂ が ${x} を超えた`, `O₂ ${m.o2.toExponential(2)}、CH₄ ${(m.ch4 * 1e6).toFixed(1)} ppm`);
  if (s.co2Start > 0) {
    once('co2-half', m.co2 <= 0.5 * s.co2Start, '大気の変化：CO₂ が開始時の半分以下', `CO₂ ${m.co2.toExponential(2)}（開始 ${s.co2Start.toExponential(2)}）`);
    once('co2-tenth', m.co2 <= 0.1 * s.co2Start, '大気の変化：CO₂ が開始時の 1/10 以下', `CO₂ ${m.co2.toExponential(2)}`);
  }
  once('ch4-1e-4', m.ch4 >= 1e-4, '大気の変化：CH₄ が 100 ppm を超えた', `CH₄ ${(m.ch4 * 1e6).toFixed(1)} ppm`);
  once('land-15', m.landFraction >= 0.15, '大陸形成：陸が表面の 15% を超えた', `陸 ${pct(m.landFraction)}、大陸性の地殻 ${pct(m.continentalArea)}`);
  once('land-25', m.landFraction >= 0.25, '大陸形成：陸が表面の 25% を超えた', `陸 ${pct(m.landFraction)}、大陸性の地殻 ${pct(m.continentalArea)}`);
  // 全球凍結：海氷・氷が表面の 8 割以上（解けて 5 割を下回ったら、次の凍結を数え直す）
  if (s.snowballArmed && m.ice >= 0.8 && s.snowballs < 10) { s.snowballArmed = false; s.snowballs++; out.push({ key: `snowball-${s.snowballs}`, label: `全球凍結（${s.snowballs} 回目）`, time: m.t, detail: `氷 ${pct(m.ice)}、気温 ${m.T.toFixed(1)} ℃` }); }
  else if (!s.snowballArmed && m.ice < 0.5) s.snowballArmed = true;
  while (s.userYears.length && m.t >= s.userYears[0]) { const y = s.userYears.shift()!; out.push({ key: `user-${y}`, label: `指定した年代（${y.toExponential(2)} 年）`, time: m.t, detail: '利用者の指定' }); }
  return out;
}
