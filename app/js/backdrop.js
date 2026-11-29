// backdrop.js — a ring of big rocky mountains far around the course (maps that ask for one: map.backdrop).
// The playable land only reaches a few hundred metres past the road; this ring fills the horizon with real
// peaks: warm layered rock, dark gullies, snow streaks, meadows and woods on the lower slopes (painted per vertex,
// with a real rock scan's relief on top). It starts below the land's edge and rises out of sight of the road.
import * as THREE from 'three';
import { fbm, ridged, smooth } from './noise.js?v=104';

export function backdropHeight(cfg, x, z) {
  const r = Math.hypot(x, z), { inner, outer, base = 150, peak = 1400, seed = 5 } = cfg;
  const rise = smooth(inner, inner + 2000, r) * (1 - 0.55 * smooth(outer - 900, outer, r));
  const rw = (fbm(x / 1400 + 3, z / 1400 - 1, 3, seed + 3) - 0.5) * 900;        // ranges, gaps and saddles
  const big = smooth(0.25, 0.75, fbm(x / 2200, z / 2200, 3, seed + 7) + rw / 3000); // where the high peaks stand
  const massif = fbm(x / 1500 + 7, z / 1500, 4, seed + 13);                     // broad mountain bodies
  const crest = ridged(x / 2300, z / 2300, 6, seed);                              // long ridges and summits
  const faces = ridged(x / 420, z / 420, 4, seed + 21);                           // gullies and buttresses on the faces
  const detail = fbm(x / 160, z / 160, 4, seed + 11);
  const h = peak * (0.3 + 0.7 * big) * (0.5 * massif + 0.7 * Math.pow(crest, 1.15)) + 140 * faces * crest + 60 * detail;
  return base * 0.6 + rise * (base + h) - (1 - rise) * 120;
}

