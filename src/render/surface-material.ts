import * as THREE from 'three';

/**
 * 地表と水の共通シェーダー（ローポリのフラットシェーディング）。
 * - 色：頂点色（岩・海の深さ）／気温マップ／日ざしマップ を切り替える
 * - 動く量（地表温度・海氷・日射量）は、セル番号で引く浮動小数点テクスチャから読む（メッシュを作り直さない）
 * - 光：天体エンジンの太陽の向き（昼と夜）、または観察用の光
 * 物理の値は読むだけで、表示のための計算しかしない。
 */
export const FIELD_WIDTH = 256;
export type FieldMode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15; // … 13 侵食と堆積, 14 資源, 15 災害
//  // 11 海流, 12 塩分 / 0 頂点色, 1 気温, 2 日ざし, 3 プレート, 4 火山と地震, 5 海底の年齢, 6 岩石の種類, 7 雨, 8 気圧, 9 風, 10 川と湖

function floatTexture(w: number, h: number) {
  const data = new Float32Array(w * h * 4);
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = THREE.NearestFilter; t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return { t, data };
}

export class FieldTexture {
  readonly texture: THREE.DataTexture;
  readonly data: Float32Array;
  /** 地質の量：r = プレート番号, g = 火山の活動度, b = log10(地震モーメント率), a = 地殻の年齢（百万年） */
  readonly geoTexture: THREE.DataTexture;
  readonly geoData: Float32Array;
  /** 大気の量：r = 降水量 mm/年, g = 雲量, b = 気圧の偏差 hPa, a = 風速 m/s */
  readonly atmTexture: THREE.DataTexture;
  readonly atmData: Float32Array;
  /** 陸の水：r = 積雪＋氷河 kg/m², g = 湖の深さ m, b = log10(川の流量 m³/s), a = 土壌の水分 mm */
  readonly hydroTexture: THREE.DataTexture;
  readonly hydroData: Float32Array;
  /** 海：r = 海流の速さ m/s, g = 塩分 psu, b = 侵食の速さ mm/年, a = 堆積物の厚さ m */
  readonly oceanTexture: THREE.DataTexture;
  readonly oceanData: Float32Array;
  /** 資源の有望度：r 銅, g 金・すず, b 塩, a アルミ */
  readonly resTexture: THREE.DataTexture;
  readonly resData: Float32Array;
  /** 災害：r 津波の高さ m（直近）, g 干ばつ 0〜1, b 洪水（流量 ÷ 平年） , a 噴火・衝突の印 0〜1 */
  readonly disTexture: THREE.DataTexture;
  readonly lifeTexture: THREE.DataTexture;
  /** Phase 2-8：地殻・プレート：r = 境界の種類（0 内部, 1 海嶺, 2 トランスフォーム, 3 沈み込む側, 4 上にのる側, 5 大陸衝突）, g = マントルへ戻る地殻 m/年, b = 地殻の厚さの変化 m/年, a = 火山弧の生産 m/年 */
  readonly tectTexture: THREE.DataTexture;
  private tectData: Float32Array;
  private lifeData: Float32Array;
  readonly disData: Float32Array;
  readonly height: number;
  constructor(readonly cells: number) {
    this.height = Math.ceil(cells / FIELD_WIDTH);
    const a = floatTexture(FIELD_WIDTH, this.height), b = floatTexture(FIELD_WIDTH, this.height), c = floatTexture(FIELD_WIDTH, this.height);
    this.texture = a.t; this.data = a.data; this.geoTexture = b.t; this.geoData = b.data; this.atmTexture = c.t; this.atmData = c.data;
    const d = floatTexture(FIELD_WIDTH, this.height); this.hydroTexture = d.t; this.hydroData = d.data;
    const o = floatTexture(FIELD_WIDTH, this.height); this.oceanTexture = o.t; this.oceanData = o.data;
    const r = floatTexture(FIELD_WIDTH, this.height); this.resTexture = r.t; this.resData = r.data;
    const x = floatTexture(FIELD_WIDTH, this.height); this.disTexture = x.t; this.disData = x.data;
    const lf = floatTexture(FIELD_WIDTH, this.height); this.lifeTexture = lf.t; this.lifeData = lf.data;
    const tt = floatTexture(FIELD_WIDTH, this.height); this.tectTexture = tt.t; this.tectData = tt.data;
  }
  updateOcean(current: ArrayLike<number>, salinity: ArrayLike<number>, erosion?: ArrayLike<number>, sediment?: ArrayLike<number>) {
    const d = this.oceanData;
    for (let c = 0; c < this.cells; c++) { d[c * 4] = Math.hypot(current[c * 3], current[c * 3 + 1], current[c * 3 + 2]); d[c * 4 + 1] = salinity[c]; d[c * 4 + 2] = erosion ? erosion[c] * 1000 : 0; d[c * 4 + 3] = sediment ? sediment[c] : 0; }
    this.oceanTexture.needsUpdate = true;
  }
  /** 地殻・プレートの量（Phase 2-8） */
  updateTectonics(boundary: ArrayLike<number>, role: ArrayLike<number>, recycle: ArrayLike<number>, thicken: ArrayLike<number>, arc: ArrayLike<number>, landform?: ArrayLike<number>) {
    const d = this.tectData;
    for (let c = 0; c < this.cells; c++) {
      const b = boundary[c], r = role[c];
      // r = 境界の番号（0〜5）＋ 8 × 地形の分類（Phase 2-11）
      d[c * 4] = (b === 1 ? 1 : b === 3 ? 2 : r === 1 ? 3 : r === 2 ? 4 : r === 3 ? 5 : b === 2 ? 4 : 0) + 8 * (landform ? landform[c] : 0);
      d[c * 4 + 1] = recycle[c]; d[c * 4 + 2] = thicken[c]; d[c * 4 + 3] = arc[c];
    }
    this.tectTexture.needsUpdate = true;
  }
  updateResources(field: Float32Array) { this.resData.set(field.subarray(0, this.cells * 4)); this.resTexture.needsUpdate = true; }
  updateDisasters(field: Float32Array) { this.disData.set(field.subarray(0, this.cells * 4)); this.disTexture.needsUpdate = true; }
  /** 生命エンジンの表示（有機物・反応・候補地・選んだ分子、すべて 0〜1） */
  updateLife(field: Float32Array) { this.lifeData.set(field.subarray(0, this.cells * 4)); this.lifeTexture.needsUpdate = true; }
  updateWater(snow: ArrayLike<number>, glacier: ArrayLike<number>, lake: ArrayLike<number>, discharge: ArrayLike<number>, soil: ArrayLike<number>) {
    const d = this.hydroData;
    for (let c = 0; c < this.cells; c++) {
      d[c * 4] = snow[c] + glacier[c]; d[c * 4 + 1] = lake[c] / 1000; d[c * 4 + 2] = discharge[c] > 1000 ? Math.log10(discharge[c] / 1000) : 0; d[c * 4 + 3] = soil[c];
    }
    this.hydroTexture.needsUpdate = true;
  }
  updateAtm(precipMean: ArrayLike<number>, cloud: ArrayLike<number> | null, pressure: ArrayLike<number>, wind: ArrayLike<number>, ps: number) {
    const d = this.atmData;
    for (let c = 0; c < this.cells; c++) {
      d[c * 4] = precipMean[c] * 3.15576e7; d[c * 4 + 1] = cloud ? cloud[c] : 0; d[c * 4 + 2] = (pressure[c] - ps) / 100;
      d[c * 4 + 3] = Math.hypot(wind[c * 3], wind[c * 3 + 1], wind[c * 3 + 2]);
    }
    this.atmTexture.needsUpdate = true;
  }
  /** r = 地表温度 K, g = 海氷 m, b = 日射量 W/m² */
  update(temp: ArrayLike<number>, ice: ArrayLike<number>, insol: ArrayLike<number>) {
    const d = this.data;
    for (let c = 0; c < this.cells; c++) { d[c * 4] = temp[c]; d[c * 4 + 1] = ice[c]; d[c * 4 + 2] = insol[c]; }
    this.texture.needsUpdate = true;
  }
  /** 地質の量（a に岩石の種類も入れる：data の a チャンネル） */
  updateGeo(plate: ArrayLike<number>, volcanism: ArrayLike<number>, seismicity: ArrayLike<number>, ageYears: ArrayLike<number>, rock: ArrayLike<number>) {
    const d = this.geoData, e = this.data;
    for (let c = 0; c < this.cells; c++) {
      d[c * 4] = plate[c]; d[c * 4 + 1] = volcanism[c]; d[c * 4 + 2] = seismicity[c] > 0 ? Math.log10(seismicity[c]) : 0; d[c * 4 + 3] = ageYears[c] / 1e6;
      e[c * 4 + 3] = rock[c];
    }
    this.geoTexture.needsUpdate = true; this.texture.needsUpdate = true;
  }
}

