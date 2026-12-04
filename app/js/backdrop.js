// backdrop.js — a ring of big rocky mountains far around the course (maps that ask for one: map.backdrop).
// The playable land only reaches a few hundred metres past the road; this ring fills the horizon with real
// peaks (grass low down, rock on the steep faces, snow on top), drawn with the same ground material as the land,
// so the haze, light and textures match. It starts below the land's edge and rises out of sight of the road.
import * as THREE from 'three';
import { fbm, ridged, smooth } from './noise.js?v=122';

export function backdropHeight(cfg, x, z) {
  const r = Math.hypot(x, z), { inner, outer, base = 150, peak = 1400, seed = 5 } = cfg;
  const rise = smooth(inner, inner + 2000, r) * (1 - 0.55 * smooth(outer - 900, outer, r));
  const rw = (fbm(x / 1400 + 3, z / 1400 - 1, 3, seed + 3) - 0.5) * 900;        // ranges, gaps and saddles
  const big = smooth(0.25, 0.75, fbm(x / 2200, z / 2200, 3, seed + 7) + rw / 3000); // where the high peaks stand
  const massif = fbm(x / 1500 + 7, z / 1500, 4, seed + 13);                     // broad mountain bodies
  const crest = ridged(x / 1700, z / 1700, 6, seed);                              // long ridges and summits
  const faces = ridged(x / 420, z / 420, 4, seed + 21);                           // gullies and buttresses on the faces
  const detail = fbm(x / 160, z / 160, 4, seed + 11);
  const h = peak * (0.3 + 0.7 * big) * (0.45 * massif + 0.75 * Math.pow(crest, 1.6)) + 190 * faces * crest + 75 * detail + 22 * ridged(x / 90, z / 90, 3, seed + 31) * crest;   // gullies, buttresses and small crags
  return base * 0.6 + rise * (base + h) - (1 - rise) * 120;
}

export function buildBackdrop({ scene, material, cfg }) {
  if (!cfg) return null;
  const AN = 900, RN = 110, { inner, outer } = cfg;
  const ring = []; for (let j = 0; j < RN; j++) { const t = j / (RN - 1); ring.push(inner + (outer - inner) * (t * t * 0.55 + t * 0.45)); }   // denser near the course
  const V = AN * RN, pos = new Float32Array(V * 3), uv = new Float32Array(V * 2), col = new Float32Array(V * 3), snow = new Float32Array(V);
  for (let j = 0; j < RN; j++) for (let i = 0; i < AN; i++) {
    const a = (i / AN) * Math.PI * 2, r = ring[j], x = Math.cos(a) * r, z = Math.sin(a) * r, o = j * AN + i;
    pos.set([x, backdropHeight(cfg, x, z), z], o * 3); uv.set([x, z], o * 2);
  }
  const idx = [];
  for (let j = 0; j < RN - 1; j++) for (let i = 0; i < AN; i++) {
    const a = j * AN + i, b = j * AN + (i + 1) % AN, c = (j + 1) * AN + i, d = (j + 1) * AN + (i + 1) % AN;
    idx.push(a, b, c, b, d, c);   // faces (and normals) point up at the sky, so the sun shades every ridge and gully
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  // layer weights from height and steepness: meadow low, rock on steep faces and high up, snow in the high hollows
  const nor = g.attributes.normal.array, snowFrom = cfg.snowFrom ?? 900;
  for (let o = 0; o < V; o++) {
    const x = pos[o * 3], y = pos[o * 3 + 1], z = pos[o * 3 + 2], ny = nor[o * 3 + 1], n = fbm(x / 260, z / 260, 3, 19);
    let rock = 1;                                                                  // grey stone all over (the look that was liked)
    const n2 = fbm(x / 70, z / 70, 3, 29);
    let sn = Math.max(
      smooth(snowFrom - 60, snowFrom + 200, y + (n - 0.5) * 300 + (n2 - 0.5) * 160) * smooth(0.35, 0.6, ny + (n2 - 0.5) * 0.4),   // streaks on ledges and gullies
      smooth(snowFrom + 250, snowFrom + 450, y + (n2 - 0.5) * 140) * smooth(0.1, 0.3, ny));                                     // caps on the summits
    rock = Math.min(1, rock) * (1 - sn); const grass = Math.max(0, 1 - rock - sn);
    col.set([grass, 0, rock], o * 3); snow[o] = sn;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('snow', new THREE.BufferAttribute(snow, 1));
  const mesh = new THREE.Mesh(g, material);
  mesh.name = 'backdrop'; mesh.receiveShadow = false; mesh.castShadow = false;
  scene.add(mesh);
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
