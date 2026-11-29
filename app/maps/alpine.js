// maps/alpine.js — MOUNTAIN MAP: valley start -> hairpin climb up the south face -> balcony road
// along the contour near the top -> faster hairpin descent -> valley road home.
import { hash, fbm, ridged, smooth, gauss } from '../js/noise.js?v=108';

export const ALPINE = (() => {
  const world = {
    size: 6600,        // terrain is size x size meters, centered on 0,0 (Ironpeak in the middle, the Glacier range east)
    cells: 1320,       // grid cells per side (5 m spacing)
    chunks: 12,        // terrain split into chunks x chunks meshes
    ds: 1,             // route sample spacing (m)
    roadHalf: 2.5,     // half road width (m) -> 5 m road, like a French col road
    shoulder: 0,       // no gravel strip: grass meets the asphalt
    corridor: 34,      // distance over which terrain blends back to natural (m)
    maxGrade: 0.12,    // steepest grade allowed anywhere on the route
    rockFrom: 520,     // bare rock starts here (m)
    snowFrom: 690,     // snow starts here (m)
    dirtPatches: 0.15, // few gravel patches out on the slopes (they showed a fine repeat from a distance)
  };

  // The climb: tweak these to change the character of the mountain road.
  const CLIMB = {
    up:   { xL: -1150, xR: -480, z0: -1100, grade: 0.058, radius: 16 }, // the big climb (west)
    down: { xL: 480,  xR: 1150, z0: -1100, grade: 0.072, radius: 16 },  // the descent (east)
    topHeight: 560,    // where the hairpins stop and the balcony road starts (m)
    valleyZ: -1290,    // valley road line
  };
  // Natural landscape before the road is carved in.
  function massif(x, z, scale, seed) {
    // domain-warped fbm for the big shapes + ridged detail for crests
    const wx = 0.9 * fbm(x / (scale * 1.6), z / (scale * 1.6), 3, seed + 40), wz = 0.9 * fbm(x / (scale * 1.6) + 7, z / (scale * 1.6), 3, seed + 41);
    const m = fbm(x / scale + wx, z / scale + wz, 5, seed);
    const r = ridged(x / (scale * 0.55) + wz, z / (scale * 0.55) + wx, 3, seed + 3);
    return smooth(0.3, 0.78, m) * (0.55 + 0.45 * r);
  }
  function naturalHeight(x, z) {
    // south face: valley floor (z < -1050) rising to a crest around z = 400
    const t = (z + 1050) / 1450, lin = Math.min(1, Math.max(0, t));
    const north = smooth(330, 800, z + 900 * (fbm(x / 600, 3.3, 3, 50) - 0.5));        // wavy crest line
    let h = 640 * (0.6 * lin + 0.4 * smooth(0, 1, t));
    h += 12 * fbm(x / 260, z / 260, 4, 1);
    h += 70 * (fbm(x / 380, z / 520, 4, 11) - 0.5) * lin * (1 - north);   // spurs and gullies on the face
    // high peaks behind the crest
    h += north * (140 + 820 * massif(x, z, 850, 4));
    h += 300 * gauss(x, z, -700, 950, 450) + 280 * gauss(x, z, 720, 1000, 420);
    // walls closing the valley (south) and the sides (west; the east side opens into the Glacier range)
    const east = smooth(1350, 1800, x);
    h += smooth(-1700, -2050, z + 650 * (fbm(x / 520, 9.1, 3, 51) - 0.5)) * (180 + 420 * massif(x + 3000, z, 500, 9));
    h += (1 - east) * smooth(1330, 1780, Math.abs(x) + 1000 * (fbm(z / 520, 4.7 + Math.sign(x), 3, 52) - 0.5)) * (200 + 450 * massif(x, z + 3000, 520, 12));
    if (east > 0) h = h * (1 - east) + glacier(x, z) * east;
    return h;
  }
  // GLACIER RANGE (east): two valleys running north side by side (A: x~2150, B: x~2850), split by a ridge, both
  // ending in one high cirque that climbs to a snowy pass (~820 m) under big peaks. A canyon cuts across valley A.
  const GA = 2150, GB = 2850, GORGE_Z = 300;
  function glacier(x, z) {
    const floor = 25 + 255 * smooth(-1300, 1750, z) + 12 * fbm(x / 200, z / 200, 3, 61);
    const cirque = 640 * smooth(1700, 3000, z);                                   // headwall up to the pass
    const fromAxis = Math.min(Math.abs(x - GA), Math.abs(x - GB)) / 230;
    const sides = Math.min(1.6, fromAxis * fromAxis) * (1 - smooth(1150, 1650, z)) * smooth(-1500, -1000, z); // valley sides (fade out in the cirque and onto the plain in the south)
    let h = floor + cirque + sides * (260 + 700 * massif(x, z, 600, 21));
    h += smooth(2950, 3250, z) * (300 + 900 * massif(x, z, 700, 22));              // peaks behind the pass
    h += smooth(3000, 3250, x) * (400 + 800 * massif(x, z, 600, 23));              // outer wall (east)
    h += smooth(-1550, -1850, z) * (150 + 400 * massif(x, z, 500, 24));            // south wall
    h += 18 * (fbm(x / 120, z / 120, 3, 25) - 0.5);
    // the canyon across valley A (the road crosses it on a bridge)
    const gz = Math.abs(z - GORGE_Z - 8 * Math.sin(x / 45));
    h -= 85 * (1 - smooth(16, 38, gz)) * smooth(1880, 1990, x) * (1 - smooth(2360, 2470, x));
    return h;
  }

  // ---------- route construction ----------
  const H = naturalHeight;
  // distance up the slope (dz) so that a leg from (xa,za) to (xb, za+dz) climbs at `grade`
  function legDz(xa, za, xb, grade) {
    let lo = 2, hi = 800;
    for (let k = 0; k < 40; k++) {
      const m = (lo + hi) / 2, len = Math.hypot(xb - xa, m), rise = H(xb, za + m) - H(xa, za);
      if (rise > grade * len) hi = m; else lo = m;
    }
    return (lo + hi) / 2;
  }
  function arc(pts, xb, zEnd, out, r) { // 180° hairpin bulging out past the leg end
    const zc = zEnd + r;
    for (let k = 1; k <= 14; k++) { const th = -Math.PI / 2 + (Math.PI * k) / 14; pts.push([xb + out * r * Math.cos(th), zc + r * Math.sin(th)]); }
    return zEnd + 2 * r;
  }
  // Hairpin ladder generated bottom -> top. lastOut = heading (+1 east / -1 west) wanted at the top.
  function ladder({ xL, xR, z0, grade, radius }, startLeft, topY, lastOut) {
    const pts = []; let x = startLeft ? xL : xR, z = z0, hairpins = 0;
    pts.push([x, z]);
    let goRight = startLeft;
    for (let guard = 0; guard < 60; guard++) {
      // hairpins don't line up in a column: jitter each end by up to ±90 m
      const jit = 180 * (hash(guard, xL | 0, 77) - 0.5);
      const xb = (goRight ? xR : xL) + jit, out = goRight ? 1 : -1, dz = legDz(x, z, xb, grade), zEnd = z + dz;
      const bow = 12 + 26 * hash(guard, 5, 91);           // legs curve instead of running ruler-straight
      const n = Math.ceil(Math.hypot(xb - x, dz) / 20);
      for (let i = 1; i <= n; i++) { const t = i / n; pts.push([x + (xb - x) * t, z + dz * t + bow * Math.sin(Math.PI * t)]); }
      if (H(xb, zEnd) >= topY) {
        let zTop = zEnd;
        if (out !== lastOut) { zTop = arc(pts, xb, zEnd, out, radius); hairpins++; }
        return { pts, top: [xb, zTop], hairpins };
      }
      z = arc(pts, xb, zEnd, out, radius); hairpins++; x = xb; goRight = !goRight;
    }
    throw new Error('ladder did not reach the top');
  }
  // z where the natural height equals y at a given x (the slope rises with z)
  function contourZ(x, y) {
    let lo = -1050, hi = 700;
    for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (H(x, m) < y) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }

  function routePolyline(C = CLIMB) {
    const up = ladder(C.up, true, C.topHeight, +1);       // climb: arrive at the top heading east
    const dn = ladder(C.down, false, C.topHeight, -1);    // descent built as a climb, then reversed
    const down = dn.pts.slice().reverse();
    const [ax, az] = up.top, [bx, bz] = dn.top, ha = H(ax, az), hb = H(bx, bz);
    const traverse = [];
    const steps = Math.ceil((bx - ax) / 25);
    for (let i = 1; i < steps; i++) {               // balcony road following the contour
      const x = ax + ((bx - ax) * i) / steps, y = ha + (hb - ha) * (i / steps);
      traverse.push([x, contourZ(x, y)]);
    }
    const V = C.valleyZ, wig = (x) => 18 * Math.sin(x / 140) + 10 * Math.sin(x / 61 + 1);
    const valleyWest = [], valleyEast = [];
    for (let x = 0; x >= -1000; x -= 25) valleyWest.push([x, V + wig(x)]);
    valleyWest.push([-1100, V + 20], [-1170, V + 70], [-1200, V + 120], [-1170, -1140]);
    valleyEast.push([1170, -1140], [1200, V + 120], [1170, V + 70], [1100, V + 20]);
    for (let x = 1000; x > 0; x -= 25) valleyEast.push([x, V + wig(x)]);
    return {
      pts: [...valleyWest, ...up.pts, ...traverse, ...down, ...valleyEast],
      hairpins: up.hairpins + dn.hairpins, climbHairpins: up.hairpins,
    };
  }


  // ---------- GLACIER PASS (second route in this world) ----------
  // Starts on the valley road east of the Ironpeak start, heads east into the Glacier range, up valley A (over the
  // canyon bridge), hairpins up the cirque into the snow, over the pass, down valley B and home along the south road.
  const GLACIER_BRIDGE = { x1: GA, z1: GORGE_Z - 64, x2: GA, z2: GORGE_Z + 64, y1: 0, y2: 0 };
  GLACIER_BRIDGE.y1 = GLACIER_BRIDGE.y2 = (naturalHeight(GA, GORGE_Z - 74) + naturalHeight(GA, GORGE_Z + 74)) / 2 + 1;   // a level deck between the two rims
  function glacierPolyline() {
    const V = CLIMB.valleyZ, wig = (x) => 18 * Math.sin(x / 140) + 10 * Math.sin(x / 61 + 1), pts = [];
    for (let x = 300; x <= 1250; x += 25) pts.push([x, V + wig(x)]);                         // valley road (shared with Ironpeak)
    pts.push([1420, -1292], [1600, -1286], [1780, -1266], [1930, -1228], [2040, -1172], [2110, -1100]);
    const ax = (z) => GA + 45 * Math.sin(z / 180) * smooth(40, 140, Math.abs(z - GORGE_Z));    // straight across the canyon
    for (let z = -1040; z <= 1680; z += 20) pts.push([ax(z), z]);                             // up valley A
    const xa = ax(1680);
    const up = ladder({ xL: 1940, xR: 2440, z0: 1700, grade: 0.07, radius: 15 }, false, 840, +1);
    pts.push([(xa + 2440) / 2, 1692], ...up.pts);
    const dn = ladder({ xL: 2620, xR: 3020, z0: 1700, grade: 0.08, radius: 15 }, true, 840, -1);
    const [tx, tz] = up.top, [bx, bz] = dn.top;
    for (let k = 1; k < 8; k++) { const t = k / 8; pts.push([tx + (bx - tx) * t, tz + (bz - tz) * t + 25 * Math.sin(Math.PI * t)]); }   // over the pass
    pts.push(...dn.pts.slice().reverse());
    const bxStart = dn.pts[0][0];
    for (let z = 1680; z >= -1300; z -= 20) pts.push([GB + (bxStart - GB) * smooth(1400, 1680, z) + 40 * Math.sin(z / 210 + 1), z]);   // down valley B
    pts.push([GB - 20, -1390], [GB - 90, -1470], [GB - 200, -1530]);
    for (let x = GB - 300; x >= 450; x -= 25) pts.push([x, -1565 + 14 * Math.sin(x / 170) + 8 * Math.sin(x / 73)]);   // south road home
    pts.push([330, -1555], [230, -1520], [170, -1460], [175, -1395], [215, -1345], [262, V + wig(262)]);
    return { pts, hairpins: up.hairpins + dn.hairpins };
  }
  const GLACIER = {
    id: 'glacier',
    name: 'Glacier Pass',
    blurb: 'Into the high Glacier range: over the canyon bridge, hairpins up into the snow, over the pass and home.',
    climbs: [
      { name: 'Glacier Pass', from: 0.0833, to: 0.4837 },      // 9.3 km, ~800 m: up valley A and the cirque to the pass
      { name: 'Cirque Hairpins', from: 0.2076, to: 0.4837 },   // the hairpins into the snow on their own
    ],
    world: { ...world, trees: { count: 30000, treeLine: 470, minH: 7, maxH: 16 } },
    naturalHeight,
    routePolyline: glacierPolyline,
    bridges: [GLACIER_BRIDGE],
    snowBanks: true,
    roadTint: 0x868c96,
    textures: { road: 'asphalt_02', grass: 'meadow', dirt: 'sparse_grass', rock: 'rocks_ground_04' },
    detail: { texture: 'meadow', meters: 0.9, strength: 0.5 },
    tints: { grass: [0.9, 0.95, 0.9], dirt: [0.92, 1.0, 0.9], rock: [0.74, 0.74, 0.77] },
    sky: { color: 0xc4d9e6, fogNear: 220, fogFar: 4600, hdr: 'textures/sky/citrus_orchard_puresky_2k.hdr', exposure: 1.0, sunIntensity: 2.0, sunColor: 0xffe2c0, brightness: 0.42 },
  };

  return {
    id: 'alpine',
    name: 'Ironpeak Ascent',
    blurb: 'One brutal mountain: 7.7 km and 600 m of hairpins to the summit, then a fast descent.',
    // KOM climbs: [from, to] as fractions of the lap (summit = finish of the KOM)
    climbs: [
      { name: 'Ironpeak Summit', from: 0.0773, to: 0.4945 },     // the whole climb: 7.7 km, ~600 m
      { name: 'The Switchbacks', from: 0.0773, to: 0.2253 },       // the lower hairpins on their own
    ],
    world: { ...world, cells: world.cells, trees: { count: 30000, treeLine: 470, minH: 7, maxH: 16 } },
    naturalHeight,
    bridges: [GLACIER_BRIDGE],   // (the other route's bridge: the ground under it is left as a canyon)
    routePolyline: () => routePolyline(),
    roadTint: 0x868c96,   // darker, cooler tarmac
    textures: { road: 'asphalt_02', grass: 'meadow', dirt: 'sparse_grass', rock: 'rocks_ground_04' },
    detail: { texture: 'meadow', meters: 0.9, strength: 0.5 },
    tints: { grass: [0.9, 0.95, 0.9], dirt: [0.92, 1.0, 0.9], rock: [0.74, 0.74, 0.77] },   // rock a touch darker so the faces read as grey stone, not glare
    sky: {
      color: 0xc4d9e6, fogNear: 220, fogFar: 4600,   // misty peaks
      hdr: 'textures/sky/citrus_orchard_puresky_2k.hdr',   // same Citrus Orchard sky as the race course
      exposure: 1.0, sunIntensity: 2.0, sunColor: 0xffe2c0,
      brightness: 0.42,
    },
    glacier: GLACIER,
  };
})();
export const GLACIER = ALPINE.glacier;
ALPINE.network = GLACIER.network = () => [ALPINE, GLACIER];   // one landscape, shared roads
