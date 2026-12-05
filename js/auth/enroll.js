// First-run enrolment and unlock. See docs/SPEC.md §7–8.
import { metaGet, metaSet } from '../db/idb.js';
import { toSecret, normalise } from './combination.js';
import { newRecoveryKey, recoverySecret } from './recovery.js';
import { newSaltB64, derive } from '../crypto/kdf.js';
import { kekFromRaw, newVek, wrapVek, unwrapVek } from '../crypto/keys.js';
import { recordSuccess } from './lockout.js';

export async function vaultExists() {
  const params = await metaGet('kdfParams');
  return Boolean(params && params.wrappedVek);
}

/**
 * Create a vault. Returns { recoveryKey } — caller MUST show it once.
 */
export async function createVault(stops) {
  const saltB64 = newSaltB64();
  const recoveryKey = newRecoveryKey();

  const { raw, method } = await derive(toSecret(normalise(stops)), saltB64, 'argon2id');
  const kek = await kekFromRaw(raw);
  raw.fill(0);

  const vek = await newVek();
  const wrappedVek = await wrapVek(kek, vek);

  const recSalt = newSaltB64();
  const rec = await derive(recoverySecret(recoveryKey), recSalt, method === 'argon2id' ? 'argon2id' : 'pbkdf2');
  const recKek = await kekFromRaw(rec.raw);
  rec.raw.fill(0);
  const wrappedVekRecovery = await wrapVek(recKek, vek);

  await metaSet('kdfParams', {
    version: 1,
    method,
    salt: saltB64,
    wrappedVek,
    recovery: { method: rec.method, salt: recSalt, wrappedVek: wrappedVekRecovery },
    createdAt: Date.now(),
  });
  await metaSet('vaultInfo', { createdAt: Date.now(), version: 1, format: 'dialock-v1' });
  await recordSuccess();

  return { recoveryKey, vek, method, fallbackReason: method === 'pbkdf2' ? globalThis.__dialockKdfFallback || 'unavailable' : null };
}

/** Attempt unlock. Returns { vek } on success, throws a typed error otherwise. */
export async function unlockWithCombination(stops) {
  const p = await metaGet('kdfParams');
  if (!p) throw Object.assign(new Error('no vault'), { code: 'NO_VAULT' });
  const { raw } = await derive(toSecret(normalise(stops)), p.salt, p.method);
  const kek = await kekFromRaw(raw);
  raw.fill(0);
  let vek;
  try {
    vek = await unwrapVek(kek, p.wrappedVek);
  } catch {
    throw Object.assign(new Error('wrong combination'), { code: 'BAD_COMBINATION' });
  }
  await recordSuccess();
  return { vek };
}

export async function unlockWithRecoveryKey(input) {
  const p = await metaGet('kdfParams');
  if (!p?.recovery) throw Object.assign(new Error('no recovery key on file'), { code: 'NO_RECOVERY' });
  const { raw } = await derive(recoverySecret(input), p.recovery.salt, p.recovery.method);
  const kek = await kekFromRaw(raw);
  raw.fill(0);
  try {
    const vek = await unwrapVek(kek, p.recovery.wrappedVek);
    await recordSuccess();
    return { vek };
  } catch {
    throw Object.assign(new Error('wrong recovery key'), { code: 'BAD_RECOVERY' });
  }
}

/**
 * Re-wrap the VEK for a new combination. The VEK still exists in session memory
 * but the current KEK cannot be recovered, so the caller supplies the new one;
 * the old salt+wrap is replaced atomically.
 */
export async function rewrapForCombination(stops) {
  const { currentVek } = await import('./session.js');
  const vek = currentVek(); // throws if the vault is locked
  const saltB64 = newSaltB64();
  const { raw, method } = await derive(toSecret(normalise(stops)), saltB64, 'argon2id');
  const kek = await kekFromRaw(raw);
  raw.fill(0);
  const wrappedVek = await wrapVek(kek, vek);
  const p = await metaGet('kdfParams');
  await metaSet('kdfParams', { ...p, method, salt: saltB64, wrappedVek, rotatedAt: Date.now() });
}
