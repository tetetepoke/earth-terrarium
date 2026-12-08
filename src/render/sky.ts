import * as THREE from 'three';
import { DISPLAY_RADIUS } from '../sim/constants';
import { Noise3 } from '../sim/noise';

/**
 * 空の表示（Visual Phase 1）：大気の縁の光、地上から見た空、雲の層。
 * どれも描画だけで、物理状態は読むだけ。
 * - 大気の濃さ：地表気圧（物理量）から決める
 * - 雲：大気エンジンの雲量（セルごと）。雲が覆う面積の割合を雲量に合わせ、形は表示用のノイズ
 * - 色はポップな表示のための色で、放射の計算ではない
 */

const LOG_V = /* glsl */`#include <common>
#include <logdepthbuf_pars_vertex>`;
const LOG_F = /* glsl */`#include <common>
#include <logdepthbuf_pars_fragment>`;

/** 宇宙から見た大気の縁（昼の側は青く、昼と夜の境は夕焼けの色） */
export function makeAtmosphereRim() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { strength: { value: 0.6 }, tint: { value: new THREE.Color(0x9fd8ff) }, uSunDir: { value: new THREE.Vector3(0, 0, 1) }, uSunlight: { value: 1 } },
    vertexShader: `${LOG_V}
      varying vec3 vN; varying vec3 vWorld;
      void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vWorld = wp.xyz; vN = normalize(wp.xyz); gl_Position = projectionMatrix*viewMatrix*wp;
      #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `${LOG_F}
      uniform float strength; uniform vec3 tint; uniform vec3 uSunDir; uniform float uSunlight;
      varying vec3 vN; varying vec3 vWorld;
      void main(){
        #include <logdepthbuf_fragment>
        vec3 V = normalize(cameraPosition - vWorld);
        float rim = 1.0 - abs(dot(vN, V));
        float sunSide = uSunlight > 0.5 ? dot(vN, uSunDir) : 0.6;
        float day = smoothstep(-0.35, 0.3, sunSide);
        float dusk = exp(-pow(sunSide * 4.0, 2.0)) * (uSunlight > 0.5 ? 1.0 : 0.0);
        vec3 c = mix(tint * 0.25, tint, day) + vec3(1.0, 0.55, 0.25) * dusk * 0.8;
        float a = pow(rim, 4.0) * strength * (0.25 + 0.75 * day + dusk * 0.5);
        gl_FragColor = vec4(c, a);
      }`,
    transparent: true, side: THREE.BackSide, depthWrite: false, blending: THREE.AdditiveBlending
  });
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(DISPLAY_RADIUS * 1.035, 6), mat);
  m.renderOrder = 3;
  return m;
}

/** 地上から見た空（カメラを囲む球）。高度が低いときだけ見える */
export function makeSkyDome() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uUp: { value: new THREE.Vector3(0, 1, 0) }, uSunDir: { value: new THREE.Vector3(0, 0, 1) }, uAlpha: { value: 0 }, uStrength: { value: 0.6 }, uTint: { value: new THREE.Color(0x8fc8ff) } },
    vertexShader: `${LOG_V}
      varying vec3 vDir;
      void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `${LOG_F}
      uniform vec3 uUp; uniform vec3 uSunDir; uniform float uAlpha; uniform float uStrength; uniform vec3 uTint;
      varying vec3 vDir;
      void main(){
        #include <logdepthbuf_fragment>
        vec3 d = normalize(vDir);
        float el = dot(d, uUp);
        float sunEl = dot(uSunDir, uUp);
        float day = smoothstep(-0.15, 0.25, sunEl);
        vec3 zenith = mix(vec3(0.02, 0.03, 0.10), uTint * vec3(0.55, 0.75, 1.0), day);
        vec3 horizon = mix(vec3(0.08, 0.10, 0.22), mix(vec3(0.95, 0.95, 1.0), uTint, 0.35), day);
        float dusk = exp(-pow(sunEl * 5.0, 2.0)) * max(0.0, dot(normalize(d - uUp * el), normalize(uSunDir - uUp * sunEl)) * 0.5 + 0.5);
        horizon = mix(horizon, vec3(1.0, 0.62, 0.35), dusk * 0.75);
        vec3 c = mix(horizon, zenith, pow(clamp(el, 0.0, 1.0), 0.45));
        if (el < 0.0) c = horizon * 0.85;
        float sunDisk = smoothstep(0.9985, 0.9995, dot(d, uSunDir));
        float glow = pow(max(dot(d, uSunDir), 0.0), 64.0) * 0.6;
        c += vec3(1.0, 0.95, 0.8) * (sunDisk + glow) * step(0.0, el + 0.02);
        // 大気の薄い惑星は空が暗い（地表気圧から）
        c *= mix(0.25, 1.0, clamp(uStrength, 0.0, 1.0));
        gl_FragColor = vec4(pow(c, vec3(1.0/2.2)), uAlpha);
      }`,
    transparent: true, side: THREE.BackSide, depthWrite: false, depthTest: true
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  m.renderOrder = -10;
  m.frustumCulled = false;
  return m;
}