const vertexShader = /* glsl */`
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute float cellIndex;
  uniform float uWater;
  uniform float uTime;
  uniform float uWaveAmp;      // 水面の波の高さ（描画単位、表示だけ。0 = 波なし）
  varying vec3 vColor;
  varying vec3 vWorld;
  varying vec3 vView;
  varying float vCell;
  void main() {
    vColor = color;
    vCell = cellIndex;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    if (uWater > 0.5 && uWaveAmp > 0.0) {
      // 表示だけの波（物理の海面は変えない）。地表に近いときだけ振幅を持つ
      vec3 p = wp.xyz;
      float w = sin(dot(p, vec3(91.0, 37.0, 53.0)) + uTime * 1.3) * 0.5
              + sin(dot(p, vec3(-43.0, 77.0, 29.0)) + uTime * 1.7) * 0.35
              + sin(dot(p, vec3(23.0, -31.0, 97.0)) * 1.9 + uTime * 2.3) * 0.15;
      wp.xyz += normalize(p) * w * uWaveAmp;
    }
    vWorld = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
    #include <logdepthbuf_vertex>
  }`;

const fragmentShader = /* glsl */`
  #include <common>
  #include <logdepthbuf_pars_fragment>
  uniform sampler2D uField;
  uniform sampler2D uGeo;
  uniform sampler2D uAtm;
  uniform sampler2D uHydro;
  uniform sampler2D uOcean;
  uniform sampler2D uRes;
  uniform sampler2D uDis;
  uniform sampler2D uLife;
  uniform sampler2D uTect;
  uniform float uCloud;         // 雲の見え方（0 = 出さない、カメラが近いと薄くする）
  uniform vec2 uFieldSize;
  uniform int uMode;
  uniform float uWater;
  uniform float uEmissive;
  uniform float uOpacity;
  uniform float uSunlight;      // 1 = 天体の太陽で照らす（昼と夜）、0 = 観察用の光
  uniform vec3 uSunDir;
  uniform vec3 uViewLight;
  uniform vec3 uHazeColor;      // 空気の遠景の色（大気の濃さで決める表示の色）
  uniform float uHazeDensity;   // 遠景のかすみ（描画単位あたり）
  uniform float uNightGlow;
  uniform float uLifeTint;      // いつもの表示で水に生命の量の色をつける（1）     // 夜側の火山の光（火山の活動度は計算値）
  varying vec3 vColor;
  varying vec3 vWorld;
  varying vec3 vView;
  varying float vCell;

  vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
  vec3 ramp4(float t, vec3 a, vec3 b, vec3 c, vec3 d) {
    t = clamp(t, 0.0, 1.0) * 3.0;
    if (t < 1.0) return mix(a, b, t);
    if (t < 2.0) return mix(b, c, t - 1.0);
    return mix(c, d, t - 2.0);
  }
  // 気温（K）：-50℃ 紫 → -20℃ 青 → 0℃ 水色 → 15℃ 黄 → 30℃ 橙 → 50℃ 赤 → それ以上 マゼンタ
  vec3 tempColor(float k) {
    float c = k - 273.15;
    if (c < -20.0) return mix(vec3(0.27, 0.20, 0.62), vec3(0.31, 0.56, 0.88), clamp((c + 50.0) / 30.0, 0.0, 1.0));
    if (c < 0.0) return mix(vec3(0.31, 0.56, 0.88), vec3(0.75, 0.94, 1.0), (c + 20.0) / 20.0);
    if (c < 15.0) return mix(vec3(0.75, 0.94, 1.0), vec3(1.0, 0.88, 0.54), c / 15.0);
    if (c < 30.0) return mix(vec3(1.0, 0.88, 0.54), vec3(1.0, 0.60, 0.24), (c - 15.0) / 15.0);
    if (c < 50.0) return mix(vec3(1.0, 0.60, 0.24), vec3(0.88, 0.19, 0.23), (c - 30.0) / 20.0);
    return mix(vec3(0.88, 0.19, 0.23), vec3(0.95, 0.30, 0.85), clamp((c - 50.0) / 400.0, 0.0, 1.0));
  }
  vec3 sunColor(float q) {
    return ramp4(q / 1200.0, vec3(0.10, 0.12, 0.29), vec3(0.42, 0.35, 0.72), vec3(1.0, 0.71, 0.24), vec3(1.0, 0.96, 0.66));
  }

  // 降水量（mm/年）：茶（砂漠）→ 黄 → 緑 → 青 → 紺
  vec3 rainColor(float mm) {
    float t = clamp(log(max(mm, 10.0) / 10.0) / log(400.0), 0.0, 1.0); // 10 → 4000 mm/年
    return ramp4(t, vec3(0.80, 0.58, 0.36), vec3(0.98, 0.88, 0.50), vec3(0.42, 0.80, 0.55), vec3(0.20, 0.36, 0.80));
  }
  // 気圧の偏差（hPa）：低気圧 青 → 0 白 → 高気圧 赤
  vec3 pressureColor(float hpa) {
    float t = clamp(hpa / 12.0, -1.0, 1.0);
    return t < 0.0 ? mix(vec3(0.95, 0.95, 0.97), vec3(0.30, 0.45, 0.90), -t) : mix(vec3(0.95, 0.95, 0.97), vec3(0.95, 0.42, 0.35), t);
  }
  vec3 windColor(float s) { return ramp4(s / 15.0, vec3(0.86, 0.92, 0.98), vec3(0.55, 0.80, 0.92), vec3(0.98, 0.84, 0.45), vec3(0.95, 0.45, 0.40)); }

  vec3 plateColor(float p) {
    float h = fract(sin(p * 12.9898 + 4.1) * 43758.5453);
    vec3 c = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return mix(vec3(1.0), c, 0.55);
  }
  vec3 ageColor(float myr) {
    return ramp4(myr / 180.0, vec3(1.0, 0.36, 0.42), vec3(1.0, 0.82, 0.35), vec3(0.42, 0.82, 0.62), vec3(0.24, 0.30, 0.70));
  }
  vec3 rockColor(float r) {
    if (r < 0.5) return vec3(0.42, 0.42, 0.56);
    if (r < 1.5) return vec3(0.95, 0.70, 0.48);
    if (r < 2.5) return vec3(0.86, 0.42, 0.36);
    if (r < 3.5) return vec3(0.66, 0.50, 0.80);
    return vec3(0.90, 0.80, 0.52);
  }

  void main() {
    float idx = floor(vCell + 0.5);
    vec2 uv = (vec2(mod(idx, uFieldSize.x), floor(idx / uFieldSize.x)) + 0.5) / uFieldSize;
    vec4 f = texture2D(uField, uv);
    vec4 q = texture2D(uGeo, uv);
    vec4 a = texture2D(uAtm, uv);
    vec4 hy = texture2D(uHydro, uv);
    vec4 oc = texture2D(uOcean, uv);
    vec4 rs = texture2D(uRes, uv);
    vec4 ds = texture2D(uDis, uv);
    vec4 lf = texture2D(uLife, uv);
    vec4 tc = texture2D(uTect, uv);
    vec3 base = vColor;
    if (uMode == 1) base = toLinear(tempColor(f.r));
    else if (uMode == 2) base = toLinear(sunColor(f.b));
    else if (uMode == 3) base = toLinear(q.r < -0.5 ? vec3(1.0, 0.45, 0.2) : plateColor(q.r));
    else if (uMode == 4) {
      vec3 g = mix(vec3(0.30, 0.32, 0.42), vec3(0.62, 0.62, 0.70), uWater > 0.5 ? 0.0 : 1.0);
      float quake = smoothstep(17.0, 20.0, q.b);
      vec3 c = mix(g, vec3(1.0, 0.86, 0.25), quake * 0.85);
      c = mix(c, vec3(1.0, 0.30, 0.15), smoothstep(0.15, 0.7, q.g));
      base = toLinear(c);
    }
    else if (uMode == 5) base = toLinear(q.a > 0.01 ? ageColor(q.a) : vec3(0.75, 0.72, 0.70));
    else if (uMode == 6) base = toLinear(rockColor(f.a));
    else if (uMode == 7) base = toLinear(rainColor(a.r));
    else if (uMode == 8) base = toLinear(pressureColor(a.b));
    else if (uMode == 9) base = toLinear(windColor(a.a));
    else if (uMode == 11) base = toLinear(uWater > 0.5 ? ramp4(oc.r / 0.08, vec3(0.18, 0.30, 0.55), vec3(0.20, 0.55, 0.80), vec3(0.45, 0.85, 0.80), vec3(0.98, 0.90, 0.55)) : vec3(0.80, 0.78, 0.74));
    else if (uMode == 12) base = toLinear(uWater > 0.5 ? ramp4((oc.g - 32.0) / 6.0, vec3(0.45, 0.70, 0.95), vec3(0.65, 0.88, 0.85), vec3(0.98, 0.90, 0.55), vec3(0.95, 0.55, 0.40)) : vec3(0.80, 0.78, 0.74));
    else if (uMode == 14) {
      vec3 c = uWater > 0.5 ? vec3(0.62, 0.72, 0.84) : vec3(0.78, 0.78, 0.74);
      float m = max(max(rs.r, rs.g), max(rs.b, rs.a));
      vec3 k = rs.r >= m ? vec3(0.90, 0.45, 0.20) : rs.g >= m ? vec3(0.98, 0.82, 0.20) : rs.b >= m ? vec3(0.98, 0.92, 0.96) : vec3(0.70, 0.25, 0.22);
      base = toLinear(mix(c, k, smoothstep(0.25, 0.7, m)));
    }
    else if (uMode == 15) {
      vec3 c = uWater > 0.5 ? vec3(0.55, 0.66, 0.80) : vec3(0.80, 0.80, 0.76);
      c = mix(c, vec3(0.85, 0.62, 0.30), clamp(ds.g, 0.0, 1.0));
      c = mix(c, vec3(0.20, 0.45, 0.95), smoothstep(2.0, 6.0, ds.b));
      c = mix(c, vec3(0.95, 0.25, 0.30), smoothstep(0.3, 5.0, ds.r));
      c = mix(c, vec3(1.0, 0.55, 0.10), clamp(ds.a, 0.0, 1.0));
      base = toLinear(c);
    }
    else if (uMode == 29) {
      // Phase 2-8：プレートの境界・マントルへの還流・山脈の形成（地質エンジンの計算値）
      vec3 c = uWater > 0.5 ? vec3(0.36, 0.42, 0.56) : vec3(0.70, 0.67, 0.62);
      float k = mod(floor(tc.r + 0.5), 8.0);
      // 地殻が厚くなっている所（山脈の形成）は茶色、薄くなっている所は水色がかる
      c = mix(c, vec3(0.62, 0.38, 0.22), smoothstep(1e-6, 3e-4, tc.b) * 0.8);
      c = mix(c, vec3(0.55, 0.75, 0.85), smoothstep(1e-6, 3e-4, -tc.b) * 0.5);
      // マントルへ戻る地殻（紫、対数：1e-6 → 1e-2 m/年）
      c = mix(c, vec3(0.62, 0.25, 0.85), clamp((log(max(tc.g, 1e-7)) / 2.302585 + 6.0) / 4.0, 0.0, 1.0) * 0.85);
      if (k == 1.0) c = vec3(1.0, 0.45, 0.20);          // 海嶺・地溝（離れる境界）
      else if (k == 2.0) c = vec3(0.45, 0.85, 0.45);     // トランスフォーム断層
      else if (k == 3.0) c = vec3(0.20, 0.40, 0.95);     // 沈み込む側
      else if (k == 4.0) c = vec3(1.0, 0.30, 0.55);      // 上にのる側（火山弧）
      else if (k == 5.0) c = vec3(1.0, 0.90, 0.30);      // 大陸どうしの衝突
      base = toLinear(c);
    }
    else if (uMode == 32) {
      // Phase 2-11：地形の分類（tectonics-query.ts の classifyLandform。地質・水の計算結果から）
      float lf = floor((tc.r + 0.5) / 8.0);
      vec3 c = vec3(0.6);
      if (lf == 1.0) c = vec3(0.16, 0.24, 0.52);        // 深海平原
      else if (lf == 2.0) c = vec3(0.06, 0.06, 0.25);   // 海溝
      else if (lf == 3.0) c = vec3(0.95, 0.45, 0.30);   // 海嶺
      else if (lf == 4.0) c = vec3(0.55, 0.88, 0.92);   // 大陸棚
      else if (lf == 5.0) c = vec3(0.30, 0.55, 0.80);   // 大陸斜面・ライズ
      else if (lf == 6.0) c = vec3(0.98, 0.82, 0.40);   // 三角州
      else if (lf == 7.0) c = vec3(0.62, 0.86, 0.50);   // 平野
      else if (lf == 8.0) c = vec3(0.84, 0.80, 0.52);   // 丘陵
      else if (lf == 9.0) c = vec3(0.80, 0.62, 0.44);   // 高原
      else if (lf == 10.0) c = vec3(0.55, 0.36, 0.30);  // 山脈
      else if (lf == 11.0) c = vec3(0.95, 0.25, 0.25);  // 火山帯
      else if (lf == 12.0) c = vec3(0.85, 0.55, 0.90);  // 地溝
      base = toLinear(c);
    }
    else if (uMode == 33 || uMode == 34) {
      // S12.21：33 生息域（いちばん多い層：黄緑＝表層・青＝深層・茶＝堆積物、濃さ＝その層の割合）、34 系統の多様さ（実効の系統数、灰→紫→黄）
      vec3 c = uWater > 0.5 ? vec3(0.40, 0.46, 0.58) : vec3(0.70, 0.68, 0.64);
      float v = lf.a;
      if (uMode == 33 && v > 0.001) {
        float d = floor(v * 3.0), s = clamp((fract(v * 3.0) - 0.05) / 0.9, 0.0, 1.0);
        vec3 lc = d < 0.5 ? vec3(0.55, 0.92, 0.35) : (d < 1.5 ? vec3(0.25, 0.50, 0.98) : vec3(0.78, 0.50, 0.25));
        c = mix(vec3(0.88, 0.88, 0.86), lc, 0.35 + 0.65 * s);
      }
      if (uMode == 34 && v > 0.001) c = ramp4(v, vec3(0.30, 0.25, 0.45), vec3(0.50, 0.30, 0.75), vec3(0.85, 0.40, 0.65), vec3(1.0, 0.85, 0.35));
      base = toLinear(c);
    }
    else if (uMode == 30 || uMode == 31) {
      // Phase 2-10：酸素の生成と消費（0 = 活動なし、0.5 = 釣り合い、> 0.5 = 生成が多い）・光合成の生物（量と酸素発生型の割合）
      vec3 c = uWater > 0.5 ? vec3(0.40, 0.46, 0.58) : vec3(0.70, 0.68, 0.64);
      float v = lf.a;
      if (uMode == 30 && v > 0.005) { float s = (v - 0.5) * 2.0; c = s >= 0.0 ? mix(vec3(0.92, 0.94, 0.90), vec3(0.20, 0.80, 0.35), s) : mix(vec3(0.92, 0.94, 0.90), vec3(0.62, 0.30, 0.85), -s); }
      if (uMode == 31 && v > 0.005) { float amt = floor(v * 16.0) / 15.0, ox = fract(v * 16.0); c = mix(c, mix(vec3(0.10, 0.42, 0.20), vec3(0.70, 0.95, 0.25), ox), 0.25 + 0.75 * amt); }
      base = toLinear(c);
    }
    else if (uMode >= 22 && uMode <= 28) {
      vec3 c = uWater > 0.5 ? vec3(0.40, 0.46, 0.58) : vec3(0.70, 0.68, 0.64);
      float v = lf.a;
      if (uMode == 22) c = mix(c, ramp4(v, vec3(0.30, 0.40, 0.70), vec3(0.25, 0.55, 0.90), vec3(0.40, 0.80, 1.0), vec3(0.85, 0.97, 1.0)), smoothstep(0.02, 0.15, v));
      else if (uMode == 23) c = mix(c, ramp4(v, vec3(0.55, 0.40, 0.30), vec3(0.85, 0.50, 0.20), vec3(0.98, 0.65, 0.20), vec3(1.0, 0.85, 0.40)), smoothstep(0.02, 0.15, v));
      else if (uMode == 24) c = mix(c, ramp4(v, vec3(0.55, 0.35, 0.30), vec3(0.75, 0.30, 0.22), vec3(0.88, 0.25, 0.18), vec3(0.98, 0.35, 0.25)), smoothstep(0.02, 0.15, v));
      else if (uMode == 25) c = ramp4(v, vec3(0.35, 0.40, 0.55), vec3(0.55, 0.40, 0.75), vec3(0.75, 0.40, 0.90), vec3(0.95, 0.55, 1.0));
      else if (uMode == 27) c = v > 0.01 ? ramp4(v, vec3(0.10, 0.10, 0.18), vec3(0.15, 0.30, 0.60), vec3(0.25, 0.60, 0.95), vec3(0.75, 0.95, 1.0)) : c;
      else if (uMode == 28) c = mix(c, ramp4(v, vec3(0.40, 0.50, 0.35), vec3(0.55, 0.75, 0.30), vec3(0.75, 0.90, 0.30), vec3(0.95, 1.0, 0.55)), smoothstep(0.02, 0.15, v));
      else c = v > 0.01 ? mix(vec3(0.60, 0.35, 0.80), vec3(0.35, 0.90, 0.95), clamp((v - 0.05) / 0.95, 0.0, 1.0)) : c;
      base = toLinear(c);
    }
    else if (uMode == 21) {
      // 生命の分布（灰 → 緑）
      vec3 c = uWater > 0.5 ? vec3(0.40, 0.46, 0.58) : vec3(0.70, 0.68, 0.64);
      c = mix(c, ramp4(lf.a, vec3(0.30, 0.55, 0.40), vec3(0.35, 0.75, 0.40), vec3(0.55, 0.90, 0.35), vec3(0.85, 1.0, 0.45)), smoothstep(0.02, 0.2, lf.a));
      base = toLinear(c);
    }
    else if (uMode == 20) {
      // 原始細胞のできやすさ（灰→水色）、自己複製系のいるセル（a = 1）は緑
      vec3 c = uWater > 0.5 ? vec3(0.40, 0.46, 0.58) : vec3(0.70, 0.68, 0.64);
      c = mix(c, vec3(0.45, 0.90, 1.0), smoothstep(0.02, 0.9, lf.a));
      if (lf.a > 0.975) c = vec3(0.25, 1.0, 0.35);
      base = toLinear(c);
    }
    else if (uMode >= 16 && uMode <= 19) {
      // 生命エンジン：16 有機物（茶→緑）、17 反応（紫→黄）、18 生命誕生の候補（灰→ピンク）、19 選んだ分子（青→白）
      vec3 c = uWater > 0.5 ? vec3(0.50, 0.60, 0.74) : vec3(0.76, 0.74, 0.70);
      if (uMode == 16) c = mix(c, ramp4(lf.r, vec3(0.55, 0.45, 0.35), vec3(0.62, 0.55, 0.25), vec3(0.45, 0.70, 0.30), vec3(0.20, 0.85, 0.45)), smoothstep(0.02, 0.15, lf.r));
      else if (uMode == 17) c = mix(c, ramp4(lf.g, vec3(0.35, 0.20, 0.55), vec3(0.70, 0.25, 0.60), vec3(0.98, 0.55, 0.25), vec3(1.0, 0.95, 0.35)), smoothstep(0.02, 0.15, lf.g));
      else if (uMode == 18) c = mix(c, vec3(1.0, 0.35, 0.65), 0.15 * step(0.01, lf.b) + 0.85 * clamp(lf.b, 0.0, 1.0));
      else c = mix(c, ramp4(lf.a, vec3(0.15, 0.25, 0.60), vec3(0.20, 0.55, 0.85), vec3(0.55, 0.85, 0.95), vec3(1.0, 1.0, 1.0)), smoothstep(0.02, 0.15, lf.a));
      base = toLinear(c);
    }
    else if (uMode == 13) {
      vec3 c = uWater > 0.5 ? vec3(0.62, 0.72, 0.84) : vec3(0.80, 0.80, 0.76);
      c = mix(c, vec3(0.98, 0.86, 0.45), smoothstep(10.0, 2000.0, oc.a));
      if (uWater < 0.5) c = mix(c, vec3(0.80, 0.30, 0.25), smoothstep(0.005, 0.5, oc.b));
      base = toLinear(c);
    }
    else if (uMode == 10) {
      vec3 c = uWater > 0.5 ? vec3(0.80, 0.88, 0.95) : mix(vec3(0.85, 0.72, 0.52), vec3(0.55, 0.78, 0.50), clamp(hy.a / 150.0, 0.0, 1.0));
      if (uWater < 0.5) {
        c = mix(c, vec3(0.20, 0.45, 0.85), smoothstep(1.5, 4.0, hy.b));
        c = mix(c, vec3(0.25, 0.55, 0.90), smoothstep(0.3, 3.0, hy.g));
        c = mix(c, vec3(0.97, 0.98, 1.0), smoothstep(5.0, 60.0, hy.r));
      }
      base = toLinear(c);
    }
    else if (uWater > 0.5) {
      // 水の中の微生物（生命エンジンのバイオマス、いつもの表示では選ぶ量がバイオマス）：緑みがかった水
      base = mix(base, toLinear(vec3(0.22, 0.78, 0.62)), smoothstep(0.25, 0.85, lf.a) * 0.4 * uLifeTint);
      base = mix(base, toLinear(vec3(0.93, 0.97, 1.0)), smoothstep(0.0, 0.5, f.g));
    }
    else {
      // 陸：大きな川と湖は水色、雪と氷河は白
      base = mix(base, toLinear(vec3(0.30, 0.60, 0.88)), smoothstep(2.5, 4.5, hy.b) * 0.85);
      base = mix(base, toLinear(vec3(0.33, 0.66, 0.90)), smoothstep(0.5, 3.0, hy.g));
      base = mix(base, toLinear(vec3(0.95, 0.97, 1.0)), smoothstep(5.0, 60.0, hy.r));
    }
    // 雲（いつもの表示のときだけ）：雲量に応じて白く
    if (uMode == 0) base = mix(base, vec3(0.92, 0.94, 0.97), clamp(a.g, 0.0, 1.0) * 0.72 * uCloud);

    #include <logdepthbuf_fragment>
    // 面の向き：カメラ基準の座標の微分で求める（地表の近くでも精度が落ちない）→ 世界座標へ
    vec3 nv = normalize(cross(dFdx(vView), dFdy(vView)));
    vec3 n = normalize((vec4(nv, 0.0) * viewMatrix).xyz);
    vec3 up = normalize(vWorld);
    if (dot(n, up) < -0.2 && uWater < 0.5) n = -n;
    if (uWater > 0.5 && dot(n, up) < 0.0) n = -n;
    vec3 V = normalize(cameraPosition - vWorld);
    vec3 L = uSunlight > 0.5 ? uSunDir : uViewLight;
    float day = uSunlight > 0.5 ? smoothstep(-0.08, 0.22, dot(up, uSunDir)) : 1.0;
    float dif = max(dot(n, L), 0.0);
    // ポップなローポリの光：空の光（上から）＋太陽の光＋縁の明るさ
    vec3 skyAmb = mix(vec3(0.12, 0.14, 0.30), vec3(0.56, 0.58, 0.68), day);
    vec3 light = skyAmb * (0.75 + 0.25 * dot(n, up)) + vec3(1.0, 0.95, 0.86) * dif * (uSunlight > 0.5 ? 1.2 : 0.8);
    if (uSunlight < 0.5) light += vec3(0.18, 0.17, 0.20);
    else light += vec3(0.20, 0.20, 0.24) * max(dot(n, uViewLight), 0.0) * (0.35 + 0.65 * day); // 立体感のための弱い補助の光（表示だけ）
    if (uWater < 0.5 && uMode == 0 && uEmissive < 0.5) {
      // 急な面は岩っぽく少し暗く、平らな面は明るく（面の向きだけで決める表示の陰影）
      float flat_ = smoothstep(0.55, 0.95, dot(n, up));
      base = mix(base * vec3(0.78, 0.74, 0.80), base * 1.06, flat_);
    }
    vec3 col = base * light + base * uEmissive;
    if (uWater > 0.5 && uMode == 0) {
      // 水面：浅い角度ほど空を映す（フレネル）、太陽のきらめき（面ごと）
      float fr = pow(1.0 - max(dot(n, V), 0.0), 4.0);
      vec3 skyRefl = mix(vec3(0.05, 0.08, 0.20), vec3(0.62, 0.82, 1.0), day);
      col = mix(col, skyRefl, fr * 0.55);
      vec3 H = normalize(L + V);
      float sp = pow(max(dot(n, H), 0.0), 90.0) * (uSunlight > 0.5 ? day : 0.6);
      col += vec3(1.0, 0.96, 0.85) * sp * 1.6;
    }
    // 夜側：活発な火山（地質エンジンの活動度）がほのかに光る
    if (uMode == 0 && uWater < 0.5 && uNightGlow > 0.0) col += vec3(1.0, 0.36, 0.10) * smoothstep(0.6, 1.0, q.g) * (1.0 - day) * uNightGlow;
    // 遠景のかすみ（大気の厚さで濃さが変わる）
    float dist = length(cameraPosition - vWorld);
    float haze = 1.0 - exp(-dist * uHazeDensity);
    col = mix(col, uHazeColor * mix(0.25, 1.0, day), clamp(haze, 0.0, 0.85));
    gl_FragColor = vec4(pow(col, vec3(1.0 / 2.2)), uOpacity);
  }`;

