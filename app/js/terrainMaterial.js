// terrainMaterial.js — MeshStandardMaterial patched to blend 3 PBR layers by a splat map.
// Splat weights: vertex colors (r = grass, g = dirt, b = rock) + a `snow` attribute.
// UVs are WORLD METERS, so tiling lines up across chunk seams; each layer divides by its own
// real-world size. Two scales are mixed per layer to hide repetition.
import * as THREE from 'three';
import { FARM_GLSL } from './farm.js?v=120';

export function makeTerrainMaterial(layers, hq = true, farm = null) {
  const [g, d, r, w] = layers; // each { diff, nor, arm, meters, flipY }
  const u = {
    tDiff0: { value: g.diff }, tDiff1: { value: d.diff }, tDiff2: { value: r.diff }, tDiff3: { value: w.diff },
    tNor0: { value: g.nor }, tNor1: { value: d.nor }, tNor2: { value: r.nor }, tNor3: { value: w.nor },
    tArm0: { value: g.arm }, tArm1: { value: d.arm }, tArm2: { value: r.arm }, tArm3: { value: w.arm },
    tScale: { value: new THREE.Vector4(1 / g.meters, 1 / d.meters, 1 / r.meters, 1 / w.meters) },
    tFlip: { value: new THREE.Vector4(1, 1, 1, 1) },
    tTint0: { value: new THREE.Color(1, 1, 1) }, tTint1: { value: new THREE.Color(1, 1, 1) },
    tTint2: { value: new THREE.Color(1, 1, 1) }, tTint3: { value: new THREE.Color(1, 1, 1) },
    uFarm: { value: new THREE.Vector4(...(farm || [0, 100, 100, 0])) },
    tDetail: { value: g.diff }, tDetailNor: { value: g.nor }, uDetail: { value: new THREE.Vector2(1, 0) }, // (1/meters, strength)
  };
  // Assigning map/normalMap/roughnessMap only turns on the shader paths + UV varyings;
  // the actual sampling below uses the layer uniforms.
  const mat = new THREE.MeshStandardMaterial({
    map: g.diff, normalMap: g.nor, roughnessMap: g.arm, vertexColors: true, roughness: 1, metalness: 0,
  });

  const decl = /* glsl */`
uniform sampler2D tDiff0, tDiff1, tDiff2, tDiff3, tNor0, tNor1, tNor2, tNor3, tArm0, tArm1, tArm2, tArm3;
uniform vec4 tScale, tFlip;
uniform vec3 tTint0, tTint1, tTint2, tTint3;   // per-layer color grade (map.tints)
// wildflowers drawn in maths, no picture: Macs allow only 16 pictures per ground pixel and the ground already uses them
vec4 flowerDots(vec2 p) {
  vec2 c = floor(p), f = fract(p);
  float h = fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453);
  if (h > 0.34) return vec4(0.0);
  vec2 o = vec2(fract(h * 17.3), fract(h * 31.7)) * 0.6 + 0.2;
  float d = length(f - o), rad = 0.12 + 0.1 * fract(h * 7.1);
  float a = 1.0 - smoothstep(rad * 0.6, rad, d);
  return vec4(fract(h * 53.0) < 0.18 ? vec3(0.98, 0.84, 0.24) : vec3(0.99, 0.99, 0.95), a);
}
uniform sampler2D tDetail, tDetailNor; uniform vec2 uDetail;   // detail texture on the grass layer
varying float vSnow;
varying vec3 vTriP, vTriN;
#ifdef FARM
varying vec4 vFarm; varying float vWoods;
${FARM_GLSL}
#endif
vec4 twoScale(sampler2D t, vec2 uv) {          // anti-tiling: blend a rotated, larger copy (High quality only)
#ifdef TERRAIN_HQ
  vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * uv * 0.31 + 0.17;
  return mix(texture2D(t, uv), texture2D(t, uv2), 0.33);
#else
  return texture2D(t, uv);
#endif
}
// ---- breaking up the repeat (after Inigo Quilez, "texture repetition"):
// a smooth noise picks, per area, a different random offset into the texture; neighbouring picks blend softly,
// so the same rock never lines up twice. Mip levels come from the real uv so it stays sharp and doesn't shimmer.
float tHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float tNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(tHash(i), tHash(i + vec2(1, 0)), f.x), mix(tHash(i + vec2(0, 1)), tHash(i + vec2(1, 1)), f.x), f.y);
}
// smooth patch noise with no grid: three copies of the value noise, each turned and shifted, averaged
float gNoise(vec2 p) {
  float a = tNoise(p), b = tNoise(mat2(0.6, -0.8, 0.8, 0.6) * p * 1.37 + 5.3), c = tNoise(mat2(-0.28, 0.96, -0.96, -0.28) * p * 0.73 - 2.1);
  return smoothstep(0.15, 0.85, (a + b + c) / 3.0);
}
vec4 noTile(sampler2D t, vec2 uv) {
  float l = tNoise(uv * 1.3) * 8.0, ia = floor(l), f = fract(l);
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  vec4 a = textureGrad(t, uv + sin(vec2(3.0, 7.0) * ia), dx, dy);
  vec4 b = textureGrad(t, uv + sin(vec2(3.0, 7.0) * (ia + 1.0)), dx, dy);
  vec3 d = a.rgb - b.rgb;
  return mix(a, b, smoothstep(0.2, 0.8, f - 0.1 * (d.x + d.y + d.z)));
}
// rock on steep faces: project the texture from the side too (tri-planar), so cliffs don't show stretched streaks
vec3 triplanar(sampler2D t, float s, vec2 topUv) {
  vec3 b = pow(abs(normalize(vTriN)), vec3(4.0)); b /= (b.x + b.y + b.z);
  if (b.y > 0.96) return noTile(t, topUv).rgb;
  return noTile(t, vTriP.zy * s + 0.31).rgb * b.x + noTile(t, topUv).rgb * b.y + noTile(t, vTriP.xy * s + 0.67).rgb * b.z;
}`;
  const mapFrag = /* glsl */`
vec4 sw = max(vec4(vColor, vSnow), vec4(0.0)); sw /= max(sw.x + sw.y + sw.z + sw.w, 1e-4);
vec2 wuv = vMapUv;                                   // world meters
vec3 tDet = vec3(1.0);
if (uDetail.y > 0.0) {
  vec3 dc = texture2D(tDetail, wuv * uDetail.x).rgb, da = textureLod(tDetail, vec2(0.5), 12.0).rgb;
  float lumC = dot(dc, vec3(0.299, 0.587, 0.114)), lumA = max(dot(da, vec3(0.299, 0.587, 0.114)), 0.02);
  tDet = mix(vec3(1.0), vec3(clamp(lumC / lumA, 0.4, 1.8)), uDetail.y);
}
float rFar = smoothstep(25.0, 140.0, length(vViewPosition));   // small-tile layers (dirt, snow detail) fade to smooth colour past ~25 m so repeats never form a grid
float rockFar = smoothstep(800.0, 2200.0, length(vViewPosition));   // rock is tiled large, so it keeps its texture almost to the horizon
// layers that aren't present here are skipped entirely (most of a map is one or two layers)
vec3 tcol = vec3(0.0);
if (sw.x > 0.003) {   // grass: natural patches so far fields aren't one flat green (darker hollows, sunny yellow-green, cooler lush bits)
  vec3 gc = twoScale(tDiff0, wuv * tScale.x).rgb * tTint0 * tDet;
  float g1 = gNoise(vTriP.xz / 140.0 + 3.7), g2 = gNoise(vTriP.xz / 45.0 + 9.1), g3 = gNoise(vTriP.xz / 300.0 - 4.2);
  gc *= mix(0.86, 1.1, g1 * 0.7 + g2 * 0.3);
  // texture that survives distance (the photo texture blurs to flat colour far away): clumps, tussocks and
  // mown/trodden strips at sizes a far pixel can still show, fading in as the photo detail fades out
  float dv = length(vViewPosition), mid = smoothstep(15.0, 60.0, dv);
  float c1 = gNoise(vTriP.xz / 2.6 + 1.3), c2 = gNoise(vTriP.xz / 7.0 - 4.1), c3 = gNoise(vec2(vTriP.x * 0.9 + vTriP.z * 0.45, vTriP.z * 0.9 - vTriP.x * 0.45) / 11.0);
  float clump = (c1 - 0.5) * 0.55 * (1.0 - smoothstep(60.0, 220.0, dv)) + (c2 - 0.5) * 0.5 + (c3 - 0.5) * 0.3;
  gc *= 1.0 + clump * (0.35 + 0.5 * mid);
  gc *= mix(vec3(1.0), vec3(1.12, 1.06, 0.78), smoothstep(0.62, 0.8, c2) * 0.6);         // sunlit, drier tufts
  gc *= mix(vec3(1.0), vec3(0.78, 0.9, 0.85), smoothstep(0.38, 0.2, c1) * 0.5 * mid);    // shady hollows between tussocks
  gc *= mix(vec3(0.92, 1.0, 1.06), vec3(1.1, 1.04, 0.86), smoothstep(0.25, 0.8, g3));
  // wildflowers in drifts: a big soft mask says where meadows are in flower, the speckle texture draws the flowers
  float bloom = smoothstep(0.4, 0.72, gNoise(vTriP.xz / 85.0 - 2.3));
  float flFar = smoothstep(10.0, 24.0, length(vViewPosition));        // dots only close up (further out they're smaller than a pixel and shimmer)        // past ~50 m the dots would shimmer: use a soft pale wash instead
  vec4 fl = flFar < 0.99 ? flowerDots(vTriP.xz / 0.09) : vec4(0.0);
  fl.a *= smoothstep(0.35, 0.75, gNoise(vTriP.xz / 2.2 + 7.0));        // flowers grow in little clusters
  gc = mix(gc, fl.rgb * 0.85, fl.a * bloom * 0.9 * (1.0 - flFar));
#ifndef FARM
  gc = mix(gc, vec3(0.78, 0.8, 0.66) * 0.8, bloom * 0.16 * flFar);
#endif
#ifdef FARM
  // crop fields: a grass margin round each field, rows a tractor left, tramlines you can see from far away
  gc *= mix(vec3(1.0), vec3(0.5, 0.6, 0.48), vWoods * 0.85);              // woodland floor: shade and needles under the trees
  vec4 fm = vec4(vFarm.xyz, 1.0 - vFarm.w); float fsum = fm.x + fm.y + fm.z + fm.w;
  if (fsum > 0.01) {
    vec3 ff = farmField(vTriP.xz);
    float margin = smoothstep(2.2, 4.0, ff.x), fine = 1.0 - smoothstep(18.0, 70.0, dv), sA = ff.y;
    float rows = 0.5 + 0.5 * sin(sA * 8.38);                                  // 0.75 m rows
    float tram = smoothstep(8.25, 8.6, abs(mod(sA, 18.0) - 9.0)) * (1.0 - smoothstep(500.0, 1400.0, dv));
    float big = gNoise(vTriP.xz / 38.0 + 4.0), small = gNoise(vTriP.xz / 6.0 - 1.0);
    vec3 soil = vec3(0.115, 0.075, 0.045) * mix(0.8, 1.15, big);
    vec3 wheat = vec3(0.40, 0.29, 0.10) * mix(0.82, 1.12, big) * mix(1.0, mix(0.86, 1.08, small), 0.7);
    wheat *= mix(1.0, mix(0.9, 1.06, rows), fine * 0.6); wheat = mix(wheat, soil * 1.4, tram * 0.7);
    vec3 plough = soil * mix(1.0, mix(0.62, 1.22, rows), fine) * mix(0.92, 1.06, small); plough *= 1.0 - tram * 0.15;
    // green crop: leafy plants along each row, every plant a little different, patchy growth across the field
    float mid = 1.0 - smoothstep(30.0, 160.0, dv);
    float plant = gNoise(vec2(sA * 2.6, ff.z * 3.1)) * 0.65 + gNoise(vec2(sA * 6.3, ff.z * 7.7) + 3.0) * 0.35;   // leafy clumps, one after another along the row
    float leaf = gNoise(vTriP.xz * 1.7 + 11.0), fineLeaf = gNoise(vTriP.xz * 6.5 - 2.0), patchy = gNoise(vTriP.xz / 14.0 - 6.0);
    float clump = smoothstep(0.3, 0.72, plant);
    vec3 green = vec3(0.075, 0.15, 0.03) * mix(0.75, 1.15, big) * mix(0.8, 1.15, patchy);
    green = mix(green, vec3(0.12, 0.19, 0.04), smoothstep(0.55, 0.85, leaf) * 0.55);          // lighter, yellower leaves
    green *= mix(1.0, mix(0.55, 1.25, clump) * mix(0.75, 1.15, fineLeaf), fine);              // the tops of the plants catch the light, the gaps are in shade
    green *= mix(1.0, mix(0.82, 1.14, small) * mix(0.9, 1.08, leaf), mid);
    float rowCore = smoothstep(0.2, 0.62, rows);
    float cover = mix(0.74, rowCore * mix(0.72, 1.0, clump) + (1.0 - rowCore) * clump * 0.35, fine);   // soil shows between the plants and a little between the rows
    cover *= mix(1.0, smoothstep(0.15, 0.45, patchy + 0.2), 0.5);                            // the odd thin, gappy patch
    vec3 cropRows = mix(soil, green, cover); cropRows = mix(cropRows, soil, tram * 0.6);
    vec3 hay = vec3(0.155, 0.175, 0.055) * mix(0.82, 1.12, big) * mix(0.9, 1.08, small) * (step(0.5, fract(sA / 7.0)) * 0.1 + 0.95);
    vec3 crop = (wheat * fm.x + plough * fm.y + cropRows * fm.z + hay * fm.w) / fsum;
    gc = mix(gc, crop, min(1.0, fsum) * margin);
  }
#endif
  tcol += gc * sw.x;
}
if (sw.y > 0.003) tcol += mix(twoScale(tDiff1, wuv * tScale.y).rgb, textureLod(tDiff1, vec2(0.5), 12.0).rgb, rFar) * tTint1 * sw.y;
// far away the small rock pattern turns into shimmering moire: fade it to the rock's average colour with broad, soft patches
if (sw.z > 0.003) {
  vec3 rc = rockFar < 0.999 ? triplanar(tDiff2, tScale.z, wuv * tScale.z) : vec3(0.0);
  if (rockFar > 0.001) {
    vec3 avg = textureLod(tDiff2, vec2(0.5), 12.0).rgb;
    float patchy = texture2D(tDiff2, vTriP.xz / 600.0 + 0.37).g / max(avg.g, 0.05);
    rc = mix(rc, avg * mix(1.0, clamp(patchy, 0.6, 1.4), 0.7), rockFar);
  }
  float m1 = tNoise(vTriP.xz / 260.0), m2 = tNoise(vTriP.xz / 90.0 + 17.3);
  rc *= mix(0.8, 1.15, m1 * 0.65 + m2 * 0.35);                         // big light and dark areas
  rc *= mix(vec3(1.05, 1.0, 0.93), vec3(0.94, 0.98, 1.05), tNoise(vTriP.xz / 420.0 + 5.1));   // warmer / cooler stone
  // cliff detail that holds up at any distance (drawn from position, not the photo, so faces never smear):
  // rock layers, dark water streaks running down the faces, and lighter ledges where the slope eases off
  vec3 Nn = normalize(vTriN); float steep = 1.0 - abs(Nn.y);
  vec2 across = normalize(vec2(-Nn.z, Nn.x) + 1e-4); float u = dot(vTriP.xz, across);
  float layer = 0.5 + 0.5 * sin(vTriP.y / 7.0 + tNoise(vec2(u / 60.0, vTriP.y / 90.0)) * 6.0 + tNoise(vTriP.xz / 300.0) * 9.0);
  float streak = tNoise(vec2(u / 7.0, vTriP.y / 90.0)) * 0.6 + tNoise(vec2(u / 2.5, vTriP.y / 30.0)) * 0.4;
  float crack = smoothstep(0.62, 0.8, tNoise(vec2(u / 3.5, vTriP.y / 3.5)));
  float cliffK = smoothstep(0.25, 0.6, steep);
  rc *= mix(1.0, mix(0.72, 1.12, layer), 0.7 * cliffK);
  rc *= mix(1.0, mix(0.55, 1.15, streak), 0.85 * cliffK);
  rc *= 1.0 - 0.35 * crack * cliffK;
  rc *= mix(1.12, 1.0, cliffK);                                         // ledges and gentle rock catch more light
  rc = mix(vec3(dot(rc, vec3(0.299, 0.587, 0.114))), rc, 0.15);        // grey stone: take most of the brown out of the rock photo
  tcol += rc * tTint2 * sw.z;
}
if (sw.w > 0.003) {   // snow: smooth, with only broad soft drifts (fine speckle read as a dotted grid on the slopes)
  vec3 savg = textureLod(tDiff3, vec2(0.5), 12.0).rgb;
  float sp = texture2D(tDiff2, vTriP.xz / 160.0 + 0.61).g / max(textureLod(tDiff2, vec2(0.5), 12.0).g, 0.05);
  float sNear = 1.0 - smoothstep(25.0, 70.0, length(vViewPosition));                       // real snow texture close up
  vec3 sc = mix(savg, texture2D(tDiff3, wuv * tScale.w).rgb, sNear);
  tcol += sc * mix(1.0, clamp(sp, 0.88, 1.08), 0.6) * tTint3 * sw.w;
}
diffuseColor.rgb *= tcol;`;
  const roughFrag = /* glsl */`
vec3 tarm = vec3(0.0);
if (sw.x > 0.003) tarm += texture2D(tArm0, wuv * tScale.x).rgb * sw.x;
if (sw.y > 0.003) tarm += texture2D(tArm1, wuv * tScale.y).rgb * sw.y;
if (sw.z > 0.003) tarm += texture2D(tArm2, wuv * tScale.z).rgb * sw.z;
if (sw.w > 0.003) tarm += texture2D(tArm3, wuv * tScale.w).rgb * sw.w;
float roughnessFactor = roughness * tarm.g;
diffuseColor.rgb *= mix(1.0, tarm.r, 0.6);           // ambient occlusion detail`;
  const normFrag = /* glsl */`
vec3 mapN = vec3(0.0);
if (sw.x > 0.003) { vec3 n0 = texture2D(tNor0, wuv * tScale.x).xyz * 2.0 - 1.0; n0.y *= tFlip.x;
#ifdef TERRAIN_HQ
  if (uDetail.y > 0.0) { vec3 nd = texture2D(tDetailNor, wuv * uDetail.x).xyz * 2.0 - 1.0; n0 = normalize(vec3(n0.xy + nd.xy * uDetail.y, n0.z)); }
#endif
  mapN += n0 * sw.x; }
if (sw.y > 0.003) { vec3 n1 = texture2D(tNor1, wuv * tScale.y).xyz * 2.0 - 1.0; n1.y *= tFlip.y; n1 = mix(n1, vec3(0.0, 0.0, 1.0), rFar); mapN += n1 * sw.y; }
if (sw.z > 0.003) { vec3 n2 = noTile(tNor2, wuv * tScale.z).xyz * 2.0 - 1.0; n2.y *= tFlip.z; n2 = mix(n2, vec3(0.0, 0.0, 1.0), rockFar); mapN += n2 * sw.z; }
if (sw.w > 0.003) { vec3 n3 = texture2D(tNor3, wuv * tScale.w).xyz * 2.0 - 1.0; n3.y *= tFlip.w; n3 = mix(n3, vec3(0.0, 0.0, 1.0), 0.85); mapN += n3 * sw.w; }
mapN = normalize(mapN + vec3(0.0, 0.0, 1e-4));
mapN.xy *= normalScale;
normal = normalize(tbn * mapN);`;

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <color_pars_vertex>', '#include <color_pars_vertex>\nattribute float snow;\nvarying float vSnow;' + (farm ? '\nattribute vec4 farm;\nvarying vec4 vFarm;\nattribute float woods;\nvarying float vWoods;' : ''))
      .replace('#include <color_vertex>', '#include <color_vertex>\nvSnow = snow;' + (farm ? '\nvFarm = farm; vWoods = woods;' : ''))
      .replace('varying float vSnow;', 'varying float vSnow;\nvarying vec3 vTriP, vTriN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTriP = (modelMatrix * vec4(transformed, 1.0)).xyz; vTriN = mat3(modelMatrix) * objectNormal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_pars_fragment>', '#include <color_pars_fragment>\n' + decl)
      .replace('#include <map_fragment>', mapFrag)
      .replace('#include <color_fragment>', '')       // vertex colors are weights, not tint
      .replace('#include <roughnessmap_fragment>', roughFrag)
      .replace('#include <normal_fragment_maps>', normFrag);
  };
  mat.defines = {}; if (hq) mat.defines.TERRAIN_HQ = 1; if (farm) mat.defines.FARM = 1;
  mat.customProgramCacheKey = () => 'terrain-splat-v27' + (hq ? '-hq' : '') + (farm ? '-farm' : '');
  return { material: mat, uniforms: u };
}
