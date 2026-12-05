import { AU, DAY, L_SUN, M_SUN } from '../sim/constants';
import { cloneParams, derive, PRESETS, type PlanetParams, type Preset } from '../sim/planet';
import { escapeHtml, fixed, num, pct } from './format';

/**
 * 惑星の初期設定画面。
 * 入力は独立な量だけ。従属量（密度・重力・公転周期・大気圧など）はその場で計算して表示する。
 * 「Phase 1-1 で使用」と「保存のみ（後のフェーズで使用）」を明示する。
 */
type NumKey = { [K in keyof PlanetParams]: PlanetParams[K] extends number ? K : never }[keyof PlanetParams];
interface Field { key: NumKey; label: string; unit: string; scale: number; step: number; digits: number; use: string; min?: number; max?: number }

const F = (key: NumKey, label: string, unit: string, scale: number, step: number, digits: number, use: string, min?: number, max?: number): Field => ({ key, label, unit, scale, step, digits, use, min, max });
const USED = '1-1';
const GROUPS: { title: string; fields: Field[] }[] = [
  {
    title: '天体条件', fields: [
      F('planetMass', '惑星の質量', '×10²⁴ kg', 1e24, 0.01, 4, USED, 0.01),
      F('planetRadius', '惑星の半径', 'km', 1e3, 1, 0, USED, 100),
      F('starMass', '太陽の質量', '太陽=1', M_SUN, 0.01, 3, USED, 0.05),
      F('starLuminosity', '太陽の光度', '現在の太陽=1', L_SUN, 0.01, 3, USED, 0.001),
      F('semiMajorAxis', '太陽からの距離', 'AU', AU, 0.001, 4, USED, 0.01),
      F('eccentricity', '公転軌道の離心率', '', 1, 0.001, 4, USED, 0, 0.99),
      F('rotationPeriod', '自転周期（恒星日）', '時間', 3600, 0.01, 3, USED, 0.1),
      F('axialTilt', '地軸の傾き', '度', 1, 0.01, 2, 'Phase 1-2（季節）', 0, 180),
      F('moonMass', '月の質量', '×10²² kg', 1e22, 0.01, 3, USED, 0),
      F('moonDistance', '月との距離', 'km', 1e3, 100, 0, USED, 1000)
    ]
  },
  {
    title: '惑星内部の条件', fields: [
      F('coreMassFraction', '核の質量割合', '', 1, 0.001, 3, USED, 0, 0.9),
      F('continentalCrustThickness', '大陸地殻の厚さ', 'km', 1e3, 0.5, 1, USED, 1),
      F('oceanicCrustThickness', '海洋地殻の厚さ', 'km', 1e3, 0.5, 1, USED, 1),
      F('continentalCrustDensity', '大陸地殻の密度', 'kg/m³', 1, 10, 0, USED, 1000),
      F('oceanicCrustDensity', '海洋地殻の密度', 'kg/m³', 1, 10, 0, USED, 1000),
      F('mantleDensity', '上部マントルの密度', 'kg/m³', 1, 10, 0, USED, 1000),
      F('continentalFraction', '大陸地殻の面積割合', '%', 0.01, 1, 0, USED, 0, 100),
      F('crustThicknessVariation', '地殻の厚さの不均一さ', '', 1, 0.01, 2, USED, 0, 1),
      F('internalHeatFlow', '内部からの熱流量', 'TW', 1e12, 1, 0, 'Phase 1-2 / 1-3', 0),
      F('radiogenicHeat', '放射性元素による発熱', 'TW', 1e12, 1, 0, 'Phase 1-3', 0),
      F('tectonicActivity', '地殻活動の強さ', '現在の地球=1', 1, 0.1, 1, 'Phase 1-3', 0)
    ]
  },
  {
    title: '地表環境の条件', fields: [
      F('surfaceTemperature', '初期地表温度', 'K', 1, 1, 0, USED, 10),
      F('solidusTemperature', '地表が融ける温度（固相線）', 'K', 1, 10, 0, USED, 500),
      F('waterMass', '水の総量', '×10²¹ kg', 1e21, 0.01, 3, USED, 0),
      F('dryAtmosphereMass', '大気の総量（水蒸気を除く）', '×10¹⁸ kg', 1e18, 0.01, 3, USED, 0),
      F('surfaceAlbedo', '地表の反射率', '', 1, 0.01, 3, USED, 0, 1)
    ]
  }
];

const GASES = ['N2', 'O2', 'CO2', 'Ar', 'CH4', 'H2', 'CO', 'SO2', 'NH3', 'He'];
const GAS_LABEL: Record<string, string> = { N2: '窒素 N₂', O2: '酸素 O₂', CO2: '二酸化炭素 CO₂', Ar: 'アルゴン Ar', CH4: 'メタン CH₄', H2: '水素 H₂', CO: '一酸化炭素 CO', SO2: '二酸化硫黄 SO₂', NH3: 'アンモニア NH₃', He: 'ヘリウム He' };

