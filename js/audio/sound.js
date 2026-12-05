// Mechanical sound synthesis. No samples, no network — everything is generated.
//
// Why the earlier version sounded cheap: square oscillators through a bandpass
// produce a "beep", not metal. Real machined parts sound the way they do because
// of two things:
//   1. a broadband transient (two surfaces touching) lasting 1-4 ms, and
//   2. a handful of INHARMONIC resonant modes that ring and die at different rates.
// A pure harmonic tone has neither, which is why it reads as synthetic.
//
// This module builds those ingredients explicitly, adds velocity, throttles rapid
// strikes so a fast spin doesn't machine-gun, caps concurrent voices, and places
// everything in a small procedurally-generated room so the metal has somewhere to
// ring. Still zero binary assets.
import { get } from '../core/state.js';

let ctx = null;
let enabled = true;
let contextFactory = null;

/** Test/embedding hook: supply your own AudioContext constructor. */
export function setAudioContextFactory(fn) { contextFactory = fn; ctx = null; }

// --- Graph ------------------------------------------------------------------
let master = null;      // final gain + soft limiter
let dry = null;         // direct path
let reverbSend = null;  // send into the room
let reverbReturn = null;

const MAX_VOICES = 28;
let voices = 0;
const lastAt = new Map();   // throttle key -> ctx time

// Inharmonic partial ratios, roughly like a struck metal bar / lock pin.
const MODES_PIN = [1, 2.71, 5.14];
const MODES_BODY = [1, 1.63, 2.44, 3.87];
const MODES_LEAF = [1, 1.41, 2.09];

function now() { return ctx ? ctx.currentTime : 0; }

export function initAudio() {
  if (ctx) return ctx;
  const AC = contextFactory || window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
  } catch {
    return null;
  }

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -14;
  limiter.knee.value = 10;
  limiter.ratio.value = 5;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.16;

  master = ctx.createGain();
  master.gain.value = 0.62;

  dry = ctx.createGain();
  dry.gain.value = 0.9;

  // Small "machine room": a short impulse keeps metal from sounding dry-in-your-ear
  // without smearing the transients that sell the strike.
  const convolver = ctx.createConvolver();
  convolver.buffer = makeRoomImpulse(ctx, 0.75, 3.4);
  reverbReturn = ctx.createGain();
  reverbReturn.gain.value = 0.26;
  reverbSend = ctx.createGain();
  reverbSend.gain.value = 1;

  dry.connect(master);
  reverbSend.connect(convolver);
  convolver.connect(reverbReturn);
  reverbReturn.connect(master);
  master.connect(limiter);
  limiter.connect(ctx.destination);
  return ctx;
}

function makeRoomImpulse(c, seconds, decay) {
  if (typeof c.createBuffer !== 'function') return null;
  const rate = c.sampleRate;
  const len = Math.max(1, Math.floor(rate * seconds));
  const buf = c.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      // Diffusion + a few early reflections, then exponential tail.
      const tail = Math.pow(1 - t, decay);
      d[i] = (Math.random() * 2 - 1) * tail * 0.6;
    }
    // Early reflections give the room a size instead of sounding like a wash.
    for (const [offsetMs, amp] of [[7, 0.5], [13, 0.34], [23, 0.22], [37, 0.14]]) {
      const idx = Math.floor((offsetMs / 1000) * rate) + (ch ? 3 : 0);
      if (idx < len) d[idx] += amp * (ch ? -1 : 1);
    }
  }
  return buf;
}

export function setAudioEnabled(on) {
  enabled = Boolean(on);
  if (master && ctx) master.gain.setTargetAtTime(enabled ? 0.62 : 0, ctx.currentTime, 0.03);
}

/**
 * Reduced-motion users often also want less incidental sound. This does NOT
 * mute anything (sound is independently controllable in settings) — it drops the
 * ornamental layers (room send, high partials, rapid retriggers) so the result is
 * a single dry confirmation instead of a performance.
 */
export function setSoundDetail(level) {
  quiet = level === 'reduced';
}
let quiet = false;

function soundOn() {
  const s = get().settings;
  return enabled && (!s || s.sound !== false);
}

