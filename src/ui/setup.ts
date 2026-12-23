import { AU, DAY, L_SUN, M_SUN } from '../sim/constants';
import { cloneParams, derive, PRESETS, type PlanetParams, type Preset } from '../sim/planet';
import { escapeHtml, fixed, num, pct } from './format';
import { bindHelp, helpButton, HELP, saveExpert } from './help';

/**
 * 惑星の初期設定画面（UIのみ。物理の計算は sim/planet.ts の derive を読むだけ）。
 * - かんたん設定：日常の言葉・アイコン・スライダー。数値は「地球の何倍」など比べやすい形
 * - 専門設定：正式な科学用語・単位・計算式。スライダーと数値入力
 * - まだ計算に使っていない設定は「じゅんび中」と表示し、かんたん設定では動かせない
 */
type NumKey = { [K in keyof PlanetParams]: PlanetParams[K] extends number ? K : never }[keyof PlanetParams];

const R_E = 6.371e6, WATER_E = 1.39e21, AIR_E = 5.135e18, MOON_E = 7.346e22, MOON_D = 3.844e8;

interface Slider {
  help: string;            // HELP のキー（アイコン・名前・「？」の説明）
  label?: string;          // 表示名（省略時は HELP の title）
  term?: string;           // 専門設定で併記する科学用語
  min: number; max: number; step: number;
  get(p: PlanetParams): number;
  set(p: PlanetParams, v: number): void;
  show(v: number, p: PlanetParams): string;
  unit?: string;           // 専門設定の数値入力の単位
}

const later = (key: string) => HELP[key]?.status === 'later';

/** かんたん設定のスライダー（値は「地球の何倍」など、比べやすい形） */
const SIMPLE: Slider[] = [
  { help: 'size', min: 0.3, max: 2.5, step: 0.05, get: p => p.planetRadius / R_E,
    set: (p, v) => { const rho = p.planetMass / (4 / 3 * Math.PI * p.planetRadius ** 3); p.planetRadius = v * R_E; p.planetMass = rho * 4 / 3 * Math.PI * p.planetRadius ** 3; },
    show: v => `地球の ${fixed(v, 2)} 倍` },
  { help: 'sun', min: 0.3, max: 2, step: 0.01, get: p => p.starLuminosity / L_SUN, set: (p, v) => { p.starLuminosity = v * L_SUN; }, show: v => `今の太陽の ${Math.round(v * 100)}%` },
  { help: 'distance', min: 0.3, max: 3, step: 0.01, get: p => p.semiMajorAxis / AU, set: (p, v) => { p.semiMajorAxis = v * AU; }, show: v => Math.abs(v - 1) < 0.005 ? '地球と同じ' : `地球の ${fixed(v, 2)} 倍` },
  { help: 'day', min: 3, max: 72, step: 0.5, get: p => p.rotationPeriod / 3600, set: (p, v) => { p.rotationPeriod = v * 3600; }, show: v => `${fixed(v, 1)} 時間` },
  { help: 'temp', min: 150, max: 2500, step: 5, get: p => p.surfaceTemperature, set: (p, v) => { p.surfaceTemperature = v; }, show: (v, p) => `${Math.round(v - 273.15)}℃・${tempWord(v, p)}` },
  { help: 'water', min: 0, max: 3, step: 0.05, get: p => p.waterMass / WATER_E, set: (p, v) => { p.waterMass = v * WATER_E; }, show: v => v === 0 ? '水なし' : `地球の ${fixed(v, 2)} 倍` },
  { help: 'land', min: 0, max: 80, step: 1, get: p => p.continentalFraction * 100, set: (p, v) => { p.continentalFraction = v / 100; }, show: v => `${Math.round(v)}%（地球は約41%）` },
  { help: 'air', min: -2, max: 2.5, step: 0.05, get: p => Math.log10(Math.max(1e-2 * AIR_E, p.dryAtmosphereMass) / AIR_E), set: (p, v) => { p.dryAtmosphereMass = 10 ** v * AIR_E; }, show: v => `地球の ${num(10 ** v, 2)} 倍` },
  { help: 'moonMass', min: 0, max: 3, step: 0.05, get: p => p.moonMass / MOON_E, set: (p, v) => { p.moonMass = v * MOON_E; }, show: v => v === 0 ? '月なし' : `今の月の ${fixed(v, 2)} 倍` },
  { help: 'moonDistance', min: 0.05, max: 2, step: 0.01, get: p => p.moonDistance / MOON_D, set: (p, v) => { p.moonDistance = v * MOON_D; }, show: v => `今の月の ${fixed(v, 2)} 倍の遠さ` },
  { help: 'tilt', min: 0, max: 90, step: 0.5, get: p => p.axialTilt, set: (p, v) => { p.axialTilt = v; }, show: v => v === 0 ? '0°（季節なし）' : `${fixed(v, 1)}°` },
  { help: 'tectonicActivity', min: 0, max: 3, step: 0.1, get: p => p.tectonicActivity, set: (p, v) => { p.tectonicActivity = v; }, show: v => v === 0 ? '止まっている' : `今の地球の ${fixed(v, 1)} 倍` },
  { help: 'greenhouse', min: -1.5, max: 3, step: 0.05, get: p => Math.log10(Math.max(0.03, p.greenhouseOpticalDepth)), set: (p, v) => { p.greenhouseOpticalDepth = 10 ** v; }, show: v => `地球の ${num(10 ** v / 0.83, 2)} 倍` }
];

