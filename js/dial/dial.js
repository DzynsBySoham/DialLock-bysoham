// The dial component. Owns pointer handling, the rAF loop, and rendering.
// Emits semantic events: 'stopchange', 'settled', 'release'.
import { el, on } from '../utils/dom.js';
import {
  createDialState, applyPointerDelta, release, step, direction, angleToStop,
  stopToAngle, DEG_PER_STOP, wrapAngle, MAX_VELOCITY,
} from './physics.js';
import { playDetent } from '../audio/sound.js';
import { buildDialFace } from './face.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Parse a static SVG fragment from our own source into a node.
 * Trusted-constant only: every call site below is a literal in this file, never
 * user or vault data. Kept because DOMParser yields a realm-correct SVG tree,
 * which avoids the cross-realm `innerHTML` pitfalls of SVG in some engines.
 */
function svgFragment(markup) {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${SVG_NS}">${markup}</svg>`, 'image/svg+xml'
  );
  const frag = document.createDocumentFragment();
  for (const child of [...doc.documentElement.childNodes]) frag.appendChild(document.importNode(child, true));
  return frag;
}

/**
 * @param {{label?:string, interactive?:boolean, reducedMotion?:boolean}} opts
 */
export function createDial(opts = {}) {
  const { label = 'Combination dial', interactive = true } = opts;
  let state = createDialState(0);
  let raf = null;
  let last = 0;
  let velocitySamples = [];
  const listeners = new Map();
  let coarsePointer = window.matchMedia('(pointer: coarse)').matches;

  const root = el('div.dial-shell', { role: 'group', 'aria-label': label });
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'dial-svg');
  svg.setAttribute('viewBox', '0 0 400 400');
  // Interactive dials expose a slider role, so they must not be aria-hidden.
  if (!interactive) svg.setAttribute('aria-hidden', 'true');

  // --- Dial face ------------------------------------------------------------
  // Geometry/material live in face.js; this file owns motion and input only.
  const face = buildDialFace(svg, { interactive });

  // --- Readout ---------------------------------------------------------------
  // Named children: render() must never index into the DOM by position.
  const readoutValue = el('span.dial-readout-value.mono', {}, '00');
  const readoutSub = el('span.dial-readout-sub', {}, 'STOP 1 OF 4');
  const readout = el('div.dial-readout', { 'aria-live': 'polite', 'aria-atomic': 'true' },
    el('span.dial-readout-label', {}, 'CURRENT'),
    readoutValue,
    readoutSub
  );
  const directionBadge = el('div.dial-direction', { 'aria-hidden': 'true' }, '—');
  const hint = el('p.dial-hint', {}, interactive
    ? 'Drag the dial. Tap the indicator to set a number.'
    : 'Preview dial');

  root.append(svg, readout, directionBadge, hint);

  // --- Interaction -----------------------------------------------------------
  function pointerAngle(evt) {
    const r = svg.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return (Math.atan2(evt.clientY - cy, evt.clientX - cx) * 180) / Math.PI;
  }

  function startLoop() {
    if (raf) return;
    // `last` must be stamped in the SAME clock the rAF callback reports, so the
    // first dt is measured, not assumed. Seeding it here (outside the callback)
    // mixes clocks whenever the two are not the same origin, which produces a
    // negative dt — and an unclamped negative dt propels the dial at enormous
    // velocity. `last = null` means "first frame".
    last = null;
    raf = requestAnimationFrame(loop);
  }
  function loop(now) {
    // Clamp to a sane window. A frame delta can be zero, negative (clock skew,
    // tab restore, a suspended context) or absurdly long (tab was hidden); all
    // three must be ignored rather than integrated.
    const raw = last === null ? 0 : (now - last) / 1000;
    const dt = Math.min(0.05, Math.max(0, raw));
    last = now;
    const wasDragging = state.dragging;
    const res = step(state, dt);
    state = res.state;
    if (res.tick) fire('stopchange', { stop: state.stop, direction: direction(state) });
    render();
    if (res.snapped && !wasDragging) {
      fire('settled', { stop: state.stop });
      raf = null;
      return;
    }
    raf = requestAnimationFrame(loop);
  }

  function fire(type, detail) {
    for (const fn of listeners.get(type) || []) fn(detail);
  }

  function render() {
    face.rotor.setAttribute('transform', `rotate(${state.angle} 200 200)`);
    readoutValue.textContent = String(state.stop).padStart(2, '0');
    const d = direction(state);
    directionBadge.textContent = d === 1 ? '↻ CW' : d === -1 ? '↺ CCW' : '—';
    directionBadge.dataset.dir = String(d);
    svg.setAttribute('aria-valuenow', String(state.stop));
    svg.setAttribute('aria-valuetext', `Number ${state.stop}`);
  }

  if (interactive) {
    on(svg, 'pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // Capture keeps the drag alive outside the SVG bounds. It is an
      // optimisation, not a requirement: without it the drag still works, so a
      // missing or throwing implementation must never break the pointerdown.
      try { svg.setPointerCapture?.(e.pointerId); } catch { /* drag still works */ }
      velocitySamples = [];
      state = { ...state, dragging: true, lastPointerAngle: pointerAngle(e), velocity: 0 };
      root.classList.add('is-turning');
      fire('dragstart', { stop: state.stop });
      e.preventDefault();
    });

    on(svg, 'pointermove', (e) => {
      if (!state.dragging) return;
      if (e.pointerType !== coarsePointer) coarsePointer = e.pointerType === 'touch';
      const prevStop = state.stop;
      const before = state.angle;
      state = applyPointerDelta(state, pointerAngle(e));
      velocitySamples.push({ t: performance.now(), a: state.unwrapped });
      if (velocitySamples.length > 8) velocitySamples.shift();
      if (state.stop !== prevStop) {
        fire('stopchange', { stop: state.stop, direction: deltaSign(before, state.angle) });
        // Strike strength tracks angular speed: a slow turn ticks softly and
        // darkly, a fast spin is brighter and harder.
        const speed = Math.min(1, Math.abs(state.velocity) / MAX_VELOCITY);
        playDetent(0.3 + speed * 0.9);
      }
      render();
    });

    const finish = (e) => {
      root.classList.remove('is-turning');
      if (!state.dragging) return;
      try { if (svg.hasPointerCapture?.(e.pointerId)) svg.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      state = release(state);
      // Refine release velocity from the sample window.
      if (velocitySamples.length >= 2) {
        const first = velocitySamples[0], lastS = velocitySamples[velocitySamples.length - 1];
        const dt = (lastS.t - first.t) / 1000;
        if (dt > 0.005) state.velocity = (lastS.a - first.a) / dt;
      }
      state = release(state);
      fire('release', { stop: state.stop, velocity: state.velocity });
      startLoop();
    };
    on(svg, 'pointerup', finish);
    on(svg, 'pointercancel', finish);
    on(svg, 'lostpointercapture', finish);
    on(svg, 'contextmenu', (e) => e.preventDefault());

    // Mouse wheel = one detent per notch. Passive listeners cannot preventDefault,
    // so the page would scroll while dialling; hence an explicit false.
    on(svg, 'wheel', (e) => {
      e.preventDefault();
      const dir = e.deltaY > 0 ? 1 : -1;
      const next = (state.stop + dir + 100) % 100;
      state = { ...state, dragging: false, velocity: 0, angle: stopToAngle(next), stop: next };
      playDetent(0.45);
      render();
      fire('stopchange', { stop: next, direction: dir });
      fire('settled', { stop: next });
    }, { passive: false });

    // Keyboard alternative — no drag required. Arrow = ±1 stop.
    on(svg, 'keydown', (e) => {
      const stepBy = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (stepBy) {
        e.preventDefault();
        const next = (state.stop + stepBy + 100) % 100;
        state = { ...state, dragging: false, velocity: 0, angle: stopToAngle(next), stop: next };
        playDetent(0.5);
        render();
        fire('stopchange', { stop: next, direction: stepBy });
        fire('settled', { stop: next });
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : 99;
        state = { ...state, dragging: false, velocity: 0, angle: stopToAngle(next), stop: next };
        render();
        fire('stopchange', { stop: next, direction: 0 });
        fire('settled', { stop: next });
      }
    });
  }

  function deltaSign(a, b) {
    let d = wrapAngle(b) - wrapAngle(a);
    if (d > 180) d -= 360;
    if (d <= -180) d += 360;
    return d > 0 ? 1 : d < 0 ? -1 : 0;
  }

  render();

  svg.setAttribute('tabindex', interactive ? '0' : '-1');
  svg.setAttribute('role', 'slider');
  svg.setAttribute('aria-label', `${label}. Use Left and Right arrow keys to turn.`);
  svg.setAttribute('aria-valuemin', '0');
  svg.setAttribute('aria-valuemax', '99');
  render();

  return {
    el: root,
    svg,
    get stop() { return state.stop; },
    get angle() { return state.angle; },
    get isDragging() { return state.dragging; },
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type)?.delete(fn);
    },
    setStop(n) {
      const v = ((Math.round(n) % 100) + 100) % 100;
      state = { ...state, dragging: false, velocity: 0, angle: stopToAngle(v), stop: v };
      render();
      fire('stopchange', { stop: v, direction: 0 });
      fire('settled', { stop: v });
    },
    nudge(delta) { this.setStop(state.stop + delta); },
    setSubLabel(text) { readoutSub.textContent = text; },
    pulse() {
      root.classList.remove('is-pulsing');
      void root.offsetWidth;
      root.classList.add('is-pulsing');
    },
    reject() {
      root.classList.remove('is-rejecting');
      void root.offsetWidth;
      root.classList.add('is-rejecting');
      setTimeout(() => root.classList.remove('is-rejecting'), 700);
    },
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      listeners.clear();
      root.remove();
    },
  };
}

export { angleToStop, DEG_PER_STOP };
