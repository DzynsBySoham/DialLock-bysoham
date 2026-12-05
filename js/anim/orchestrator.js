// Vault-opening choreography.
//
// The earlier version rotated the plate with `rotateY` and cut to the dashboard.
// That reads as a card flip because there was no depth behind it, the hardware
// didn't move independently, and nothing bridged the two screens.
//
// This version drives a real hinge:
//   accepted -> lamps -> pins -> bolts -> seal (pressure) -> hinge -> reveal
// Each phase is a CSS variable flip so the whole door is transform/opacity only
// (compositor-friendly), and the reveal hands off to the dashboard by fading the
// darkness out of the new screen rather than cutting to it.
export function prefersReducedMotion() {
  const override = window.__dialockReducedMotion;
  if (typeof override === 'boolean') return override;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, prefersReducedMotion() ? Math.min(ms, 60) : ms));
}

/**
 * Timings in ms. Tuned so each phase begins just before the previous one settles
 * — overlap is what makes machinery feel continuous instead of step-by-step.
 */
export const TIMING = Object.freeze({
  lamps: 260,
  pins: 420,
  bolts: 460,
  seal: 300,
  hinge: 1250,
  light: 900,
  reveal: 520,
});

/** Total time from acceptance to the dashboard being visible. */
export const TOTAL_MS = TIMING.lamps + TIMING.pins + TIMING.bolts + TIMING.seal + TIMING.hinge + TIMING.reveal;

const ORDER = ['accepted', 'lamps', 'pins', 'bolts', 'seal', 'hinge', 'open'];

/**
 * @param {HTMLElement} stage  the .lock-plate element (or a container with one)
 * @param {{onStep?:Function, onComplete?:Function, onSound?:Function}} hooks
 */
export function playUnlockSequence(stage, hooks = {}) {
  let cancelled = false;
  const timers = [];
  const reduced = prefersReducedMotion();

  // Under reduced motion we keep every state change but collapse the timeline.
  const scale = reduced ? 0.08 : 1;
  const at = (ms, fn) => timers.push(setTimeout(() => { if (!cancelled) fn(); }, ms * scale));

  let t = 0;
  const apply = (name) => {
    stage.dataset.mech = name;
    stage.closest('[data-phase]')?.setAttribute('data-phase', name === 'open' ? 'open' : 'opening');
    hooks.onStep?.(name);
    hooks.onSound?.(name);
  };
  const stepAt = (name, delay) => {
    t += delay;
    if (delay === 0) { apply(name); return; }  // no dead frame after acceptance
    at(t, () => apply(name));
  };

  stage.dataset.mech = 'idle';
  stepAt('accepted', 0);
  stepAt('lamps', TIMING.lamps * 0.4);
  stepAt('pins', TIMING.lamps * 0.6);
  stepAt('bolts', TIMING.pins);
  stepAt('seal', TIMING.bolts);
  stepAt('hinge', TIMING.seal);
  stepAt('open', TIMING.hinge);
  at(t + TIMING.reveal, () => { if (!cancelled) hooks.onComplete?.(); });

  return {
    cancel() {
      cancelled = true;
      timers.forEach(clearTimeout);
      stage.dataset.mech = 'idle';
    },
    get cancelled() { return cancelled; },
  };
}

/** Rejection: the door refuses. A short, damped double-kick — no wobble. */
export function playRejectSequence(stage) {
  const host = stage.closest('.lock-plate') || stage;
  host.classList.remove('is-rejected');
  void host.offsetWidth;
  host.classList.add('is-rejected');
  setTimeout(() => host.classList.remove('is-rejected'), 720);
}
