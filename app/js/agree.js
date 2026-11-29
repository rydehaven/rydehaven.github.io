// agree.js — "Before you ride": shown when EnduroKraft is first opened (and again whenever the Terms change).
// The rider reads the safety points and ticks a box to agree to the Terms of Use and Privacy Policy before riding.
// Their answer is kept on this device (the date and which version of the terms they agreed to).
export const TERMS_VERSION = '2026-11-28';
const AGREE_KEY = 'rydehaven.agreed';
const AGREE_SITE = 'https://rydehaven.github.io';

export function hasAgreed() {
  try { const a = JSON.parse(localStorage.getItem(AGREE_KEY) || 'null'); return !!a && a.v === TERMS_VERSION; } catch (e) { return false; }
}

// resolves once the rider has agreed (straight away if they already have)
export function ensureAgreed() {
  if (hasAgreed()) return Promise.resolve();
  return new Promise((resolve) => {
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
          <li>Other riders see your rider name, country and where you are on the road. Ride chat and race results are public.</li>
        </ul>
        <label class="agree-tick"><input type="checkbox" id="agreeBox">
          <span>I'm 13 or older. I agree to the <a href="${AGREE_SITE}/terms/" target="_blank" rel="noopener">Terms of Use</a> and <a href="${AGREE_SITE}/privacy/" target="_blank" rel="noopener">Privacy Policy</a>, and I ride at my own risk.</span></label>
        <button type="button" id="agreeGo" disabled>Let's ride</button>
      </div>`;
    document.body.appendChild(dlg);
    const box = dlg.querySelector('#agreeBox'), go = dlg.querySelector('#agreeGo');
    box.addEventListener('change', () => { go.disabled = !box.checked; });
    dlg.addEventListener('cancel', (e) => e.preventDefault());          // Esc can't skip it
    go.addEventListener('click', () => {
      if (!box.checked) return;
      try { localStorage.setItem(AGREE_KEY, JSON.stringify({ v: TERMS_VERSION, at: new Date().toISOString() })); } catch (e) {}
      dlg.close(); dlg.remove(); resolve();
    });
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  });
}
