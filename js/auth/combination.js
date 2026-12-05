// Combination model.
// A combination is an ordered list of dial stops, each 0..99, with the turn
// direction alternating (first turn clockwise by convention).
// Entropy note: 4 stops = 100^4 = 26.6 bits. Argon2id stretches it, but this is
// NOT a substitute for a high-entropy password. Documented in Settings > Privacy.
export const POSITIONS = 4;
export const DIAL_SIZE = 100;

export function normalise(stops) {
  if (!Array.isArray(stops) || stops.length !== POSITIONS) throw new Error('combination must have 4 stops');
  return stops.map((n, i) => {
    const v = Number(n);
    if (!Number.isInteger(v) || v < 0 || v >= DIAL_SIZE) throw new Error(`stop ${i + 1} out of range`);
    return v;
  });
}

/** Canonical secret string fed to the KDF. Includes a domain separator. */
export function toSecret(stops) {
  const s = normalise(stops);
  return `dialock.v1|comb|${s.map(v => String(v).padStart(2, '0')).join('-')}`;
}

export function format(stops) {
  return normalise(stops).map((v, i) => `${i % 2 === 0 ? 'CW' : 'CCW'} ${String(v).padStart(2, '0')}`).join('  ·  ');
}

/** Returns a quality hint, not a security guarantee. */
export function quality(stops) {
  const s = normalise(stops);
  const uniq = new Set(s).size;
  const sequential = s.every((v, i) => i === 0 || Math.abs(v - s[i - 1]) === 1);
  const repeated = uniq === 1;
  if (repeated) return { level: 'weak', text: 'All four stops are identical — very easy to guess.' };
  if (sequential) return { level: 'weak', text: 'Sequential stops are easy to guess.' };
  if (uniq < 3) return { level: 'fair', text: 'Some repeated stops. Consider four unrelated numbers.' };
  return { level: 'good', text: 'Four unrelated stops. Reasonable for a local vault.' };
}