/** 専門設定のスライダー（正式な用語と単位） */
const E = (key: NumKey, help: string, term: string, unit: string, scale: number, min: number, max: number, step: number): Slider => ({
  help, term, unit, min, max, step,
  get: p => (p[key] as number) / scale,
  set: (p, v) => { (p[key] as number) = v * scale; },
  show: v => `${num(v, 4)} ${unit}`
});
const EXPERT: { title: string; icon: string; sliders: Slider[] }[] = [
  { title: '天体条件', icon: '🪐', sliders: [
    E('planetMass', 'planetMass', '惑星質量 M', '×10²⁴ kg', 1e24, 0.1, 30, 0.01),
    E('planetRadius', 'planetRadius', '平均半径 R', 'km', 1e3, 1000, 20000, 1),
    E('starMass', 'starMass', '恒星質量 M☉', 'M☉', M_SUN, 0.1, 3, 0.01),
    E('starLuminosity', 'sun', '恒星光度 L', 'L☉', L_SUN, 0.1, 5, 0.01),
    E('semiMajorAxis', 'distance', '軌道長半径 a', 'AU', AU, 0.1, 5, 0.001),
    E('eccentricity', 'eccentricity', '軌道離心率 e', '', 1, 0, 0.9, 0.001),
    E('rotationPeriod', 'day', '自転周期（恒星日）', 'h', 3600, 1, 200, 0.01),
    E('axialTilt', 'tilt', '赤道傾斜角', '°', 1, 0, 180, 0.01),
    E('moonMass', 'moonMass', '衛星質量 m', '×10²² kg', 1e22, 0, 30, 0.01),
    E('moonDistance', 'moonDistance', '衛星の軌道長半径 d', '×10³ km', 1e6, 10, 1000, 0.1)
  ] },
  { title: '惑星内部の条件', icon: '🔥', sliders: [
    E('coreMassFraction', 'coreMassFraction', '核の質量分率', '', 1, 0, 0.9, 0.001),
    E('continentalCrustThickness', 'continentalCrustThickness', '大陸地殻の厚さ h_c', 'km', 1e3, 5, 80, 0.5),
    E('oceanicCrustThickness', 'oceanicCrustThickness', '海洋地殻の厚さ h_o', 'km', 1e3, 2, 30, 0.5),
    E('continentalCrustDensity', 'continentalCrustDensity', '大陸地殻の密度 ρ_c', 'kg/m³', 1, 2400, 3200, 10),
    E('oceanicCrustDensity', 'oceanicCrustDensity', '海洋地殻の密度 ρ_o', 'kg/m³', 1, 2500, 3250, 10),
    E('mantleDensity', 'mantleDensity', '上部マントルの密度 ρ_m', 'kg/m³', 1, 3000, 3700, 10),
    E('continentalFraction', 'land', '大陸地殻の面積分率', '%', 0.01, 0, 100, 1),
    E('crustThicknessVariation', 'crustThicknessVariation', '地殻厚さの相対変動 v', '', 1, 0, 1, 0.01),
    E('internalHeatFlow', 'internalHeatFlow', '内部熱流量', 'TW', 1e12, 0, 1000, 1),
    E('radiogenicHeat', 'radiogenicHeat', '放射性発熱', 'TW', 1e12, 0, 200, 1),
    E('tectonicActivity', 'tectonicActivity', 'プレート運動の相対強度', '', 1, 0, 5, 0.1)
  ] },
  { title: '地表環境の条件', icon: '🌊', sliders: [
    E('surfaceTemperature', 'temp', '初期地表温度 T_s', 'K', 1, 100, 3000, 1),
    E('solidusTemperature', 'solidusTemperature', '表面の固相線温度', 'K', 1, 800, 2000, 10),
    E('waterMass', 'water', '水の総量', '×10²¹ kg', 1e21, 0, 10, 0.01),
    E('dryAtmosphereMass', 'air', '乾燥大気の質量', '×10¹⁸ kg', 1e18, 0, 1000, 0.01),
    E('surfaceAlbedo', 'albedo', 'ボンドアルベド A', '', 1, 0, 1, 0.001),
    E('greenhouseOpticalDepth', 'greenhouse', '灰色大気の光学的厚さ τ', '', 1, 0, 1000, 0.01)
  ] }
];

