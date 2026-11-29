// rocks.js — boulders and stones scattered through the fields (small clusters, half sunk into the ground).
// One lumpy rock shape, drawn many times (instanced) with different sizes, squashes and turns, so no two look alike.
import * as THREE from 'three';
import { heightAt, gridIndex, fbm } from './world.js?v=104';

function rockGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 2), p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = 0.78 + 0.22 * Math.sin(v.x * 3.1 + 1.3) * Math.cos(v.z * 2.7 - 0.4) + 0.12 * Math.sin(v.y * 5.3 + v.x * 4.1);
    v.multiplyScalar(n); if (v.y < 0) v.y *= 0.55;                     // flatter underneath
    p.setXYZ(i, v.x, v.y * 0.72, v.z);
  }
  g.computeVertexNormals();
  return g;
}

export function makeRocks({ scene, T, R, world, lib, texKey = 'rocky_terrain_03', loadSlot, count = 1200, shadows = false, seed = 7 }) {
  if (!count) return null;
  let s = seed >>> 0; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const mat = new THREE.MeshStandardMaterial({ color: 0xa8a49a, roughness: 0.95, metalness: 0 });
  const mesh = new THREE.InstancedMesh(rockGeometry(), mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), c = new THREE.Color();
  let n = 0, tries = 0;
  while (n < count && tries++ < count * 40) {
    // pick a cluster centre, then drop a few stones around it
    // near the road, where you'll actually see them: a point along the route, 7-140 m to one side
    const i = Math.floor(rnd() * R.n), side = rnd() < 0.5 ? -1 : 1, off = 7 + 133 * rnd() * rnd();
    const cx = R.x[i] - R.fz[i] * side * off, cz = R.z[i] + R.fx[i] * side * off;
    if (Math.abs(cx) > world.size * 0.47 || Math.abs(cz) > world.size * 0.47) continue;
    const g0 = gridIndex(T, cx, cz);
    if (T.dist[g0] < 7 || T.splat[g0 * 4 + 3] > 0.05 || fbm(cx / 90, cz / 90, 2, 77) < 0.4) continue;
    const k = 1 + Math.floor(rnd() * 5), big = rnd() < 0.15;
    for (let j = 0; j < k && n < count; j++) {
      const x = cx + (rnd() - 0.5) * 9, z = cz + (rnd() - 0.5) * 9, g = gridIndex(T, x, z);
      if (T.dist[g] < 6) continue;
      const r = (big && j === 0 ? 1.1 + rnd() * 1.1 : 0.25 + rnd() * rnd() * 0.9);
      e.set((rnd() - 0.5) * 0.5, rnd() * 6.283, (rnd() - 0.5) * 0.5); q.setFromEuler(e);
      sc.set(r * (0.8 + rnd() * 0.5), r * (0.6 + rnd() * 0.5), r * (0.8 + rnd() * 0.5));
      pos.set(x, heightAt(T, x, z) - sc.y * 0.3, z);
      m.compose(pos, q, sc); mesh.setMatrixAt(n, m);
      const t = 0.8 + rnd() * 0.3; c.setRGB(t, t * (0.97 + rnd() * 0.05), t * (0.92 + rnd() * 0.08)); mesh.setColorAt(n, c);
      n++;
    }
  }
  mesh.count = n; mesh.castShadow = !!shadows; mesh.receiveShadow = !!shadows; mesh.name = 'rocks';
  mesh.computeBoundingSphere();
  scene.add(mesh);
  if (lib && lib[texKey] && loadSlot) loadSlot(lib[texKey]).then((got) => {
    for (const t of [got.diff, got.nor]) if (t) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1.5, 1.5); }
    if (got.diff) mat.map = got.diff; if (got.nor) { mat.normalMap = got.nor; mat.normalScale.set(1.2, 1.2); }
    mat.color.set(0xc9c4b8); mat.needsUpdate = true;
  }).catch(() => {});
  return { mesh, count: n, setShadows(v) { mesh.castShadow = mesh.receiveShadow = !!v; } };
}
