// The dial component. Owns pointer handling, the rAF loop, and rendering.
// Emits semantic events: 'stopchange', 'settled', 'release'.
import { el, on } from '../utils/dom.js';
import {
  createDialState, applyPointerDelta, release, step, direction, angleToStop,
  stopToAngle, DEG_PER_STOP, wrapAngle,
} from './physics.js';
import { playDetent } from '../audio/sound.js';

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

  // --- Dial face: bezel, ticks, numerals, knurled grip, indicator -------------
  const defs = document.createElementNS(SVG_NS, 'defs');
  defs.append(svgFragment(`
    <radialGradient id="faceGrad" cx="42%" cy="34%" r="72%">
      <stop offset="0%" stop-color="#4a4f57"/>
      <stop offset="45%" stop-color="#2b2f35"/>
      <stop offset="100%" stop-color="#141619"/>
    </radialGradient>
    <linearGradient id="bezelGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#9aa1aa"/>
      <stop offset="18%" stop-color="#5c626b"/>
      <stop offset="50%" stop-color="#33373d"/>
      <stop offset="82%" stop-color="#5c626b"/>
      <stop offset="100%" stop-color="#23262b"/>
    </linearGradient>
    <linearGradient id="knurlGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#6d737c"/>
      <stop offset="50%" stop-color="#2f3339"/>
      <stop offset="100%" stop-color="#5a6069"/>
    </linearGradient>
    <filter id="softShadow" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#000" flood-opacity="0.85"/>
    </filter>`));

  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('filter', 'url(#softShadow)');
  g.append(svgFragment(`
    <circle cx="200" cy="200" r="192" fill="url(#bezelGrad)"/>
    <circle cx="200" cy="200" r="176" fill="#0f1114"/>
    <g id="knurl"></g>
    <circle cx="200" cy="200" r="146" fill="url(#faceGrad)"/>
    <circle cx="200" cy="200" r="146" fill="none" stroke="#000" stroke-opacity=".55" stroke-width="2"/>
    <g id="ticks"></g>
    <g id="numerals"></g>`));
  svg.append(defs, g);

  // Knurled outer grip: 120 machined teeth.
  const knurl = g.querySelector('#knurl');
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 2;
    const r1 = 168, r2 = 178;
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', 200 + Math.cos(a) * r1);
    line.setAttribute('y1', 200 + Math.sin(a) * r1);
    line.setAttribute('x2', 200 + Math.cos(a) * r2);
    line.setAttribute('y2', 200 + Math.sin(a) * r2);
    line.setAttribute('stroke', i % 2 ? '#1a1d21' : '#6b717a');
    line.setAttribute('stroke-width', '1.4');
    line.setAttribute('stroke-opacity', i % 2 ? '.9' : '.45');
    knurl.appendChild(line);
  }
  // Ticks + engraved numerals. Every 5th tick is long; numerals every 10.
  const ticks = g.querySelector('#ticks');
  const numerals = g.querySelector('#numerals');
  for (let i = 0; i < 100; i++) {
    const a = (i / 100) * Math.PI * 2 - Math.PI / 2;
    const major = i % 5 === 0;
    const len = major ? 20 : 10;
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', 200 + Math.cos(a) * 138);
    line.setAttribute('y1', 200 + Math.sin(a) * 138);
    line.setAttribute('x2', 200 + Math.cos(a) * (138 - len));
    line.setAttribute('y2', 200 + Math.sin(a) * (138 - len));
    line.setAttribute('stroke', major ? '#c9cfd6' : '#7c838c');
    line.setAttribute('stroke-width', major ? '2.6' : '1.3');
    line.setAttribute('stroke-opacity', major ? '.95' : '.6');
    ticks.appendChild(line);
  }
  for (let i = 0; i < 100; i += 10) {
    const a = (i / 100) * Math.PI * 2 - Math.PI / 2;
    const t = document.createElementNS(SVG_NS, 'text');
    t.setAttribute('x', 200 + Math.cos(a) * 108);
    t.setAttribute('y', 200 + Math.sin(a) * 108);
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('dominant-baseline', 'central');
    t.setAttribute('class', 'dial-numeral');
    t.textContent = String(i).padStart(2, '0');
    numerals.appendChild(t);
  }

  // Rotating assembly: a machined rotor with a knurled hub and a reference mark.
  const rotor = document.createElementNS(SVG_NS, 'g');
  rotor.setAttribute('class', 'dial-rotor');
  rotor.append(svgFragment(`
    <circle cx="200" cy="200" r="86" fill="url(#knurlGrad)"/>
    <circle cx="200" cy="200" r="78" fill="none" stroke="#0c0d10" stroke-width="2"/>
    <circle cx="200" cy="200" r="52" fill="#1a1d21" stroke="#42474e" stroke-width="1.5"/>
    <circle cx="200" cy="200" r="30" fill="url(#faceGrad)" stroke="#000" stroke-opacity=".6"/>
    <path d="M200 118 L206 136 L194 136 Z" fill="#d8dde3"/>
    <path d="M200 282 L206 264 L194 264 Z" fill="#6b717a" opacity=".7"/>
    <rect x="196" y="126" width="8" height="16" rx="1" fill="#0b0c0e" opacity=".5"/>`));
  const drivetrain = document.createElementNS(SVG_NS, 'g');
  drivetrain.append(svgFragment(`
    <circle cx="200" cy="200" r="150" fill="none" stroke="#000" stroke-opacity=".35"/>
    <g id="gripMarks"></g>`));
  // Four machined grip pads on the rotor, rotating with it.
  const gripMarks = drivetrain.querySelector('#gripMarks');
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const x = 200 + Math.cos(a) * 92;
    const y = 200 + Math.sin(a) * 92;
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', x); c.setAttribute('cy', y);
    c.setAttribute('r', '5'); c.setAttribute('fill', '#111317');
    c.setAttribute('stroke', '#71777f'); c.setAttribute('stroke-opacity', '.45');
    gripMarks.appendChild(c);
  }
  drivetrain.appendChild(rotor);
  g.appendChild(drivetrain);

  // Fixed index pointer at 12 o'clock.
  const pointer = document.createElementNS(SVG_NS, 'g');
  pointer.append(svgFragment(`
    <path d="M200 40 L210 62 L190 62 Z" fill="#b08d57"/>
    <path d="M200 44 L206 58 L194 58 Z" fill="#e0c08a"/>`));
  g.appendChild(pointer);

  // Readout under the dial.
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
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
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
    drivetrain.setAttribute('transform', `rotate(${state.angle} 200 200)`);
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
      svg.setPointerCapture(e.pointerId);
      velocitySamples = [];
      state = { ...state, dragging: true, lastPointerAngle: pointerAngle(e), velocity: 0 };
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
        playDetent(0.5);
      }
      render();
    });

    const finish = (e) => {
      if (!state.dragging) return;
      if (svg.hasPointerCapture?.(e.pointerId)) svg.releasePointerCapture(e.pointerId);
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
      playDetent(0.35);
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
