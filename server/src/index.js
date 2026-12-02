// EnduroKraft ride server (Cloudflare Workers + Durable Objects).
// Every race, and every group of up to 50 riders on a free-ride route, is its own small "room" server (a Durable
// Object). Riders connect with a WebSocket and send where they are on the road every second or two; the room passes
// that on to everyone else in it. Race results are timed and saved here, by the server, so nobody can fake a time.
//
// The room only wakes up when a message arrives (Cloudflare's WebSocket hibernation), so a quiet room costs nothing.
// Each rider's details and last position are kept on their own connection (its "attachment"), so nothing is lost
// when the room sleeps. Results are kept in the room's storage.
//
//   GET  /                      → "EnduroKraft ride server"
//   GET  /count?room=ROOM       → { n: riders in the room right now }   (for the race cards)
//   WS   /ride?room=ROOM        → join the room
// Messages (JSON): you send  hi {id,n,c,k,sk,pt,fr,wh,cm,tot} · p {d,v,l,pd,f} · fin {wk} · bye
//                  you get   hi {now,slot,riders,results} · in {id,i} · p {id,p} · out {id} · res {...} · full {max}

const MAX = 50;                 // riders per room
const STALE_MS = 20000;         // no update for this long: treat the rider as gone
const MIN_GAP_MS = 250;         // ignore position updates sent faster than this
const MAX_V = 30;               // m/s (67 mph): faster than any rider on a trainer
const ROOM_RE = /^[a-z0-9-]{1,40}$/;
const ID_RE = /^[a-z0-9]{8,24}$/;

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const cors = (r) => { const h = new Headers(r.headers); h.set('access-control-allow-origin', '*'); h.set('access-control-allow-methods', 'GET, OPTIONS'); h.set('cache-control', 'no-store'); return new Response(r.body, { status: r.status, headers: h, webSocket: r.webSocket }); };
const num = (x, lo, hi, d = 0) => (typeof x === 'number' && isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
const str = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (req.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
    if (u.pathname === '/') return cors(new Response('EnduroKraft ride server'));
    if (u.pathname !== '/ride' && u.pathname !== '/count') return cors(new Response('not found', { status: 404 }));
    const room = u.searchParams.get('room') || '';
    if (!ROOM_RE.test(room)) return cors(json({ error: 'bad room' }, 400));
    const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
    const r = await stub.fetch(req);
    return u.pathname === '/count' ? cors(r) : r;
  },
};

export class RideRoom {
  constructor(state, env) { this.state = state; this.env = env; }

  // the riders connected right now (who have said hello and sent something recently)
  riders(except) {
    const now = Date.now(), out = [];
    for (const ws of this.state.getWebSockets()) {
      if (ws === except || (ws.readyState !== undefined && ws.readyState > 1)) continue;   // closing or closed
      let a; try { a = ws.deserializeAttachment(); } catch (e) { continue; }
      if (a && a.id && now - a.seen < STALE_MS) out.push({ ws, a });
    }
    return out;
  }
  send(ws, o) { try { ws.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) {} }
  broadcast(o, except) { const m = JSON.stringify(o); for (const { ws } of this.riders(except)) this.send(ws, m); }

  async results() {
    const m = await this.state.storage.list({ prefix: 'res:' }), out = [];
    for (const [k, v] of m) out.push({ id: k.slice(4), ...v });
    return out;
  }

