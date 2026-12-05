// Key derivation. Argon2id primary (hash-wasm, MIT, self-hosted), PBKDF2 fallback.
// No custom KDF. Parameters are stored with the vault so they can be upgraded.
import { toB64, fromB64, utf8, subtle } from '../utils/bytes.js';

export const ARGON2_PARAMS = Object.freeze({
  parallelism: 1,
  iterations: 3,
  memorySize: 65536, // 64 MiB
  hashLength: 32,
  outputType: 'binary',
});

export const PBKDF2_PARAMS = Object.freeze({ iterations: 600000, hash: 'SHA-256' });

let argon2Module = null;

export async function loadArgon2idModule() {
  if (argon2Module) return argon2Module;
  // Honour a preloaded build (lets an integrator inline or self-host it).
  if (globalThis.hashwasm && typeof globalThis.hashwasm.argon2id === 'function') {
    argon2Module = globalThis.hashwasm;
    return argon2Module;
  }
  // Lazy ES-module import of our own copy: no network beyond this origin, no
  // global UMD race, and the WASM stays out of the first paint.
  const url = new URL('../../vendor/hash-wasm/hash-wasm.esm.min.js', import.meta.url).href;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('argon2 module timed out')), 20000);
  });
  let mod;
  try {
    mod = await Promise.race([import(/* @vite-ignore */ url), timeout]);
  } finally {
    clearTimeout(timer);
  }
  const hw = mod?.argon2id ? mod : globalThis.hashwasm;
  if (!hw || typeof hw.argon2id !== 'function') throw new Error('argon2 export missing');
  argon2Module = hw;
  return argon2Module;
}

export async function deriveArgon2id(secret, saltB64) {
  const hw = await loadArgon2idModule();
  const raw = await hw.argon2id({
    password: utf8(secret),
    salt: fromB64(saltB64),
    ...ARGON2_PARAMS,
  });
  const out = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  // Fail closed: a truncated or oversized result must never become a key.
  if (out.length !== ARGON2_PARAMS.hashLength) {
    out.fill(0);
    throw new Error(`argon2id returned ${out.length} bytes, expected ${ARGON2_PARAMS.hashLength}`);
  }
  return out;
}

export async function derivePbkdf2(secret, saltB64) {
  const key = await subtle.importKey('raw', utf8(secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: fromB64(saltB64), iterations: PBKDF2_PARAMS.iterations, hash: PBKDF2_PARAMS.hash },
    key,
    256
  );
  return new Uint8Array(bits);
}

/** Returns { raw, method } where method is 'argon2id' | 'pbkdf2'. */
export async function derive(secret, saltB64, preferred = 'argon2id') {
  if (preferred === 'argon2id') {
    try {
      return { raw: await deriveArgon2id(secret, saltB64), method: 'argon2id' };
    } catch (err) {
      // Never silent: the caller records the method and the user is told in the UI.
      globalThis.__dialockKdfFallback = err.message;
      console.warn('[DIALOCK] Argon2id unavailable — using PBKDF2-600k instead:', err.message);
    }
  }
  return { raw: await derivePbkdf2(secret, saltB64), method: 'pbkdf2' };
}

export function newSaltB64() {
  return toB64(crypto.getRandomValues(new Uint8Array(16)));
}
