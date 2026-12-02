// world.js — map-independent world generation (no Three.js). A MAP object (see maps/) supplies:
//   world settings, naturalHeight(x, z) and routePolyline() -> { pts: [[x, z], ...], hairpins }.
// The ROUTE is the source of truth: road mesh, terrain carving, props and ride physics read it.
import { fbm, smooth, ridged } from './noise.js?v=118';
export { fbm, smooth };

function circularSmooth(arr, win) {
  const n = arr.length, out = new Float64Array(n), h = win >> 1;
  let s = 0;
  for (let k = -h; k <= h; k++) s += arr[(k + n) % n];
  for (let i = 0; i < n; i++) {
    out[i] = s / (2 * h + 1);
    s += arr[(i + h + 1) % n] - arr[(i - h + n) % n];
  }
  return out;
}
function resampleClosed(P, step) {
  const cum = [0];
  for (let i = 1; i <= P.length; i++) { const a = P[i - 1], b = P[i % P.length]; cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const length = cum[cum.length - 1], n = Math.floor(length / step), ds = length / n;
  const x = new Float64Array(n), z = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const d = i * ds;
    while (cum[j + 1] < d) j++;
    const t = (d - cum[j]) / (cum[j + 1] - cum[j] || 1), a = P[j], b = P[(j + 1) % P.length];
    x[i] = a[0] + (b[0] - a[0]) * t; z[i] = a[1] + (b[1] - a[1]) * t;
  }
  return { x, z, n, ds, length };
}

// Nearest-point lookup over a route's samples (for joining roads that share tarmac).
export function routeIndex(R, CELL = 20) {
  const grid = new Map(), key = (cx, cz) => cx * 100003 + cz;
  for (let i = 0; i < R.n; i++) { const k = key(Math.floor(R.x[i] / CELL), Math.floor(R.z[i] / CELL)); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
  return (x, z, maxD) => {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL); let best = -1, bd = maxD * maxD;
    for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
      const l = grid.get(key(cx + ox, cz + oz)); if (!l) continue;
      for (const i of l) { const d = (R.x[i] - x) ** 2 + (R.z[i] - z) ** 2; if (d < bd) { bd = d; best = i; } }
    }
    return best;
  };
}

