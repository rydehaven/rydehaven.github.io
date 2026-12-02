// net.js — riding together online. Everyone on the same route (a free ride) or in the same race connects to the same
// small room on the EnduroKraft ride server (Cloudflare, see server/src/index.js) and shares where they are on the road:
//   hello: who you are (name, country, kit, bike, height)   position: distance, speed, lane, pedalling (every 1.5 s)
// Rooms: a race is `race-{start minute}-{course}`; a free ride is `ride-{course}`, and when a room has NET_MAX riders the
// next one opens (`ride-{course}-2`, ...). Race times are taken by the server. Nobody sees your weight or your watts:
// only distance and speed go out, and your result's W/kg.
// Between updates other riders are moved on at their last speed and eased onto each new position, so they glide.
import * as THREE from 'three';
import { KITS, PAINTS, skinById } from './kits.js?v=119';
import { heightScale } from './rider.js?v=119';
import { RIDING_STYLES } from './riderpose.js?v=119';
import { isKid } from './agree.js?v=119';

// where the ride server lives (set once it's online). Empty: online riding is off and everyone rides alone.
export const NET_SERVER = 'https://endurokraft-rides.endurokraft-contact.workers.dev';
export const NET_MAX = 50;                       // riders per race / per free-ride room
const SEND_S = 1.5, SEND_IDLE_S = 5;             // how often you share your position (less often while standing still)
const STALE_MS = 15000;                          // no news for this long: that rider has gone
const MAX_SHARDS = 9;

