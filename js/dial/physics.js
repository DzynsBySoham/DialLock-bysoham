// Dial physics. Pure functions — no DOM, fully unit-testable.
// Model: the dial has a continuous angle. Pointer drag adds angular delta.
// On release, we keep the release velocity and decay it, snapping to the
// nearest detent with a critically-damped spring once velocity is low.

export const DIAL_SIZE = 100;            // 100 stops = 3.6° per detent
export const DEG_PER_STOP = 360 / DIAL_SIZE;
export const MAX_VELOCITY = 2200;        // deg/s clamp, prevents absurd flings
export const FRICTION = 3.2;             // per-second exponential decay
export const SNAP_STIFFNESS = 220;       // spring k
export const SNAP_DAMPING = 22;          // ~critical: 2*sqrt(k)
export const VELOCITY_SNAP_THRESHOLD = 90; // deg/s — below this, start snapping

export function wrapAngle(deg) {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/** Signed shortest angular delta a -> b, in (-180, 180]. */
export function shortestDelta(a, b) {
  let d = wrapAngle(b) - wrapAngle(a);
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

export function angleToStop(angleDeg) {
  const idx = Math.round(wrapAngle(angleDeg) / DEG_PER_STOP) % DIAL_SIZE;
  return (idx + DIAL_SIZE) % DIAL_SIZE;
}

export function stopToAngle(stop) {
  return wrapAngle(stop * DEG_PER_STOP);
}

/** Small deterministic wobble so a stop never feels perfectly synthetic. */
export function detentOffset(stop, seed = 0) {
  const x = Math.sin((stop + 1) * 12.9898 + seed * 78.233) * 43758.5453;
  return (x - Math.floor(x) - 0.5) * 0.22;
}

export function createDialState(initialStop = 0) {
  return {
    angle: stopToAngle(initialStop),
    stop: initialStop,
    velocity: 0,
    dragging: false,
    lastPointerAngle: 0,
    unwrapped: stopToAngle(initialStop), // accumulates multi-revolution travel
    revolutions: 0,
    seed: Math.random() * 1000,
  };
}

/** Apply pointer delta. Returns new state object (never mutates in place). */
export function applyPointerDelta(state, pointerAngleDeg) {
  const last = state.dragging ? state.lastPointerAngle : pointerAngleDeg;
  let delta = shortestDelta(last, pointerAngleDeg);
  if (Math.abs(delta) > 90) delta = 0; // guard against atan2 wrap artifacts
  const unwrapped = state.unwrapped + delta;
  return {
    ...state,
    dragging: true,
    lastPointerAngle: pointerAngleDeg,
    angle: wrapAngle(state.angle + delta),
    unwrapped,
    revolutions: Math.floor(unwrapped / 360),
    velocity: delta * 60, // rough instantaneous deg/s, smoothed by caller
    stop: angleToStop(state.angle + delta),
  };
}

export function release(state) {
  const v = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, state.velocity));
  return { ...state, dragging: false, velocity: v };
}

/**
 * Advance the dial by dt seconds while free or snapping.
 * Returns { state, snapped, tick } where tick is true when the stop index changed.
 */
export function step(state, dt) {
  if (state.dragging) return { state, snapped: false, tick: false };
  const prevStop = state.stop;
  let angle = state.angle;
  let velocity = state.velocity;

  if (Math.abs(velocity) > VELOCITY_SNAP_THRESHOLD) {
    angle = wrapAngle(angle + velocity * dt);
    velocity *= Math.exp(-FRICTION * dt);
    if (Math.abs(velocity) < VELOCITY_SNAP_THRESHOLD) velocity = 0;
    return {
      state: { ...state, angle, velocity, stop: angleToStop(angle) },
      snapped: false,
      tick: angleToStop(angle) !== prevStop,
    };
  }

  // Spring toward the nearest detent, including a tiny mechanical bias.
  const target = stopToAngle(angleToStop(angle));
  const delta = shortestDelta(angle, target + detentOffset(state.stop, state.seed));
  const accel = delta * SNAP_STIFFNESS - velocity * SNAP_DAMPING;
  velocity += accel * dt;
  angle = wrapAngle(angle + velocity * dt);

  const settled = Math.abs(delta) < 0.02 && Math.abs(velocity) < 0.02;
  const next = settled
    ? { ...state, angle: target, velocity: 0, stop: angleToStop(target) }
    : { ...state, angle, velocity, stop: angleToStop(angle) };

  return { state: next, snapped: settled, tick: next.stop !== prevStop };
}

/** Direction of travel for UI affordances: 1 = clockwise, -1 = counter-clockwise. */
export function direction(state) {
  if (state.velocity > 4) return 1;
  if (state.velocity < -4) return -1;
  return 0;
}