// locks: routes already built in the same world. Where this route runs on the same road as one of them, it takes
// that road's heights exactly, so shared tarmac is one road (the rest of this route ramps in and out of it).
export function buildRoute(map, locks = []) {
  const W = map.world, naturalHeight = map.naturalHeight;
  const poly = map.routePolyline();
  // 1. resample at 2 m, round off corners (leg -> hairpin joins), resample at ds
  let r = resampleClosed(poly.pts, 2);
  let sx = r.x, sz = r.z;
  for (let p = 0; p < 3; p++) { sx = circularSmooth(sx, 9); sz = circularSmooth(sz, 9); }
  const pts = Array.from(sx, (v, i) => [v, sz[i]]);
  r = resampleClosed(pts, W.ds);
  const { n, ds, length } = r, x = new Float32Array(r.x), z = new Float32Array(r.z);
  // 2. elevation: follow the land, smoothed, gradient-limited, smoothed again
  let y = new Float64Array(n);
  if (map.elevation) {
    // designed profile: follow it exactly, only rounding the corners between segments
    for (let i = 0; i < n; i++) y[i] = map.elevation(i / n);
    y = circularSmooth(y, Math.round(30 / ds) | 1);
  } else {
    for (let i = 0; i < n; i++) y[i] = naturalHeight(x[i], z[i]);
    y = circularSmooth(y, Math.round(120 / ds) | 1);
  }
  // fixed heights: shared road with routes already built, and bridge decks (straight between the two rims)
  const fixed = new Float64Array(n).fill(NaN), shared = new Uint8Array(n), bridge = new Uint8Array(n);
  for (const L of locks) {
    const near = routeIndex(L);
    for (let i = 0; i < n; i++) { const j = near(x[i], z[i], 2.5); if (j >= 0) { fixed[i] = L.y[j]; shared[i] = 1; } }
  }
  for (const b of map.bridges || []) {
    const bx = b.x2 - b.x1, bz = b.z2 - b.z1, bl2 = bx * bx + bz * bz;
    const on = []; for (let i = 0; i < n; i++) {
      const t = ((x[i] - b.x1) * bx + (z[i] - b.z1) * bz) / bl2, d = Math.hypot(x[i] - b.x1 - bx * t, z[i] - b.z1 - bz * t);
      if (t >= 0 && t <= 1 && d < 6) on.push([i, t]);
    }
    if (on.length < 2) continue;
    // deck heights: the road's own (smoothed) height at the two ends, so it runs straight onto the bridge
    let ia = on[0][0], ib = on[0][0], ta = 2, tb = -1;
    for (const [i, t] of on) { if (t < ta) { ta = t; ia = i; } if (t > tb) { tb = t; ib = i; } }
    const ya = b.y1 ?? y[ia], yb = b.y2 ?? y[ib];
    for (const [i, t] of on) { fixed[i] = ya + (yb - ya) * (t - ta) / Math.max(1e-6, tb - ta); bridge[i] = 1; }
  }
  const step = W.maxGrade * ds, isFixed = (i) => fixed[i] === fixed[i];
  for (let i = 0; i < n; i++) if (isFixed(i)) y[i] = fixed[i];
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 0; i < n; i++) { if (isFixed(i)) continue; const p = y[(i - 1 + n) % n]; y[i] = Math.min(p + step, Math.max(p - step, y[i])); }
    for (let i = n - 1; i >= 0; i--) { if (isFixed(i)) continue; const p = y[(i + 1) % n]; y[i] = Math.min(p + step, Math.max(p - step, y[i])); }
  }
  y = circularSmooth(y, Math.round((map.elevation ? 20 : 60) / ds) | 1);
  for (let i = 0; i < n; i++) if (isFixed(i)) y[i] = fixed[i];
  if (locks.length || (map.bridges || []).length) {   // ease the joins: re-smooth only the free road
    for (let pass = 0; pass < 3; pass++) {
      const s = circularSmooth(y, Math.round(30 / ds) | 1);
      for (let i = 0; i < n; i++) if (!isFixed(i)) y[i] = s[i];
    }
    for (let pass = 0; pass < 4; pass++) {   // and keep every slope under the limit after all that
      for (let i = 0; i < n; i++) { if (isFixed(i)) continue; const p = y[(i - 1 + n) % n]; y[i] = Math.min(p + step, Math.max(p - step, y[i])); }
      for (let i = n - 1; i >= 0; i--) { if (isFixed(i)) continue; const p = y[(i + 1) % n]; y[i] = Math.min(p + step, Math.max(p - step, y[i])); }
    }
  }
  // 3. tangents + grade
  const fx = new Float32Array(n), fz = new Float32Array(n), grade = new Float32Array(n), yy = new Float32Array(y);
  let ascent = 0;
  for (let i = 0; i < n; i++) {
    const a = (i - 1 + n) % n, b = (i + 1) % n;
    const dx = x[b] - x[a], dz = z[b] - z[a], l = Math.hypot(dx, dz);
    fx[i] = dx / l; fz[i] = dz / l;
    grade[i] = (y[b] - y[a]) / (2 * ds);
    ascent += Math.max(0, y[(i + 1) % n] - y[i]);
  }
  return { n, ds, length, x, y: yy, z, fx, fz, grade, ascent, hairpins: poly.hairpins, shared, bridge };
}

// Sample the route at any distance (wraps around the loop).
export function sampleRoute(R, dist) {
  const d = ((dist % R.length) + R.length) % R.length;
  const f = d / R.ds, i = Math.floor(f) % R.n, k = (i + 1) % R.n, t = f - Math.floor(f);
  const L = (a) => a[i] + (a[k] - a[i]) * t;
  const fx = L(R.fx), fz = L(R.fz), l = Math.hypot(fx, fz);
  return { d, x: L(R.x), y: L(R.y), z: L(R.z), fx: fx / l, fz: fz / l, grade: L(R.grade) };
}

