// AES-256-GCM envelope encryption + key hierarchy.
//
//   combination (user) --Argon2id--> KEK (non-extractable AES-GCM key)
//   random 256-bit VEK, wrapped by KEK  -> stored ciphertext only
//   every record encrypted with VEK (fresh 96-bit nonce per write)
//
// The KEK never leaves the CryptoKey handle: raw KDF output is imported
// non-extractable and the buffer is zeroed immediately.
import { subtle, randomBytes, toB64, fromB64, concatBytes } from '../utils/bytes.js';

const ALG = 'AES-GCM';
export const IV_BYTES = 12;      // 96-bit nonce, unique per encryption
export const TAG_BITS = 128;
export const AAD = 'dialock:v1';

async function importKek(raw) {
  // Copy, import, then wipe the copy. The raw KDF output is caller-owned and
  // wiped by the caller; the resulting CryptoKey is non-extractable.
  const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  try {
    return await subtle.importKey('raw', buf, ALG, false, ['encrypt', 'decrypt']);
  } finally {
    new Uint8Array(buf).fill(0);
  }
}

export async function kekFromRaw(raw) {
  return importKek(raw);
}

export async function newVek() {
  return subtle.generateKey({ name: ALG, length: 256 }, true, ['encrypt', 'decrypt']);
}

/** Wrap the VEK under the KEK. Returns base64 of iv||ciphertext. */
export async function wrapVek(kek, vek) {
  const rawVek = new Uint8Array(await subtle.exportKey('raw', vek));
  const iv = randomBytes(IV_BYTES);
  const ct = await subtle.encrypt(
    { name: ALG, iv, tagLength: TAG_BITS, additionalData: new TextEncoder().encode(AAD + ':wrap') },
    kek,
    rawVek
  );
  rawVek.fill(0);
  return toB64(concatBytes(iv, new Uint8Array(ct)));
}

/** Unwrap VEK. Throws if the KEK is wrong or data was tampered with. */
export async function unwrapVek(kek, wrappedB64) {
  const blob = fromB64(wrappedB64);
  const iv = blob.subarray(0, IV_BYTES);
  const ct = blob.subarray(IV_BYTES);
  const raw = await subtle.decrypt(
    { name: ALG, iv, tagLength: TAG_BITS, additionalData: new TextEncoder().encode(AAD + ':wrap') },
    kek,
    ct
  );
  // Extractable on purpose: the VEK must be re-wrappable when the user changes
  // their combination or rotates the Recovery Key. It never reaches disk.
  return subtle.importKey('raw', raw, ALG, true, ['encrypt', 'decrypt']);
}

/** Encrypt arbitrary JSON-serialisable value with the VEK. */
export async function seal(vek, value, context = 'record') {
  const iv = randomBytes(IV_BYTES);
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const ct = await subtle.encrypt(
    { name: ALG, iv, tagLength: TAG_BITS, additionalData: new TextEncoder().encode(`${AAD}:${context}`) },
    vek,
    plain
  );
  plain.fill(0);
  return { iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}

export async function open(vek, payload, context = 'record') {
  if (!payload || typeof payload.iv !== 'string' || typeof payload.ct !== 'string') {
    throw new Error('malformed ciphertext');
  }
  const plain = await subtle.decrypt(
    { name: ALG, iv: fromB64(payload.iv), tagLength: TAG_BITS, additionalData: new TextEncoder().encode(`${AAD}:${context}`) },
    vek,
    fromB64(payload.ct)
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

/** SHA-256 hex, used for non-secret local counters and checksums. */
export async function sha256Hex(str) {
  const d = await subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