  async fetch(req) {
    const u = new URL(req.url), room = u.searchParams.get('room') || '';
    if (u.pathname === '/count') return json({ n: this.riders().length });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a websocket', { status: 426 });
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ room, id: null, seen: Date.now() });
    if (this.riders(server).length >= MAX) { this.send(server, { t: 'full', max: MAX }); server.close(4001, 'full'); }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    let a; try { a = ws.deserializeAttachment() || {}; } catch (e) { a = {}; }
    const now = Date.now();

    if (m.t === 'hi') {
      const id = String(m.id || '');
      if (!ID_RE.test(id)) { ws.close(4002, 'bad id'); return; }
      // the same rider connecting again (a second window, or a reconnect): the newer connection wins
      for (const { ws: o, a: oa } of this.riders(ws)) if (oa.id === id) { this.send(o, { t: 'replaced' }); try { o.close(4003, 'replaced'); } catch (e) {} }
      const others = this.riders(ws);
      if (others.length >= MAX) { this.send(ws, { t: 'full', max: MAX }); ws.close(4001, 'full'); return; }
      const i = { n: str(m.n, 24) || 'Rider', c: /^[A-Z]{2}$/.test(m.c) ? m.c : '', k: str(m.k, 20), pt: Number.isInteger(m.pt) && m.pt >= 0 && m.pt <= 0xffffff ? m.pt : null,
        fr: str(m.fr, 10), wh: str(m.wh, 10), sk: str(m.sk, 12), cm: Math.round(num(m.cm, 120, 230, 178) / 5) * 5 };
      a = { room: a.room, id, i, p: null, seen: now, slot: others.length, tot: num(m.tot, 0, 1e6, 0), fin: false };
      ws.serializeAttachment(a);
      this.send(ws, { t: 'hi', now, slot: a.slot, max: MAX, riders: others.map(({ a: o }) => ({ id: o.id, i: o.i, p: o.p, age: now - o.seen })), results: await this.results() });
      this.broadcast({ t: 'in', id, i, p: null }, ws);
      return;
    }
    if (!a.id) return;                                            // say hello first

    if (m.t === 'p') {
      if (a.p && now - a.seen < MIN_GAP_MS) return;
      const p = { d: Math.round(num(m.d, -2000, 1e7) * 10) / 10, v: Math.round(num(m.v, 0, MAX_V) * 100) / 100, l: Math.round(num(m.l, -10, 10) * 100) / 100, pd: m.pd ? 1 : 0 };
      if (a.p && a.p.d !== null) {                                 // no teleporting: at most a little over top speed since the last update
        const dt = (now - a.seen) / 1000, most = MAX_V * dt + 40;
        if (Math.abs(p.d - a.p.d) > most && !(p.d < 1 && a.p.d < 200)) p.d = a.p.d + Math.sign(p.d - a.p.d) * most;
      }
      if (a.fin && a.p && a.p.f) p.f = a.p.f;
      a.p = p; a.seen = now; ws.serializeAttachment(a);
      this.broadcast({ t: 'p', id: a.id, p }, ws);
      return;
    }

    if (m.t === 'fin') {
      // races only. The server times it: from the start of the race (in the room's name) to now.
      const mm = /^race-(\d+)-/.exec(a.room || ''); if (!mm || a.fin) return;
      const tm = Math.round((now - Number(mm[1]) * 60000) / 100) / 10;
      if (!(tm > 30 && tm < 36000)) return;
      if (a.tot > 0 && tm < a.tot / 22) return;                  // faster than 22 m/s (49 mph) average for the whole race: not real
      if (await this.state.storage.get('res:' + a.id)) return;   // one result per rider
      const r = { n: a.i.n, c: a.i.c, tm, wk: Math.round(num(m.wk, 0, 12) * 10) / 10, at: now };
      await this.state.storage.put('res:' + a.id, r);
      a.fin = true; a.p = { ...(a.p || { d: 0, v: 0, l: 0, pd: 0 }), f: tm }; ws.serializeAttachment(a);
      this.broadcast({ t: 'res', id: a.id, ...r }, ws);
      this.send(ws, { t: 'res', id: a.id, ...r });
      return;
    }

    if (m.t === 'bye') { try { ws.close(1000, 'bye'); } catch (e) {} this.gone(ws, a); }
  }

  gone(ws, a) {
    if (!a || !a.id) return;
    if (this.riders(ws).some(({ a: o }) => o.id === a.id)) return; // still here on another connection
    this.broadcast({ t: 'out', id: a.id }, ws);
  }
  async webSocketClose(ws, code, reason) {
    let a; try { a = ws.deserializeAttachment(); } catch (e) {}
    try { ws.close(code === 1005 || code === 1006 || !code ? 1000 : code, 'bye'); } catch (e) {}   // finish the goodbye
    this.gone(ws, a);
  }
  async webSocketError(ws) { let a; try { a = ws.deserializeAttachment(); } catch (e) {} this.gone(ws, a); }
}
