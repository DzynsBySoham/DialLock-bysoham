// Non-secret UI preferences. Safe for localStorage: no credentials, no key material.
import { setSoundDetail } from '../audio/sound.js';

export function applyMotionPref(value) {
  // null/'auto' = follow the OS. Pages can override for accessibility testing.
  if (value === 'reduce') window.__dialockReducedMotion = true;
  else if (value === 'full') window.__dialockReducedMotion = false;
  else window.__dialockReducedMotion = undefined;

  // Keep the sound design in step with the motion preference: same intent
  // (less ornament), independent controls (sound is still togglable on its own).
  const reduced = window.__dialockReducedMotion === true
    || (window.__dialockReducedMotion === undefined
        && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  setSoundDetail(reduced ? 'reduced' : 'full');
}

export function readLocal(key, fallback = null) {
  try {
    const raw = localStorage.getItem(`dialock.${key}`);
    return raw == null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}

export function writeLocal(key, value) {
  try { localStorage.setItem(`dialock.${key}`, JSON.stringify(value)); } catch { /* storage may be blocked */ }
}
