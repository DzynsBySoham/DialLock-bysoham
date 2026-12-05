// Synthesised mechanical sounds via Web Audio — no binary assets, no network.
// Audio starts only after a user gesture (browser autoplay policy).
import { get } from '../core/state.js';

let ctx = null;
let master = null;
let enabled = true;

export function initAudio() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = 0.5;
  master.connect(ctx.destination);
  return ctx;
}

export function setAudioEnabled(on) {
  enabled = Boolean(on);
  if (master && ctx) master.gain.setTargetAtTime(enabled ? 0.5 : 0, ctx.currentTime, 0.02);
}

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

/** Short metallic click. Pitch varies per stop so the dial sounds real. */
export function playDetent(strength = 1) {
  const c = ready(); if (!c) return;
  const t = c.currentTime;
  const osc = c.createOscillator();
  const gain = c.createGain();
  const band = c.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = 1800 + Math.random() * 900;
  band.Q.value = 6;
  osc.type = 'square';
  osc.frequency.setValueAtTime(900 + Math.random() * 400, t);
  osc.frequency.exponentialRampToValueAtTime(220, t + 0.045);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.06 * strength, t + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  osc.connect(band).connect(gain).connect(master);
  osc.start(t); osc.stop(t + 0.08);
}

/** Heavy clunk — a stop being accepted. */
export function playAccept() {
  const c = ready(); if (!c) return;
  const t = c.currentTime;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(180, t);
  osc.frequency.exponentialRampToValueAtTime(72, t + 0.16);
  gain.gain.setValueAtTime(0.14, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
  osc.connect(gain).connect(master);
  osc.start(t); osc.stop(t + 0.24);
}

/** Locking pins retracting: a filtered noise sweep. */
export function playBolts() {
  const c = ready(); if (!c) return;
  const dur = 0.9;
  const buf = c.createBuffer(1, c.sampleRate * dur, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    const env = Math.pow(1 - i / data.length, 2.2);
    data[i] = (Math.random() * 2 - 1) * env * 0.5;
  }
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(2400, c.currentTime);
  filter.frequency.exponentialRampToValueAtTime(300, c.currentTime + dur);
  const g = c.createGain();
  g.gain.value = 0.22;
  src.connect(filter).connect(g).connect(master);
  src.start();
}

/** Rejection: a dull grind. */
export function playReject() {
  const c = ready(); if (!c) return;
  const t = c.currentTime;
  for (let i = 0; i < 2; i++) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(120 - i * 18, t + i * 0.09);
    osc.frequency.exponentialRampToValueAtTime(58, t + i * 0.09 + 0.14);
    gain.gain.setValueAtTime(0.09, t + i * 0.09);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.16);
    osc.connect(gain).connect(master);
    osc.start(t + i * 0.09); osc.stop(t + i * 0.09 + 0.18);
  }
}

/** Soft confirmation for UI actions. */
export function playTick() {
  const c = ready(); if (!c) return;
  const t = c.currentTime;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = 'sine';
  osc.frequency.value = 1250;
  gain.gain.setValueAtTime(0.045, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
  osc.connect(gain).connect(master);
  osc.start(t); osc.stop(t + 0.08);
}
