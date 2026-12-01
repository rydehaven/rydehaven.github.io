// devride.js — PREVIEW-ONLY ride controls, for working on the game inside Claude's preview window.
// Only appears in the preview (never in the app or a normal browser), so riders never see it.
//  - a pretend trainer, so the rider pedals and moves without a real one (power slider, or the Up/Down keys)
//  - a route slider: drag to jump anywhere on the course
//  - fast forward: 1x / 5x / 20x
//  - Save spot / Back to spot (key B), remembered per course
//  - hide the panel with the – button (or key H)
import { trainer } from './trainer.js?v=114';
import { chatInPreview } from './chat.js?v=114';

export const devRideOn = () => chatInPreview();

export function makeDevRide({ ride, lapLen, course, jump }) {
  if (!devRideOn()) return null;
  const SPOT_KEY = 'endurokraft.dev.spot.' + course;
  const st = { power: 220, speed: 1, open: true, dragging: false };
  try { const o = JSON.parse(localStorage.getItem('endurokraft.dev') || '{}'); if (o.power) st.power = o.power; if (o.open === false) st.open = false; } catch (e) {}
  const keep = () => { try { localStorage.setItem('endurokraft.dev', JSON.stringify({ power: st.power, open: st.open })); } catch (e) {} };
  const getSpot = () => { try { const v = parseFloat(localStorage.getItem(SPOT_KEY)); return isFinite(v) ? v : null; } catch (e) { return null; } };

  const css = document.createElement('style');
  css.textContent = `
#devRide{position:fixed;left:14px;bottom:34px;z-index:40;width:330px;background:rgba(10,12,16,.88);border:1px solid #1e90ff;border-radius:10px;
  color:#e8eef6;font:13px/1.3 Inter,system-ui,sans-serif;padding:10px 12px;box-shadow:0 6px 24px rgba(0,0,0,.4);user-select:none}
#devRide.min{width:auto;padding:6px 10px}#devRide.min .dvBody{display:none}
#devRide .dvHead{display:flex;align-items:center;gap:8px;font-weight:700;letter-spacing:.06em;font-size:11px;color:#1e90ff}
#devRide .dvHead span{flex:1}#devRide button{background:#1b2330;color:#e8eef6;border:1px solid #2c3a4e;border-radius:6px;padding:5px 9px;font:600 12px Inter,system-ui,sans-serif;cursor:pointer}
#devRide button:hover{border-color:#1e90ff}#devRide button.on{background:#1e90ff;border-color:#1e90ff;color:#fff}
#devRide .dvRow{display:flex;align-items:center;gap:8px;margin-top:9px}#devRide .dvRow label{width:54px;color:#9fb0c4;font-size:12px}
#devRide input[type=range]{flex:1;accent-color:#1e90ff}#devRide .dvVal{min-width:62px;text-align:right;font-variant-numeric:tabular-nums}
#devRide .dvHint{margin-top:8px;color:#7f8ea3;font-size:11px}`;
  document.head.appendChild(css);
  const el = document.createElement('div'); el.id = 'devRide';
  el.innerHTML = `
<div class="dvHead"><span>PREVIEW RIDE</span><button data-k="min" title="Hide (H)">–</button></div>
<div class="dvBody">
  <div class="dvRow"><label>Power</label><input data-k="pw" type="range" min="0" max="600" step="10"><b class="dvVal" data-k="pwv"></b></div>
  <div class="dvRow"><label>Route</label><input data-k="rt" type="range" min="0" max="1000" step="1"><b class="dvVal" data-k="rtv"></b></div>
  <div class="dvRow"><label>Speed</label><button data-sp="1">1×</button><button data-sp="5">5×</button><button data-sp="20">20×</button></div>
  <div class="dvRow"><label>Spot</label><button data-k="save">Save spot</button><button data-k="back">Back to spot</button></div>
  <div class="dvHint">↑ ↓ power · B back to spot · H hide · only shows in this preview</div>
</div>`;
  document.body.appendChild(el);
  const q = (k) => el.querySelector(`[data-k="${k}"]`);
  const pw = q('pw'), rt = q('rt');
  const miles = (m) => (m / 1609.344).toFixed(2) + ' mi';
  const setOpen = (v) => { st.open = v; el.classList.toggle('min', !v); q('min').textContent = v ? '–' : 'Preview ride'; keep(); };
  const setPower = (w) => { st.power = Math.max(0, Math.min(600, Math.round(w))); pw.value = st.power; q('pwv').textContent = st.power + ' W'; keep(); };
  const setSpeed = (n) => { st.speed = n; el.querySelectorAll('[data-sp]').forEach((b) => b.classList.toggle('on', +b.dataset.sp === n)); };
  const goto = (d) => { const lap = Math.floor(ride.d / lapLen); jump(lap * lapLen + Math.max(0, Math.min(lapLen - 1, d))); };
  const back = () => { const d = getSpot(); if (d === null) { q('back').textContent = 'No spot saved'; setTimeout(() => (q('back').textContent = 'Back to spot'), 1200); return; } goto(d); };

  pw.oninput = () => setPower(+pw.value);
  rt.oninput = () => { st.dragging = true; goto((+rt.value / 1000) * lapLen); };
  rt.onchange = () => { st.dragging = false; };
  el.querySelectorAll('[data-sp]').forEach((b) => (b.onclick = () => setSpeed(+b.dataset.sp)));
  q('min').onclick = () => setOpen(!st.open);
  q('save').onclick = () => { try { localStorage.setItem(SPOT_KEY, String(ride.d % lapLen)); } catch (e) {} q('save').textContent = 'Saved ✓'; setTimeout(() => (q('save').textContent = 'Save spot'), 1200); };
  q('back').onclick = back;
  addEventListener('keydown', (e) => {
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
    if (e.key === 'ArrowUp') { setPower(st.power + 20); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { setPower(st.power - 20); e.preventDefault(); }
    else if (e.key === 'b' || e.key === 'B') back();
    else if (e.key === 'h' || e.key === 'H') setOpen(!st.open);
  });
  setPower(st.power); setSpeed(1); setOpen(st.open);

  // the pretend trainer: looks like a power meter to the game, so the normal ride code moves the rider
  Object.assign(trainer, { kind: 'power', name: 'Preview rider', power: st.power, cadence: 88, last: performance.now() });
  return {
    get speed() { return st.speed; },
    tick() {
      Object.assign(trainer, { kind: trainer.kind || 'power', power: st.power, cadence: st.power > 5 ? 70 + st.power / 15 : 0, last: performance.now() });
      if (!st.dragging) { const f = (ride.d % lapLen) / lapLen; rt.value = Math.round(f * 1000); }
      q('rtv').textContent = miles(ride.d % lapLen);
    },
  };
}
