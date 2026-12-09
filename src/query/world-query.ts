/**
 * 世界の情報の読み取り窓口（Phase 2-7）。
 *
 * 将来の「一つの地球を共有する世界」（docs/FUTURE_WORLD_VISION.md）のゲームの仕組みが、
 * 地質・鉱物・資源・水・気候・生態系・食料・エネルギーを読むための、版つきの決まった形。
 * - 読むだけ（環境・生命の状態を変えない）。Three.js・DOM を使わない（Node.js の PC 計算でも使える）
 * - まだ計算していない量は value: null と、それを計算する段階を返す（推測値やダミーは返さない）
 * - 人類・文明・経済・建築・食料としての価値・マルチプレイヤーはまだ作らない。ここでは自然の量だけを返す
 */
import type { Simulation } from '../sim/simulation';
import type { LifeEngine } from '../life/engine';
import { createEnvironmentAPI, type Quantity } from '../sim/api';
import { elevationOf } from '../sim/world';
import { METABOLISMS } from '../life/biosphere';
import { SPECIES, S_COUNT } from '../life/species';
import { boundaryType } from '../sim/tectonics';
import { BOUNDARY_NAMES } from './tectonics-query';

/** この形の版。項目の意味・単位を変えたら上げる */
export const WORLD_QUERY_VERSION = 3; // 2：Phase 2-8 の geology.tectonics を追加。3：Phase 2-9 の geology.erosion（侵食の速さ・氷河の滑りの速さ）

export interface CellResources {
  version: number;
  cell: number; lat: number; lon: number; time: Quantity;
  geology: { elevation: Quantity; rockType: Quantity<string>; crustType: Quantity<string>; crustAge: Quantity; volcanism: Quantity; seismicity: Quantity; sediment: Quantity;
    /** Phase 2-8：プレートの動き・境界・地殻の生成と還流 */
    tectonics: { plate: Quantity; velocity: Quantity<{ east: number; north: number }>; boundary: Quantity<string>; crustThickness: Quantity; recycleRate: Quantity; arcRate: Quantity; thickenRate: Quantity };
    /** Phase 2-9：侵食の速さ（川＋氷河）と、氷河の底の滑りの速さ（釣り合いの流量から） */
    erosion: { rate: Quantity; glacierSliding: Quantity } };
  minerals: {
    prospect: Quantity<Record<string, number>>;
    deposits: Quantity<{ type: string; masses: Record<string, number>; depth: number; formed: number }[]>;
    bandedIron: Quantity; organicSourceRock: Quantity;
  };
  water: { oceanDepth: Quantity; lakeDepth: Quantity; riverDischarge: Quantity; groundwater: Quantity; soilMoisture: Quantity; salinity: Quantity; glacier: Quantity };
  climate: { surfaceTemperature: Quantity; precipitation: Quantity; wind: Quantity<{ speed: number; direction: number }>; cloud: Quantity };
  ecosystem: { biomass: Quantity; byLayer: Quantity<{ surface: number; deep: number; sediment: number }>; byMetabolism: Quantity<Record<string, number>>; lineages: Quantity; dissolvedO2: Quantity; nitrate: Quantity; organicMatter: Quantity };
  food: Quantity;
  energy: { solar: Quantity; wind: Quantity; hydro: Quantity; geothermal: Quantity; chemical: Quantity };
}

const NOT = (unit: string, phase: string): Quantity<never> => ({ value: null, unit, phase });

