// Non-secret UI preferences. Safe for localStorage: no credentials, no key material.
export function applyMotionPref(value) {
  // null/'auto' = follow the OS. Pages can override for accessibility testing.
  if (value === 'reduce') window.__dialockReducedMotion = true;
  else if (value === 'full') window.__dialockReducedMotion = false;
  else window.__dialockReducedMotion = undefined;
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
