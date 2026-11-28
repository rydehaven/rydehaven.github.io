// net.js — riding together online. Everyone on the same route (a free ride) or in the same race shares where they
// are on the road through the Firebase Realtime Database (the same project and anonymous sign-in as ride chat):
//   riders/{room}/{uid}/i : who you are (name, country, kit, bike, height), written once when you arrive
//   riders/{room}/{uid}/p : where you are (distance, speed, lane, pedalling, finish time), sent every second or two
//   results/{room}/{uid}  : your race result, written once when you cross the line
// Rooms: a race is `race-{start minute}-{course}` (the same id as its chat); a free ride is `ride-{course}`, and when
// a room has NET_MAX riders the next one opens (`ride-{course}-2`, ...). Nobody sees your weight or your watts:
// only distance and speed go out, and your result's W/kg.
// Between updates other riders are moved on at their last speed and eased onto each new position, so they glide.
import * as THREE from 'three';
import { fbAuth, fbUrl, chatEnabled, chatInPreview } from './chat.js?v=82';
import { KITS, PAINTS } from './kits.js?v=82';
import { heightScale } from './rider.js?v=82';
import { RIDING_STYLES } from './riderpose.js?v=82';

export const NET_MAX = 50;                       // riders per race / per free-ride room
const SEND_S = 1.5, SEND_IDLE_S = 5;             // how often you share your position (less often while standing still)
const STALE_MS = 15000;                          // no news for this long: that rider has gone
const GONE_MS = 120000;                          // older than this: anyone may tidy the entry away
const MAX_SHARDS = 9;