// ---------- terrain ----------
export function buildTerrain(Rs, map) {
  if (!Array.isArray(Rs)) Rs = [Rs];
  const W = map.world, naturalHeight = map.naturalHeight;
  const N = W.cells + 1, sp = W.size / W.cells, half = W.size / 2;
  const height = new Float32Array(N * N), dist = new Float32Array(N * N);

  const CELL = 36, grid = new Map(), key = (cx, cz) => cx * 100000 + cz;
  Rs.forEach((R, ri) => { for (let i = 0; i < R.n; i += 2) {
    const k = key(Math.floor(R.x[i] / CELL), Math.floor(R.z[i] / CELL));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(ri * 1e7 + i);
  } });
  // flat road bed: ground sits just under the asphalt out to `inner`, then blends back to the land
  const inner = W.roadHalf + W.shoulder + (W.roadBedExtra ?? 1.0), drop = W.roadBedDrop ?? 0.08;
  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const px = -half + ix * sp, pz = -half + iz * sp, idx = iz * N + ix;
      const nat = naturalHeight(px, pz);
      // Inverse-distance blend of every road segment in range, so terrain between
      // stacked hairpin legs at different heights stays continuous (no steps).
      let best = 1e9, wsum = 0, ysum = 0;
      const cx = Math.floor(px / CELL), cz = Math.floor(pz / CELL);
      let lowRoad = 1e9;
      for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
        const list = grid.get(key(cx + ox, cz + oz));
        if (!list) continue;
        for (const code of list) {
          const R = Rs[Math.floor(code / 1e7)], i = code % 1e7;
          const k = (i + 2) % R.n;
          const ax = R.x[i], az = R.z[i], bx = R.x[k] - ax, bz = R.z[k] - az;
          let t = ((px - ax) * bx + (pz - az) * bz) / (bx * bx + bz * bz);
          t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(px - ax - bx * t, pz - az - bz * t);
          if (d >= W.corridor) continue;
          if (R.bridge && R.bridge[i] && R.bridge[k]) { if (d < best) best = d; continue; }   // under a bridge: leave the canyon as it is
          const ry = R.y[i] + (R.y[k] - R.y[i]) * t - drop;
          const w = 1 / (Math.max(d - inner, 0) + 0.3) ** 4;
          wsum += w; ysum += w * ry;
          if (d < best) best = d;
          if (d < W.roadHalf + sp * 1.1 && ry < lowRoad) lowRoad = ry;   // ground under/beside the tarmac never pokes through it
        }
      }
      dist[idx] = best;
      if (wsum > 0) {
        const cover = 1 - smooth(inner, W.corridor, best);
        height[idx] = nat + (ysum / wsum - nat) * cover;
        if (lowRoad < 1e8 && height[idx] > lowRoad - 0.1) height[idx] = lowRoad - 0.1;
      } else height[idx] = nat;
    }
  }
  // normals + splat weights (grass, dirt, rock, snow)
  const normal = new Float32Array(N * N * 3), splat = new Float32Array(N * N * 4);
  const Hg = (ix, iz) => height[Math.min(N - 1, Math.max(0, iz)) * N + Math.min(N - 1, Math.max(0, ix))];
  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
    const idx = iz * N + ix;
    let nx = -(Hg(ix + 1, iz) - Hg(ix - 1, iz)) / (2 * sp), nz = -(Hg(ix, iz + 1) - Hg(ix, iz - 1)) / (2 * sp), ny = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    normal.set([nx, ny, nz], idx * 3);
    const px = -half + ix * sp, pz = -half + iz * sp, h = height[idx], slope = 1 - ny;
    const n1 = fbm(px / 45, pz / 45, 3, 3), n2 = fbm(px / 90, pz / 90, 3, 5);
    const sl = W.snowLineAt ? W.snowLineAt(px, pz) : W.snowFrom;     // some worlds bring the snow down in places
    let snow = smooth(sl, sl + 90, h + 70 * (n1 - 0.5)) * (1 - smooth(0.28, 0.45, slope));
    const rs = W.rockSlope || [0.2, 0.38];
    let rock = Math.max(smooth(rs[0], rs[1], slope), smooth(W.rockFrom, W.rockFrom + 140, h + 60 * (n2 - 0.5)));
    rock = Math.min(1, rock) * (1 - snow);
    const vg = W.verge || [W.roadHalf + 0.1, W.roadHalf + 1.8], vs = W.vergeStrength ?? 0.6, dp = W.dirtPatches === undefined ? 0.8 : W.dirtPatches;
    let dirt = Math.min(1, vs * (1 - smooth(vg[0], vg[1], dist[idx])) + dp * smooth(0.62, 0.76, n2));
    dirt *= (1 - snow) * (1 - rock);
    splat.set([Math.max(0, 1 - snow - rock - dirt), dirt, rock, snow], idx * 4);
  }
  return { N, sp, half, height, dist, normal, splat };
}