function ready() {
  if (!soundOn()) return null;
  if (!ctx) initAudio();
  if (!ctx) return null;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

/** Returns true if this strike should play, enforcing a per-key minimum gap. */
function allow(key, minGap) {
  const t = now();
  const last = lastAt.get(key) ?? -1;
  if (t - last < minGap) return false;
  lastAt.set(key, t);
  return true;
}

function takeVoice() {
  if (voices >= MAX_VOICES) return false;
  voices++;
  return true;
}

/**
 * The core primitive: a broadband transient plus damped inharmonic partials.
 * @param {object} o
 * @param {number[]} o.freqs   partial frequencies in Hz
 * @param {number}   o.decay   seconds for the partials to fall to ~ -40 dB
 * @param {number}   o.gain    0..1
 * @param {number}   [o.noise] transient level 0..1
 * @param {number}   [o.reverb] send amount 0..1
 * @param {number}   [o.pan]   -1..1
 * @param {number}   [o.bright] transient filter centre, Hz
 */
function strike({ freqs, decay = 0.06, gain = 0.2, noise = 0.5, reverb = 0.2, pan = 0, bright = 2600 }) {
  const c = ctx;
  if (!c || !takeVoice()) return;

  // Reduced detail: one partial, no room, no stereo movement. Still mechanical,
  // just quieter in every sense.
  if (quiet) {
    freqs = freqs.slice(0, 1);
    reverb = 0;
    pan = 0;
    noise *= 0.75;
  }

  const t = c.currentTime + 0.001;
  const out = c.createGain();
  out.gain.value = gain;

  const panner = c.createStereoPanner?.() ?? null;
  if (panner) { panner.pan.value = pan; out.connect(panner); panner.connect(dry); if (reverbSend) panner.connect(reverbSend); }
  else { out.connect(dry); if (reverbSend) out.connect(reverbSend); }

  let ended = 0;

  // --- 1. Transient: 1-4 ms of filtered noise. This is the "contact". ---
  if (noise > 0) {
    const ms = 3;
    const len = Math.max(2, Math.floor(c.sampleRate * (ms / 1000)));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 2.6);
      d[i] = (Math.random() * 2 - 1) * env;
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = bright;
    bp.Q.value = 0.9;
    const g = c.createGain();
    g.gain.value = noise;
    src.connect(bp).connect(g).connect(out);
    src.start(t);
    ended = Math.max(ended, ms / 1000 + 0.02);
  }

  // --- 2. Resonant modes: inharmonic, individually damped. This is the "metal". ---
  freqs.forEach((f, i) => {
    const osc = c.createOscillator();
    osc.type = i === 0 ? 'sine' : 'triangle';
    // Slight detune per strike; identical frequencies sound canned.
    osc.frequency.value = f * (1 + (Math.random() - 0.5) * 0.012);

    const partialDecay = decay * (i === 0 ? 1 : 1 / (1 + i * 0.55));
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime((i === 0 ? 1 : 0.5 / (i + 0.6)), t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + partialDecay);
    // Higher modes lose energy faster and are quieter — that's what decay "sounds like".
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + partialDecay + 0.02);
    ended = Math.max(ended, partialDecay + 0.02);
  });

  setTimeout(() => { voices = Math.max(0, voices - 1); }, (ended + 0.05) * 1000);
}

function noiseSweep({ dur = 0.5, from = 2000, to = 300, gain = 0.14, q = 0.7, reverb = 0.3, curve = 2.2 }) {
  const c = ctx;
  if (!c) return;
  if (quiet) { reverb = 0; gain *= 0.7; }
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const p = i / len;
    d[i] = (Math.random() * 2 - 1) * Math.pow(1 - p, curve);
  }
  const t = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = q;
  bp.frequency.setValueAtTime(from, t);
  bp.frequency.exponentialRampToValueAtTime(Math.max(60, to), t + dur);
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(bp).connect(g).connect(dry);
  if (reverbSend) g.connect(reverbSend);
  src.start(t);
}

// --- Public sounds ----------------------------------------------------------

/**
 * One detent crossing. `strength` comes from dial speed: a slow turn ticks
 * softly and darkly, a fast spin is brighter and harder. Every strike is unique.
 */
export function playDetent(strength = 1) {
  const c = ready(); if (!c) return;
  const s = Math.min(1, Math.max(0.25, strength));
  if (!allow('detent', 0.018)) return;
  const base = 1500 + 220 * s + (Math.random() - 0.5) * 90;
  strike({
    freqs: [base, base * MODES_PIN[1], base * MODES_PIN[2]],
    decay: 0.035 + 0.02 * s,
    gain: 0.05 + 0.05 * s,
    noise: 0.35 + 0.3 * s,
    bright: 3000 + 1400 * s,
    reverb: 0.12,
    pan: (Math.random() - 0.5) * 0.14,
  });
}

/** A stop committed: heavier, with body. Feels like a pin dropping into a gate. */
export function playAccept() {
  const c = ready(); if (!c) return;
  if (!allow('accept', 0.02)) return;
  strike({
    freqs: [238, 238 * MODES_BODY[1], 238 * MODES_BODY[2], 238 * MODES_BODY[3]],
    decay: 0.17, gain: 0.15, noise: 0.55, bright: 1300, reverb: 0.28,
  });
  // A short high component sells "metal on metal" rather than a drum.
  setTimeout(() => strike({ freqs: [3100, 5900], decay: 0.05, gain: 0.045, noise: 0.2, bright: 4200, reverb: 0.2 }), 6);
}

