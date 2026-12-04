// grass.js — real 3D grass: tufts of blades that stand up off the ground near the rider and sway in the wind.
// The ground is split into 8 m squares. Each square gets its tufts once (always the same ones, from the square's
// position), only where the ground is grassy and away from the road. Every time the camera moves into a new square,
// the tufts within reach are copied into one InstancedMesh, so the GPU draws them all in a single call.
// The blades fade down into the ground near the edge of the patch, so it never pops in.
import * as THREE from 'three';
import { heightAt } from './world.js?v=122';

const CELL = 8;                                   // m

// one tuft: several thin blades, each a tapered strip (base, middle, tip) that leans and curves a little
function tuftGeometry() {
  const pos = [], col = [], idx = [], flw = [];
  const BLADES = 18;                                             // long meadow grass: knee-high, leaning and drooping
  for (let b = 0; b < BLADES; b++) {
    const a = (b / BLADES) * Math.PI * 2 + b * 1.7, r = 0.03 + ((b * 37) % 11) / 11 * 0.22;
    const bx = Math.cos(a) * r, bz = Math.sin(a) * r;             // where the blade grows from
    const h = 0.32 + ((b * 53) % 13) / 13 * 0.38, w = 0.012 + ((b * 29) % 5) / 5 * 0.01;
    const lean = 0.08 + ((b * 13) % 7) / 7 * 0.2, la = a + 0.6;   // which way it leans
    const lx = Math.cos(la) * lean, lz = Math.sin(la) * lean;
    const px = -Math.sin(a), pz = Math.cos(a);                     // across the blade
    const v0 = pos.length / 3;
    const pts = [[0, 0, 1], [0.55, 0.3, 0.7], [1, 1, 0]];          // [height t, how far it has leaned, width]
    for (const [t, l, k] of pts) {
      const cx = bx + lx * l * l, cz = bz + lz * l * l, y = h * t, hw = w * k;
      if (k > 0) { pos.push(cx - px * hw, y, cz - pz * hw, cx + px * hw, y, cz + pz * hw); col.push(...shade(t), ...shade(t)); }
      else { pos.push(cx, y, cz); col.push(...shade(t)); }
    }
    idx.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2, v0 + 2, v0 + 3, v0 + 4);
    for (let k = 0; k < 5; k++) flw.push(0);
    // wildflowers: a little head on top of every fifth blade (shown on some tufts only, coloured in the shader)
    if (b % 5 === 2) {
      const tx = bx + lx, tz = bz + lz, ty = h + 0.01, s = 0.03, f0 = pos.length / 3;
      pos.push(tx - s, ty, tz, tx + s, ty, tz, tx, ty + s * 1.4, tz, tx, ty, tz - s, tx, ty, tz + s, tx, ty + s * 1.4, tz);
      for (let k = 0; k < 6; k++) { col.push(1, 1, 1); flw.push(1); }
      idx.push(f0, f0 + 1, f0 + 2, f0 + 3, f0 + 4, f0 + 5);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aFlower', new THREE.Float32BufferAttribute(flw, 1));
  const n = new Float32Array(pos.length); for (let i = 1; i < n.length; i += 3) n[i] = 1;   // lit like the ground it grows from
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  g.setIndex(idx);
  return g;
}
// darker at the root, lighter at the tip (the tint from the map is applied per tuft)
function shade(t) { return [0.46 + 0.46 * t, 0.58 + 0.5 * t, 0.42 + 0.3 * t]; }   // shady at the root, sunlit at the tip: gives thick grass its depth

// small, stable random numbers from a square's position
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

// density: tufts per square metre in thick grass. radius: how far from the camera grass is drawn (m).
export function makeGrass({ scene, T, world, tint, density = 1, radius = 80, shadows = false }) {
  if (!(density > 0 && radius > 0)) return null;
  const roadClear = (world.verge ? world.verge[1] : world.roadHalf + 1.8) + 0.3;    // keep the road and its worn edge clear
  const perCell = Math.round(CELL * CELL * 3.2 * density);
  const cells = Math.ceil(radius / CELL);
  // the squares within reach, nearest first (so if there's ever too much grass, it's the far edge that's trimmed)
  const RING = [];
  for (let dz = -cells; dz <= cells; dz++) for (let dx = -cells; dx <= cells; dx++) if ((dx * dx + dz * dz) * CELL * CELL <= (radius + CELL) ** 2) RING.push([dx, dz, dx * dx + dz * dz]);
  RING.sort((a, b) => a[2] - b[2]);
  const MAX = Math.min(60000, Math.round(RING.length * perCell * 0.7) + 500);
  const base = new THREE.Color(0x54802f);                        // close to the grass on the ground, so blades grow out of it
  if (tint) base.setRGB(base.r * tint[0], base.g * tint[1], base.b * tint[2]);

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });   // standard, so it gets the same sky light as the ground
  const uTime = { value: 0 }, uR = { value: radius };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uTime; sh.uniforms.uR = uR;
    sh.vertexShader = 'uniform float uTime;\nuniform float uR;\nattribute float aFlower;\nvarying float vCrop;\n' + sh.vertexShader.replace('#include <color_vertex>', `#include <color_vertex>
      #ifdef USE_INSTANCING
        vec2 fp = instanceMatrix[3].xz;
      #else
        vec2 fp = vec2(0.0);
      #endif
      float fpick = fract(sin(dot(fp, vec2(39.31, 11.73))) * 24634.63);
      // crop tufts carry +4 on blue as a marker: take it back off, and they never flower
      float crop = 0.0;
      #ifdef USE_INSTANCING_COLOR
        crop = step(2.0, instanceColor.b);
        if (crop > 0.5) vColor.b *= (instanceColor.b - 4.0) / instanceColor.b;
      #endif
      vCrop = crop;
      if (aFlower > 0.5) vColor = fpick < 0.05 ? vec3(0.95, 0.72, 0.12) : fpick < 0.09 ? vec3(0.62, 0.45, 0.85) : vec3(0.92, 0.92, 0.86);   // yellow, purple, white
    `).replace('#include <begin_vertex>', `
      vec3 transformed = vec3(position);
      #ifdef USE_INSTANCING
        vec2 ip = instanceMatrix[3].xz;
      #else
        vec2 ip = vec2(0.0);
      #endif
      // far edge: tufts don't grow up out of the ground as you ride closer (that looked like grass "generating");
      // each one is simply there or not, at its own random distance, so the edge is scattered and hard to see
      float fade = 1.0 - smoothstep(uR * 0.55, uR, distance(ip, cameraPosition.xz));
      float pick = fract(sin(dot(ip, vec2(12.9898, 78.233))) * 43758.5453);
      float hh = transformed.y * 1.6;
      float gust = sin(uTime * 1.6 + ip.x * 0.21 + ip.y * 0.17) * 0.6 + sin(uTime * 2.7 + ip.x * 0.63 - ip.y * 0.41) * 0.4;
      transformed.x += gust * 0.07 * hh * hh;
      transformed.z += gust * 0.03 * hh * hh;
      if (aFlower > 0.5 && (vCrop > 0.5 || fract(sin(dot(ip, vec2(39.31, 11.73))) * 24634.63) > 0.3)) transformed = vec3(0.0, -1.0, 0.0);   // only ~1 tuft in 3 is in flower
      if (pick > fade) transformed *= 0.0;                         // hidden: shrinks to a point, draws nothing
    `);
  };
  mat.customProgramCacheKey = () => 'ek-grass-v4';
  // both sides of a blade catch the light the same way (otherwise the back of every blade looks dark)
  const ob = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    ob(sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'));
  };

  const mesh = new THREE.InstancedMesh(tuftGeometry(), mat, MAX);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0; mesh.frustumCulled = false; mesh.receiveShadow = !!shadows; mesh.castShadow = false;
  mesh.name = 'grass';
  scene.add(mesh);

  // grass weight and distance to the road at any point (smoothly between the ground's grid points)
  const lerpGrid = (arr, stride, off, x, z) => {
    const fx = (x + T.half) / T.sp, fz = (z + T.half) / T.sp, N = T.N;
    const ix = Math.max(0, Math.min(N - 2, Math.floor(fx))), iz = Math.max(0, Math.min(N - 2, Math.floor(fz)));
    const tx = fx - ix, tz = fz - iz, at = (i, j) => arr[(j * N + i) * stride + off];
    const a = at(ix, iz), b = at(ix + 1, iz), c = at(ix, iz + 1), d = at(ix + 1, iz + 1);
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  };
  const inside = (x, z) => Math.abs(x) < T.half - 2 && Math.abs(z) < T.half - 2;

  const cache = new Map(), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sv = new THREE.Vector3(), pv = new THREE.Vector3();
  function cellData(cx, cz) {
    const key = cx * 73856093 ^ cz * 19349663;
    let c = cache.get(key); if (c) return c;
    const r = rng(key), mats = [], cols = [];
    for (let i = 0; i < perCell; i++) {
      const x = (cx + r()) * CELL, z = (cz + r()) * CELL, keep = r();
      if (!inside(x, z)) continue;
      const g = lerpGrid(T.splat, 4, 0, x, z);                    // how grassy (0-1)
      if (g < 0.5 || keep > (g - 0.5) * 2.4) continue;              // thinner where the grass texture fades out
      const dr = lerpGrid(T.dist, 1, 0, x, z);
      if (dr < roadClear) continue;
      if ((world.lakes || []).length && heightAt(T, x, z) < world.lakes[0].y + 0.2) continue;   // nothing under water
      const near = Math.min(1, (dr - roadClear) / 1.5);             // just a touch shorter on the very edge of the road
      let sc = (0.7 + r() * 0.6) * (0.75 + 0.25 * near), crop = 0;
      if (T.farm) {                                                  // farmland: what grows here depends on the field
        const gi = (Math.round((z + T.half) / T.sp) * T.N + Math.round((x + T.half) / T.sp)) * 4, F = T.farm;
        const wheat = F[gi], bare = F[gi + 1] + F[gi + 2], hay = 255 - F[gi + 3];
        const fe = T.fieldAt(x, z).edge;
        if (fe > 3) {                                                // the grass margin round each field stays as it is
          if (F[gi + 1] > 90) continue;                              // ploughed soil: nothing growing
          if (F[gi + 2] > 90) { crop = 3; sc *= 0.42; }   // green crop rows: short leafy plants
          else if (bare > 90) continue;
          if (wheat > 90) { crop = 1; sc *= 1.25; }
          else if (hay > 90) { if (keep > 0.45) continue; crop = 2; sc *= 0.45; }
        }
      }
      e.set((r() - 0.5) * 0.25, r() * Math.PI * 2, (r() - 0.5) * 0.25); q.setFromEuler(e);
      pv.set(x, heightAt(T, x, z) - 0.03, z); sv.set(sc * (0.8 + r() * 0.5), sc, sc * (0.8 + r() * 0.5));
      m4.compose(pv, q, sv); mats.push(...m4.elements);
      const k = 0.9 + r() * 0.2, dry = r() < 0.22 ? 1.12 : 1;        // a few lighter, drier tufts
      if (crop === 1) cols.push(0.42 * k, 0.29 * k, 0.07 * k + 4);            // ripe wheat
      else if (crop === 2) cols.push(0.27 * k, 0.25 * k, 0.08 * k + 4);        // mown hay
      else if (crop === 3) cols.push(0.07 * k, 0.17 * k, 0.03 * k + 4);        // green crop
      else cols.push(base.r * k * dry, base.g * k, base.b * k * (dry > 1 ? 0.8 : 1));
    }
    c = { n: cols.length / 3, m: new Float32Array(mats), c: new Float32Array(cols) };
    if (cache.size > 6000) cache.clear();
    cache.set(key, c); return c;
  }

  let lastX = null, lastZ = null;
  function rebuild(cx, cz) {
    const M = mesh.instanceMatrix.array, C = mesh.instanceColor.array;
    let n = 0;
    for (const [dx, dz, d2] of RING) {
      const d = cellData(cx + dx, cz + dz); if (!d.n) continue;
      const far = Math.sqrt(d2) * CELL / radius, keep = far < 0.35 ? 1 : Math.max(0.3, 1 - (far - 0.35) * 1.1);   // thick close by, thinner further out
      const take = Math.min(Math.ceil(d.n * keep), MAX - n); if (take <= 0) break;
      M.set(take === d.n ? d.m : d.m.subarray(0, take * 16), n * 16); C.set(take === d.n ? d.c : d.c.subarray(0, take * 3), n * 3);
      n += take;
    }
    mesh.count = n; mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
  }
  return {
    mesh,
    update(camPos, t) {
      uTime.value = t;
      const cx = Math.floor(camPos.x / CELL), cz = Math.floor(camPos.z / CELL);
      if (cx !== lastX || cz !== lastZ) { lastX = cx; lastZ = cz; rebuild(cx, cz); }
    },
    setShadows(on) { mesh.receiveShadow = !!on; mat.needsUpdate = true; },
    dispose() { scene.remove(mesh); mesh.geometry.dispose(); mat.dispose(); cache.clear(); },
  };
}
