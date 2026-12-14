/**
 * 長期計算の共通部分（Phase 2-11）：環境エンジン（src/sim/）と生命エンジン（src/life/）を同じ順で進める。
 * PC 計算エンジン（pc/earth-pc.ts）・長期計算のスクリプト（scripts/）が同じこのコードを使う（科学計算のコードを複製しない）。
 * - DOM・Three.js・Node.js の機能を使わない（バイト列の圧縮・ファイルは呼ぶ側で）
 * - 同じエンジンの版・初期条件・時間刻み・乱数の種なら、同じ結果になる（保存→復元を挟んでも）
 */
import { generateWorld, type WorldState } from '../sim/world';
import { presetById } from '../sim/planet';
import { Simulation } from '../sim/simulation';
import { newRecord, encodeFields, restore, physicsHash, SAVE_REPRO_VERSION, type WorldlineRecord } from '../sim/history';
import { LifeEngine } from '../life/engine';
import { HYPOTHESES } from '../life/hypotheses';
import { METABOLISMS, CapacityExhausted } from '../life/biosphere';
import { coupledStep } from './coupled-step';
import { failureReason } from '../sim/failure-reason';
import { ENGINE_VERSION, SCIENCE_VERSION, scienceChanges } from '../sim/version';
import { EL, RES_COUNT as RES_COUNT_ } from '../sim/elements';
import { SPECIES } from '../life/species';
import { STEAM_MOLAR } from '../sim/atmosphere';
import { errorWithin, firstBadError, fmtErr } from '../sim/error-within';
const EL_N = EL.N, EL_P = EL.P;

export type Fields = Record<string, { type: string; data: Uint8Array }>;
export const YEAR_S = 31557600;
export const CHECKPOINT_FORMAT = 'earth-terrarium/long-run-checkpoint';

export interface RunConfig {
  preset: string;      // planet.ts のプリセット
  seed: string;        // 乱数の種
  dtYears: number;     // 時間刻み [年]
  N: number;           // 格子の細かさ（gridResolution）
  lambda: number;      // 生命誕生の係数 Λ（すべての仮説）
  /** 同時に計算する系統の容量（省略 = 既定の 32。Phase 2-12A S12.3：容量の感度の診断用） */
  lineageCap?: number;
  /**
   * 参照計算（Phase 2-12A S12.4、チャッピーの容量診断レビュー項目1 (A)）：系統のまとめ・容量による除去・変異の拒否をせず、満杯なら容量を倍にする。
   * 上限（refCapLimit、既定 4096）に達したら ReferenceStop を投げ、その刻みの前の整合したチェックポイントを渡す（刻みの途中の状態は使わない）。科学の本番の計算には使わない（近似の誤差を測る検証用）
   */
  reference?: boolean;
  refCapLimit?: number;
  /** 参照計算の系統の記録の行の上限（省略 = 2¹⁸。S12.5：記録の上限による停止を小さい上限で検証する） */
  refRegLimit?: number;
  /**
   * 疎なセル×系統の格納（Phase 2-12A S12.8、(B)）。密な格納と同じ結果（演算の順番・乱数・ID・保存のバイト）で、メモリと計算を占有した（層・セル・系統）の数に比例させる。
   * 保存の形式は同じなので、どちらの格納の保存からも続けられる。sparseMaxEntries：疎な格納の 9 つの格納（3 層 ×（量・速さ・適応））の共有の項目の領域の定常の上限、
   * sparseMaxPeakEntries：行を広げる間の旧新同時の一時の上限（省略 = sparseMaxEntries。S12.9）。超える前に止める（参照計算なら ReferenceStop、固定の計算は例外で止まり状態を壊れた扱いにする）
   */
  sparse?: boolean;
  sparseMaxEntries?: number;
  sparseMaxPeakEntries?: number;
  /**
   * 密な格納の容量に比例する配列の見積もりの上限（バイト）。初期化・読み込み・容量の拡張（旧新同時）の確保の前に判定し、超えるなら確保せずに止める（参照計算の拡張なら ReferenceStop）。
   * 格納の予算であって OOM を防ぐ保証ではない（記録・チェックポイント・GC は含まない。S12.9）
   */
  denseMemLimit?: number;
}

