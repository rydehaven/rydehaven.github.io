// trainer.js — smart trainer, power meter and heart-rate strap over Bluetooth (Web Bluetooth: Chrome / Edge only).
//  • Smart trainers (most current Bluetooth smart trainers) via FTMS (Fitness Machine Service):
//    power + cadence in, and control out: SIM mode (road gradient) or ERG mode (target watts).
//  • Trainers without FTMS control (older Wahoo KICKR / SNAP / CORE firmware, Tacx Neo / Flux / Flow) take hills
//    through their own control channels instead: Wahoo's trainer characteristic and Tacx's FE-C over Bluetooth.
//  • Power meters via the Cycling Power Service: power + cadence, no control.
//  • Heart-rate straps via the Heart Rate Service.
const FTMS = 0x1826, BIKE_DATA = 0x2ad2, FTMS_CP = 0x2ad9, CPS = 0x1818, CP_MEAS = 0x2a63, HRS = 0x180d, HR_MEAS = 0x2a37;
const CSC = 0x1816, CSC_MEAS = 0x2a5b;                                      // separate speed / cadence sensors
const WAHOO_CTL = 'a026e005-0a7d-4ab3-97fa-f1500f9feb8b';                   // Wahoo trainer control (inside the power service)
const FEC = '6e40fec1-b5a3-f393-e0a9-e50e24dcca9e', FEC_TX = '6e40fec3-b5a3-f393-e0a9-e50e24dcca9e';   // Tacx FE-C over Bluetooth

export const BT_SUPPORT = typeof navigator !== 'undefined' && !!navigator.bluetooth;
export function btHelp() {
  if (BT_SUPPORT) return '';
  const ua = navigator.userAgent || '', ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);   // iPadOS reports itself as a Mac
  if (ios) return 'iPhone and iPad can’t pair a trainer yet. You can look around here, but to ride, open EnduroKraft on your Mac or PC.';
  return 'Bluetooth isn’t available on this computer right now. Turn Bluetooth on, then pair your trainer.';
}

