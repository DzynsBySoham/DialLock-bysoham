// Single source of truth for app state. Screens subscribe; nothing reads the DOM to decide state.
import { emit, EV } from '../utils/bus.js';

export const Phase = Object.freeze({
  BOOT: 'BOOT',
  SETUP: 'SETUP',
  LOCKED: 'LOCKED',
  UNLOCKING: 'UNLOCKING',
  VERIFY: 'VERIFY',
  UNLOCKED: 'UNLOCKED',
  LOCKING: 'LOCKING',
  FATAL: 'FATAL',
});

const state = {
  phase: Phase.BOOT,
  vaultExists: false,
  kdfMethod: null,
  entries: [],
  settings: null,
  lockoutUntil: 0,
  totpArmed: false,
  totpFails: 0,
  failedAttempts: 0,
  busy: false,
  busyLabel: '',
  screen: 'entrance',
  search: '',
  category: 'all',
  lastError: null,
};

export function get() { return state; }

export function set(patch, reason = '') {
  Object.assign(state, patch);
  emit(EV.STATE, { state, patch, reason });
  return state;
}

export function setPhase(phase, reason = '') {
  return set({ phase }, reason || phase);
}

export function setBusy(busy, label = '') {
  return set({ busy, busyLabel: label }, 'busy');
}