/**
 * Locking pins retracting: individual ratchet clicks at irregular spacing over a
 * low mechanical slide. Irregularity is the whole trick — even spacing sounds
 * programmed.
 */
export function playBolts() {
  const c = ready(); if (!c) return;
  noiseSweep({ dur: 0.42, from: 1500, to: 240, gain: 0.075, q: 0.55, reverb: 0.4, curve: 2.6 });
  let t = 0;
  for (let i = 0; i < 6; i++) {
    const gap = 34 + i * 9 + Math.random() * 40;
    t += gap;
    const f = 900 + Math.random() * 900 - i * 60;
    setTimeout(() => {
      if (!soundOn()) return;
      strike({ freqs: [f, f * 2.7], decay: 0.045, gain: 0.06 - i * 0.005, noise: 0.5, bright: 2600, reverb: 0.22, pan: -0.2 + i * 0.08 });
    }, t);
  }
  // The heavy part: the bolt itself moving.
  setTimeout(() => {
    if (!soundOn()) return;
    strike({ freqs: [96, 96 * 1.41, 172], decay: 0.3, gain: 0.14, noise: 0.6, bright: 700, reverb: 0.4 });
  }, 300);
}

/** The door itself: deep mass, slow attack. No whoosh. */
export function playDoor() {
  const c = ready(); if (!c) return;
  noiseSweep({ dur: 0.85, from: 420, to: 90, gain: 0.1, q: 0.5, reverb: 0.5, curve: 1.7 });
  strike({ freqs: [58, 58 * MODES_LEAF[1], 58 * MODES_LEAF[2]], decay: 0.7, gain: 0.13, noise: 0.3, bright: 420, reverb: 0.5 });
  // Hinge creak: a narrow, slowly wandering band of noise.
  const c2 = ctx;
  if (c2) {
    const dur = 0.6;
    const len = Math.floor(c2.sampleRate * dur);
    const buf = c2.createBuffer(1, len, c2.sampleRate);
    const d = buf.getChannelData(0);
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const p = i / len;
      const wobble = 1 + Math.sin(p * Math.PI * 5) * 0.35;
      phase += wobble;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - p, 1.6) * (0.4 + 0.6 * Math.sin(p * Math.PI));
    }
    const src = c2.createBufferSource();
    src.buffer = buf;
    const bp = c2.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(680, c2.currentTime);
    bp.frequency.linearRampToValueAtTime(1150, c2.currentTime + dur);
    bp.Q.value = 9;
    const g = c2.createGain();
    g.gain.value = 0.05;
    src.connect(bp).connect(g).connect(dry);
    if (reverbSend) g.connect(reverbSend);
    src.start();
  }
}

/** Rejected: a dead, damped thud. Deliberately unsatisfying. */
export function playReject() {
  const c = ready(); if (!c) return;
  if (!allow('reject', 0.3)) return;
  // Damped, low, short — like a bolt hitting a rubber stop.
  strike({ freqs: [118, 118 * 1.32, 214], decay: 0.19, gain: 0.13, noise: 0.3, bright: 520, reverb: 0.18 });
  setTimeout(() => {
    if (!soundOn()) return;
    strike({ freqs: [104, 104 * 1.32], decay: 0.15, gain: 0.09, noise: 0.2, bright: 460, reverb: 0.15 });
  }, 105);
}

/** UI confirmation: a small, dry, precise tick. */
export function playTick() {
  const c = ready(); if (!c) return;
  if (!allow('tick', 0.04)) return;
  strike({ freqs: [2250, 2250 * 2.71], decay: 0.028, gain: 0.038, noise: 0.4, bright: 3600, reverb: 0.08 });
}

/** Copy / clipboard action: a lighter double tap. */
export function playCopy() {
  const c = ready(); if (!c) return;
  if (!allow('copy', 0.12)) return;
  strike({ freqs: [1750], decay: 0.03, gain: 0.032, noise: 0.45, bright: 3000, reverb: 0.06 });
  setTimeout(() => { if (soundOn()) strike({ freqs: [2320], decay: 0.035, gain: 0.03, noise: 0.4, bright: 3300, reverb: 0.06 }); }, 52);
}

/** Locking the vault: the reverse of opening, shorter and final. */
export function playLock() {
  const c = ready(); if (!c) return;
  strike({ freqs: [92, 92 * 1.5, 150], decay: 0.26, gain: 0.12, noise: 0.45, bright: 760, reverb: 0.3 });
  setTimeout(() => {
    if (!soundOn()) return;
    strike({ freqs: [1300, 1300 * 2.7], decay: 0.05, gain: 0.05, noise: 0.6, bright: 2800, reverb: 0.2 });
  }, 130);
}

/** Test/introspection hooks (used by the audio tests). */
export function __audioStats() {
  return { ready: Boolean(ctx), voices, maxVoices: MAX_VOICES, enabled, throttled: lastAt.size };
}
