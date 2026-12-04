// devices.js — the "Pair devices" window, shared by the home screen and the ride.
import { trainer, connectTrainer, connectHr, disconnectTrainer, BT_SUPPORT, btHelp } from './trainer.js?v=122';

const el = (id) => document.getElementById(id);
const devEsc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const DIFF_KEY = 'rydehaven.difficulty';
try { const d = +localStorage.getItem(DIFF_KEY); if (localStorage.getItem(DIFF_KEY) !== null && d >= 0 && d <= 1) trainer.difficulty = d; } catch (e) {}

// (not used: riders keep their own difficulty in races. Kept in case an event ever needs a set level)
export const RACE_DIFFICULTY = 0.5;
let diffLocked = false;
export function lockDifficultyForRace() { diffLocked = true; trainer.difficulty = RACE_DIFFICULTY; if (wired) render(); }

let wired = false;
export function initDevices() {
  if (wired) return; wired = true;
  const dlg = el('devDlg');
  document.addEventListener('click', (e) => { if (e.target.closest('[data-devices]')) { e.preventDefault(); render(); dlg.showModal(); } });
  el('devNote').textContent = btHelp();
  el('devNote').hidden = BT_SUPPORT;
  const guard = async (btn, fn) => {
    btn.disabled = true; el('devErr').textContent = '';
    try { await fn(); } catch (e) { if (e && e.name !== 'NotFoundError') el('devErr').textContent = pairError(e); }   // NotFoundError = chooser closed
    btn.disabled = false; el('devPick').hidden = true; render();
  };
  el('devTrBtn').onclick = () => guard(el('devTrBtn'), () => (trainer.kind ? disconnectTrainer() : connectTrainer()));
  el('devHrBtn').onclick = () => guard(el('devHrBtn'), connectHr);
  el('devDiff').value = Math.round(trainer.difficulty * 100);
  el('devDiff').oninput = (e) => { if (diffLocked) return; trainer.difficulty = +e.target.value / 100; try { localStorage.setItem(DIFF_KEY, String(trainer.difficulty)); } catch (er) {} render(); };
  // desktop app: Electron hands us the list of nearby devices and we show the chooser ourselves
  const D = window.rydehavenDesktop;
  if (D) {
    D.onBtDevices((list) => {
      el('devPick').hidden = false;
      el('devList').innerHTML = list.length ? '' : '<span class="dev-hint">No devices found yet.</span>';
      for (const d of list) { const b = document.createElement('button'); b.type = 'button'; b.textContent = d.name; b.onclick = () => { el('devPick').hidden = true; D.chooseBt(d.id); }; el('devList').appendChild(b); }
    });
    el('devCancel').onclick = () => { el('devPick').hidden = true; D.chooseBt(''); };
  }
  trainer.on(render); setInterval(render, 2000); render();
}
function pairError(e) {
  if (e && e.name === 'SecurityError') return 'Bluetooth is blocked. Turn Bluetooth on and allow EnduroKraft to use it (on a Mac: System Settings › Privacy & Security › Bluetooth), then pair again.';
  if (e && e.name === 'NotAllowedError') return 'Bluetooth permission was refused. Allow EnduroKraft to use Bluetooth (on a Mac: System Settings › Privacy & Security › Bluetooth), then try again.';
  return 'Couldn’t connect: ' + ((e && e.message) || e) + '. Make sure the device is awake and not connected to another app (another training app, a phone app or a bike computer).';
}
function render() {
  const t = trainer, on = t.connected || !!t.kind;
  // like other riding apps: what the trainer gives you, item by item
  const chip = (ok, label) => `<i class="dev-chip ${ok ? 'on' : 'off'}">${ok ? '✓' : '✕'} ${label}</i>`;
  el('devTr').innerHTML = on ? `${devEsc(t.name)}${t.connected ? ` · ${Math.round(t.power)} W` : ' · reconnecting…'}<span class="dev-chips">${chip(true, 'Power')}${chip(t.controllable, 'Hills (controllable)')}${chip(t.cadSeen, 'Cadence')}</span>` +
    (t.connected && !t.controllable ? '<em class="dev-why">This trainer isn’t taking hill control. Close any other app or phone that’s connected to it (Zwift, the maker’s app), then disconnect and pair again.</em>' : '') : 'Not connected';
  el('devTrBtn').textContent = on ? 'Disconnect' : 'Pair';
  el('devHr').textContent = t.hrConnected ? `${t.hrName || 'From trainer'} · ${t.hr} bpm` : 'Not connected';
  el('devHrBtn').hidden = !!t.hrName;
  el('devTrBtn').disabled = el('devHrBtn').disabled = !BT_SUPPORT;
  el('devDiffV').textContent = `${Math.round(t.difficulty * 100)}%`;
  el('devDiff').disabled = diffLocked; if (diffLocked) el('devDiff').value = Math.round(RACE_DIFFICULTY * 100);
  el('devDiffLock').hidden = !diffLocked; el('devDiffHint').hidden = diffLocked;
  document.querySelectorAll('[data-devices]').forEach((b) => b.classList.toggle('paired', t.connected));
}