const GASES = ['N2', 'O2', 'CO2', 'Ar', 'CH4', 'H2', 'CO', 'SO2', 'NH3', 'He'];
const GAS_LABEL: Record<string, [string, string]> = { N2: ['ちっ素', 'N₂'], O2: ['酸素', 'O₂'], CO2: ['二酸化炭素', 'CO₂'], Ar: ['アルゴン', 'Ar'], CH4: ['メタン', 'CH₄'], H2: ['水素', 'H₂'], CO: ['一酸化炭素', 'CO'], SO2: ['二酸化硫黄', 'SO₂'], NH3: ['アンモニア', 'NH₃'], He: ['ヘリウム', 'He'] };

/** プリセットのやさしい説明 */
const FRIENDLY: Record<string, { icon: string; name: string; text: string }> = {
  molten: { icon: '🔥', name: 'うまれたての惑星', text: '生まれたばかりの、真っ赤に溶けた惑星。海も陸もまだありません。水はすべて湯気になって空にあります。' },
  cooled: { icon: '🌑', name: 'ひえてきた惑星', text: 'マグマが冷えて固まりはじめた惑星。空の湯気が雨になって、海ができはじめています。' },
  'early-ocean': { icon: '🌊', name: 'はじめての海', text: 'はじめての海ができた、まだ熱い惑星。陸はほんの少しだけです。' },
  prebiotic: { icon: '🏝️', name: '生命が生まれる前', text: '海と小さな陸地がある、生命が生まれる直前の静かな惑星。空気に酸素はありません。' },
  modern: { icon: '🌍', name: '今の地球そっくり', text: '今の地球と同じ大きさ・空気・水の量の惑星。陸の形は毎回ちがいます。くらべる用です。' }
};

/** ready：同梱の「気候のできた現在の地球」（図鑑つき）を開く */
export interface SetupResult { seed: string; params: PlanetParams; presetId: string; ready?: boolean }