const listeners = new Set();
export const trainer = {
  name: '', hrName: '', kind: '',            // kind: where power comes from: 'ftms' | 'power' | ''
  ctl: '',                                   // how hills are sent: 'ftms' | 'wahoo' | 'fec' | '' (none)
  cadSeen: false,                            // the trainer has sent a cadence
  power: 0, cadence: null, hr: null, last: 0, hrLast: 0,
  difficulty: 0.5,                           // share of the real gradient sent in SIM mode (50% is a common default)
  get connected() { return !!this.kind && performance.now() - this.last < 5000; },
  get hrConnected() { return !!this.hrName && performance.now() - this.hrLast < 5000; },
  get controllable() { return !!this.ctl && !!cp; },
  on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
const emit = () => listeners.forEach((f) => { try { f(trainer); } catch (e) {} });

let cp = null, device = null;
// ---------- control point: one write at a time, newest command wins ----------
let busy = false, pending = null;
async function send(bytes) {
  if (!cp) return;
  pending = bytes; if (busy) return;
  busy = true;
  while (pending) { const b = pending; pending = null; try { await cp.writeValueWithResponse(new Uint8Array(b)); } catch (e) { try { await cp.writeValueWithoutResponse(new Uint8Array(b)); } catch (e2) { console.warn('trainer write failed', e2); } } }
  busy = false;
}
let lastCmd = '', wahooSim = false;
const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
function fec(page) {                                         // an ANT+ FE-C page, wrapped the way Tacx trainers take it over Bluetooth
  const m = [0xa4, 0x09, 0x4f, 0x05, ...page]; let x = 0; for (const b of m) x ^= b; return [...m, x];
}
export function setErg(watts) {
  const w = Math.max(0, Math.min(2000, Math.round(watts))), key = 'erg' + w; if (key === lastCmd) return; lastCmd = key;
  if (trainer.ctl === 'ftms') send([0x05, ...u16(w)]);
  else if (trainer.ctl === 'wahoo') { wahooSim = false; send([0x42, ...u16(w)]); }
  else if (trainer.ctl === 'fec') send(fec([0x31, 0xff, 0xff, 0xff, 0xff, 0xff, ...u16(w * 4)]));     // page 49: target power (0.25 W)
}
export function setSim(grade) { // grade as a fraction (0.05 = 5 %)
  const g = Math.max(-0.2, Math.min(0.25, grade * trainer.difficulty)), key = 'sim' + Math.round(g * 200);
  if (key === lastCmd) return; lastCmd = key;
  if (trainer.ctl === 'ftms') {
    // wind 0 m/s, grade in 0.01 %, Crr 0.004 (×0.0001), CdA-ish wind coefficient 0.51 kg/m (×0.01)
    const gi = Math.round(g * 10000); send([0x11, 0, 0, gi & 0xff, (gi >> 8) & 0xff, 40, 51]);
  } else if (trainer.ctl === 'wahoo') {
    // sim mode once (rider+bike 80 kg, Crr 0.004, wind 0.51), then grade as 0-65535 for -100 %..+100 %
    if (!wahooSim) { wahooSim = true; send([0x43, ...u16(8000), ...u16(40), ...u16(510)]); setTimeout(() => { lastCmd = ''; }, 300); return; }
    send([0x46, ...u16(Math.round((g + 1) * 32767.5))]);
  } else if (trainer.ctl === 'fec') {
    send(fec([0x33, 0xff, 0xff, 0xff, 0xff, ...u16(Math.round((g * 100 + 200) * 100)), 80]));      // page 51: track resistance (0.01 %, offset -200 %), Crr 0.004
  }
}

// ---------- parsing ----------
function parseBikeData(dv) { // FTMS Indoor Bike Data
  const f = dv.getUint16(0, true); let o = 2;
  if (!(f & 1)) o += 2;                                  // instantaneous speed (present when bit 0 is 0)
  if (f & 2) o += 2;                                     // average speed
  if (f & 4) { trainer.cadence = dv.getUint16(o, true) / 2; trainer.cadSeen = true; o += 2; }
  if (f & 8) o += 2;                                     // average cadence
  if (f & 16) o += 3;                                    // total distance
  if (f & 32) o += 2;                                    // resistance level
  if (f & 64) { trainer.power = Math.max(0, dv.getInt16(o, true)); o += 2; }
  if (f & 128) o += 2;                                   // average power
  if (f & 256) o += 5;                                   // energy
  if (f & 512 && o < dv.byteLength) { const h = dv.getUint8(o); if (h) { trainer.hr = h; if (!trainer.hrName) trainer.hrLast = performance.now(); } }
  trainer.last = performance.now(); emit();
}
let crank = null;
function parsePower(dv, cadenceOnly) { // Cycling Power Measurement
  const f = dv.getUint16(0, true); let o = 4;
  if (!cadenceOnly) trainer.power = Math.max(0, dv.getInt16(2, true));
  if (f & 1) o += 1; if (f & 4) o += 2; if (f & 16) o += 6;
  if (f & 32 && o + 4 <= dv.byteLength) {                // crank revolutions -> cadence
    const revs = dv.getUint16(o, true), t = dv.getUint16(o + 2, true);
    if (crank) { const dr = (revs - crank.revs + 65536) % 65536, dt = ((t - crank.t + 65536) % 65536) / 1024;
      if (dt > 0) trainer.cadence = (dr / dt) * 60; else if (performance.now() - crank.at > 2500) trainer.cadence = 0; }
    if (!crank || revs !== crank.revs) crank = { revs, t, at: performance.now() };
    trainer.cadSeen = true;
  }
  if (!cadenceOnly) trainer.last = performance.now();
  emit();
}
function parseHr(dv) { const f = dv.getUint8(0); trainer.hr = f & 1 ? dv.getUint16(1, true) : dv.getUint8(1); trainer.hrLast = performance.now(); emit(); }

// ---------- pairing ----------
export async function connectTrainer() {
  if (!BT_SUPPORT) throw new Error(btHelp());
  device = await navigator.bluetooth.requestDevice({ filters: [{ services: [FTMS] }, { services: [CPS] }, { services: [FEC] }], optionalServices: [FTMS, CPS, HRS, CSC, FEC] });
  device.addEventListener('gattserverdisconnected', onDrop);
  await openTrainer();
  return trainer;
}
async function openTrainer() {
  const gatt = await device.gatt.connect();
  trainer.name = device.name || 'Trainer'; cp = null; trainer.ctl = ''; trainer.cadSeen = false; lastCmd = ''; wahooSim = false; crank = null;
  const svc = async (u) => { try { return await gatt.getPrimaryService(u); } catch (e) { return null; } };
  const chr = async (s, u) => { try { return s && await s.getCharacteristic(u); } catch (e) { return null; } };
  const ftms = await svc(FTMS), cps = await svc(CPS);
  // 1. where the power comes from: FTMS bike data, or the power service
  const data = await chr(ftms, BIKE_DATA);
  if (data) { data.addEventListener('characteristicvaluechanged', (e) => parseBikeData(e.target.value)); await data.startNotifications(); trainer.kind = 'ftms'; }
  const meas = await chr(cps, CP_MEAS);
  if (meas) {                                                // gives power when there's no FTMS, and cadence (crank data) either way
    meas.addEventListener('characteristicvaluechanged', (ev) => parsePower(ev.target.value, trainer.kind === 'ftms'));
    try { await meas.startNotifications(); if (!trainer.kind) trainer.kind = 'power'; } catch (e) {}
  }
  if (!trainer.kind) throw new Error('this device doesn’t send power');
  // 2. hills: FTMS control, else Wahoo's control, else Tacx FE-C
  const fcp = await chr(ftms, FTMS_CP);
  if (fcp) {
    try {
      await fcp.startNotifications();                      // the trainer answers each command here
      await fcp.writeValueWithResponse(new Uint8Array([0x00]));   // request control
      await fcp.writeValueWithResponse(new Uint8Array([0x07]));   // start / resume
      cp = fcp; trainer.ctl = 'ftms';
    } catch (e) { console.warn('FTMS control unavailable', e); }
  }
  if (!cp) {
    const w = await chr(cps, WAHOO_CTL);
    if (w) try { await w.startNotifications(); await w.writeValueWithResponse(new Uint8Array([0x20, 0xee, 0xfc])); cp = w; trainer.ctl = 'wahoo'; } catch (e) { console.warn('Wahoo control unavailable', e); }
  }
  if (!cp) {
    const t = await chr(await svc(FEC), FEC_TX);
    if (t) { cp = t; trainer.ctl = 'fec'; }
  }
  // 3. cadence from a separate sensor on the same device, if the trainer itself didn't give one
  if (!trainer.cadSeen) {
    const c = await chr(await svc(CSC), CSC_MEAS);
    if (c) try { c.addEventListener('characteristicvaluechanged', (e) => parseCsc(e.target.value)); await c.startNotifications(); } catch (e) {}
  }
  trainer.last = performance.now(); emit();
}
let cscCrank = null;
function parseCsc(dv) { // Cycling Speed and Cadence: crank revolutions → cadence
  const f = dv.getUint8(0); let o = 1; if (f & 1) o += 6; if (!(f & 2) || o + 4 > dv.byteLength) return;
  const revs = dv.getUint16(o, true), t = dv.getUint16(o + 2, true), c = cscCrank;
  if (c) { const dr = (revs - c.revs + 65536) % 65536, dt = ((t - c.t + 65536) % 65536) / 1024;
    if (dt > 0) trainer.cadence = (dr / dt) * 60; else if (performance.now() - c.at > 2500) trainer.cadence = 0; }
  if (!c || revs !== c.revs) cscCrank = { revs, t, at: performance.now() };
  trainer.cadSeen = true; emit();
}
async function onDrop() { // try to reconnect a few times (trainers drop briefly when you stop pedaling, etc.)
  emit();
  for (let i = 0; i < 3 && device; i++) { await new Promise((r) => setTimeout(r, 1500 * (i + 1))); try { await openTrainer(); return; } catch (e) {} }
  trainer.kind = ''; trainer.ctl = ''; cp = null; emit();
}
export async function connectHr() {
  if (!BT_SUPPORT) throw new Error(btHelp());
  const d = await navigator.bluetooth.requestDevice({ filters: [{ services: [HRS] }] });
  const gatt = await d.gatt.connect(), m = await (await gatt.getPrimaryService(HRS)).getCharacteristic(HR_MEAS);
  m.addEventListener('characteristicvaluechanged', (e) => parseHr(e.target.value));
  await m.startNotifications();
  trainer.hrName = d.name || 'Heart rate'; trainer.hrLast = performance.now(); emit();
  d.addEventListener('gattserverdisconnected', () => { trainer.hrName = ''; emit(); });
}
export function disconnectTrainer() { const d = device; device = null; trainer.kind = ''; trainer.ctl = ''; cp = null; if (d && d.gatt.connected) d.gatt.disconnect(); emit(); }