const server = () => { try { return localStorage.getItem('rydehaven.net.server') || NET_SERVER; } catch (e) { return NET_SERVER; } };
const inPreview = () => { try { return /claudeusercontent|claude\.ai/.test(location.host) || location.protocol === 'about:' || location.protocol === 'blob:'; } catch (e) { return true; } };
export const netEnabled = () => !!server() && !inPreview() && typeof WebSocket !== 'undefined' && !isKid();   // off in Kids mode
export const raceRoom = (start, course) => `race-${Math.round((start || 0) / 60000)}-${course}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);
const freeRoom = (course, n) => (n ? `ride-${course}-${n + 1}` : `ride-${course}`).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);
const flagOf = (cc) => (/^[A-Z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');
const num = (x, d = 0) => (typeof x === 'number' && isFinite(x) ? x : d);
const str = (x, n) => String(x == null ? '' : x).slice(0, n);
const shortName = (n) => { const p = str(n, 24).trim().split(/\s+/).filter(Boolean); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0] || 'Rider'; };
const nhash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
// this device's rider id: random, kept on this device, says nothing about you
function riderId() {
  try { let id = localStorage.getItem('rydehaven.net.id'); if (!/^[a-z0-9]{8,24}$/.test(id || '')) { id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join(''); localStorage.setItem('rydehaven.net.id', id); } return id; }
  catch (e) { return 'r' + Math.random().toString(36).slice(2, 14); }
}
const wsUrl = (room) => server().replace(/^http/, 'ws').replace(/\/$/, '') + '/ride?room=' + encodeURIComponent(room);

// how many riders are in a race room right now (for the race cards). Resolves to a number, or null when offline.
export async function raceFieldCount(room) {
  if (!netEnabled()) return null;
  try { const r = await fetch(server().replace(/\/$/, '') + '/count?room=' + encodeURIComponent(room)); if (!r.ok) return null; const j = await r.json(); return num(j.n, 0); }
  catch (e) { return null; }
}

// mode: 'race' | 'free'. me: { n, c, k (kit id), pt (paint colour), fr, wh, cm }. lapLen: the route length (free rides wrap).
// tot: the race distance in metres (lets the server spot impossible times).
export function makeNet({ R, mode, course, raceStart, tot = 0, me, lapLen, roadHalf, scene, sampleRoute, placeOnRoad, buildBike, loadRider, anisotropy, onChange = () => {} }) {
  const S = { state: 'off', room: null, uid: riderId(), full: false, count: 0 };
  const race = mode === 'race', L = lapLen;
  const riders = new Map();                     // id -> rider (everyone but you)
  const results = new Map();                    // id -> { n, c, tm, wk } (race only)
  let ws = null, closed = false, sendT = 0, lastSent = null, grid = null, retry = 0, player0 = null;
  const laneMax = Math.max(0.8, roadHalf - 0.6);
  const off = (why) => { S.state = why; onChange(S); return api; };
  // a gap along the road from a to b: straight in a race, the short way round the loop on a free ride
  const gapTo = (a, b) => { const g = b - a; if (race) return g; return ((((g % L) + L * 1.5) % L) - L / 2); };

  // ---- the 3D rider: bike, body in their kit, a name tag ----
  function nameTag(text) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
    g.fillStyle = 'rgba(5,11,23,0.8)'; g.beginPath(); if (g.roundRect) g.roundRect(4, 10, 248, 44, 22); else g.rect(4, 10, 248, 44); g.fill();
    g.fillStyle = '#fff'; g.font = '600 26px Barlow, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 33);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthWrite: false, transparent: true })); s.scale.set(1.5, 0.375, 1); s.position.y = 2.25; s.renderOrder = 5;
    return s;
  }
  function build(r) {
    if (r.group || !scene) return;
    const kit = KITS.find((k) => k.id === r.k) || KITS[nhash(r.uid) % KITS.length];
    const paint = Number.isInteger(r.pt) ? r.pt : PAINTS[nhash(r.uid) % PAINTS.length].color;
    const cm = Math.max(140, Math.min(215, num(r.cm, 178))), kg = 22 * (cm / 100) ** 2;   // body shape from height only: nobody shares their weight
    r.group = new THREE.Group(); r.inner = new THREE.Group(); r.group.add(r.inner);
    r.bike = buildBike({ paint, frame: r.fr === 'climb' ? 'climb' : 'aero', wheels: r.wh === 'shallow' ? 'shallow' : 'deep' });
    r.inner.add(r.bike.group); r.inner.scale.setScalar(heightScale(cm));
    r.label = nameTag(`${flagOf(r.c)} ${shortName(r.n)}`.trim()); r.group.add(r.label);
    r.pose = { ...RIDING_STYLES.seated, lean: 0, effort: 0.7 };
    scene.add(r.group);
    const tok = (r.tok = (r.tok || 0) + 1);
    loadRider({ anisotropy, kit, skin: skinById(r.sk).color, cm, kg }).then((rb) => { if (r.group && r.tok === tok) { r.body = rb; r.inner.add(rb.group); } }).catch((e) => console.warn('online rider', e));
  }
  function unbuild(r) {
    if (!r.group) return;
    scene.remove(r.group);
    r.group.traverse((o) => { if (o.material && o.material.map && o.isSprite) o.material.map.dispose(); });
    r.group = r.inner = r.bike = r.body = r.label = null; r.tok = (r.tok || 0) + 1;
  }

  // ---- what the room tells us ----
  function addRider(id, i, p, age = 0) {
    if (id === S.uid || !i) return;
    let r = riders.get(id);
    if (!r) { r = { uid: id, d: null, lane: 0, v: 0, seen: 0 }; riders.set(id, r); }
    Object.assign(r, { n: str(i.n, 24) || 'Rider', c: /^[A-Z]{2}$/.test(i.c) ? i.c : '', k: str(i.k, 20), pt: Number.isInteger(i.pt) ? i.pt : null, fr: str(i.fr, 10), wh: str(i.wh, 10), sk: str(i.sk, 12), cm: num(i.cm, 178) });
    r.seen = Date.now() - age;
    if (p) applyPos(r, p, age);
  }
  function applyPos(r, p, age = 0) {
    const d = num(p.d, NaN); if (!isFinite(d)) return;
    r.pd0 = d; r.pv0 = Math.max(0, num(p.v)); r.pl = Math.max(-laneMax, Math.min(laneMax, num(p.l, 0))); r.ped = p.pd ? 1 : 0;
    r.f = typeof p.f === 'number' && isFinite(p.f) ? p.f : null;
    r.recv = performance.now() - age; r.seen = Date.now() - age;
    if (r.d === null || Math.abs(gapTo(r.d, d)) > 60) { r.d = d; r.lane = r.pl; r.v = r.pv0; }
  }
  function dropRider(id) { const r = riders.get(id); if (r) { unbuild(r); riders.delete(id); } }
  function onMessage(m) {
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'in') addRider(m.id, m.i, m.p);
    else if (m.t === 'p') { const r = riders.get(m.id); if (r && m.p) applyPos(r, m.p); }
    else if (m.t === 'out') dropRider(m.id);
    else if (m.t === 'res') { if (typeof m.tm === 'number') results.set(m.id, { n: str(m.n, 24) || 'Rider', c: /^[A-Z]{2}$/.test(m.c) ? m.c : '', tm: m.tm, wk: num(m.wk, 0) }); if (m.id === S.uid) S.myTime = m.tm; }
    else if (m.t === 'replaced') { closed = true; S.state = 'replaced'; }
    countActive(); onChange(S);
  }
  const active = (r) => r.d !== null && r.seen && Date.now() - r.seen < STALE_MS;
  function countActive() { let n = 0; for (const r of riders.values()) if (active(r)) n++; S.count = n; }

  // ---- connecting: join a room (the next one along if it's full), say hello, hear who's here ----
  function connect(room) {
    return new Promise((resolve, reject) => {
      let sock; try { sock = new WebSocket(wsUrl(room)); } catch (e) { reject(e); return; }
      let done = false;
      const t = setTimeout(() => { if (!done) { done = true; try { sock.close(); } catch (e) {} reject(new Error('timeout')); } }, 9000);
      sock.onopen = () => sock.send(JSON.stringify({ t: 'hi', id: S.uid, n: str(me.n, 24) || 'Rider', c: me.c || '', k: str(me.k, 20), sk: str(me.sk, 12), pt: me.pt, fr: me.fr, wh: me.wh, cm: num(me.cm, 178), tot: num(tot, 0) }));
      sock.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (!done) {
          if (m.t === 'full') { done = true; clearTimeout(t); try { sock.close(); } catch (e) {} reject(new Error('full')); return; }
          if (m.t === 'hi') { done = true; clearTimeout(t); resolve({ sock, hello: m }); return; }
          return;
        }
        onMessage(m);
      };
      sock.onclose = () => { clearTimeout(t); if (!done) { done = true; reject(new Error('closed')); } else if (ws === sock) lost(); };
      sock.onerror = () => {};
    });
  }
  function welcome({ sock, hello }) {
    ws = sock;
    for (const id of [...riders.keys()]) if (!hello.riders.some((x) => x.id === id)) dropRider(id);
    for (const x of hello.riders || []) addRider(x.id, x.i, x.p, num(x.age, 0));
    results.clear(); for (const x of hello.results || []) if (typeof x.tm === 'number') results.set(x.id, { n: str(x.n, 24) || 'Rider', c: x.c || '', tm: x.tm, wk: num(x.wk, 0) });
    if (!grid) {
      if (race) { const lanes = [-0.55 * laneMax, 0.05 * laneMax, 0.65 * laneMax], k = num(hello.slot, 0); grid = { d: -Math.floor(k / 3) * 2.4, lane: lanes[k % 3] }; }
      else { const lanes = []; for (let x = -laneMax + 0.3; x <= laneMax - 0.3 + 1e-6; x += 0.9) lanes.push(+x.toFixed(2)); grid = { d: null, lane: lanes.length ? lanes[nhash(S.uid) % lanes.length] : 1.1 }; }
    }
    lastSent = null; sendT = 0; retry = 0;
    S.state = 'live'; countActive(); onChange(S);
  }
  // the connection dropped: keep everyone on screen for a moment and try again
  function lost() {
    ws = null; if (closed) return;
    S.state = 'reconnecting'; onChange(S);
    const wait = Math.min(15000, 2000 * 2 ** retry++);
    setTimeout(() => { if (closed) return; connect(S.room).then(welcome).catch((e) => { if (String(e.message) === 'full') off('full'); else lost(); }); }, wait);
  }
  async function start(player) {
    player0 = player;
    if (!netEnabled()) return off(server() ? 'preview' : 'off');
    S.state = 'starting'; onChange(S);
    for (let n = 0; n < (race ? 1 : MAX_SHARDS); n++) {
      const room = race ? raceRoom(raceStart, course) : freeRoom(course, n);
      try { const c = await connect(room); if (closed) { try { c.sock.close(); } catch (e) {} return api; } S.room = room; welcome(c); addEventListener('pagehide', leaveNow); return api; }
      catch (e) { if (String(e.message) !== 'full') { console.warn('online riders', e); return off('error'); } }
    }
    S.full = true; return off('full');
  }
  const posOf = (pl, g) => ({ d: +num(pl.d).toFixed(1), v: +Math.max(0, num(pl.v)).toFixed(2), l: +num(pl.lane, g ? g.lane : 1.1).toFixed(2), pd: pl.pd ? 1 : 0 });

  // ---- every frame: move everyone on, share where you are now and then ----
  function update(dt, player) {
    const now = performance.now();
    for (const r of riders.values()) {
      if (r.d === null) continue;
      const ahead = Math.min(4, (now - r.recv) / 1000), want = r.pd0 + r.pv0 * ahead;
      r.v += (r.pv0 - r.v) * Math.min(1, dt * 2);
      r.d += r.v * dt + gapTo(r.d, want) * Math.min(1, dt * 1.5);
      r.lane += (r.pl - r.lane) * Math.min(1, dt * 1.5);
    }
    if (S.state !== 'live' || !ws || ws.readyState !== 1) return;
    sendT -= dt;
    const moving = player.v > 0.3 || player.pd;
    // set off, stopped, or changed speed a lot since the last update: tell everyone now
    if (lastSent && sendT > 0.25 && (Math.abs(player.v - lastSent.v) > Math.max(1.5, lastSent.v * 0.25) || (moving && lastSent.v < 0.3 && !lastSent.pd))) sendT = 0;
    if (sendT <= 0) {
      sendT = moving ? SEND_S : SEND_IDLE_S;
      const p = posOf(player, grid);
      try { ws.send(JSON.stringify({ t: 'p', ...p })); lastSent = p; } catch (e) {}
    }
    countActive();
  }

  // ---- your lane, steered for you: tuck in behind the rider ahead to draft, pull out to pass when you're faster,
  //      and never ride into anyone ----
  function steer(dt, player) {
    if (!grid) return player.lane;
    let target = player.laneT ?? grid.lane;
    const near = [...riders.values()].filter((r) => active(r));
    let lead = null, lg = Infinity;
    for (const o of near) { const g = gapTo(player.d, o.d); if (g > 0.5 && g < 20 && g < lg) { lg = g; lead = o; } }
    if (lead) {
      const closing = player.v - lead.v;
      if (closing > 0.3 && lg < 2.2 + closing * 2.5) {                             // faster than the wheel in front: pull out in good time and go round
        const a = lead.lane + 0.9, b = lead.lane - 0.9;
        target = Math.abs(a) <= laneMax && (Math.abs(target - a) <= Math.abs(target - b) || Math.abs(b) > laneMax) ? a : b;
      } else if (lg > 2 && Math.abs(target - lead.lane) > 0.05 && Math.abs(lead.lane) <= laneMax) target = lead.lane;   // a clear wheel ahead: get in its line
    }
    const blocked = (L) => near.some((o) => { const g = gapTo(player.d, o.d); return g > -1.8 && g < 1.8 && Math.abs(o.lane - L) < 0.8; });
    if (blocked(target)) {
      const opts = []; for (let x = 0.9; x <= laneMax * 2; x += 0.9) opts.push(target + x, target - x);
      const free = opts.filter((x) => Math.abs(x) <= laneMax).find((x) => !blocked(x));
      if (free !== undefined) target = free;
    }
    player.laneT = target;
    let next = player.lane + (target - player.lane) * Math.min(1, dt * 1.2);
    for (const o of near) {                                                         // someone alongside: stay on your side of them
      const g = gapTo(player.d, o.d); if (g <= -1.8 || g >= 1.8) continue;
      if (player.lane >= o.lane && next < o.lane + 0.8) next = Math.max(next, Math.min(player.lane, o.lane + 0.8));
      if (player.lane < o.lane && next > o.lane - 0.8) next = Math.min(next, Math.max(player.lane, o.lane - 0.8));
    }
    return next;
  }
  // before the start of a race: your place on the grid
  const gridSlot = () => grid;

  // drafting: riding close behind someone in roughly the same line saves up to a third of your drag
  function draftFor(d, lane) {
    let best = 0;
    for (const o of riders.values()) {
      if (!active(o)) continue;
      const gap = gapTo(d, o.d); if (gap <= 0.3 || gap > 9) continue;
      const lat = Math.abs(o.lane - lane); if (lat > 1.6) continue;
      const k = (gap < 1.2 ? 1 : 1 - (gap - 1.2) / 7.8) * (1 - lat / 1.6);
      best = Math.max(best, 0.33 * k);
    }
    return best;
  }

  function draw(dt, t, camPos) {
    for (const r of riders.values()) {
      const on = active(r);
      if (!on) { if (r.group && Date.now() - r.seen > STALE_MS + 30000) unbuild(r); if (r.group) r.group.visible = false; continue; }
      const q = sampleRoute(R, r.d);
      if (!r.group) { build(r); if (!r.group) continue; }
      placeOnRoad(r.group, q, r.lane);
      const dist = r.group.position.distanceTo(camPos);
      r.group.visible = dist < 600; r.label.visible = dist < 70 && dist > 2;
      if (!r.group.visible) continue;
      r.bike.update(dt, r.v, !!r.ped);
      const g = q.grade, v = r.v;
      const want = g > 0.03 ? RIDING_STYLES.climb : (g < -0.03 && v > 11 && !r.ped) ? RIDING_STYLES.descend : v > 12.5 ? RIDING_STYLES.drops : RIDING_STYLES.seated;
      const k = Math.min(1, dt * 2.2), P = r.pose;
      for (const key of ['stand', 'tuck', 'tops', 'drops', 'upright']) P[key] += ((want[key] || 0) - P[key]) * k;
      P.effort += ((r.ped ? 0.85 : 0.2) - P.effort) * Math.min(1, dt * 1.5);
      if (r.body && dist < 160) r.body.update(r.bike.crank, t, P);
    }
  }

  // ---- races: who's where. Finished riders by time (from the results), the rest by distance ----
  function standings(player) {
    const out = [], seen = new Set();
    for (const [uid, x] of results) { if (uid === S.uid) continue; out.push({ uid, name: x.n, cc: x.c, d: Infinity, v: 0, finishT: x.tm, wk: x.wk, me: false }); seen.add(uid); }
    for (const r of riders.values()) {
      if (seen.has(r.uid)) continue;
      if (r.f !== null && r.f !== undefined) { out.push({ uid: r.uid, name: r.n || 'Rider', cc: r.c, d: Infinity, v: 0, finishT: r.f, wk: null, me: false }); continue; }
      if (!active(r)) continue;
      out.push({ uid: r.uid, name: r.n || 'Rider', cc: r.c, d: r.d, v: r.v, finishT: null, wk: null, me: false });
    }
    const mine = results.get(S.uid);                                             // your time as the server took it, once it's in
    out.push({ uid: S.uid, name: me.n || 'You', cc: me.c, d: player.d, v: player.v, finishT: mine ? mine.tm : player.finishT ?? null, wk: mine ? mine.wk : player.wk ?? null, me: true });
    return out.sort((a, b) => (a.finishT !== null && b.finishT !== null ? a.finishT - b.finishT : a.finishT !== null ? -1 : b.finishT !== null ? 1 : b.d - a.d));
  }
  // ---- free rides: the riders around you, nearest first, with the gap (+ ahead, − behind) ----
  function nearby(player, n = 6) {
    return [...riders.values()].filter(active).map((r) => ({ name: r.n || 'Rider', cc: r.c, gap: gapTo(player.d, r.d), v: r.v }))
      .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap)).slice(0, n).sort((a, b) => b.gap - a.gap);
  }

  // ---- your result: the server times it from the start of the race, and shows it to everyone ----
  function finish(tm, wk) {
    if (!race || !ws || ws.readyState !== 1) return;
    try { ws.send(JSON.stringify({ t: 'fin', wk: +Math.max(0, Math.min(12, num(wk))).toFixed(1) })); } catch (e) {}
  }

  // ---- leaving: take your rider off the road ----
  function leaveNow() {
    if (closed) return; closed = true;
    if (ws) { try { ws.send(JSON.stringify({ t: 'bye' })); ws.close(1000, 'bye'); } catch (e) {} ws = null; }
    for (const r of riders.values()) unbuild(r);
    removeEventListener('pagehide', leaveNow);
  }

  const api = {
    get state() { return S.state; }, get room() { return S.room; }, get count() { return S.count; }, get uid() { return S.uid; },
    start, update, draw, steer, draftFor, standings, nearby, finish, close: leaveNow, gridSlot,
    results: () => results,
  };
  return api;
}