export interface SetupResult { seed: string; params: PlanetParams; presetId: string }

export function openSetup(root: HTMLElement, initial: { presetId?: string; seed?: string; params?: PlanetParams }, canCancel: boolean): Promise<SetupResult | null> {
  return new Promise(resolve => {
    let preset: Preset = PRESETS.find(p => p.id === initial.presetId) ?? PRESETS[3];
    let params = cloneParams(initial.params ?? preset.params);
    let custom = initial.presetId === 'custom';
    const wrap = document.createElement('div');
    wrap.className = 'setup';
    root.append(wrap);

    const render = () => {
      const d = derive(params);
      wrap.innerHTML = `
      <div class="setup-card">
        <div class="setup-head">
          <div class="logo big"><span class="logo-earth">EARTH</span><span class="logo-terr">TERRARIUM</span></div>
          <p class="sub">惑星の初期条件を決めて、生命のいない惑星を生成します</p>
        </div>
        <h2>はじまりの惑星</h2>
        <div class="presets">
          ${PRESETS.map(p => `<button class="preset ${!custom && p.id === preset.id ? 'on' : ''}" data-preset="${p.id}"><b>${p.name}</b><small>${p.era}</small></button>`).join('')}
          <button class="preset ${custom ? 'on' : ''}" data-preset="custom"><b>カスタム惑星</b><small>値を自由に変更</small></button>
        </div>
        <div class="preset-desc">
          <p>${escapeHtml(custom ? 'プリセットをもとに値を変更した惑星です。従属する物理量は自動で再計算されます。' : preset.description)}</p>
          ${custom ? '' : `<details><summary>仮定と不確実性（${preset.assumptions.length}件）</summary><ul>${preset.assumptions.map(a => `<li>${escapeHtml(a)}</li>`).join('')}</ul></details>`}
        </div>
        <div class="seed-row">
          <label>シード <input id="seed" value="${escapeHtml(initial.seed ?? randomSeed())}" maxlength="40" autocomplete="off"></label>
          <button id="dice" title="ランダムなシード">🎲</button>
          <label>計算解像度 <select id="res">${[32, 48, 64, 96].map(n => `<option value="${n}" ${params.gridResolution === n ? 'selected' : ''}>${n}×${n}×6（約${Math.round(Math.PI / 2 / n * params.planetRadius / 1000)} km）</option>`).join('')}</select></label>
        </div>
        <div class="derived">
          <h3>自動で計算される量</h3>
          <div class="dgrid">
            ${dv('密度', `${num(d.density, 4)} kg/m³`)}${dv('表面重力', `${fixed(d.gravity, 3)} m/s²`)}
            ${dv('公転周期', `${fixed(d.orbitalPeriod / DAY, 2)} 日`)}${dv('太陽日', Number.isFinite(d.solarDay) && d.solarDay > 0 ? `${fixed(d.solarDay / 3600, 2)} 時間` : '同期・逆行')}
            ${dv('平均日射量', `${fixed(d.meanInsolation, 1)} W/m²`)}${dv('放射平衡温度※', `${fixed(d.equilibriumTemperature, 1)} K`)}
            ${dv('地表気圧', `${num(d.surfacePressure / 1e5, 4)} bar`)}${dv('沸点（地表気圧）', `${fixed(d.boilingPoint, 1)} K`)}
            ${dv('地表の液体の水', `${num(d.liquidWaterMass, 3)} kg`)}${dv('大気中の水蒸気', `${num(d.vaporMass, 3)} kg`)}
            ${dv('月の公転周期', d.moonOrbitalPeriod ? `${fixed(d.moonOrbitalPeriod / DAY, 2)} 日` : '—')}${dv('潮汐力 太陽/月', Number.isFinite(d.tideSunToMoonRatio) ? fixed(d.tideSunToMoonRatio, 3) : '月なし')}
            ${dv('地表の状態', d.molten ? 'マグマオーシャン' : d.waterPhase === 'ice' ? '固体（水は氷）' : d.waterPhase === 'liquid' ? '固体（液体の水あり）' : '固体（水は気体）')}${dv('核の半径（概算）', `${num(d.coreRadiusEstimate / 1000, 4)} km`)}
          </div>
          <p class="note">※温室効果を含まない参考値。実際の地表温度は Phase 1-2（熱収支）で計算します。</p>
          ${d.warnings.length ? `<ul class="warn">${d.warnings.map(w => `<li>⚠️ ${escapeHtml(w)}</li>`).join('')}</ul>` : ''}
        </div>
        ${GROUPS.map(g => `<details class="group"><summary>${g.title}</summary><div class="fields">${g.fields.map(f => field(f, params)).join('')}</div></details>`).join('')}
        <details class="group"><summary>大気の化学組成（乾燥大気のモル分率）</summary>
          <div class="fields">${GASES.map(gas => `<label class="field"><span>${GAS_LABEL[gas]}<em class="use">1-1</em></span><span class="inp"><input type="number" step="0.001" min="0" data-gas="${gas}" value="${round((params.atmosphereComposition[gas] ?? 0) * 100, 5)}"><i>%</i></span></label>`).join('')}</div>
          <p class="note">合計 ${pct(Object.values(params.atmosphereComposition).reduce((a, b) => a + b, 0), 3)}　平均分子量 ${fixed(d.meanMolarMass * 1000, 2)} g/mol</p>
        </details>
        <details class="group"><summary>組成（核・マントル・元素）— 保存のみ、Phase 1-3 / 1-7 / 1-8 で使用</summary>
          <div class="comp">${comp('核の組成（質量%）', params.coreComposition)}${comp('マントルの組成（酸化物 質量%）', params.mantleComposition)}${comp('ケイ酸塩部分の元素組成（質量%）', params.bulkComposition)}</div>
          <p class="note">地球の値（McDonough & Sun 1995 など）。この段階ではまだ計算に使いません。</p>
        </details>
        <div class="setup-actions">
          ${canCancel ? '<button id="cancel" class="ghost">戻る</button>' : ''}
          <button id="go" class="primary">🌍 惑星を生成</button>
        </div>
      </div>`;
      bind();
    };

    const bind = () => {
      wrap.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach(b => b.onclick = () => {
        const id = b.dataset.preset!;
        const seed = (wrap.querySelector('#seed') as HTMLInputElement).value;
        if (id === 'custom') custom = true;
        else { custom = false; preset = PRESETS.find(p => p.id === id)!; params = cloneParams(preset.params); }
        initial.seed = seed;
        render();
      });
      wrap.querySelectorAll<HTMLInputElement>('input[data-key]').forEach(inp => inp.onchange = () => {
        const f = GROUPS.flatMap(g => g.fields).find(x => x.key === inp.dataset.key)!;
        let v = parseFloat(inp.value);
        if (!Number.isFinite(v)) return render();
        if (f.min !== undefined) v = Math.max(f.min, v);
        if (f.max !== undefined) v = Math.min(f.max, v);
        (params[f.key] as number) = v * f.scale;
        custom = true; initial.seed = (wrap.querySelector('#seed') as HTMLInputElement).value;
        render();
      });
      wrap.querySelectorAll<HTMLInputElement>('input[data-gas]').forEach(inp => inp.onchange = () => {
        const v = Math.max(0, parseFloat(inp.value) || 0) / 100;
        const comp = { ...params.atmosphereComposition };
        if (v > 0) comp[inp.dataset.gas!] = v; else delete comp[inp.dataset.gas!];
        params.atmosphereComposition = comp;
        custom = true; initial.seed = (wrap.querySelector('#seed') as HTMLInputElement).value;
        render();
      });
      (wrap.querySelector('#res') as HTMLSelectElement).onchange = e => { params.gridResolution = +(e.target as HTMLSelectElement).value; initial.seed = (wrap.querySelector('#seed') as HTMLInputElement).value; render(); };
      (wrap.querySelector('#dice') as HTMLButtonElement).onclick = () => { (wrap.querySelector('#seed') as HTMLInputElement).value = randomSeed(); };
      (wrap.querySelector('#go') as HTMLButtonElement).onclick = () => {
        const seed = (wrap.querySelector('#seed') as HTMLInputElement).value.trim() || randomSeed();
        wrap.remove();
        resolve({ seed, params: cloneParams(params), presetId: custom ? 'custom' : preset.id });
      };
      const cancel = wrap.querySelector('#cancel') as HTMLButtonElement | null;
      if (cancel) cancel.onclick = () => { wrap.remove(); resolve(null); };
    };
    render();
  });
}

