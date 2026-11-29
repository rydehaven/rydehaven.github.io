// agree.js — "Before you ride": shown when EnduroKraft is first opened (and again whenever the Terms change).
// The rider says how old they are, reads the safety points and agrees to the Terms of Use and Privacy Policy.
//   13 or older: the full game.
//   Under 13: Kids mode. Ride, race the clock, KOMs and the garage all work, but chat, riding with others online and
//   EnduroKraft Remote are off, so nothing about the child leaves the device. (US law, COPPA, would otherwise need a
//   parent's verified permission first.)
// Only the answer is kept on this device: the date, the version of the terms, and whether Kids mode is on. Not the age.
export const TERMS_VERSION = '2026-11-28.2';
const AGREE_KEY = 'rydehaven.agreed';
const AGREE_SITE = 'https://rydehaven.github.io';

function agreeRecord() { try { return JSON.parse(localStorage.getItem(AGREE_KEY) || 'null'); } catch (e) { return null; } }
export function hasAgreed() { const a = agreeRecord(); return !!a && a.v === TERMS_VERSION; }
// Kids mode stays on even if the terms change later (only clearing the app's data resets it)
export function isKid() { const a = agreeRecord(); return !!(a && a.kid); }

const AGREE_CSS = `
#agreeDlg{border:1px solid rgba(0,194,255,.35);background:linear-gradient(160deg,#0c1c33,#050d1c);color:#eaf6ff;padding:0;width:min(520px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;clip-path:polygon(16px 0,100% 0,100% calc(100% - 16px),calc(100% - 16px) 100%,0 100%,0 16px);font-family:'Space Grotesk',system-ui,-apple-system,sans-serif}
#agreeDlg::backdrop{background:rgba(2,6,14,.85)}
.agree{padding:22px 24px 24px}
.agree h2{margin:0 0 14px;font-family:'Rajdhani','Barlow Condensed',sans-serif;font-weight:700;font-size:30px;line-height:1.1;text-transform:uppercase;letter-spacing:.06em;color:#fff}
.agree-warn{background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.45);padding:12px 14px;margin:0 0 14px}.agree-warn b{color:#fbbf24}.agree-warn p{margin:6px 0 0;font-size:15px;line-height:1.5;color:#e6edf5}.agree-warn p b{color:#fff}
.agree-list{margin:0 0 16px;padding-left:20px;font-size:15px;line-height:1.5;color:#cfe1ee}.agree-list li{margin:4px 0}
.agree-age{display:flex;align-items:center;gap:12px;margin:0 0 16px;font-size:16px;font-weight:600}
.agree-age input{width:84px;padding:10px 12px;border:1px solid rgba(0,194,255,.35);background:#0a1628;color:#fff;font:inherit;font-size:18px;text-align:center}
.agree-kids{background:rgba(0,194,255,.08);border:1px solid rgba(0,194,255,.35);padding:12px 14px;margin:0 0 16px;font-size:15px;line-height:1.5;color:#e6edf5}.agree-kids b{color:#00c2ff}
.agree-tick{display:flex;gap:10px;align-items:flex-start;font-size:15px;line-height:1.45;cursor:pointer;margin:0 0 16px}.agree-tick input{width:22px;height:22px;margin:1px 0 0;flex:none;accent-color:#1e90ff}.agree-tick a{color:#00c2ff}
#agreeGo{width:100%;padding:14px;border:0;background:linear-gradient(135deg,#00c2ff,#0a6cff);color:#00121f;font-family:'Rajdhani','Barlow Condensed',sans-serif;font-weight:700;font-size:20px;line-height:1;text-transform:uppercase;letter-spacing:.08em;cursor:pointer;clip-path:polygon(10px 0,100% 0,100% calc(100% - 10px),calc(100% - 10px) 100%,0 100%,0 10px)}#agreeGo:disabled{opacity:.4;cursor:default}
#agreeDlg [hidden]{display:none!important}`;

