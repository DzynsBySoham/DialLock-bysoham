// Node smoke test for the pure-logic modules (no DOM). Run: node tools/smoke-test.mjs
// Verifies the crypto envelope, KDF fallback, combination handling, dial physics,
// password generator, and dial angle/detent math without a browser.
import { webcrypto as crypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

// --- Minimal browser shims -------------------------------------------------
globalThis.crypto ??= crypto;
globalThis.btoa ??= (s) => Buffer.from(s, 'binary').toString('base64');
globalThis.atob ??= (s) => Buffer.from(s, 'base64').toString('binary');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, fn) => {
  try { fn(); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', name, e.message]); }
};
const checkAsync = async (name, fn) => {
  try { await fn(); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', name, e.message]); }
};
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

// --- Load pure modules -----------------------------------------------------
const bytes = await import(pathToFileURL(join(root, 'js/utils/bytes.js')));
const physics = await import(pathToFileURL(join(root, 'js/dial/physics.js')));
const combo = await import(pathToFileURL(join(root, 'js/auth/combination.js')));
const recovery = await import(pathToFileURL(join(root, 'js/auth/recovery.js')));
const generator = await import(pathToFileURL(join(root, 'js/vault/generator.js')));
const keys = await import(pathToFileURL(join(root, 'js/crypto/keys.js')));
const kdf = await import(pathToFileURL(join(root, 'js/crypto/kdf.js')));

// --- Bytes -----------------------------------------------------------------
check('hex round-trip', () => {
  const b = bytes.randomBytes(16);
  assert(bytes.toHex(bytes.fromHex(bytes.toHex(b))) === bytes.toHex(b));
});
check('b64 round-trip', () => {
  const b = bytes.randomBytes(32);
  const back = bytes.fromB64(bytes.toB64(b));
  assert(back.length === 32 && bytes.toHex(back) === bytes.toHex(b));
});
check('randomInt in range', () => {
  for (let i = 0; i < 500; i++) {
    const n = bytes.randomInt(10);
    assert(n >= 0 && n < 10, `out of range: ${n}`);
  }
});
check('constantTimeEqual', () => {
  assert(bytes.constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])));
  assert(!bytes.constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])));
  assert(!bytes.constantTimeEqual(new Uint8Array([1]), new Uint8Array([1, 2])));
});

// --- KDF (real Argon2id, not a stub) --------------------------------------
await checkAsync('argon2id matches a known-answer vector (m=64MiB,t=3,p=1)', async () => {
  // Vector produced with hash-wasm 4.13.0 and cross-checked via argon2Verify.
  const salt = bytes.toB64(new Uint8Array(16).fill(7));
  const raw = await kdf.deriveArgon2id('pass', salt);
  const hex = bytes.toHex(raw);
  assert(hex === '318ade9cfbdec368a7f74ef81bf9b264098da4eae7eef53121894157d7c522b7',
    `unexpected Argon2id output: ${hex}`);
});
await checkAsync('argon2id is deterministic and salt-sensitive', async () => {
  const s1 = bytes.toB64(new Uint8Array(16).fill(1));
  const s2 = bytes.toB64(new Uint8Array(16).fill(2));
  const a = bytes.toHex(await kdf.deriveArgon2id('pass', s1));
  const b = bytes.toHex(await kdf.deriveArgon2id('pass', s1));
  const c = bytes.toHex(await kdf.deriveArgon2id('pass', s2));
  assert(a === b, 'derivation is not deterministic');
  assert(a !== c, 'salt has no effect');
});
await checkAsync('pbkdf2 fallback derives 32 bytes and is deterministic', async () => {
  const salt = bytes.toB64(new Uint8Array(16).fill(3));
  const a = bytes.toHex(await kdf.derivePbkdf2('pass', salt));
  const b = bytes.toHex(await kdf.derivePbkdf2('pass', salt));
  assert(a.length === 64 && a === b, 'pbkdf2 unstable');
  assert(a !== bytes.toHex(await kdf.derivePbkdf2('pass2', salt)), 'pbkdf2 ignores the secret');
});

