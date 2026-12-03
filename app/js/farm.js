// farm.js — a patchwork of fields for farmland maps (map.farm). The same layout is drawn by the ground
// shader (terrainMaterial.js, FARM): keep fieldAt() and the GLSL copy in step.
//   crop 0 pasture · 1 wheat · 2 ploughed · 3 green rows · 4 hay (mown)
export const FARM_GLSL = /* glsl */`
uniform vec4 uFarm;   // (angle, field width, field length, warp)
// field coordinates: turned, gently warped, every other row shifted so it's never a grid
vec3 farmField(vec2 p) {
  float c = cos(uFarm.x), s = sin(uFarm.x);
  vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  q += uFarm.w * vec2(sin(q.y / 310.0 + 1.3), sin(q.x / 270.0 - 0.7));
  float row = floor(q.y / uFarm.z);
  q.x += mod(row, 2.0) * uFarm.y * 0.47;
  vec2 cell = vec2(floor(q.x / uFarm.y), row), loc = q - cell * uFarm.yz;
  float edge = min(min(loc.x, uFarm.y - loc.x), min(loc.y, uFarm.z - loc.y));
  bool ax = mod(cell.x + cell.y, 2.0) < 0.5;
  float along = ax ? loc.x : loc.y, across = ax ? loc.y : loc.x;   // which way the rows run, and the other way
  return vec3(edge, along, across);
}`;

const hash2 = (a, b) => { let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

export function makeFarm(cfg) {
  const ang = cfg.angle ?? 0.35, W = cfg.size?.[0] ?? 120, L = cfg.size?.[1] ?? 170, warp = cfg.warp ?? 40;
  const c = Math.cos(ang), s = Math.sin(ang);
  const mix = cfg.crops || [0.26, 0.22, 0.16, 0.18, 0.18];           // share of pasture, wheat, ploughed, rows, hay
  function fieldAt(x, z) {
    let qx = c * x - s * z, qy = s * x + c * z;
    const wx = warp * Math.sin(qy / 310 + 1.3), wy = warp * Math.sin(qx / 270 - 0.7);
    qx += wx; qy += wy;
    const row = Math.floor(qy / L);
    qx += (((row % 2) + 2) % 2) * W * 0.47;
    const col = Math.floor(qx / W), lx = qx - col * W, ly = qy - row * L;
    const dL = lx, dR = W - lx, dB = ly, dT = L - ly, edge = Math.min(dL, dR, dB, dT);
    // which edge is nearest, named so both fields that share it agree on its id
    let eid;
    if (edge === dL) eid = hash2(col * 2, row * 7 + 1);
    else if (edge === dR) eid = hash2((col + 1) * 2, row * 7 + 1);
    else if (edge === dB) eid = hash2(col * 5 + 3, row * 2);
    else eid = hash2(col * 5 + 3, (row + 1) * 2);
    let h = hash2(col, row), crop = 0;
    for (let k = 0, acc = 0; k < mix.length; k++) { acc += mix[k]; if (h < acc) { crop = k; break; } }
    return { crop, edge, eid, col, row };
  }
  return { fieldAt, uniform: [ang, W, L, warp], hedges: cfg.hedges ?? 0.72 };
}