// Bilinear height lookup (for props, camera, etc.)
export function heightAt(T, x, z) {
  const fx = (x + T.half) / T.sp, fz = (z + T.half) / T.sp;
  const ix = Math.max(0, Math.min(T.N - 2, Math.floor(fx))), iz = Math.max(0, Math.min(T.N - 2, Math.floor(fz)));
  const tx = fx - ix, tz = fz - iz, h = T.height, N = T.N;
  const a = h[iz * N + ix], b = h[iz * N + ix + 1], c = h[(iz + 1) * N + ix], d = h[(iz + 1) * N + ix + 1];
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
}
export function gridIndex(T, x, z) {
  const ix = Math.max(0, Math.min(T.N - 1, Math.round((x + T.half) / T.sp)));
  const iz = Math.max(0, Math.min(T.N - 1, Math.round((z + T.half) / T.sp)));
  return iz * T.N + ix;
}

// Every route of a world, built in order: later routes take the heights of earlier ones where they share road.
// Worlds with several routes (map.network) then have their ground shaped to the roads: near a road the land can
// rise or fall away from it only at a natural-looking slope, so no road runs on a long embankment or in a slot
// cut into a cliff. The routes are then built again on that ground.
const carvedCache = new WeakMap();
export function buildNetwork(routes) {
  const first = () => { const out = []; for (const m of routes) out.push(buildRoute(m, out.slice())); return out; };
  if (routes.length < 2) return first();
  const key = routes[0];
  let c = carvedCache.get(key);
  if (!c) {
    const raw = first(), nat = routes[0].naturalHeight, W = routes[0].world;
    const carve = makeCarve(raw, W.size, nat, W.rugged);
    const maps = routes.map((m) => ({ ...m, naturalHeight: carve }));
    const out = []; for (const m of maps) out.push(buildRoute(m, out.slice()));
    c = { out, carve }; carvedCache.set(key, c);
  }
  return c.out;
}
export function carvedHeight(map) {        // the shaped ground for a map that is part of a network (or its own)
  const net = map.network ? map.network() : [map];
  if (net.length < 2) return map.naturalHeight;
  buildNetwork(net); return carvedCache.get(net[0]).carve;
}
// cones of allowed height around every road sample, rasterised on a 10 m grid: up = 0.5 m per m, down = 0.4 m per m
function makeCarve(routes, size, nat, rugged) {
  const G = 10, N = Math.ceil(size / G) + 1, half = size / 2, UP = 0.45, DN = 0.4, R0 = 16, RMAX = 760, RDN = 320;
  const U = new Float32Array(N * N).fill(1e9), L = new Float32Array(N * N).fill(-1e9), D = new Float32Array(N * N).fill(RMAX);
  if (rugged) for (const R of routes) for (let i = 0; i < R.n; i += 6) {   // distance to the nearest road (any route)
    const x = R.x[i], z = R.z[i];
    const i0 = Math.max(0, Math.floor((x - RMAX + half) / G)), i1 = Math.min(N - 1, Math.ceil((x + RMAX + half) / G));
    const j0 = Math.max(0, Math.floor((z - RMAX + half) / G)), j1 = Math.min(N - 1, Math.ceil((z + RMAX + half) / G));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) { const d = Math.hypot(-half + k * G - x, -half + j * G - z), o = j * N + k; if (d < D[o]) D[o] = d; }
  }
  for (const R of routes.slice(1)) {      // the first (original) route keeps its ground exactly; the newer ones shape theirs
   const nearBridge = new Uint8Array(R.n), pad = Math.round(170 / R.ds);   // the canyon under (and beside) a bridge stays
   if (R.bridge) for (let i = 0; i < R.n; i++) if (R.bridge[i]) for (let k = -pad; k <= pad; k++) nearBridge[(i + k + R.n) % R.n] = 1;
   for (let i = 0; i < R.n; i += 6) {
    if (nearBridge[i]) continue;
    const x = R.x[i], z = R.z[i], y = R.y[i] - 0.3;
    const i0 = Math.max(0, Math.floor((x - RMAX + half) / G)), i1 = Math.min(N - 1, Math.ceil((x + RMAX + half) / G));
    const j0 = Math.max(0, Math.floor((z - RMAX + half) / G)), j1 = Math.min(N - 1, Math.ceil((z + RMAX + half) / G));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
      const d = Math.hypot(-half + k * G - x, -half + j * G - z); if (d > RMAX) continue;
      const e = Math.max(0, d - R0), o = j * N + k;
      const u = y + UP * e + 0.0016 * e * e;                       // slopes steepen gradually away from the road: no wall where it ends
      if (u < U[o]) U[o] = u;
      if (d < RDN) { const l = y - DN * e; if (l > L[o]) L[o] = l; }
    }
   }
  }
  const at = (A, x, z) => {
    const fx = (x + half) / G, fz = (z + half) / G, k = Math.max(0, Math.min(N - 2, Math.floor(fx))), j = Math.max(0, Math.min(N - 2, Math.floor(fz)));
    const tx = Math.min(1, Math.max(0, fx - k)), tz = Math.min(1, Math.max(0, fz - j)), o = j * N + k;
    return (A[o] * (1 - tx) + A[o + 1] * tx) * (1 - tz) + (A[o + N] * (1 - tx) + A[o + N + 1] * tx) * tz;
  };
  // rugged worlds: away from the roads the mountains get rock layers (ledges and steps), jagged crests and gullies,
  // so they read as real Alpine faces. Ledges catch snow up high and grass lower down.
  const rug = (x, z, h) => {
    const far = smooth(80, 260, at(D, x, z)), up = smooth(rugged.base, rugged.base + 200, h);
    const k = far * up; if (k <= 0) return h;
    const tilt = 35 * fbm(x / 700, z / 700, 2, 91) + 0.04 * x - 0.03 * z;        // layers dip gently across the range
    const step = rugged.step, f = (h + tilt) / step, fl = Math.floor(f), fr = f - fl;
    const terr = (fl + smooth(0.45, 1.0, fr)) * step - tilt;                      // flat ledge, then a steep step
    let out = h + (terr - h) * 0.9 * k;
    out += k * (rugged.jag * (ridged(x / 240, z / 240, 4, 93) - 0.45) + 0.45 * rugged.jag * (fbm(x / 70, z / 70, 3, 94) - 0.5));
    return out;
  };
  return (x, z) => {
    let h = nat(x, z);
    const u = at(U, x, z); if (u < 5e8 && h > u) h = u;
    const l = at(L, x, z); if (l > -5e8 && h < l) h = l;
    if (rugged) h = rug(x, z, h);           // after shaping, so the slopes above the roads get rock layers too
    return h;
  };
}
// The world for one route: its own road, the other roads of its world (if it shares a landscape with them), and the
// ground carved for all of them. map.network = the list of routes that share this landscape (first one first).
export function buildWorld(map) {
  const net = map.network ? map.network() : [map];
  const all = buildNetwork(net), me = net.indexOf(map);
  const route = all[me < 0 ? 0 : me], others = all.filter((r, i) => i !== me);
  const terrain = buildTerrain(all, { ...map, naturalHeight: carvedHeight(map) });
  return { route, terrain, others };
}