/** 参照計算が容量・記録の上限で止まった。checkpoint は止まった刻みの直前の状態（そこから容量の上限を上げて続けられる） */
export class ReferenceStop extends Error {
  constructor(readonly cause: CapacityExhausted, readonly checkpoint: Checkpoint, readonly step: number) { super(`${cause.message}（${step + 1} 刻み目。直前の刻みの状態に戻せます）`); this.name = 'ReferenceStop'; }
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
  /** 計算した環境（Node.js・V8 の版。版が違うと浮動小数点の関数の結果がわずかに違い、長い計算は同じ道筋にならないことがある） */
  runtime?: string;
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
    const life = new LifeEngine(w.grid.cellCount, w.area, undefined, config.lineageCap, bioOptions(config));
    const r = new LongRun(config, w, new Simulation(w), life, commit);
    r.setLambda();
    return r;
  }
  static restore(ck: Checkpoint, commit = 'unknown') {
    if (ck.format !== CHECKPOINT_FORMAT) throw new Error('長期計算の保存データではありません');
    ck = migrateCheckpoint(ck);
    const w = restore(ck.record, ck.fields).world;
    const life = new LifeEngine(w.grid.cellCount, w.area, ck.life, ck.meta.config.lineageCap, bioOptions(ck.meta.config));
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
    this.assertUsable('続きを計算できません');
    // 参照計算：刻みの前の状態を取っておき、刻みの途中で上限に達したらそこへ戻す（途中の状態を続きに使わない：乱数・環境交換・台帳・親の量の二重消費を防ぐ）
    const before = this.config.reference ? this.checkpoint() : null;
    try { this.stepInner(); }
    catch (err) {
      // S12.5（レビュー項目2）：刻みの途中で例外が出たら、この LongRun の状態は刻みの途中で壊れている。CapacityExhausted（参照計算の上限）は
      // 刻みの前のチェックポイントを ReferenceStop で渡す。それ以外の例外（配列の確保の失敗・数値の異常など）も同じく、以後の step・checkpoint を拒否する
      if (before && err instanceof CapacityExhausted) { this.#stopped = true; throw new ReferenceStop(err, before, this.steps); }
      this.#broken = '刻みの途中の例外（理由を確定する前）'; this.#broken = failureReason(err); // S12.27：理由を空にしない。S12.28：文字列化の失敗でも broken を立てる
      throw err;
    }
  }
  /** 参照計算が上限で止まった（この LongRun の状態は刻みの途中なので使わない。続きは ReferenceStop.checkpoint から） */
  get stopped() { return this.#stopped; }
  /** 刻みの途中の例外で状態が壊れた（理由）。以後の step・checkpoint を拒否する（S12.5） */
  get broken() { return this.#broken; }
  // S12.6（レビュー項目4）：停止・破損の印は外から解除できない（JavaScript の private フィールドで、読み取りだけの getter。代入は TypeError）。
  // 続けるには、ReferenceStop.checkpoint か最後の正常な保存から LongRun.restore で新しい LongRun を作る
  #stopped = false;
  #broken: string | null = null;
  private assertUsable(what: string) {
    if (this.stopped) throw new Error(`参照計算は上限で止まりました。${what}（ReferenceStop のチェックポイントから続けてください）`);
    if (this.broken !== null) throw new Error(`刻みの途中で計算が止まり、状態が壊れています。${what}（最後の正常な保存から続けてください）：${this.broken}`);
  }
  private stepInner() {
    const dt = this.config.dtYears * YEAR_S;
    coupledStep(this.sim, this.life, dt, true, undefined, this.config.dtYears); // アプリの Worker・PC 計算エンジンと同じ結合の 1 刻み（S12.19）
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
    // S12.30：有限かつ非負（負・−∞ も異常）。生命の 2 つの誤差は別々に検査する（Math.max は −∞ を隠す）
    if (!errorWithin(el, 1e-6, true)) return `元素の総量がずれました（相対誤差 ${fmtErr(el, 2)}）`;
    const le = firstBadError([this.life.conservationError(), this.life.bio.conservationError()], 1e-6, true);
    if (le !== null) return `生命エンジンの元素の保存の誤差 ${fmtErr(le, 1)}`;
    return null;
  }

  checkpoint(eras?: EraState): Checkpoint {
    // 止まった・壊れた状態（刻みの途中）は保存しない。再開できるのは ReferenceStop.checkpoint（刻みの前の状態）だけ（S12.5、レビュー項目2）
    this.assertUsable('保存できません');
    const w = this.world;
    // 世界の乱数の状態・初期条件は参照ではなく写しにする（S12.4：参照のままだと、取っておいたチェックポイントがその後の計算で変わり、参照計算の巻き戻しで乱数を二重に使う）
    const record = structuredClone(newRecord(w)); record.simTime = w.simTime; record.saveRepro = SAVE_REPRO_VERSION; record.origin = 'pc-longrun';
    const meta: RunMeta = {
      engineVersion: ENGINE_VERSION, scienceVersion: SCIENCE_VERSION, commit: this.commit, config: { ...this.config }, simTime: w.simTime, steps: this.steps,
      rng: { world: record.rng, plates: (this.sim.plates as unknown as { rng: { state(): number[] } }).rng?.state?.() ?? null, life: this.life.bio.rngState() },
      hash: physicsHash(w), savedAt: new Date().toISOString(), eras,
      runtime: typeof process !== 'undefined' && process.versions ? `node ${process.versions.node} / v8 ${process.versions.v8}` : (typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown')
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
function bioOptions(c: RunConfig) {
  // S12.10：疎な格納の上限は sparse のときだけ意味がある。sparse でないのに指定されたら黙って無視せず Error
  if (!c.sparse && (c.sparseMaxEntries !== undefined || c.sparseMaxPeakEntries !== undefined)) throw new Error('資源の上限 sparseMaxEntries・sparseMaxPeakEntries は疎な格納（sparse: true）のときだけ指定できます');
  if (!c.reference && !c.sparse && c.denseMemLimit === undefined) return undefined;
  return { ...(c.reference ? { reference: true, capLimit: c.refCapLimit, regLimit: c.refRegLimit } : {}), ...(c.sparse ? { sparse: true, maxEntries: c.sparseMaxEntries, maxPeakEntries: c.sparseMaxPeakEntries } : {}), ...(c.denseMemLimit !== undefined ? { memLimit: c.denseMemLimit } : {}) };
}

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
  if (c.preset !== config.preset || c.seed !== config.seed || c.dtYears !== config.dtYears || c.N !== config.N || c.lambda !== config.lambda || (c.lineageCap ?? 32) !== (config.lineageCap ?? 32) || !!c.reference !== !!config.reference) return '初期条件・時間刻みが違います';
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

// ───────── 異常の自動検出（Phase 2-11） ─────────
/**
 * 計算の異常と大きな環境の変化を見つける。
 * - kind 'program'：プログラムの誤りの疑い（元素の保存の破れ、数値でない値、負の量、元素の台帳と大気化学の不一致）
 * - kind 'environment'：モデルの中の自然な変化かもしれない大きな変化（気圧の急な低下、大陸地殻の大きな減少、生物量の急な減少、温度の急な変化、元素の枯渇）。
 *   止めはしない（自然現象を止めない）。前後の診断データを保存して、あとで原因を調べる
 */
/** 異常の分類（S11.3）：program＝プログラムの誤りの疑い、model＝科学モデルの適用範囲・時間刻みによるもの、environment＝自然に起こり得る環境の変化（原因が環境の条件から説明できる）、undetermined＝原因未確定 */
export interface Anomaly { key: string; kind: 'program' | 'model' | 'environment' | 'undetermined'; time: number; title: string; detail: string }
export interface DiagSample { t: number; T: number; pressure: number; biomass: number; contVolume: number; co2: number; o2: number; oceanP: number; oceanN: number; atmN: number; chemN2kg: number; sysP: number; moist: boolean; cloud: number }
export interface DiagState { hist: DiagSample[]; last: Record<string, number> }
export const newDiagState = (): DiagState => ({ hist: [], last: {} });

export function diagSample(run: LongRun): DiagSample {
  const w = run.world, m = run.metrics(), el = w.elements, COLS = RES_COUNT_ + 1;
  const comp = w.params.atmosphereComposition as Record<string, number>;
  const chemN2kg = (comp.N2 ?? 0) * w.params.dryAtmosphereMass / w.derived.meanMolarMass * 0.0280134;
  return {
    t: w.simTime, T: m.T, pressure: m.pressure, biomass: m.biomass, contVolume: (run.sim.plates as unknown as { continentalVolume(): number }).continentalVolume(),
    co2: m.co2, o2: m.o2, oceanP: el[EL_P * COLS + 4], oceanN: el[EL_N * COLS + 4], atmN: el[EL_N * COLS + 5], chemN2kg,
    sysP: systemPhosphorus(run), moist: run.sim.atmosphere.moistActive, cloud: meanCloud(w)
  };
}
/** S11.3：リンの全体（元素の台帳のすべての貯蔵領域＋生命エンジンの中）[mol]。外との出入りは無いので一定のはず */
export function systemPhosphorus(run: LongRun) {
  const el = run.world.elements, COLS = RES_COUNT_ + 1;
  let s = 0; for (let k = 0; k < RES_COUNT_; k++) s += el[EL_P * COLS + k] / 0.030974;
  const eng = run.life as unknown as { totals(): Float64Array; bio: { inventory(): Float64Array } };
  const t = eng.totals(); SPECIES.forEach((sp, k) => { s += t[k] * (sp.atoms.P ?? 0); });
  return s + eng.bio.inventory()[4];
}
function meanCloud(w: WorldState) { let c = 0, A = 0; for (let i = 0; i < w.grid.cellCount; i++) { c += w.cloud[i] * w.area[i]; A += w.area[i]; } return A > 0 ? c / A : 0;
}

/** 診断。cooldown：同じ種類は 2 億年に 1 回まで記録する */
export function diagnose(run: LongRun, s: DiagState, cooldown = 2e8): Anomaly[] {
  const cur = diagSample(run), out: Anomaly[] = [];
  s.hist.push(cur);
  while (s.hist.length > 40) s.hist.shift();
  const add = (key: string, kind: Anomaly['kind'], title: string, detail: string) => {
    if (cur.t - (s.last[key] ?? -Infinity) < cooldown) return;
    s.last[key] = cur.t; out.push({ key, kind, time: cur.t, title, detail });
  };
  const ago = (dy: number) => { for (let i = s.hist.length - 1; i >= 0; i--) if (cur.t - s.hist[i].t >= dy) return s.hist[i]; return null; };
  // プログラムの誤りの疑い
  const cons = run.sim.minerals.initialized ? run.sim.minerals.conservationError() : 0;
  if (!errorWithin(cons, 1e-9, true)) add('conservation', 'program', '元素の保存の破れ', `元素の総量の相対誤差 ${fmtErr(cons, 2)}`);
  const lifeErr = firstBadError([run.life.conservationError(), run.life.bio.conservationError()], 1e-6, true);
  if (lifeErr !== null) add('life-conservation', 'program', '生命エンジンの元素の保存の破れ', `相対誤差 ${fmtErr(lifeErr, 2)}`);
  if (![cur.T, cur.pressure, cur.biomass, cur.contVolume, cur.co2].every(Number.isFinite)) add('nan', 'program', '数値でない値', JSON.stringify(cur));
  if (run.sim.n2Shortfall > 1e9) add('n2-shortfall', 'program', '窒素：生物の交換を元素の台帳で動かせなかった', `不足 ${run.sim.n2Shortfall.toExponential(3)} kg（台帳と生命エンジンの窒素がずれている）`);
  if (run.sim.minerals.initialized && Math.abs(cur.chemN2kg - cur.atmN) > 1e-3 * Math.max(1, cur.atmN) + 1e14) add('n-mismatch', 'program', '大気の窒素：元素の台帳と大気化学の不一致', `台帳 ${cur.atmN.toExponential(3)} kg、大気化学の N₂ ${cur.chemN2kg.toExponential(3)} kg`);
  const prev = s.hist.length > 1 ? s.hist[s.hist.length - 2] : null;
  // リンの全体の保存（S11.3：以前は埋没したリンを台帳の海から2回引き、リンが消えていた。元素の台帳だけの保存の確認では見つからなかった）
  if (prev && run.sim.minerals.initialized && Math.abs(cur.sysP - prev.sysP) > 1e9) add('p-system', 'program', 'リン：元素の台帳と生命エンジンの合計が保存されない', `${prev.sysP.toExponential(6)} → ${cur.sysP.toExponential(6)} mol`);
  // 科学モデルの適用範囲（S11.3）：水の循環の近似（薄い水蒸気）の範囲を出入りした。出ると温室効果と雲の式が切り替わる
  const moistChanged = s.hist.slice(-6).some((h, i, a) => i > 0 && h.moist !== a[i - 1].moist);
  if (prev && prev.moist !== cur.moist) add('moist-regime', 'model', cur.moist ? '水の循環の計算に戻った' : '水の循環の近似の範囲を越えた（水蒸気の多い大気）', `釣り合いの水蒸気が乾燥大気のモル数の ${STEAM_MOLAR} 倍${cur.moist ? '未満に' : '以上に'}（大気圧 ${(cur.pressure / 1e5).toFixed(3)} bar、気温 ${cur.T.toFixed(1)} ℃）`);
  // 雲量の刻みごとの振動（時間刻みによるもの）
  const h3 = s.hist.slice(-3);
  const cloudOsc = h3.length === 3 && Math.abs(h3[2].cloud - h3[1].cloud) > 0.2 && Math.abs(h3[1].cloud - h3[0].cloud) > 0.2 && Math.sign(h3[2].cloud - h3[1].cloud) !== Math.sign(h3[1].cloud - h3[0].cloud);
  if (cloudOsc) add('cloud-oscillation', 'model', '雲量の刻みごとの振動', `雲量 ${h3.map(h => h.cloud.toFixed(2)).join(' → ')}`);
  // 大きな環境の変化（自然現象かもしれない）
  const p50 = ago(5e7);
  if (p50 && cur.pressure < 0.8 * p50.pressure) add('pressure-drop', 'environment', '大気圧の急な低下', `5000万年で ${(p50.pressure / 1e5).toFixed(3)} → ${(cur.pressure / 1e5).toFixed(3)} bar（元素の台帳と大気化学は一致：窒素などが別の貯蔵領域へ移った）`);
  const p100 = ago(1e8);
  if (p100 && cur.contVolume < 0.9 * p100.contVolume) add('continent-loss', 'environment', '大陸地殻の大きな減少', `1億年で ${(p100.contVolume / 1e18).toFixed(3)} → ${(cur.contVolume / 1e18).toFixed(3)}×10¹⁸ m³`);
  const p10 = ago(1e7);
  const tJump = !!(p10 && Math.abs(cur.T - p10.T) > 10);
  if (p50 && p50.biomass > 1e6 && cur.biomass < 0.1 * p50.biomass) {
    // 原因の候補：栄養の枯渇・急な温度の変化・モデルの切り替え。どれも無ければ原因未確定
    const why: string[] = [];
    if (cur.oceanP < 0.1 * p50.oceanP) why.push(`海のリン ${p50.oceanP.toExponential(2)} → ${cur.oceanP.toExponential(2)} kg`);
    if (cur.oceanN < 0.1 * p50.oceanN) why.push(`海の窒素 ${p50.oceanN.toExponential(2)} → ${cur.oceanN.toExponential(2)} kg`);
    if (tJump) why.push(`気温 ${p10!.T.toFixed(1)} → ${cur.T.toFixed(1)} ℃`);
    if (cur.co2 < 0.1 * p50.co2) why.push(`CO₂ ${p50.co2.toExponential(2)} → ${cur.co2.toExponential(2)}`);
    const kind: Anomaly['kind'] = moistChanged || cloudOsc ? 'model' : why.length ? 'environment' : 'undetermined';
    add('biomass-crash', kind, '生物量の急な減少', `5000万年で ${p50.biomass.toExponential(2)} → ${cur.biomass.toExponential(2)} mol C。${why.length ? '同時に：' + why.join('、') : '原因未確定'}${moistChanged ? '（水の循環の近似の範囲を出入りした直後）' : ''}`);
  }
  if (tJump) {
    const why: string[] = [];
    if (p10 && cur.co2 > 1.5 * p10.co2 || p10 && cur.co2 < p10.co2 / 1.5) why.push(`CO₂ ${p10!.co2.toExponential(2)} → ${cur.co2.toExponential(2)}`);
    if (p10 && Math.abs(cur.pressure - p10.pressure) > 0.2 * p10.pressure) why.push(`気圧 ${(p10.pressure / 1e5).toFixed(3)} → ${(cur.pressure / 1e5).toFixed(3)} bar`);
    const kind: Anomaly['kind'] = moistChanged || cloudOsc ? 'model' : why.length ? 'environment' : 'undetermined';
    add('temperature-jump', kind, '温度の急な変化', `1000万年で ${p10!.T.toFixed(1)} → ${cur.T.toFixed(1)} ℃（雲量 ${p10!.cloud.toFixed(2)} → ${cur.cloud.toFixed(2)}）。${why.length ? '同時に：' + why.join('、') : kind === 'model' ? '水の循環の近似の切り替え・雲の振動' : '原因未確定'}`);
  }
  if (run.sim.minerals.initialized) {
    if (cur.oceanP <= 0) add('p-depleted', 'environment', '海のリンの枯渇', '海の溶けたリンが 0');
    if (cur.oceanN <= 0 && cur.biomass > 0) add('n-depleted', 'environment', '海の固定された窒素の枯渇', '海の窒素（生物と溶けた窒素）が 0');
  }
  if (cur.co2 <= 1e-6) add('co2-depleted', 'environment', '大気の CO₂ の枯渇', `CO₂ ${cur.co2.toExponential(2)}`);
  return out;
}