function field(f: Field, p: PlanetParams) {
  const v = (p[f.key] as number) / f.scale;
  const used = f.use === USED;
  return `<label class="field"><span>${f.label}<em class="use ${used ? '' : 'later'}">${used ? '1-1' : '保存のみ・' + f.use}</em></span><span class="inp"><input type="number" step="${f.step}" data-key="${f.key}" value="${round(v, f.digits + 2)}"><i>${f.unit}</i></span></label>`;
}
function dv(label: string, value: string) { return `<div class="dv"><span>${label}</span><b>${value}</b></div>`; }
function comp(title: string, c: Record<string, number>) { return `<div><h4>${title}</h4>${Object.entries(c).map(([k, v]) => `<div class="dv"><span>${escapeHtml(k)}</span><b>${v}</b></div>`).join('')}</div>`; }
function round(v: number, d: number) { const k = 10 ** d; return Math.round(v * k) / k; }
export function randomSeed() {
  const words = ['sora', 'umi', 'yama', 'hoshi', 'kaze', 'iwa', 'mizu', 'tsuki', 'hikari', 'kumo'];
  const a = new Uint32Array(2); crypto.getRandomValues(a);
  return `${words[a[0] % words.length]}-${(a[1] % 100000).toString().padStart(5, '0')}`;
}
