// Recovery Key: 128 random bits, Crockford base32, grouped for transcription.
// It is shown ONCE at enrolment and never stored. It wraps the VEK with its own
// Argon2id-derived KEK, so a forgotten combination is recoverable — and so is a
// stolen backup, by anyone holding the key. Treat it like the vault itself.
import { randomBytes, toB64, utf8 } from '../utils/bytes.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford: no I, L, O, U
const GROUPS = 8;
const GROUP_LEN = 4; // 8*4 = 32 chars * 5 bits = 160 bits of symbol space, 128 bits of entropy

export function newRecoveryKey() {
  const bytes = randomBytes(16);
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < GROUPS * GROUP_LEN; i++) {
    const chunk = bits.slice(i * 5, i * 5 + 5).padEnd(5, '0');
    out += ALPHABET[parseInt(chunk, 2) % 32];
  }
  return out.match(/.{1,4}/g).join('-');
}

export function normaliseRecoveryKey(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V');
}

export function isValidRecoveryKey(input) {
  const k = normaliseRecoveryKey(input);
  return k.length === 32 && [...k].every(c => ALPHABET.includes(c));
}

/** Domain-separated secret string for the recovery KDF. */
export function recoverySecret(input) {
  const k = normaliseRecoveryKey(input);
  if (k.length !== 32) throw new Error('Recovery Key must contain 32 characters');
  return `dialock.v1|recovery|${k}`;
}

export function recoverySaltLabel() { return toB64(randomBytes(16)); }
export { utf8 };
