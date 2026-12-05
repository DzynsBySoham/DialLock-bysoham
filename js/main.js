// Application entry point.
import { assertTrustedContext } from './utils/guard.js';
import { mount, define, navigate, currentRoute, reload } from './core/router.js';
import { get, set, setPhase, Phase } from './core/state.js';
import { on as busOn, EV } from './utils/bus.js';
import { vaultExists } from './auth/enroll.js';
import { loadSettings, isUnlocked } from './auth/session.js';
import { installLockGuards } from './ui/lock.js';
import { initAudio } from './audio/sound.js';
import { createEntrance, takePendingVek } from './screens/entrance.js';
import { createVault } from './screens/vault.js';
import { createVerify } from './screens/verify.js';
import { beginSession, saveSettings } from './auth/session.js';
import { openModal } from './ui/modal.js';
import { el, toast } from './utils/dom.js';
import { zeroizeEntries } from './vault/store.js';
import { applyMotionPref, readLocal } from './core/prefs.js';

const APP_VERSION = '1.0.0-phase1';
let booted = false;
// Exposed so harnesses can await real boot completion instead of guessing at
// a sleep. Harmless in production: it is just a promise handle.
export let bootSettled;

async function boot() {
  if (booted) return bootSettled;
  booted = true;
  bootSettled = runBoot();
  return bootSettled;
}

async function runBoot() {
  assertTrustedContext();
  installLockGuards();
  applyMotionPref(readLocal('reducedMotion', null));

  // Unlock audio on the first gesture (autoplay policy) without playing anything.
  const arm = () => { initAudio(); window.removeEventListener('pointerdown', arm); window.removeEventListener('keydown', arm); };
  window.addEventListener('pointerdown', arm, { once: true });
  window.addEventListener('keydown', arm, { once: true });

  const mountEl = document.getElementById('app');
  mount(mountEl);

  define('entrance', createEntrance);
  define('vault', createVault);
  define('verify', ({ mode = 'unlock' } = {}) => {
    // Reaching this screen means the combination was proven locally, so a
    // direct visit with no pending unlock is impossible.
    const vek = takePendingVek();
    if (mode === 'unlock' && !vek) {
      // Nothing pending: bounce back rather than showing a dead end.
      queueMicrotask(() => navigate('entrance'));
      return { el: el('div'), destroy() {} };
    }
    return createVerify({
      mode,
      onPass: async () => {
        if (mode === 'unlock') {
          beginSession(vek);
          navigate('vault');
          return;
        }
        await saveSettings({ confirmHiddenTab: true });
        openModal({
          title: 'Second lock active',
          body: el('div', {},
            el('p', {}, 'From now on the dial will ask for a 6-digit code before the vault opens.'),
            el('p.small.muted', {}, 'DIALOCK never stores your secret key or the codes. If you lose the app, your Recovery Key still opens the vault.')
          ),
        });
        navigate('vault');
      },
      onCancel: () => navigate('entrance'),
    });
  });

  try {
    await loadSettings();
    const exists = await vaultExists();
    set({ vaultExists: exists }, 'boot');
    setPhase(exists ? Phase.LOCKED : Phase.SETUP, 'boot');
  } catch (err) {
    console.error(err);
    setPhase(Phase.FATAL, 'boot');
    if (mountEl) {
      mountEl.innerHTML = '';
      mountEl.append(errorScreen(err));
    }
    return;
  }

  window.__dialockOnForeignUnlock = () => {
    if (isUnlocked()) endSession('other-tab');
  };

  // Opt-in re-confirmation when the user comes back to a vault they left open
  // in the background. Cheapest honest version of "prove it is still you":
  // relock and require the combination + second lock again.
  window.__dialockRequireConfirm = () => {
    if (!isUnlocked()) return;
    endSession('confirm');
  };

  // Locking always returns to the dial.
  busOn(EV.LOCK, ({ reason }) => {
    zeroizeEntries(get().entries);
    if (currentRoute() !== 'entrance') navigate('entrance');
    else reload(); // fresh dial + empty progress, never a half-entered combination
    if (reason === 'auto') toast('Vault auto-locked after inactivity');
    if (reason === 'hidden') toast('Vault locked — it was idle in the background');
    if (reason === 'other-tab') toast('Vault locked — it was opened in another tab');
    if (reason === 'confirm') toast('Vault relocked — background tab');
    if (reason === 'pagehide') return;
  });

  navigate('entrance');
  console.info(`DIALOCK ${APP_VERSION} ready · phase=${get().phase}`);
}

function errorScreen(err) {
  const d = document.createElement('div');
  d.className = 'fatal';
  const h = document.createElement('h1'); h.textContent = 'DIALOCK could not start';
  const p = document.createElement('p');
  p.textContent = 'This browser refused local storage access. Private browsing modes and strict storage settings can cause this. Your data has not been changed.';
  const pre = document.createElement('pre'); pre.textContent = String(err?.message || err);
  d.append(h, p, pre);
  return d;
}

document.addEventListener('DOMContentLoaded', boot, { once: true });
if (document.readyState !== 'loading') boot();