// resolves once the rider has agreed (straight away if they already have)
export function ensureAgreed() {
  if (hasAgreed()) return Promise.resolve();
  const before = agreeRecord();
  return new Promise((resolve) => {
    if (!document.getElementById('agreeCss')) { const st = document.createElement('style'); st.id = 'agreeCss'; st.textContent = AGREE_CSS; document.head.appendChild(st); }
    const dlg = document.createElement('dialog');
    dlg.id = 'agreeDlg';
    dlg.innerHTML = `
      <div class="agree">
        <h2>Before you ride</h2>
        <div class="agree-warn">
          <b>Ride safely</b>
          <p>Indoor cycling is hard exercise. Check with a doctor before you start, especially if you have a heart condition, high blood pressure, an injury, or haven't exercised in a while.</p>
          <p><b>Stop right away</b> if you feel chest pain, dizziness, faintness or any pain that worries you.</p>
        </div>
        <ul class="agree-list">
          <li>Set up your bike and trainer the way their makers say, and keep children and pets away from it while you ride.</li>
          <li>Climbs can feel steep. Choose a trainer difficulty you're comfortable with.</li>
          <li id="agreePublic">Other riders see your rider name, country and where you are on the road. Ride chat and race results are public.</li>
        </ul>
        <label class="agree-age" id="agreeAgeRow">How old are you? <input type="number" id="agreeAge" inputmode="numeric" min="1" max="120" placeholder="Age"></label>
        <div class="agree-kids" id="agreeKids" hidden><b>Kids mode</b><br>You can ride, race, chase KOMs and build your bike. Chat, riding with others online and EnduroKraft Remote are switched off, so nothing about you is shared. Ride with a grown-up nearby.</div>
        <label class="agree-tick" id="agreeTickRow" hidden><input type="checkbox" id="agreeBox"><span id="agreeText"></span></label>
        <button type="button" id="agreeGo" disabled>Let's ride</button>
      </div>`;
    document.body.appendChild(dlg);
    const age = dlg.querySelector('#agreeAge'), box = dlg.querySelector('#agreeBox'), go = dlg.querySelector('#agreeGo');
    const kidsBox = dlg.querySelector('#agreeKids'), tickRow = dlg.querySelector('#agreeTickRow'), text = dlg.querySelector('#agreeText'), pub = dlg.querySelector('#agreePublic');
    const links = `<a href="${AGREE_SITE}/terms/" target="_blank" rel="noopener">Terms of Use</a> and <a href="${AGREE_SITE}/privacy/" target="_blank" rel="noopener">Privacy Policy</a>`;
    let kid = null;
    const setKid = (k) => {
      if (k === kid) return; kid = k; box.checked = false;
      kidsBox.hidden = k !== true; pub.hidden = k === true; tickRow.hidden = k === null;
      text.innerHTML = k ? `A parent or guardian has read the safety notes and the ${links} with me.` : `I agree to the ${links}, and I ride at my own risk.`;
      go.disabled = true;
    };
    // someone already in Kids mode (asked again because the terms changed) stays in Kids mode
    if (before && before.kid) { dlg.querySelector('#agreeAgeRow').hidden = true; setKid(true); }
    age.addEventListener('input', () => { const n = parseInt(age.value, 10); setKid(n >= 1 && n <= 120 ? n < 13 : null); });
    box.addEventListener('change', () => { go.disabled = !box.checked || kid === null; });
    dlg.addEventListener('cancel', (e) => e.preventDefault());          // Esc can't skip it
    go.addEventListener('click', () => {
      if (!box.checked || kid === null) return;
      try { localStorage.setItem(AGREE_KEY, JSON.stringify({ v: TERMS_VERSION, at: new Date().toISOString(), kid })); } catch (e) {}
      dlg.close(); dlg.remove(); resolve();
    });
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  });
}