export function makeSurfaceMaterial(field: FieldTexture | null, water: boolean) {
  return new THREE.ShaderMaterial({
    vertexShader, fragmentShader, vertexColors: true,
    transparent: water, depthWrite: !water,
    uniforms: {
      uField: { value: field?.texture ?? null },
      uGeo: { value: field?.geoTexture ?? null },
      uAtm: { value: field?.atmTexture ?? null },
      uHydro: { value: field?.hydroTexture ?? null },
      uOcean: { value: field?.oceanTexture ?? null },
      uRes: { value: field?.resTexture ?? null },
      uDis: { value: field?.disTexture ?? null },
      uLife: { value: field?.lifeTexture ?? null },
      uTect: { value: field?.tectTexture ?? null },
      uCloud: { value: 1 },
      uFieldSize: { value: new THREE.Vector2(FIELD_WIDTH, field?.height ?? 1) },
      uMode: { value: 0 },
      uWater: { value: water ? 1 : 0 },
      uEmissive: { value: 0 },
      uOpacity: { value: water ? 0.9 : 1 },
      uSunlight: { value: 1 },
      uSunDir: { value: new THREE.Vector3(0, 0, 1) },
      uViewLight: { value: new THREE.Vector3(0, 0, 1) },
      uTime: { value: 0 },
      uWaveAmp: { value: 0 },
      uHazeColor: { value: new THREE.Color(0.55, 0.72, 0.95) },
      uHazeDensity: { value: 0 },
      uNightGlow: { value: 1 },
      uLifeTint: { value: 0 }
    }
  });
}