export function openSetup(root: HTMLElement, initial: { presetId?: string; seed?: string; params?: PlanetParams }, canCancel: boolean, expertStart = false, onExpert?: (v: boolean) => void): Promise<SetupResult | null> {
  return new Promise(resolve => {
    let preset: Preset = PRESETS.find(p => p.id === initial.presetId) ?? PRESETS[3];
    let params = cloneParams(initial.params ?? preset.params);
    let custom = initial.presetId === 'custom';
    let seed = initial.seed ?? randomSeed();
    let expert = expertStart;
    const wrap = document.createElement('div');
    wrap.className = 'setup';
    root.append(wrap);
    bindHelp(wrap, () => expert);

    const sliderRow = (s: Slider, i: number, group: string) => {
      const h = HELP[s.help];
      const lock = later(s.help);
      const disabled = lock && !expert;
      const v = s.get(params);
      return `<div class="srow ${lock ? 'later' : ''}">
        <div class="shead"><span class="sicon">${h.icon}</span><span class="slabel">${escapeHtml(s.label ?? h.title)}${expert && s.term ? `<em>${escapeHtml(s.term)}</em>` : ''}</span>${helpButton(s.help)}
          ${lock ? `<span class="badge">🚧 じゅんび中</span>` : ''}
          ${expert ? `<span class="numin"><input type="number" inputmode="decimal" step="${s.step}" data-num="${group}:${i}" value="${round(v, 6)}"><i>${escapeHtml(s.unit ?? '')}</i></span>` : `<b class="sval" data-val="${group}:${i}">${disabled ? 'つぎの段階で使います' : escapeHtml(s.show(v, params))}</b>`}</div>
        <input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${Math.min(s.max, Math.max(s.min, v))}" data-slider="${group}:${i}" ${disabled ? 'disabled' : ''}>
      </div>`;
    };
    const sliderOf = (key: string) => {
      const [g, i] = key.split(':');
      return g === 's' ? SIMPLE[+i] : EXPERT[+g.slice(1)].sliders[+i];
    };

    const preview = () => {
      const d = derive(params);
      if (!expert) {
        const ocean = d.molten ? '🔥 地面がどろどろに溶けた惑星になります' : params.waterMass === 0 ? '🏜️ 水のない、岩の惑星になります'
          : d.waterPhase === 'supercritical-vapor' ? '♨️ 熱すぎて、水はすべて湯気になります' : d.waterPhase === 'ice' ? '🧊 寒くて、海はこおります'
          : d.liquidWaterMass > 0 ? '🌊 海ができます' : '♨️ 水はすべて空に湯気としてあります';
        return `<div class="chips">
          <span class="pchip big">${ocean}</span>
          <span class="pchip">🪶 重さ 地球の ${fixed(d.gravity / 9.82, 2)} 倍</span>
          <span class="pchip">☀️ 光 地球の ${fixed(d.meanInsolation / 1361, 2)} 倍</span>
          <span class="pchip">🌫️ 空気が押す力 地球の ${num(d.surfacePressure / 101325, 2)} 倍</span>
          <span class="pchip">🌡️ 平均気温の目安 ${Math.round(d.greenhouseSurfaceTemperature - 273.15)}℃</span>
          <span class="pchip">📅 1年 ${fixed(d.orbitalPeriod / DAY, 0)} 日</span>
        </div>${d.warnings.length ? `<p class="warn">⚠️ ちょっとありえない惑星かもしれません：${d.warnings.map(escapeHtml).join('／')}</p>` : ''}`;
      }
      const dv = (label: string, value: string, formula: string) => `<div class="dv"><span>${label}<small>${escapeHtml(formula)}</small></span><b>${value}</b></div>`;
      return `<div class="dgrid">
        ${dv('密度 ρ', `${num(d.density, 4)} kg/m³`, 'M / (4/3 πR³)')}${dv('表面重力 g', `${fixed(d.gravity, 3)} m/s²`, 'GM / R²')}
        ${dv('公転周期 T', `${fixed(d.orbitalPeriod / DAY, 2)} 日`, '2π√(a³/G(M☉+M))')}${dv('太陽日', Number.isFinite(d.solarDay) && d.solarDay > 0 ? `${fixed(d.solarDay / 3600, 2)} h` : '同期・逆行', '1/(1/P − 1/T)')}
        ${dv('平均日射量 S̄', `${fixed(d.meanInsolation, 1)} W/m²`, 'L / (4πa²√(1−e²))')}${dv('放射平衡温度 T_e（温室効果なし）', `${fixed(d.equilibriumTemperature, 1)} K`, '(S̄(1−A)/4σ)^¼')}
        ${dv('全球平均の平衡地表温度（参考）', `${fixed(d.greenhouseSurfaceTemperature, 1)} K`, '((S̄(1−A)/4 + F内部)(1+3τ/4)/σ)^¼')}
        ${dv('地表気圧 P', `${num(d.surfacePressure / 1e5, 4)} bar`, '(M_大気+M_水蒸気)g / 4πR²')}${dv('沸点', `${fixed(d.boilingPoint, 1)} K`, 'p_sat(T) = P を解く')}
        ${dv('液体の水', `${num(d.liquidWaterMass, 3)} kg`, 'M_水 − 水蒸気')}${dv('水蒸気', `${num(d.vaporMass, 3)} kg`, 'min(M_水, p_sat·4πR²/g)')}
        ${dv('衛星の公転周期', d.moonOrbitalPeriod ? `${fixed(d.moonOrbitalPeriod / DAY, 2)} 日` : '—', '2π√(d³/G(M+m))')}${dv('起潮力比 太陽/月', Number.isFinite(d.tideSunToMoonRatio) ? fixed(d.tideSunToMoonRatio, 3) : '月なし', '(M☉/a³)/(m/d³)')}
        ${dv('表層の状態', d.molten ? 'マグマオーシャン' : d.waterPhase === 'ice' ? '固体（氷）' : d.waterPhase === 'liquid' ? '固体（液体の水）' : '固体（水は気相）', 'T_s ≥ T_固相線 → 融解')}${dv('核半径（概算）', `${num(d.coreRadiusEstimate / 1000, 4)} km`, '(3fM/4π·11000)^⅓')}
      </div>
      <p class="note">※平衡温度は全球を一様とみなした参考値。実際の地表温度は熱収支エンジンが場所・季節・昼夜ごとに計算します。式の詳細は docs/SIMULATION_MODELS.md。</p>
      ${d.warnings.length ? `<ul class="warn">${d.warnings.map(w => `<li>⚠️ ${escapeHtml(w)}</li>`).join('')}</ul>` : ''}`;
    };

    const render = () => {
      const fr = FRIENDLY[preset.id];
      const gasSum = Object.values(params.atmosphereComposition).reduce((a, b) => a + b, 0);
      wrap.innerHTML = `
      <div class="setup-card">
        <div class="setup-head">
          <div class="logo big"><span class="logo-earth">EARTH</span><span class="logo-terr">TERRARIUM</span></div>
          <p class="sub">どんな惑星からはじめる？</p>
        </div>
        <button class="ready-earth" id="readyEarth"><span>🐾</span><div><b>いまの地球と図鑑ですぐ遊ぶ</b><small>気候ができた地球に降りて、そこで暮らせる動物に会えます</small></div></button>
        <p class="sub or">または、惑星を一からつくる</p>
        <div class="seg" role="tablist">
          <button class="${expert ? '' : 'on'}" data-expert="0">🧒 かんたん設定</button>
          <button class="${expert ? 'on' : ''}" data-expert="1">🔬 専門設定</button>
        </div>
        <div class="presets">
          ${PRESETS.map(p => `<button class="preset ${!custom && p.id === preset.id ? 'on' : ''}" data-preset="${p.id}"><span class="picon">${FRIENDLY[p.id].icon}</span><b>${expert ? p.name : FRIENDLY[p.id].name}</b><small>${p.era}</small></button>`).join('')}
        </div>
        <p class="preset-desc">${custom ? '✏️ 自分で調整した惑星です。' : escapeHtml(expert ? preset.description : fr.text)}</p>
        ${expert && !custom ? `<details class="group"><summary>仮定と不確実性（${preset.assumptions.length}件）</summary><ul>${preset.assumptions.map(a => `<li>${escapeHtml(a)}</li>`).join('')}</ul></details>` : ''}
        <div class="preview" id="preview">${preview()}</div>
        ${expert ? EXPERT.map((g, gi) => `<details class="group" ${gi === 0 ? 'open' : ''}><summary>${g.icon} ${g.title}</summary>${g.sliders.map((s, i) => sliderRow(s, i, 'e' + gi)).join('')}</details>`).join('')
          : `<div class="group"><h3>🎛️ 惑星をカスタマイズ</h3>${SIMPLE.map((s, i) => sliderRow(s, i, 's')).join('')}</div>`}
        <details class="group"><summary>🫧 ${expert ? '乾燥大気の組成（モル分率）' : '空気の成分'}</summary>
          ${GASES.map(g => `<div class="srow"><div class="shead"><span class="sicon">🫧</span><span class="slabel">${GAS_LABEL[g][0]}<em>${GAS_LABEL[g][1]}</em></span>${g === 'N2' ? helpButton('gas') : ''}<b class="sval" data-gasval="${g}">${pct(params.atmosphereComposition[g] ?? 0, (params.atmosphereComposition[g] ?? 0) < 0.01 ? 2 : 1)}</b></div>
            <input type="range" min="0" max="100" step="0.1" value="${(params.atmosphereComposition[g] ?? 0) * 100}" data-gas="${g}"></div>`).join('')}
          <p class="note">合計 ${pct(gasSum, 1)}${Math.abs(gasSum - 1) > 0.01 ? '　⚠️ 合計が100%になるように調整してください' : ''}</p>
        </details>
        <details class="group"><summary>🎲 ${expert ? '乱数シード・計算解像度' : '惑星のタネ・計算のこまかさ'}</summary>
          <div class="srow"><div class="shead"><span class="sicon">🎲</span><span class="slabel">${expert ? '乱数シード' : '惑星のタネ'}</span>${helpButton('seed')}</div>
            <div class="seed-row"><input id="seed" value="${escapeHtml(seed)}" maxlength="40" autocomplete="off"><button id="dice" aria-label="ランダム">🎲 ランダム</button></div></div>
          <div class="srow"><div class="shead"><span class="sicon">🔲</span><span class="slabel">${expert ? '計算解像度 N' : '計算のこまかさ'}</span>${helpButton('resolution')}</div>
            <div class="res">${[32, 48, 64, 96].map(n => `<button class="${params.gridResolution === n ? 'on' : ''}" data-res="${n}">${expert ? `${n}×${n}×6<small>約${Math.round(Math.PI / 2 / n * params.planetRadius / 1000)} km</small>` : ({ 32: 'あらい', 48: 'ふつう', 64: 'こまかい', 96: 'とても<br>こまかい' } as Record<number, string>)[n]}</button>`).join('')}</div></div>
        </details>
        ${expert ? `<details class="group later"><summary>🧪 核・マントル・元素の組成 <span class="badge">🚧 じゅんび中</span>${helpButton('composition')}</summary>
          <div class="comp">${comp('核の組成（質量%）', params.coreComposition)}${comp('マントルの組成（酸化物 質量%）', params.mantleComposition)}${comp('ケイ酸塩部分の元素組成（質量%）', params.bulkComposition)}</div>
          <p class="note">保存のみ。Phase 1-3 / 1-7 / 1-8 で計算に使います。</p></details>` : ''}
        <p class="note legend-later">🚧 じゅんび中 ＝ 今はまだ計算に使っていない設定です（次の段階から使います）</p>
        <div class="setup-actions">
          ${canCancel ? '<button id="cancel" class="ghost">もどる</button>' : ''}
          <button id="go" class="primary">🌍 惑星を生み出す</button>
        </div>
      </div>`;
      bind();
    };

    const refreshPreview = () => { (wrap.querySelector('#preview') as HTMLElement).innerHTML = preview(); };

    const bind = () => {
      wrap.querySelectorAll<HTMLButtonElement>('[data-expert]').forEach(b => b.onclick = () => {
        expert = b.dataset.expert === '1'; saveExpert(expert); onExpert?.(expert); render();
      });
      wrap.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach(b => b.onclick = () => {
        custom = false; preset = PRESETS.find(p => p.id === b.dataset.preset)!; params = cloneParams(preset.params); render();
      });
      wrap.querySelectorAll<HTMLInputElement>('input[data-slider]').forEach(inp => {
        const key = inp.dataset.slider!, s = sliderOf(key);
        inp.oninput = () => {
          s.set(params, +inp.value);
          custom = true;
          const val = wrap.querySelector(`[data-val="${key}"]`); if (val) val.textContent = s.show(+inp.value, params);
          const numIn = wrap.querySelector(`[data-num="${key}"]`) as HTMLInputElement | null; if (numIn) numIn.value = String(round(+inp.value, 6));
          wrap.querySelectorAll('.preset.on').forEach(x => x.classList.remove('on'));
          refreshPreview();
        };
      });
      wrap.querySelectorAll<HTMLInputElement>('input[data-num]').forEach(inp => inp.onchange = () => {
        const s = sliderOf(inp.dataset.num!);
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v)) return render();
        s.set(params, v); custom = true; render();
      });
      wrap.querySelectorAll<HTMLInputElement>('input[data-gas]').forEach(inp => {
        inp.oninput = () => {
          const g = inp.dataset.gas!, v = +inp.value / 100;
          const c = { ...params.atmosphereComposition };
          if (v > 0) c[g] = v; else delete c[g];
          params.atmosphereComposition = c; custom = true;
          (wrap.querySelector(`[data-gasval="${g}"]`) as HTMLElement).textContent = pct(v, v < 0.01 ? 2 : 1);
          refreshPreview();
        };
        inp.onchange = () => render();
      });
      wrap.querySelectorAll<HTMLButtonElement>('[data-res]').forEach(b => b.onclick = () => { params.gridResolution = +b.dataset.res!; custom = true; render(); });
      const seedIn = wrap.querySelector('#seed') as HTMLInputElement;
      seedIn.oninput = () => { seed = seedIn.value; };
      (wrap.querySelector('#dice') as HTMLButtonElement).onclick = () => { seed = randomSeed(); seedIn.value = seed; };
      (wrap.querySelector('#go') as HTMLButtonElement).onclick = () => {
        wrap.remove();
        resolve({ seed: seed.trim() || randomSeed(), params: cloneParams(params), presetId: custom ? 'custom' : preset.id });
      };
      const cancel = wrap.querySelector('#cancel') as HTMLButtonElement | null;
      (wrap.querySelector('#readyEarth') as HTMLElement).onclick = () => { wrap.remove(); resolve({ seed, params, presetId: 'modern', ready: true }); };
      if (cancel) cancel.onclick = () => { wrap.remove(); resolve(null); };
    };
    render();
  });
}

function tempWord(K: number, p: PlanetParams) {
  if (K >= p.solidusTemperature) return '岩が溶ける';
  if (K >= 647) return '水が湯気になる熱さ';
  if (K >= 373) return 'とても熱い';
  if (K >= 310) return '暑い';
  if (K >= 273) return 'あたたかい';
  return 'こおる寒さ';
}
function comp(title: string, c: Record<string, number>) { return `<div><h4>${title}</h4>${Object.entries(c).map(([k, v]) => `<div class="dv"><span>${escapeHtml(k)}</span><b>${v}</b></div>`).join('')}</div>`; }
function round(v: number, d: number) { const k = 10 ** d; return Math.round(v * k) / k; }
export function randomSeed() {
  const words = ['sora', 'umi', 'yama', 'hoshi', 'kaze', 'iwa', 'mizu', 'tsuki', 'hikari', 'kumo'];
  const a = new Uint32Array(2); crypto.getRandomValues(a);
  return `${words[a[0] % words.length]}-${(a[1] % 100000).toString().padStart(5, '0')}`;
}
