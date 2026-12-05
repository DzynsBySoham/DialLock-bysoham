// Application entry point.
import { assertTrustedContext } from './utils/guard.js';
import { mount, define, navigate, currentRoute, reload } from './core/router.js';
import { get, set, setPhase, Phase } from './core/state.js';
import { on as busOn, EV } from './utils/bus.js';
import { vaultExists } from './auth/enroll.js';
import { loadSettings, isUnlocked } from './auth/session.js';
import { installLockGuards } from './ui/lock.js';
import { initAudio } from './audio/sound.js';
import { createEntrance } from './screens/entrance.js';
import { createVault } from './screens/vault.js';
import { toast } from './utils/dom.js';
import { zeroizeEntries } from './vault/store.js';
import { applyMotionPref, readLocal } from './core/prefs.js';

const APP_VERSION = '1.0.0-phase1';
let booted = false;

async function boot() {
  if (booted) return;
  booted = true;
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

  try {
    await loadSettings();
    const exists = await vaultExists();
    set({ vaultExists: exists }, 'boot');
    setPhase(exists ? Phase.LOCKED : Phase.SETUP, 'boot');
  } catch (err) {
    console.error(err);
    setPhase(Phase.FATAL, 'boot');
    mountEl.innerHTML = '';
    mountEl.append(errorScreen(err));
    return;
  }

  window.__dialockOnForeignUnlock = () => {
    if (isUnlocked()) endSession('other-tab');
  };

  // Locking always returns to the dial.
  busOn(EV.LOCK, ({ reason }) => {
    zeroizeEntries(get().entries);
    if (currentRoute() !== 'entrance') navigate('entrance');
    else reload(); // fresh dial + empty progress, never a half-entered combination
    if (reason === 'auto') toast('Vault auto-locked after inactivity');
    if (reason === 'hidden') toast('Vault locked — it was idle in the background');
    if (reason === 'other-tab') toast('Vault locked — it was opened in another tab');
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
