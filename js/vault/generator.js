// Password generator. Cryptographically secure only (crypto.getRandomValues).
import { randomInt } from '../utils/bytes.js';

const SETS = {
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  lower: 'abcdefghijkmnopqrstuvwxyz',
  digits: '23456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/',
};
const AMBIGUOUS = /[Il1O0o]/g;

export const DEFAULT_OPTS = Object.freeze({
  length: 20, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true,
});

function poolFor(opts) {
  let pool = '';
  if (opts.upper) pool += SETS.upper;
  if (opts.lower) pool += SETS.lower;
  if (opts.digits) pool += SETS.digits;
  if (opts.symbols) pool += SETS.symbols;
  if (!pool) pool = SETS.lower;
  if (opts.avoidAmbiguous) pool = pool.replace(AMBIGUOUS, '');
  return pool;
}

export function generate(opts = DEFAULT_OPTS) {
  const o = { ...DEFAULT_OPTS, ...opts };
  const length = Math.min(128, Math.max(8, Number(o.length) || 20));
  const pool = poolFor(o);
  const chars = [];
  const required = [];
  if (o.upper) required.push(SETS.upper.replace(o.avoidAmbiguous ? AMBIGUOUS : /$^/, ''));
  if (o.lower) required.push(SETS.lower.replace(o.avoidAmbiguous ? AMBIGUOUS : /$^/, ''));
  if (o.digits) required.push(SETS.digits);
  if (o.symbols) required.push(SETS.symbols);

  for (const set of required) chars.push(set[randomInt(set.length)]);
  while (chars.length < length) chars.push(pool[randomInt(pool.length)]);

  // Fisher–Yates with CSPRNG so the guaranteed characters are not positionally predictable.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** Estimated entropy in bits based on charset size — an upper bound, not a guarantee. */
export function entropyBits(password, opts = DEFAULT_OPTS) {
  if (!password) return 0;
  const pool = poolFor(opts).length || 26;
  return Math.round(password.length * Math.log2(pool));
}

/**
 * Class-based estimate for passwords the user types themselves, where we cannot
 * know the generator settings. Deliberately conservative: repetition and short
 * strings are penalised rather than credited.
 */
export function estimateTyped(password) {
  if (!password) return 0;
  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^A-Za-z0-9]/.test(password)) pool += 33;
  pool = pool || 1;
  let bits = password.length * Math.log2(pool);
  if (/^(.)\1*$/.test(password)) bits = Math.min(bits, 8);            // "aaaaaaaa"
  if (/^(19|20)\d\d$/.test(password)) bits = Math.min(bits, 11);       // a year
  if (!/[^A-Za-z]/.test(password)) bits *= 0.75;                       // letters only
  return Math.round(Math.max(0, bits));
}
