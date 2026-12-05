// Attempt throttling. Persisted so a refresh does not reset the timer.
// Honest scope: a local attacker can clear storage to bypass this. It defends
// against shoulder-surfing retry loops and casual local attempts only.
import { metaGet, metaSet } from '../db/idb.js';

const LADDER = [
  { at: 5, ms: 30 * 1000 },
  { at: 10, ms: 5 * 60 * 1000 },
  { at: 20, ms: 30 * 60 * 1000 },
  { at: 50, ms: 4 * 60 * 60 * 1000 },
];

export async function readAttempts() {
  const failed = (await metaGet('failedAttempts')) || 0;
  const until = (await metaGet('lockoutUntil')) || 0;
  return { failed, until };
}

export async function recordFailure() {
  const { failed } = await readAttempts();
  const next = failed + 1;
  let until = 0;
  for (const step of LADDER) if (next >= step.at) until = Date.now() + step.ms;
  await metaSet('failedAttempts', next);
  if (until) await metaSet('lockoutUntil', until);
  return { failed: next, until };
}

/** Count an authenticator failure on the same ladder as a bad combination. */
export async function recordTotpFailure() {
  return recordFailure();
}

export async function recordSuccess() {
  await metaSet('failedAttempts', 0);
  await metaSet('lockoutUntil', 0);
  return { failed: 0, until: 0 };
}

export function remainingMs(until) {
  return Math.max(0, until - Date.now());
}

export function formatRemaining(ms) {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.ceil(m / 60)} h`;
}