export function buildBackdrop({ scene, cfg, lib, loadSlot, fine = true }) {
  if (!cfg) return null;
  const AN = fine ? 1400 : 800, RN = fine ? 160 : 100, { inner, outer } = cfg, snowFrom = cfg.snowFrom ?? 900;
  const ring = []; for (let j = 0; j < RN; j++) { const t = j / (RN - 1); ring.push(inner + (outer - inner) * (t * t * 0.55 + t * 0.45)); }   // denser near the course
  const V = AN * RN, pos = new Float32Array(V * 3), uv = new Float32Array(V * 2), col = new Float32Array(V * 3);
  for (let j = 0; j < RN; j++) for (let i = 0; i < AN; i++) {
    const a = (i / AN) * Math.PI * 2, r = ring[j], x = Math.cos(a) * r, z = Math.sin(a) * r, o = j * AN + i;
    pos.set([x, backdropHeight(cfg, x, z), z], o * 3); uv.set([x / 55, z / 55], o * 2);
  }
  const idx = [];
  for (let j = 0; j < RN - 1; j++) for (let i = 0; i < AN; i++) {
    const a = j * AN + i, b = j * AN + (i + 1) % AN, c = (j + 1) * AN + i, d = (j + 1) * AN + (i + 1) % AN;
    idx.push(a, b, c, b, d, c);   // wound so the faces (and their normals) point up at the sky
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();

  // painted colours: warm tan rock in layers, dark gullies and bright ridges, snow streaks up high, meadow and woods low down
  const nor = g.attributes.normal.array, H = (i, j) => pos[(Math.min(RN - 1, Math.max(0, j)) * AN + ((i + AN) % AN)) * 3 + 1];
  const ROCK = [0.58, 0.58, 0.6], ROCK2 = [0.42, 0.42, 0.45], SNOW = [0.97, 0.97, 1.0], MEAD = [0.38, 0.5, 0.22], WOOD = [0.15, 0.26, 0.13];   // grey stone
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  for (let j = 0; j < RN; j++) for (let i = 0; i < AN; i++) {
    const o = j * AN + i, x = pos[o * 3], y = pos[o * 3 + 1], z = pos[o * 3 + 2], ny = Math.abs(nor[o * 3 + 1]);   // (abs: the ring is wound so its normals point down)
    const n = fbm(x / 260, z / 260, 3, 19), n2 = fbm(x / 70, z / 70, 3, 29);
    const cav = (H(i - 1, j) + H(i + 1, j) + H(i, j - 1) + H(i, j + 1)) / 4 - y;     // >0 in gullies, <0 on ridges
    // rock: two tones in sloping layers, lit ridges, shadowed gullies
    const band = 0.5 + 0.5 * Math.sin(y / 38 + n * 7 + x / 900);
    let c = mix(ROCK, ROCK2, band * 0.6 + n2 * 0.4);
    // vertical streaks down the faces (water and rockfall stains): changes fast across the slope, slowly down it
    const st = fbm((x - z) / 14, y / 150, 3, 41);
    c = c.map((v) => v * (0.78 + 0.4 * st));
    const occ = Math.max(-1, Math.min(1, cav / 25));
    c = c.map((v) => v * (1 - 0.5 * Math.max(0, occ) + 0.22 * Math.max(0, -occ)));
    // snow: from the snow line up, on anything not too steep, with streaks running down the gullies
    const streak = Math.max(0, occ) * 0.6 + (n2 - 0.5) * 0.8;
    const sn = Math.max(
      smooth(snowFrom - 80, snowFrom + 220, y + (n - 0.5) * 320 + streak * 180) * smooth(0.3, 0.62, ny + streak * 0.35),   // streaks and ledges
      smooth(snowFrom + 120, snowFrom + 300, y + (n2 - 0.5) * 160) * smooth(0.05, 0.25, ny));                               // caps on the summits
    // green: meadows and woods on the lower slopes, reaching up the mountains in tongues, plus grassy ledges and
    // patches high among the rock (so green shows through the grey)
    const reach = (fbm(x / 500, z / 500, 3, 37) - 0.5) * 420;
    const lowSlopes = smooth(snowFrom - 120, snowFrom - 420, y + (n - 0.5) * 240 - reach) * smooth(0.42, 0.62, ny);
    const ledges = smooth(0.55, 0.72, fbm(x / 120, z / 120, 3, 43)) * smooth(0.5, 0.7, ny) * smooth(snowFrom + 60, snowFrom - 160, y);
    const low = Math.max(lowSlopes, ledges * 0.85);
    const wood = smooth(0.42, 0.58, fbm(x / 300, z / 300, 3, 23)) * low;
    let grass = mix(MEAD, WOOD, wood); grass = grass.map((v) => v * (0.85 + 0.3 * n2));
    c = mix(c, grass, low); c = mix(c, SNOW, sn);
    col.set(c.map((v) => Math.pow(v, 2.2)), o * 3);   // colours above are picked by eye (sRGB); the renderer wants linear
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  // lighter haze than the land gets: enough to set the peaks back, not so much they wash out to a pale blur
  // real rock texture from a scan, wrapped round the mountains from three sides (so cliffs aren't smeared), at two sizes:
  // it only shades the painted colours lighter/darker, giving cracks, ledges and boulders
  const uRock = { value: null }, uRockOn = { value: 0 };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tRock = uRock; sh.uniforms.uRockOn = uRockOn;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBP, vBN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBP = (modelMatrix * vec4(transformed, 1.0)).xyz; vBN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vBP, vBN; uniform sampler2D tRock; uniform float uRockOn;
      float rockLum(vec3 p, vec3 w, float sc) {
        vec3 a = texture2D(tRock, p.zy * sc).rgb, b = texture2D(tRock, p.xz * sc).rgb, c = texture2D(tRock, p.xy * sc).rgb;
        return dot(a * w.x + b * w.y + c * w.z, vec3(0.299, 0.587, 0.114));
      }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      if (uRockOn > 0.5) {
        vec3 w = pow(abs(normalize(vBN)), vec3(4.0)); w /= (w.x + w.y + w.z);
        float avg = dot(textureLod(tRock, vec2(0.5), 12.0).rgb, vec3(0.299, 0.587, 0.114));
        float d = rockLum(vBP, w, 1.0 / 60.0) * 0.55 + rockLum(vBP, w, 1.0 / 14.0) * 0.45;
        float k = clamp(d / max(avg, 0.02), 0.45, 1.7);
        float isRock = (1.0 - smoothstep(0.0, 0.05, diffuseColor.g - diffuseColor.r)) * (1.0 - smoothstep(0.55, 0.8, diffuseColor.b));   // grass and snow keep most of their own look
        diffuseColor.rgb *= mix(mix(1.0, k, 0.35), k, isRock);
      }`)
      .replace('#include <fog_fragment>', '#ifdef USE_FOG\n float fogF = smoothstep( fogNear, fogFar * 1.2, vFogDepth ) * 0.82;\n gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogF );\n#endif');
  };
  mat.customProgramCacheKey = () => 'backdrop-v4';   // rock texture + warm, deep haze (far ranges fade back in layers)
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'backdrop'; mesh.receiveShadow = false; mesh.castShadow = false;
  scene.add(mesh);
  // fine rock relief from a real rock scan's normal map (Poly Haven rocky_terrain_03)
  const slot = lib && lib[cfg.rockTex || 'rocky_terrain_03'];
  if (slot && loadSlot) loadSlot(slot).then((got) => {
    if (got.nor) { got.nor.wrapS = got.nor.wrapT = THREE.RepeatWrapping; mat.normalMap = got.nor; mat.normalScale.set(1.6, 1.6); mat.needsUpdate = true; }
    if (got.diff) { got.diff.wrapS = got.diff.wrapT = THREE.RepeatWrapping; uRock.value = got.diff; uRockOn.value = 1; }
  }).catch(() => {});
  return mesh;
}

// spots for trees on the backdrop's lower, gentler slopes (forest bands below the rock)
export function backdropTreeSpots(cfg, count, rnd = Math.random) {
  if (!cfg) return [];
  const out = []; let tries = 0;
  while (out.length < count && tries++ < count * 30) {
    const a = rnd() * Math.PI * 2, r = cfg.inner + 250 + rnd() * Math.min(2600, cfg.outer - cfg.inner - 400), x = Math.cos(a) * r, z = Math.sin(a) * r;
    const y = backdropHeight(cfg, x, z), e = 6;
    const sx = backdropHeight(cfg, x + e, z) - y, sz = backdropHeight(cfg, x, z + e) - y, slope = Math.hypot(sx, sz) / e;
    if (y > (cfg.snowFrom ?? 900) - 380 || slope > 0.55 || fbm(x / 300, z / 300, 3, 23) < 0.38) continue;
    out.push({ x, z, y: y - 0.3 });
  }
  return out;
}