/** 世界の情報の窓口をつくる（life が無ければ生態系の量は「未計算」） */
export function createWorldQuery(sim: Simulation, life?: LifeEngine) {
  const w = sim.world, env = createEnvironmentAPI(w);
  const insol = () => sim.annualInsolation();
  function cell(c: number): CellResources {
    const s = env.sampleCell(c), land = w.waterDepth[c] <= 0, Q = insol();
    const v = (x: Quantity<number> | Quantity<string>) => x as Quantity;
    // 生態系
    let eco: CellResources['ecosystem'], food: Quantity, chemE: Quantity, minExtra: Pick<CellResources['minerals'], 'bandedIron' | 'organicSourceRock'>;
    if (life) {
      const b = life.bio, lay = b.cellLayers(c), info = b.cellInfo(c);
      const byMode: Record<string, number> = {};
      for (const L of info.lineages) { const k = METABOLISMS[L.mode].key; byMode[k] = (byMode[k] ?? 0) + L.biomass; }
      let orgChem = 0; for (let k = 0; k < S_COUNT; k++) orgChem += life.amounts[c * S_COUNT + k] * (SPECIES[k].atoms.C ?? 0);
      eco = {
        biomass: { value: lay[0] + lay[1] + lay[2], unit: 'mol C/m²（水の柱全体）' },
        byLayer: { value: { surface: lay[0], deep: lay[1], sediment: lay[2] }, unit: 'mol C/m²' },
        byMetabolism: { value: byMode, unit: 'mol C/m²（代謝の型ごと。キーは METABOLISMS の key）' },
        lineages: { value: info.lineages.length, unit: '系統' },
        dissolvedO2: { value: info.o2, unit: 'mol/m²（表層の水）' },
        nitrate: { value: info.no3 ?? 0, unit: 'mol N/m²（表層の水）' },
        organicMatter: { value: info.doc + info.ace + info.necro + orgChem, unit: 'mol C/m²（溶けた有機物・死骸・前生物の有機物、表層）' }
      };
      // 食料：生き物はまだ微生物だけ。人が食べられるかどうかは人類の段階で決める（量だけ返さない）
      food = NOT('kg/m²', '人類・食料は将来（docs/FUTURE_WORLD_VISION.md）。いまは微生物のバイオマス（ecosystem.biomass）だけ');
      chemE = { value: b.rates.energy > 0 ? b.rates.energy / Math.max(1, b.summary(false).cells) : 0, unit: 'kJ/年（全球の化学エネルギーの利用 ÷ 生命のいるセル数の目安）' };
      minExtra = {
        bandedIron: { value: b.layers[0].bif[c] + b.layers[2].bif[c], unit: 'mol Fe/m²（埋没した酸化鉄の累計＝縞状鉄鉱層のもと）' },
        organicSourceRock: { value: b.buriedC[c], unit: 'mol C/m²（埋没した有機炭素の累計＝石油・石炭・天然ガスのもとの岩。熟成は未計算）' }
      };
    } else {
      const P = 'Phase 2 生命（生命エンジンを使うと計算）';
      eco = { biomass: NOT('mol C/m²', P), byLayer: NOT('mol C/m²', P), byMetabolism: NOT('mol C/m²', P), lineages: NOT('系統', P), dissolvedO2: NOT('mol/m²', P), nitrate: NOT('mol N/m²', P), organicMatter: NOT('mol C/m²', P) };
      food = NOT('kg/m²', '人類・食料は将来'); chemE = NOT('kJ/年', P);
      minExtra = { bandedIron: NOT('mol Fe/m²', P), organicSourceRock: NOT('mol C/m²', P) };
    }
    const deps = sim.minerals.initialized ? sim.minerals.depositsAt(c).map(d => ({ type: d.type.key, masses: d.masses, depth: d.depth, formed: d.formed })) : null;
    const sp = s.wind.value?.speed ?? 0, rho = w.derived.surfacePressure / (287 * Math.max(150, w.surfaceTemperature[c]));
    // 水力：川の流量 × 重力 × その場の標高（海まで落ちるとした上限の目安）
    const hydro = land && (s.riverDischarge.value ?? 0) > 0 ? 1000 * w.derived.gravity * (s.riverDischarge.value ?? 0) * Math.max(0, elevationOf(w, c)) : 0;
    return {
      version: WORLD_QUERY_VERSION, cell: c, lat: s.lat, lon: s.lon, time: { value: w.simTime, unit: '年' },
      geology: { elevation: s.elevation, rockType: s.rockType, crustType: s.crustType, crustAge: s.crustAge, volcanism: s.volcanism, seismicity: s.seismicity, sediment: s.sediment, tectonics: tect(c),
        erosion: { rate: { value: w.erosionRate[c], unit: 'm/年（直前の地質の刻みの、川と氷河で削った岩の厚さの速さ）' }, glacierSliding: { value: sim.erosion.iceSpeed[c], unit: 'm/年（氷河の底の滑りの速さ。底が凍りついた氷河は 0）' } } },
      minerals: {
        prospect: s.minerals as unknown as Quantity<Record<string, number>>,
        deposits: deps ? { value: deps, unit: '金属の量 kg・深さ m・できた時刻 年' } : NOT('', 'Phase 1-8（元素・鉱物エンジンの初期化前）'),
        ...minExtra
      },
      water: { oceanDepth: s.waterDepth, lakeDepth: v(s.lakeDepth), riverDischarge: v(s.riverDischarge), groundwater: v(s.groundwater), soilMoisture: v(s.soilMoisture), salinity: v(s.salinity), glacier: v(s.glacier) },
      climate: { surfaceTemperature: s.surfaceTemperature, precipitation: s.precipitation, wind: s.wind, cloud: s.cloud },
      ecosystem: eco,
      food,
      energy: {
        solar: { value: Q[c] * (1 - (s.albedo.value ?? 0.3)), unit: 'W/m²（年平均の吸収日射。地表に届く量は雲で変わる：目安）' },
        wind: { value: 0.5 * rho * sp * sp * sp, unit: 'W/m²（風の運動エネルギーの流れ 1/2·ρ·v³、地上の平均風から）' },
        hydro: { value: hydro, unit: 'W（川の流量 × g × 標高。海まで落ちたときの上限の目安）' },
        geothermal: { value: sim.thermal.geo, unit: 'W/m²（全球平均の内部熱流量。火山の場所の違いは volcanism）' },
        chemical: chemE
      }
    };
  }
  /** プレートの動き・境界・地殻の生成と還流（Phase 2-8） */
  function tect(c: number): CellResources['geology']['tectonics'] {
    const pl = sim.plates, p = w.plateId[c], d = w.grid.center.subarray(c * 3, c * 3 + 3);
    let east = 0, north = 0;
    if (p >= 0 && p < pl.count) {
      const v = pl.velocity(p, d, pl.lastFactor);
      const ex = d[2], ez = -d[0], el = Math.hypot(ex, ez) || 1;
      const nx = -d[1] * d[0], ny = 1 - d[1] * d[1], nz = -d[1] * d[2], nl = Math.hypot(nx, ny, nz) || 1;
      east = (v[0] * ex + v[2] * ez) / el; north = (v[0] * nx + v[1] * ny + v[2] * nz) / nl;
    }
    return {
      plate: { value: p, unit: 'プレート番号' },
      velocity: { value: { east, north }, unit: 'm/年（東向き・北向き）' },
      boundary: { value: BOUNDARY_NAMES[boundaryType(pl, c)], unit: '' },
      crustThickness: { value: w.crustThickness[c], unit: 'm' },
      recycleRate: { value: pl.recycleRate[c], unit: 'm/年（マントルへ戻る地殻：沈み込み・前弧の侵食・下部地殻の剥離・衝突帯）' },
      arcRate: { value: pl.arcRate[c], unit: 'm/年（火山弧で加わる地殻）' },
      thickenRate: { value: pl.thickenRate[c], unit: 'm/年（地殻の厚さの変化：正 = 山脈の形成）' }
    };
  }
  /** 全球の資源のまとめ（鉱床の種類ごとの金属・埋没した有機炭素と酸化鉄・バイオマス） */
  function global() {
    const metals: Record<string, Record<string, number>> = {};
    const list = sim.minerals.initialized ? sim.minerals.depositList() : new Float32Array(0);
    for (let j = 0; j < list.length; j += 12) {
      const t = Math.round(list[j + 1]), key = ['porphyry', 'sms', 'placer', 'evaporite', 'bauxite'][t];
      metals[key] = metals[key] ?? {};
      for (let k = 0; k < 6; k++) metals[key]['m' + k] = (metals[key]['m' + k] ?? 0) + list[j + 6 + k];
    }
    let orgC = 0, bif = 0;
    if (life) for (let c = 0; c < w.grid.cellCount; c++) { orgC += life.bio.buriedC[c] * w.area[c]; bif += (life.bio.layers[0].bif[c] + life.bio.layers[2].bif[c]) * w.area[c]; }
    return {
      version: WORLD_QUERY_VERSION, time: w.simTime,
      deposits: { value: metals, unit: 'kg（種類ごと、金属は DEPOSIT_TYPES の els の順 m0〜m5）' },
      organicSourceRock: life ? { value: orgC, unit: 'mol C（埋没した有機炭素の累計）' } : NOT('mol C', 'Phase 2 生命'),
      bandedIron: life ? { value: bif, unit: 'mol Fe' } : NOT('mol Fe', 'Phase 2 生命'),
      biomass: life ? { value: life.bio.summary(false).biomass, unit: 'mol C' } : NOT('mol C', 'Phase 2 生命')
    };
  }
  return { cell, global, cellCount: w.grid.cellCount, version: WORLD_QUERY_VERSION };
}
