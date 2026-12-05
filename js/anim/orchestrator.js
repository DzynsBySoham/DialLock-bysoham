// Vault-opening sequence. Pure CSS classes + timings, cancellable, reduced-motion aware.
export function prefersReducedMotion() {
  const override = window.__dialockReducedMotion;
  if (typeof override === 'boolean') return override;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, prefersReducedMotion() ? Math.min(ms, 60) : ms));
}

export const TIMING = Object.freeze({
  pinsRetract: 320,
  boltsSlide: 340,
  dialFinal: 420,
  doorSwing: 900,
  lightUp: 520,
  reveal: 380,
});

/**
 * Drives the door. Returns { cancel } so an interruption (tab hidden, error)
 * can reset the visuals instead of leaving a half-open door.
 */
export function playUnlockSequence(stage, hooks = {}) {
  let cancelled = false;
  const timers = [];
  const at = (ms, fn) => timers.push(setTimeout(() => { if (!cancelled) fn(); }, prefersReducedMotion() ? Math.min(ms, 80) : ms));

  stage.dataset.state = 'accepted';
  hooks.onStep?.('accepted');

  at(120, () => { stage.dataset.state = 'pins'; hooks.onStep?.('pins'); });
  at(120 + TIMING.pinsRetract, () => { stage.dataset.state = 'bolts'; hooks.onStep?.('bolts'); });
  at(120 + TIMING.pinsRetract + TIMING.boltsSlide, () => { stage.dataset.state = 'door'; hooks.onStep?.('door'); });
  at(120 + TIMING.pinsRetract + TIMING.boltsSlide + TIMING.doorSwing, () => { stage.dataset.state = 'open'; hooks.onStep?.('open'); });
  at(120 + TIMING.pinsRetract + TIMING.boltsSlide + TIMING.doorSwing + TIMING.lightUp, () => { hooks.onComplete?.(); });

  return {
    cancel() {
      cancelled = true;
      timers.forEach(clearTimeout);
      stage.dataset.state = 'idle';
    },
    get cancelled() { return cancelled; },
  };
}

/** Rejection shake for the whole entrance. */
export function playRejectSequence(stage) {
  stage.classList.remove('is-rejected');
  void stage.offsetWidth;
  stage.classList.add('is-rejected');
  setTimeout(() => stage.classList.remove('is-rejected'), 620);
}