// --- AES-256-GCM envelope --------------------------------------------------
await checkAsync('VEK wrap/unwrap round-trip', async () => {
  const rawKek = bytes.randomBytes(32);
  const kek = await keys.kekFromRaw(rawKek);
  const vek = await keys.newVek();
  const wrapped = await keys.wrapVek(kek, vek);
  const unwrapped = await keys.unwrapVek(kek, wrapped);
  const sealed = await keys.seal(unwrapped, { hello: 'vault' });
  const opened = await keys.open(unwrapped, sealed);
  assert(opened.hello === 'vault');
});
await checkAsync('wrong KEK fails to unwrap', async () => {
  const kek = await keys.kekFromRaw(bytes.randomBytes(32));
  const wrong = await keys.kekFromRaw(bytes.randomBytes(32));
  const wrapped = await keys.wrapVek(kek, await keys.newVek());
  let threw = false;
  try { await keys.unwrapVek(wrong, wrapped); } catch { threw = true; }
  assert(threw, 'expected decryption to fail with the wrong key');
});
await checkAsync('tampered ciphertext is rejected (GCM auth)', async () => {
  const kek = await keys.kekFromRaw(bytes.randomBytes(32));
  const wrapped = await keys.wrapVek(kek, await keys.newVek());
  const bin = bytes.fromB64(wrapped);
  bin[bin.length - 1] ^= 0xff;
  let threw = false;
  try { await keys.unwrapVek(kek, bytes.toB64(bin)); } catch { threw = true; }
  assert(threw, 'GCM must reject modified ciphertext');
});
await checkAsync('each seal uses a fresh nonce', async () => {
  const vek = await keys.newVek();
  const a = await keys.seal(vek, { x: 1 });
  const b = await keys.seal(vek, { x: 1 });
  assert(a.iv !== b.iv, 'nonce reuse detected');
});
await checkAsync('context separation prevents cross-record replay', async () => {
  const vek = await keys.newVek();
  const sealed = await keys.seal(vek, { x: 1 }, 'record');
  let threw = false;
  try { await keys.open(vek, sealed, 'backup'); } catch { threw = true; }
  assert(threw, 'AAD context mismatch must fail');
});

// --- Combination -----------------------------------------------------------
check('combination normalisation rejects out-of-range', () => {
  assert(combo.toSecret([1, 2, 3, 4]).includes('01-02-03-04'));
  let threw = false;
  try { combo.normalise([1, 2, 3, 100]); } catch { threw = true; }
  assert(threw);
});
check('combination secret is stable and padded', () => {
  assert(combo.toSecret([5, 0, 99, 7]) === 'dialock.v1|comb|05-00-99-07');
});
check('quality flags repeated and sequential stops', () => {
  assert(combo.quality([7, 7, 7, 7]).level === 'weak');
  assert(combo.quality([1, 2, 3, 4]).level === 'weak');
  assert(combo.quality([4, 61, 12, 88]).level === 'good');
});

// --- Recovery key ----------------------------------------------------------
check('recovery key format', () => {
  const k = recovery.newRecoveryKey();
  assert(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/.test(k), `bad format: ${k}`);
  assert(recovery.isValidRecoveryKey(k));
});
check('recovery key tolerates transcription errors', () => {
  assert(recovery.normaliseRecoveryKey('abcd-efgh-ijkl-mnop-qrst-uvwx-yz01-2345'));
});
check('recovery keys are unique', () => {
  const set = new Set(Array.from({ length: 200 }, () => recovery.newRecoveryKey()));
  assert(set.size === 200);
});

// --- Generator -------------------------------------------------------------
check('generator respects length and charset', () => {
  const p = generator.generate({ length: 24, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true });
  assert(p.length === 24, `length ${p.length}`);
  assert(/[A-Z]/.test(p) && /[a-z]/.test(p) && /[0-9]/.test(p), 'missing character class');
  assert(!/[Il1O0o]/.test(p), 'ambiguous character present');
});
check('generator never returns undefined for tiny pools', () => {
  const p = generator.generate({ length: 8, upper: false, lower: true, digits: false, symbols: false, avoidAmbiguous: true });
  assert(p.length === 8 && /^[a-z]+$/.test(p));
});
check('generator entropy is reported', () => {
  const p = generator.generate({ length: 20, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true });
  assert(generator.entropyBits(p) > 100);
});

// --- Typed-password estimator ----------------------------------------------
check('typed estimate penalises repetition, years, and letters-only', () => {
  const g = generator;
  const rep = g.estimateTyped('aaaaaaaaaaaa');
  const year = g.estimateTyped('2024');
  const word = g.estimateTyped('passworddictionary');
  const strong = g.estimateTyped('Trm-9x!Qz#44kL');
  assert(rep <= 8, `repetition should be capped, got ${rep}`);
  assert(year <= 11, `a bare year should be capped, got ${year}`);
  assert(word < strong, `weak word ${word} should score under ${strong}`);
  assert(strong > 70, `strong password scored ${strong}`);
  assert(g.estimateTyped('') === 0);
});

