// Keeps the vault from being left unlocked in the background.
import { isUnlocked, endSession, idleFor } from '../auth/session.js';
import { get } from '../core/state.js';
import { prefersReducedMotion } from '../anim/orchestrator.js';

export function installLockGuards() {
  // Refresh/close = locked by design: the key is only ever in memory.
  window.addEventListener('pagehide', () => { if (isUnlocked()) endSession('pagehide'); });

  // Tab switching must not destroy work in progress. Instead, on return we
  // enforce the auto-lock deadline that elapsed while the tab was hidden
  // (background timers are throttled, so we compare wall-clock idle time).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      window.__dialockWasHidden = true;
      return;
    }
    if (!isUnlocked()) return;
    const limit = get().settings?.autoLockMs;
    if (limit > 0 && idleFor() > limit) { endSession('hidden'); return; }
    // Opt-in: an unlocked vault that was left in the background asks for the
    // second lock before it will show anything again.
    if (window.__dialockWasHidden && get().settings?.confirmHiddenTab && get().settings?.totpLabel) {
      window.__dialockWasHidden = false;
      window.__dialockRequireConfirm?.();
    }
  });

  // Cross-tab coordination: only one tab may hold the vault open, because two
  // unlocked tabs would overwrite each other's records.
  if ('BroadcastChannel' in window) {
    const ch = new BroadcastChannel('dialock-session');
    window.__dialockChannel = ch;
    window.__dialockOnForeignUnlock = () => {};
    ch.addEventListener('message', (e) => {
      if (e.data === 'unlocked') window.__dialockOnForeignUnlock?.();
    });
  }

  // Explicit no-store for the document itself.
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Cache-Control';
  meta.content = 'no-store';
  document.head.appendChild(meta);
}

export function reducedMotionNow() { return prefersReducedMotion(); }