export const raceRoom = (start, course) => `race-${Math.round((start || 0) / 60000)}-${course}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);
const freeRoom = (course, n) => (n ? `ride-${course}-${n + 1}` : `ride-${course}`).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);
const post = (url, body, method, keepalive) => fetch(url + (method ? `&x-http-method-override=${method}` : ''), { method: 'POST', body: body === undefined ? '' : JSON.stringify(body), keepalive: !!keepalive });
const flagOf = (cc) => (/^[A-Z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');
const num = (x, d = 0) => (typeof x === 'number' && isFinite(x) ? x : d);
const str = (x, n) => String(x == null ? '' : x).slice(0, n);
const shortName = (n) => { const p = str(n, 24).trim().split(/\s+/).filter(Boolean); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0] || 'Rider'; };
const nhash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

// how many riders are in a race room right now (for the race cards). Resolves to a number, or null when offline.
export async function raceFieldCount(room) {
  if (!chatEnabled() || chatInPreview()) return null;
  try { const a = await fbAuth(); const r = await fetch(fbUrl(`riders/${room}`, a) + '&shallow=true'); if (!r.ok) return null; const j = await r.json(); return j ? Object.keys(j).length : 0; }
  catch (e) { return null; }
}

// mode: 'race' | 'free'. me: { n, c, k (kit id), pt (paint colour), fr, wh, cm }. lapLen: the route length (free rides wrap).
export function makeNet({ R, mode, course, raceStart, me, lapLen, roadHalf, scene, sampleRoute, placeOnRoad, buildBike, loadRider, anisotropy, onChange = () => {} }) {
  const S = { state: 'off', room: null, uid: null, full: false, count: 0 };
  const race = mode === 'race', L = lapLen;
  const riders = new Map();                     // uid -> rider (everyone but you)
  const results = new Map();                    // uid -> { n, c, tm, wk } (race only)
  let auth = null, es = null, esR = null, offset = 0, offsetKnown = false, closed = false, sendT = 0, lastSent = null, grid = null;
  const laneMax = Math.max(0.8, roadHalf - 0.6);
  const off = (why) => { S.state = why; onChange(S); return api; };
  const serverNow = () => Date.now() + offset;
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
    loadRider({ anisotropy, kit, cm, kg }).then((rb) => { if (r.group && r.tok === tok) { r.body = rb; r.inner.add(rb.group); } }).catch((e) => console.warn('online rider', e));
  }
  function unbuild(r) {
    if (!r.group) return;
    scene.remove(r.group);
    r.group.traverse((o) => { if (o.material && o.material.map && o.isSprite) o.material.map.dispose(); });
    r.group = r.inner = r.bike = r.body = r.label = null; r.tok = (r.tok || 0) + 1;
  }

  // ---- the shared tree: apply streamed changes ----
  function applyRider(uid, v) {
    if (uid === S.uid) {                                          // our own echo: learn the server's clock
      const t = v && v.p && v.p.t; if (typeof t === 'number') { const o = t - Date.now(); offset = offsetKnown ? offset * 0.8 + o * 0.2 : o; offsetKnown = true; }
      return;
    }
    let r = riders.get(uid);
    if (!v) { if (r) { unbuild(r); riders.delete(uid); } return; }
    if (!r) { r = { uid, d: null, lane: 0, v: 0, seen: 0 }; riders.set(uid, r); }
    const i = v.i || {};
    if (v.i) Object.assign(r, { n: str(i.n, 24) || 'Rider', c: /^[A-Z]{2}$/.test(i.c) ? i.c : '', k: str(i.k, 20), pt: Number.isInteger(i.pt) ? i.pt : null, fr: str(i.fr, 10), wh: str(i.wh, 10), cm: num(i.cm, 178), jt: num(i.t, 0) });
    if (v.p) applyPos(r, v.p);
  }
  function applyPos(r, p) {
    const d = num(p.d, NaN); if (!isFinite(d)) return;
    r.pd0 = d; r.pv0 = Math.max(0, num(p.v)); r.pl = Math.max(-laneMax, Math.min(laneMax, num(p.l, 0))); r.ped = p.pd ? 1 : 0;
    r.f = typeof p.f === 'number' && isFinite(p.f) ? p.f : null; r.pt0 = num(p.t, 0);
    r.recv = performance.now(); r.seen = Date.now();
    if (r.d === null || Math.abs(gapTo(r.d, d)) > 60) { r.d = d; r.lane = r.pl; r.v = r.pv0; }
  }
  function applyEvent(ev, root) {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m || typeof m.path !== 'string') return;
    const parts = m.path.split('/').filter(Boolean);
    if (root === 'results') {
      const put = (uid, v) => { if (v && typeof v.tm === 'number') results.set(uid, { n: str(v.n, 24) || 'Rider', c: /^[A-Z]{2}$/.test(v.c) ? v.c : '', tm: v.tm, wk: num(v.wk, 0) }); else results.delete(uid); };
      if (!parts.length) { if (ev.type === 'put') results.clear(); for (const [uid, v] of Object.entries(m.data || {})) put(uid, v); }
      else if (parts.length === 1) put(parts[0], m.data);
      onChange(S); return;
    }
    if (!parts.length) {                                          // the whole room (first load), or a multi-rider patch
      if (ev.type === 'put') { for (const uid of [...riders.keys()]) if (!(m.data && m.data[uid])) applyRider(uid, null); }
      for (const [uid, v] of Object.entries(m.data || {})) applyRider(uid, v);
    } else if (parts.length === 1) {
      if (ev.type === 'patch' && riders.has(parts[0])) { const r = riders.get(parts[0]); if (m.data && m.data.p) applyPos(r, m.data.p); if (m.data && m.data.i) applyRider(parts[0], { i: m.data.i }); }
      else applyRider(parts[0], m.data);
    } else if (parts.length === 2 && parts[0] !== S.uid) {
      const r = riders.get(parts[0]); if (!r && parts[1] === 'p') return;   // a position before we know who it is: wait for the full entry
      if (parts[1] === 'p' && m.data) { if (ev.type === 'patch') applyPos(r, { ...lastP(r), ...m.data }); else applyPos(r, m.data); }
      else if (parts[1] === 'i' && m.data) applyRider(parts[0], { i: m.data });
      else if (!m.data && parts[1] === 'p') { unbuild(r); riders.delete(parts[0]); }
    } else if (parts.length >= 2 && parts[0] === S.uid) {
      if (parts[1] === 'p' && m.data && typeof m.data.t === 'number') applyRider(S.uid, { p: m.data });
      else if (parts[1] === 'p' && parts[2] === 't' && typeof m.data === 'number') applyRider(S.uid, { p: { t: m.data } });
    } else if (parts.length === 3 && parts[1] === 'p') {
      const r = riders.get(parts[0]); if (r) { const p = lastP(r); p[parts[2]] = m.data; applyPos(r, p); }
    }
    countActive(); onChange(S);
  }
  const lastP = (r) => ({ d: r.pd0, v: r.pv0, l: r.pl, pd: r.ped, f: r.f, t: r.pt0 });
  const active = (r) => r.d !== null && r.seen && Date.now() - r.seen < STALE_MS && (!offsetKnown || !r.pt0 || serverNow() - r.pt0 < STALE_MS + 5000);
  function countActive() { let n = 0; for (const r of riders.values()) if (active(r)) n++; S.count = n; }

  function listen(path, root) {
    const src = new EventSource(fbUrl(path, auth));
    const h = (ev) => applyEvent(ev, root);
    src.addEventListener('put', h); src.addEventListener('patch', h);
    src.addEventListener('auth_revoked', () => { src.close(); refresh().then(() => { if (!closed) reopen(root); }); });
    src.addEventListener('cancel', () => { src.close(); if (!closed) setTimeout(() => reopen(root), 5000); });
    src.onerror = () => { if (src.readyState === 2 && !closed) setTimeout(() => reopen(root), 5000); };
    return src;
  }
  function reopen(root) {
    if (closed) return;
    if (root === 'results') { if (esR) esR.close(); esR = listen(`results/${S.room}`, 'results'); }
    else { if (es) es.close(); es = listen(`riders/${S.room}`, 'riders'); }
  }
  async function refresh() { auth = await fbAuth(); return auth; }

  // ---- arriving: pick a room with space, tidy away riders who left long ago, say hello ----
  async function start(player) {
    if (!chatEnabled()) return off('off');
    if (chatInPreview()) return off('preview');
    S.state = 'starting'; onChange(S);
    try {
      await refresh(); S.uid = auth.uid;
      let room = null, snap = null;
      for (let n = 0; n < (race ? 1 : MAX_SHARDS); n++) {
        const id = race ? raceRoom(raceStart, course) : freeRoom(course, n);
        const r = await fetch(fbUrl(`riders/${id}`, auth)); if (!r.ok) throw new Error('read ' + r.status);
        const all = (await r.json()) || {}, now = Date.now();
        const live = Object.entries(all).filter(([uid, v]) => uid !== S.uid && v && v.p && typeof v.p.t === 'number' && now - v.p.t < 60000);
        const old = Object.entries(all).filter(([uid, v]) => uid !== S.uid && (!v || !v.p || typeof v.p.t !== 'number' || now - v.p.t > GONE_MS));
        for (const [uid] of old.slice(0, 12)) post(fbUrl(`riders/${id}/${uid}`, auth), undefined, 'DELETE').catch(() => {});
        if (live.length < NET_MAX) { room = id; snap = live; break; }
      }
      if (!room) { S.full = true; return off('full'); }
      S.room = room;
      // race grid: rows of three across the road, in the order riders arrive
      if (race) {
        const lanes = [-0.55 * laneMax, 0.05 * laneMax, 0.65 * laneMax], k = snap.length;
        grid = { d: -Math.floor(k / 3) * 2.4, lane: lanes[k % 3] };
      } else {
        const lanes = []; for (let x = -laneMax + 0.3; x <= laneMax - 0.3 + 1e-6; x += 0.9) lanes.push(+x.toFixed(2));
        grid = { d: null, lane: lanes.length ? lanes[nhash(S.uid) % lanes.length] : 1.1 };
      }
      const p = posOf(player, grid);
      const res = await post(fbUrl(`riders/${room}/${S.uid}`, auth), { i: { n: str(me.n, 24) || 'Rider', c: me.c || '', k: str(me.k, 20), pt: me.pt, fr: me.fr, wh: me.wh, cm: Math.round(num(me.cm, 178) / 5) * 5, t: { '.sv': 'timestamp' } }, p }, 'PUT');
      if (!res.ok) throw new Error('join ' + res.status);
      lastSent = p;
      es = listen(`riders/${room}`, 'riders');
      if (race) esR = listen(`results/${room}`, 'results');
      addEventListener('pagehide', leaveNow);
      S.state = 'live'; onChange(S);
    } catch (e) { console.warn('online riders', e); off('error'); }
    return api;
  }
  const posOf = (pl, g) => {
    const o = { d: +num(pl.d).toFixed(1), v: +Math.max(0, num(pl.v)).toFixed(2), l: +num(pl.lane, g ? g.lane : 1.1).toFixed(2), pd: pl.pd ? 1 : 0, t: { '.sv': 'timestamp' } };
    if (pl.finishT !== null && pl.finishT !== undefined) o.f = +num(pl.finishT).toFixed(2);
    return o;
  };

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
    if (S.state !== 'live' || closed) return;
    sendT -= dt;
    const moving = player.v > 0.3 || player.pd;
    // set off, stopped, or changed speed a lot since the last update: tell everyone now
    if (lastSent && sendT > 0.25 && (Math.abs(player.v - lastSent.v) > Math.max(1.5, lastSent.v * 0.25) || (moving && lastSent.v < 0.3 && !lastSent.pd))) sendT = 0;
    if (sendT <= 0) {
      sendT = moving ? SEND_S : SEND_IDLE_S;
      const p = posOf(player, grid);
      if (!lastSent || moving || p.l !== lastSent.l || p.f !== lastSent.f || sendT === SEND_IDLE_S) send(p);
    }
    countActive();
  }
  let sending = false;
  async function send(p) {
    if (sending) return; sending = true;
    try {
      if (auth.exp - Date.now() < 120000) await refresh();
      const r = await post(fbUrl(`riders/${S.room}/${S.uid}/p`, auth), p, 'PUT');
      if (r.ok) lastSent = p;
    } catch (e) {} finally { sending = false; }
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
    out.push({ uid: S.uid, name: me.n || 'You', cc: me.c, d: player.d, v: player.v, finishT: player.finishT ?? null, wk: player.wk ?? null, me: true });
    return out.sort((a, b) => (a.finishT !== null && b.finishT !== null ? a.finishT - b.finishT : a.finishT !== null ? -1 : b.finishT !== null ? 1 : b.d - a.d));
  }
  // ---- free rides: the riders around you, nearest first, with the gap (+ ahead, − behind) ----
  function nearby(player, n = 6) {
    return [...riders.values()].filter(active).map((r) => ({ name: r.n || 'Rider', cc: r.c, gap: gapTo(player.d, r.d), v: r.v }))
      .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap)).slice(0, n).sort((a, b) => b.gap - a.gap);
  }

  // ---- your result: saved once, for everyone to see ----
  async function finish(tm, wk) {
    if (!race || S.state !== 'live') return;
    try {
      if (auth.exp - Date.now() < 120000) await refresh();
      await post(fbUrl(`results/${S.room}/${S.uid}`, auth), { n: str(me.n, 24) || 'Rider', c: me.c || '', tm: +num(tm).toFixed(2), wk: +Math.max(0, Math.min(12, num(wk))).toFixed(1), t: { '.sv': 'timestamp' } }, 'PUT');
    } catch (e) {}
  }

  // ---- leaving: take your rider off the road ----
  function leaveNow() {
    if (closed) return; closed = true;
    if (es) es.close(); if (esR) esR.close();
    if (S.room && auth) try { post(fbUrl(`riders/${S.room}/${S.uid}`, auth), undefined, 'DELETE', true).catch(() => {}); } catch (e) {}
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
