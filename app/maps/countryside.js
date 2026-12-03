// maps/countryside.js — ROLLING COUNTRYSIDE: a ~10 km loop of short punchy rollers through
// farmland and pine woods, with a twisty inner section. No snow, gentle grades.
import { fbm, smooth, gauss } from '../js/noise.js?v=120';

export const COUNTRYSIDE = (() => {
  const world = {
    size: 3800, cells: 950, chunks: 10, ds: 1,
    roadHalf: 3,       // 6 m country road
    shoulder: 0,       // no gravel strip: grass meets the asphalt
    corridor: 30,
    maxGrade: 0.08,
    rockFrom: 9999,    // no bare-rock altitude band
    snowFrom: 9999,    // no snow
    trees: { count: 30000, treeLine: 9999, minH: 8, maxH: 17, woods: 0.56 },   // woods are fewer and thicker; the open land is fields
    verge: [3.1, 4.4], vergeStrength: 0.15, // just a hint of wear at the asphalt edge
    dirtPatches: 0.08,                       // almost no brown patches in the fields
    rockSlope: [0.45, 0.68],                 // rock only on true cliffs, so the hills around the farmland stay green
  };

  function naturalHeight(x, z) {
    let h = 70 * fbm(x / 720 + 11, z / 720 - 4, 5, 31);          // broad rolling hills
    h += 22 * fbm(x / 230, z / 230, 4, 33);                       // short rollers
    h -= 35 * gauss(x, z, 250, 150, 520);                         // a shallow central valley
    const r = Math.hypot(x, z);
    // irregular hills closing the horizon (warped + broken up, so no visible ring)
    const rw = r + 900 * (fbm(x / 650, z / 650, 3, 35) - 0.5);
    h += smooth(1450, 1850, rw) * (90 + 260 * fbm(x / 320 + 5, z / 320, 4, 36));
    return h;
  }

  // Loop control points (x, z). Edit these to redraw the route (keep the loop from crossing itself).
  const POINTS = [
    [-1250, -700], [-900, -1150], [-300, -1200], [200, -1000], [700, -1250], [1200, -1000], [1300, -450],
    [1000, -100], [1150, 350], [1250, 800], [850, 1200], [300, 1050], [-150, 1250], [-650, 1150],
    [-1100, 900], [-1250, 450], [-800, 300], [-400, 550], [0, 350], [200, -50], [-100, -400],
    [-600, -250], [-1000, -350],
  ];
  const cr = (p0, p1, p2, p3, t) => {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  };
  const P = POINTS.map(([x, z]) => [x * 0.85, z * 0.85]), M = P.length, K = 60;
  // the main loop's road, densely: control point i starts at pts[i * K]
  const LOOP = [];
  for (let i = 0; i < M; i++) {
    const a = P[(i - 1 + M) % M], b = P[i], c = P[(i + 1) % M], d = P[(i + 2) % M];
    for (let k = 0; k < K; k++) { const t = k / K; LOOP.push([cr(a[0], b[0], c[0], d[0], t), cr(a[1], b[1], c[1], d[1], t)]); }
  }
  function routePolyline() { return { pts: LOOP.slice(), hairpins: 0 }; }
  // part of the main loop's road, from control point i0 to i1 (going forward, wrapping)
  const along = (i0, i1) => { const out = []; for (let j = i0 * K; ; j++) { const jj = j % (M * K); out.push(LOOP[jj]); if (jj === (i1 % M) * K) break; } return out; };
  // a new road from the end of one stretch to the start of the next, through control points (smooth, joins in line)
  function link(from, via, to) {
    const C = [from[from.length - 3] || from[0], from[from.length - 1], ...via, to[0], to[2] || to[1]], out = [];
    for (let i = 1; i < C.length - 2; i++) for (let k = 1; k <= 40; k++) {
      const t = k / 40; if (i === C.length - 3 && k === 40) break;
      out.push([cr(C[i - 1][0], C[i][0], C[i + 1][0], C[i + 2][0], t), cr(C[i - 1][1], C[i][1], C[i + 1][1], C[i + 2][1], t)]);
    }
    return out;
  }
  const S = (x, z) => [x * 0.85, z * 0.85];
  // start the loop at a given point index (each route starts and finishes somewhere different)
  const startAt = (pts, k) => [...pts.slice(k), ...pts.slice(0, k)];
  // ORCHARD RING: the big outer loop, skipping the twisty middle: a new road down the west side closes it
  function orchardPolyline() {
    const a = along(0, 15), b = along(0, 1);
    const w = link(a, [S(-1330, 150), S(-1400, -250)], b);
    const pts = [...a, ...w];
    return { pts: startAt(pts, 8 * K + 20), hairpins: 0 };          // start/finish on the east side
  }
  // MILLRACE LOOP: the twisty middle and the south, then a new road straight up the middle of the valley
  function millracePolyline() {
    const a = along(15, 4), b = along(12, 15);
    const mid = link(a, [S(760, -700), S(560, -150), S(520, 420)], b);
    const pts = [...a, ...mid, ...b.slice(1, -1)];
    return { pts: startAt(pts, a.length + Math.floor(mid.length / 2)), hairpins: 0 };   // start/finish on the new middle road
  }

  // farmsteads beside the main loop's road: a farmhouse, with a barn beside it at most of them (fixed spots, so every route shares them)
  const HOUSES = [];
  [[70, 1], [190, -1], [300, 1], [420, -1], [560, 1], [700, 1], [820, -1], [930, 1], [1060, -1], [1180, 1], [1290, -1]].forEach(([i, side], n) => {
    const a = LOOP[i], b = LOOP[(i + 1) % LOOP.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, fx = (b[0] - a[0]) / l, fz = (b[1] - a[1]) / l;
    HOUSES.push({ at: [a[0], a[1], fx, fz], side, off: 17 + (n % 3) * 3, W: 6.6, L: 10 + (n % 3) * 1.5, Hw: 3.1, pitch: 46, chimneys: 1 + (n % 2), gable: n % 2 ? 'wood' : 'stone', jitter: (n % 5) * 3 - 6 });
    if (n % 4 !== 3) {   // the barn: longer, plainer, set back behind the house
      const g = LOOP[(i + 9) % LOOP.length], h2 = LOOP[(i + 10) % LOOP.length], l2 = Math.hypot(h2[0] - g[0], h2[1] - g[1]) || 1;
      HOUSES.push({ at: [g[0], g[1], (h2[0] - g[0]) / l2, (h2[1] - g[1]) / l2], side, off: 34, W: 8.5, L: 17, Hw: 3.8, pitch: 42, chimneys: 0, gable: 'wood', jitter: 90 + (n % 3) * 4 });
    }
  });
  const FARM = { angle: 0.35, size: [120, 170], warp: 40, radius: 1500 };   // patchwork of fields with hedgerows (js/farm.js)
  const LOOKS = {
    farm: FARM, houses: HOUSES, houseTextures: { stone: 'fort_wall', brick: 'fort_trim' },
    roadTint: 0x868c96,
    textures: { road: 'asphalt_02', grass: 'meadow', dirt: 'sparse_grass', rock: 'rocky_terrain_03' },
    tints: { grass: [0.9, 0.95, 0.9], dirt: [0.9, 1.0, 0.9], rock: [0.9, 1.06, 0.9] },
    detail: { texture: 'meadow', meters: 0.9, strength: 0.5 },
    sky: { color: 0xc6dbe8, fogNear: 220, fogFar: 4200, hdr: 'textures/sky/citrus_orchard_puresky_2k.hdr', exposure: 1.0, sunIntensity: 2.0, sunColor: 0xffe2c0, brightness: 0.42 },   // cinematic sunrise sky (Poly Haven Citrus Orchard)
  };
  const ORCHARD = { id: 'orchard', name: 'Orchard Ring', blurb: 'The long way round: the outer farm roads and a new western lane through the orchards.',
    climbs: [], world, naturalHeight, routePolyline: orchardPolyline, ...LOOKS };
  const MILLRACE = { id: 'millrace', name: 'Millrace Loop', blurb: 'The twisty middle, Church Hill, then the mill road straight up the valley.',
    climbs: [], world, naturalHeight, routePolyline: millracePolyline, ...LOOKS };
  MILLRACE.climbs = [{ name: 'Church Hill', from: 0.4901, to: 0.5536 }];   // same Church Hill as the main loop (shared road)

  return {
    orchard: ORCHARD, millrace: MILLRACE,
    id: 'countryside',
    name: 'Harvest Hills Loop',
    climbs: [
      { name: 'Church Hill', from: 0.8436, to: 0.8993 },
    ],
    blurb: 'Rolling farmland and pine woods: short punchy rollers and a twisty inner loop.',
    world: { ...world, trees: { ...world.trees, count: 30000 } },
    naturalHeight,
    routePolyline,
    farm: FARM, houses: HOUSES, houseTextures: { stone: 'fort_wall', brick: 'fort_trim' },
    roadTint: 0x868c96,   // darker, cooler tarmac
    textures: { road: 'asphalt_02', grass: 'meadow', dirt: 'sparse_grass', rock: 'rocky_terrain_03' },
    // farmland look: grass pushed toward summer green, fine real grass up close, any rock tinted to blend with the fields
    tints: { grass: [0.9, 0.95, 0.9], dirt: [0.9, 1.0, 0.9], rock: [0.9, 1.06, 0.9] },
    detail: { texture: 'meadow', meters: 0.9, strength: 0.5 },
    sky: { color: 0xc6dbe8, fogNear: 220, fogFar: 4200, hdr: 'textures/sky/citrus_orchard_puresky_2k.hdr', exposure: 1.0, sunIntensity: 2.0, sunColor: 0xffe2c0, brightness: 0.42 },
  };
})();
export const ORCHARD = COUNTRYSIDE.orchard, MILLRACE = COUNTRYSIDE.millrace;
COUNTRYSIDE.network = ORCHARD.network = MILLRACE.network = () => [COUNTRYSIDE, ORCHARD, MILLRACE];
