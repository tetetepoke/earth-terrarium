import * as THREE from 'three';

/**
 * 地表と水の共通シェーダー（ローポリのフラットシェーディング）。
 * - 色：頂点色（岩・海の深さ）／気温マップ／日ざしマップ を切り替える
 * - 動く量（地表温度・海氷・日射量）は、セル番号で引く浮動小数点テクスチャから読む（メッシュを作り直さない）
 * - 光：天体エンジンの太陽の向き（昼と夜）、または観察用の光
 * 物理の値は読むだけで、表示のための計算しかしない。
 */
export const FIELD_WIDTH = 256;
export type FieldMode = 0 | 1 | 2; // 0: 頂点色, 1: 気温, 2: 日ざし

export class FieldTexture {
  readonly texture: THREE.DataTexture;
  readonly data: Float32Array;
  readonly height: number;
  constructor(readonly cells: number) {
    this.height = Math.ceil(cells / FIELD_WIDTH);
    this.data = new Float32Array(FIELD_WIDTH * this.height * 4);
    this.texture = new THREE.DataTexture(this.data, FIELD_WIDTH, this.height, THREE.RGBAFormat, THREE.FloatType);
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.needsUpdate = true;
  }
  /** r = 地表温度 K, g = 海氷 m, b = 日射量 W/m² */
  update(temp: ArrayLike<number>, ice: ArrayLike<number>, insol: ArrayLike<number>) {
    const d = this.data;
    for (let c = 0; c < this.cells; c++) { d[c * 4] = temp[c]; d[c * 4 + 1] = ice[c]; d[c * 4 + 2] = insol[c]; }
    this.texture.needsUpdate = true;
  }
}

const vertexShader = /* glsl */`
  attribute float cellIndex;
  varying vec3 vColor;
  varying vec3 vWorld;
  varying float vCell;
  void main() {
    vColor = color;
    vCell = cellIndex;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;

const fragmentShader = /* glsl */`
  uniform sampler2D uField;
  uniform vec2 uFieldSize;
  uniform int uMode;
  uniform float uWater;
  uniform float uEmissive;
  uniform float uOpacity;
  uniform float uSunlight;      // 1 = 天体の太陽で照らす（昼と夜）、0 = 観察用の光
  uniform vec3 uSunDir;
  uniform vec3 uViewLight;
  varying vec3 vColor;
  varying vec3 vWorld;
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

  void main() {
    float idx = floor(vCell + 0.5);
    vec2 uv = (vec2(mod(idx, uFieldSize.x), floor(idx / uFieldSize.x)) + 0.5) / uFieldSize;
    vec4 f = texture2D(uField, uv);
    vec3 base = vColor;
    if (uMode == 1) base = toLinear(tempColor(f.r));
    else if (uMode == 2) base = toLinear(sunColor(f.b));
    else if (uWater > 0.5) base = mix(base, toLinear(vec3(0.93, 0.97, 1.0)), smoothstep(0.0, 0.5, f.g));

    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (dot(n, vWorld) < 0.0) n = -n;
    vec3 light;
    if (uSunlight > 0.5) {
      float d = dot(n, uSunDir);
      float day = smoothstep(-0.05, 0.25, dot(normalize(vWorld), uSunDir));
      light = mix(vec3(0.16, 0.18, 0.34), vec3(0.42, 0.40, 0.46), day) + vec3(1.0, 0.97, 0.9) * max(d, 0.0) * 1.15;
    } else {
      light = vec3(0.62, 0.60, 0.66) + vec3(1.0, 0.98, 0.94) * max(dot(n, uViewLight), 0.0) * 0.75;
    }
    vec3 col = base * light + base * uEmissive;
    gl_FragColor = vec4(pow(col, vec3(1.0 / 2.2)), uOpacity);
  }`;

export function makeSurfaceMaterial(field: FieldTexture | null, water: boolean) {
  return new THREE.ShaderMaterial({
    vertexShader, fragmentShader, vertexColors: true,
    transparent: water, depthWrite: !water,
    uniforms: {
      uField: { value: field?.texture ?? null },
      uFieldSize: { value: new THREE.Vector2(FIELD_WIDTH, field?.height ?? 1) },
      uMode: { value: 0 },
      uWater: { value: water ? 1 : 0 },
      uEmissive: { value: 0 },
      uOpacity: { value: water ? 0.9 : 1 },
      uSunlight: { value: 1 },
      uSunDir: { value: new THREE.Vector3(0, 0, 1) },
      uViewLight: { value: new THREE.Vector3(0, 0, 1) }
    }
  });
}
