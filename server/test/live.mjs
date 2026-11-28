// Live check of the ride server, run by GitHub after it goes online: two test riders join a room, see each other,
// one finishes a race, then both leave. Usage: node test/live.mjs https://...workers.dev
const base = (process.argv[2] || '').replace(/\/$/, ''), wsBase = base.replace(/^http/, 'ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (m) => { console.error('FAILED: ' + m); process.exit(1); };
function rider(room, id, extra = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ride?room=${room}`), got = [];
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    ws.onopen = () => { ws.send(JSON.stringify({ t: 'hi', id, n: 'Test ' + id.slice(-2), c: 'US', cm: 180, ...extra })); setTimeout(() => resolve({ ws, got }), 1500); };
    ws.onerror = (e) => reject(new Error('could not connect'));
  });
}
const tag = Math.random().toString(36).slice(2, 8), room = `ride-livecheck-${tag}`;
const a = await rider(room, 'livea' + tag), b = await rider(room, 'liveb' + tag);
if (!a.got.some((m) => m.t === 'hi')) fail('no welcome for rider A');
const count = (await (await fetch(`${base}/count?room=${room}`)).json()).n;
console.log('riders in the room:', count); if (count !== 2) fail('expected 2 riders, got ' + count);
a.ws.send(JSON.stringify({ t: 'p', d: 12.5, v: 9.1, l: 0.5, pd: 1 })); await sleep(1500);
const seen = b.got.find((m) => m.t === 'p'); console.log('B saw A at', seen && seen.p.d, 'm'); if (!seen || seen.p.d !== 12.5) fail('B did not see A move');
const min = Math.round(Date.now() / 60000) - 10, race = `race-${min}-livecheck${tag}`;
const r = await rider(race, 'liver' + tag, { tot: 5000 }); r.ws.send(JSON.stringify({ t: 'fin', wk: 3.2 })); await sleep(1500);
const res = r.got.find((m) => m.t === 'res'); console.log('race result:', res && `${res.tm}s, ${res.wk} W/kg`); if (!res) fail('race result not saved');
b.ws.send(JSON.stringify({ t: 'bye' })); await sleep(1500);
if (!a.got.some((m) => m.t === 'out')) fail('A was not told B left');
console.log('All good: the ride server works.'); for (const x of [a, b, r]) try { x.ws.close(); } catch (e) {}
process.exit(0);
