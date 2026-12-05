// In-memory session. The VEK handle lives ONLY here — never in localStorage,
// never in IndexedDB, never in a URL. Refresh, tab close, or crash = locked.
import { get, set, setPhase, Phase } from '../core/state.js';
import { emit, EV } from '../utils/bus.js';
import { metaGet, metaSet } from '../db/idb.js';

let vek = null;            // CryptoKey | null
let lockTimer = null;
let lastActivity = Date.now();

const DEFAULT_SETTINGS = Object.freeze({
  autoLockMs: 5 * 60 * 1000,
  clipboardClearMs: 30 * 1000,
  sound: true,
  reducedMotion: null, // null = follow OS
  generator: { length: 20, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true },
  totpLabel: '',           // '' = authenticator step disabled
  confirmHiddenTab: false, // true = require the authenticator after returning from a hidden tab
});

export function isUnlocked() { return vek !== null; }
export function currentVek() { if (!vek) throw new Error('vault is locked'); return vek; }

export function beginSession(key) {
  vek = key;
  lastActivity = Date.now();
  armAutoLock();
  setPhase(Phase.UNLOCKED, 'session:begin');
  // Other tabs must relock: two unlocked tabs would diverge on writes.
  try { window.__dialockChannel?.postMessage('unlocked'); } catch { /* ignore */ }
  emit(EV.UNLOCKED);
}

export function idleFor() { return Date.now() - lastActivity; }

export function endSession(reason = 'manual') {
  if (!vek) return;
  vek = null;
  disarmAutoLock();
  setPhase(Phase.LOCKED, 'session:end');
  emit(EV.LOCK, { reason });
}

export function touch() {
  lastActivity = Date.now();
  armAutoLock();
}

function armAutoLock() {
  disarmAutoLock();
  const ms = get().settings?.autoLockMs ?? DEFAULT_SETTINGS.autoLockMs;
  if (!ms || ms < 0) return;
  lockTimer = setTimeout(() => endSession('auto'), ms);
}

function disarmAutoLock() {
  if (lockTimer) { clearTimeout(lockTimer); lockTimer = null; }
}

export async function loadSettings() {
  const saved = await metaGet('settings');
  const merged = {
    ...DEFAULT_SETTINGS,
    ...(saved || {}),
    generator: { ...DEFAULT_SETTINGS.generator, ...(saved?.generator || {}) },
  };
  set({ settings: merged }, 'settings:load');
  return merged;
}

export async function saveSettings(patch) {
  const next = {
    ...get().settings,
    ...patch,
    generator: { ...get().settings.generator, ...(patch.generator || {}) },
  };
  await metaSet('settings', next);
  set({ settings: next }, 'settings:save');
  if (isUnlocked()) armAutoLock();
  return next;
}

export { DEFAULT_SETTINGS };