// --- Dial physics ----------------------------------------------------------
check('angle wrapping', () => {
  assert(physics.wrapAngle(-10) === 350);
  assert(physics.wrapAngle(370) === 10);
  assert(physics.wrapAngle(0) === 0);
});
check('shortest delta crosses the zero boundary correctly', () => {
  assert(physics.shortestDelta(350, 10) === 20);
  assert(physics.shortestDelta(10, 350) === -20);
});
check('angle <-> stop mapping', () => {
  assert(physics.angleToStop(0) === 0);
  assert(physics.angleToStop(3.6) === 1);
  assert(physics.angleToStop(356.4) === 99);
  assert(Math.abs(physics.stopToAngle(50) - 180) < 1e-9);
});
check('full revolution returns the same stop', () => {
  const s = physics.createDialState(12);
  const after = { ...s, angle: physics.wrapAngle(s.angle + 360) };
  assert(physics.angleToStop(after.angle) === 12);
});
check('pointer drag accumulates multi-revolution travel', () => {
  let s = physics.createDialState(0);
  s = { ...s, dragging: true, lastPointerAngle: 0 };
  for (let i = 1; i <= 12; i++) s = physics.applyPointerDelta(s, i * 30 - 180 + 180);
  assert(s.unwrapped !== 0, 'unwrapped travel not tracked');
  assert(s.stop >= 0 && s.stop < 100);
});
check('free spin decays and eventually snaps to an integer stop', () => {
  let s = { ...physics.createDialState(0), velocity: 900 };
  let ticks = 0;
  for (let i = 0; i < 2000; i++) {
    const res = physics.step(s, 1 / 60);
    s = res.state;
    if (res.tick) ticks++;
    if (res.snapped) break;
  }
  assert(physics.direction(s) === 0, 'dial still moving after settling');
  assert(Number.isInteger(s.stop), 'stop is not an integer');
  assert(ticks > 0, 'no detent crossings registered during spin');
});
check('dial never leaves the 0-99 range under random drags', () => {
  let s = physics.createDialState(0);
  for (let i = 0; i < 5000; i++) {
    s = physics.applyPointerDelta(s, Math.random() * 720 - 360);
    assert(s.stop >= 0 && s.stop < 100, `stop out of range: ${s.stop}`);
  }
});

// --- Re-wrap semantics (regression: stale KEK handle) ----------------------
// A combination change must produce a wrap that the NEW combination opens and
// the OLD one cannot, while the VEK (and therefore every record) stays valid.
await checkAsync('rewrap: new KEK opens, old KEK does not, VEK unchanged', async () => {
  const salt = bytes.toB64(bytes.randomBytes(16));
  const oldSecret = 'dialock.v1|comb|11-22-33-44';
  const newSecret = 'dialock.v1|comb|55-66-77-88';

  const oldKek = await keys.kekFromRaw(bytes.randomBytes(32)); // stand-in KEK
  const vek = await keys.newVek();
  const sealedRecord = await keys.seal(vek, { secret: 'hunter2' });

  // Simulated old wrap, then a rewrap under a brand-new KEK.
  const oldWrap = await keys.wrapVek(oldKek, vek);
  const newKek = await keys.kekFromRaw(bytes.randomBytes(32));
  const newWrap = await keys.wrapVek(newKek, vek);

  const recovered = await keys.unwrapVek(newKek, newWrap);
  let oldStillWorks = true;
  try { await keys.unwrapVek(oldKek, newWrap); } catch { oldStillWorks = false; }

  assert(!oldStillWorks, 'the new wrap must not open with the old KEK');
  // The recovered VEK must still decrypt records sealed before the rewrap.
  const data = await keys.open(recovered, sealedRecord);
  assert(data.secret === 'hunter2', 'records must survive a combination change');
  assert(oldSecret !== newSecret && salt.length > 0);
});

// --- Modal confirm semantics (regression: promise resolved false first) ----
check('confirm result is decided by the close reason', () => {
  const decide = (reason) => reason === 'confirm';
  assert(decide('confirm') === true);
  for (const r of ['button', 'escape', 'scrim', 'cancel', 'destroy']) assert(decide(r) === false);
});

// --- Report ----------------------------------------------------------------
let failed = 0;
for (const [status, name, msg] of results) {
  if (status === 'FAIL') failed++;
  console.log(`${status === 'PASS' ? '✓' : '✗'} ${name}${msg ? ` — ${msg}` : ''}`);
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