/**
 * 雲の層：低いポリゴンの殻。面ごとに表示用の値（空間的にまとまった順位 0〜1）を持ち、
 * セルの雲量より値が小さい面だけを塗る → 塗られる面積の割合 ≈ 計算された雲量。
 */
export function makeCloudLayer(seed: string, cellAt: (x: number, y: number, z: number) => number, atmTexture: THREE.Texture, fieldSize: THREE.Vector2) {
  const base = new THREE.IcosahedronGeometry(1, 34).toNonIndexed();
  const pos = base.attributes.position as THREE.BufferAttribute;
  const nTri = pos.count / 3;
  const noise = new Noise3(seed, 'display-clouds');
  const cells = new Float32Array(pos.count);
  const rand = new Float32Array(pos.count);
  const score = new Float32Array(nTri);
  const v = new THREE.Vector3();
  for (let t = 0; t < nTri; t++) {
    const c = new THREE.Vector3();
    for (let k = 0; k < 3; k++) c.add(v.fromBufferAttribute(pos, t * 3 + k));
    c.normalize();
    score[t] = noise.fbm(c.x * 6, c.y * 6, c.z * 6, 4) + 0.35 * noise.fbm(c.x * 23, c.y * 23, c.z * 23, 2);
    const cell = cellAt(c.x, c.y, c.z);
    for (let k = 0; k < 3; k++) cells[t * 3 + k] = cell;
  }
  // 順位にして一様な分布にする（雲量 x のとき、ちょうど x の割合の面が塗られる）
  const order = Array.from({ length: nTri }, (_, i) => i).sort((a, b) => score[a] - score[b]);
  order.forEach((t, r) => { const u = r / (nTri - 1); rand[t * 3] = rand[t * 3 + 1] = rand[t * 3 + 2] = u; });
  // 頂点の高さを少し揺らしてローポリの立体感を出す（表示だけ）
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const h = 1 + 0.0035 * noise.fbm(v.x * 18, v.y * 18, v.z * 18, 2);
    pos.setXYZ(i, v.x * h, v.y * h, v.z * h);
  }
  base.setAttribute('cellIndex', new THREE.BufferAttribute(cells, 1));
  base.setAttribute('aRank', new THREE.BufferAttribute(rand, 1));
  base.deleteAttribute('normal'); base.deleteAttribute('uv');
  const mat = new THREE.ShaderMaterial({
    uniforms: { uAtm: { value: atmTexture }, uFieldSize: { value: fieldSize }, uSunDir: { value: new THREE.Vector3(0, 0, 1) }, uSunlight: { value: 1 }, uViewLight: { value: new THREE.Vector3(0, 0, 1) }, uOpacity: { value: 0.92 }, uActive: { value: 0 } },
    vertexShader: `${LOG_V}
      attribute float cellIndex; attribute float aRank;
      uniform sampler2D uAtm; uniform vec2 uFieldSize; uniform float uActive;
      varying vec3 vWorld; varying vec3 vView; varying float vShow;
      void main(){
        float idx = floor(cellIndex + 0.5);
        vec2 uv = (vec2(mod(idx, uFieldSize.x), floor(idx / uFieldSize.x)) + 0.5) / uFieldSize;
        float cover = texture2D(uAtm, uv).g;
        vShow = uActive > 0.5 && aRank < cover ? 1.0 : 0.0;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mv = viewMatrix * wp; vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
        if (vShow < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // 塗らない面は画面の外へ
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `${LOG_F}
      uniform vec3 uSunDir; uniform float uSunlight; uniform vec3 uViewLight; uniform float uOpacity;
      varying vec3 vWorld; varying vec3 vView; varying float vShow;
      void main(){
        #include <logdepthbuf_fragment>
        if (vShow < 0.5) discard;
        vec3 nv = normalize(cross(dFdx(vView), dFdy(vView)));
        vec3 n = normalize((vec4(nv, 0.0) * viewMatrix).xyz);
        vec3 up = normalize(vWorld);
        if (dot(n, up) < 0.0) n = -n;
        vec3 L = uSunlight > 0.5 ? uSunDir : uViewLight;
        float day = uSunlight > 0.5 ? smoothstep(-0.1, 0.25, dot(up, uSunDir)) : 1.0;
        vec3 c = mix(vec3(0.16, 0.19, 0.34), vec3(0.82, 0.86, 0.95), day) + vec3(0.22, 0.2, 0.17) * max(dot(n, L), 0.0) * day;
        // 地上から見上げると雲の底は少し暗い
        if (dot(normalize(cameraPosition - vWorld), up) < 0.0) c *= 0.78;
        gl_FragColor = vec4(pow(c, vec3(1.0/2.2)), uOpacity);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide
  });
  const mesh = new THREE.Mesh(base, mat);
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  return mesh;
}
