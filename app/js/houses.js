// houses.js — turns housegen.js output into Three.js meshes with the map's Poly Haven textures.
import * as THREE from 'three';
import { houseMeshes, HOUSE_MATS } from './housegen.js?v=122';

export function buildHouses({ scene, layout, map, lib, loadSlot, aniso }) {
  if (!layout.length) return;
  const tex = map.houseTextures || {};
  const M = houseMeshes(layout);
  const base = { stone: 0x7d7468, brick: 0x8a4a34, wood: 0x6b4a2e, thatch: 0x7a6a4c, ridge: 0x6f604a, glass: 0x1a2026 };
  for (const m of HOUSE_MATS) {
    const g = M[m]; if (!g.idx.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(g.nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(g.uv, 2));
    geo.setIndex(g.idx); geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({ color: base[m], roughness: m === 'glass' ? 0.12 : 0.95, metalness: m === 'glass' ? 0.3 : 0 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    scene.add(mesh);
    const entry = tex[m] && lib[tex[m]];
    if (!entry && (m === 'thatch' || m === 'ridge')) {               // no photo for the roof: draw thatch in code
      const t = thatchTexture(m === 'ridge'); t.anisotropy = aniso;
      if (m === 'ridge') { t.repeat.set(1 / 1.2, 1); t.wrapT = THREE.ClampToEdgeWrapping; } else t.repeat.set(1 / 2, 1 / 2);
      mat.map = t; mat.color.set(0xffffff); mat.needsUpdate = true;
    }
    if (!entry) continue;
    loadSlot(entry).then((got) => {
      const ridge = m === 'ridge';
      for (const t of [got.diff, got.nor, got.arm]) if (t) {
        t.anisotropy = aniso;
        if (ridge) { t.repeat.set(1 / entry.meters, 1); t.wrapT = THREE.ClampToEdgeWrapping; } // band: v already 0..1
        else t.repeat.set(1 / entry.meters, 1 / entry.meters);                                  // UVs are meters
        t.needsUpdate = true;
      }
      if (got.diff) { mat.map = got.diff; mat.color.set(0xffffff); }
      if (got.nor) mat.normalMap = got.nor;
      if (got.arm) { mat.roughnessMap = got.arm; mat.aoMap = got.arm; mat.roughness = 1; }
      mat.needsUpdate = true;
    });
  }
}

// reed thatch drawn on a canvas: thousands of short straws, darker courses every 35 cm, weathered patches
let THATCH = null;
function thatchTexture(ridge) {
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'); let seed = ridge ? 7 : 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillStyle = ridge ? '#5a4a33' : '#7d6844'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 9000; i++) {                       // straws, hanging down the slope
    const x = rnd() * S, y = rnd() * S, len = 10 + rnd() * 26, k = rnd();
    g.strokeStyle = k < 0.4 ? 'rgba(52,40,24,0.5)' : k < 0.8 ? 'rgba(150,126,80,0.45)' : 'rgba(186,160,104,0.4)';
    g.lineWidth = 0.8 + rnd() * 1.2; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - 0.5) * 3, y + len); g.stroke();
    if (y + len > S) { g.beginPath(); g.moveTo(x, y - S); g.lineTo(x, y - S + len); g.stroke(); }
  }
  for (let y = 0; y < S; y += S / 6) { g.fillStyle = 'rgba(40,30,18,0.28)'; g.fillRect(0, y, S, 4 + rnd() * 3); }   // courses
  for (let i = 0; i < 26; i++) {                         // weathering: greyer, mossy patches
    const x = rnd() * S, y = rnd() * S, r = 20 + rnd() * 50, grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, rnd() < 0.5 ? 'rgba(90,96,70,0.25)' : 'rgba(60,52,40,0.25)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
