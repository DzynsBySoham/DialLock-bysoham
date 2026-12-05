// Encrypted-only backup. Decrypted JSON is never written to disk.
// The file is the ciphertext blob as-is, plus a public header. Restoring it into
// a different browser requires the same combination or Recovery Key.
import { metaGet, metaSet, recordsAll, recordsClear, recordsPut } from '../db/idb.js';
import { open, seal } from '../crypto/keys.js';
import { currentVek } from '../auth/session.js';
import { sha256Hex } from '../crypto/keys.js';

export const BACKUP_FORMAT = 'dialock-backup-v1';

/**
 * Guarantee a backup carries a recovery block. Vaults created before the block
 * existed would otherwise export a file that cannot be opened after a wipe.
 * The key is derived here and handed to the caller to display once.
 */
export async function ensureRecoveryBlock() {
  const p = await metaGet('kdfParams');
  if (p?.recovery) return { created: false };
  const { newRecoveryKey, recoverySecret } = await import('../auth/recovery.js');
  const { newSaltB64, derive } = await import('../crypto/kdf.js');
  const { kekFromRaw, wrapVek } = await import('../crypto/keys.js');
  const recoveryKey = newRecoveryKey();
  const salt = newSaltB64();
  const rec = await derive(recoverySecret(recoveryKey), salt, p.method === 'pbkdf2' ? 'pbkdf2' : 'argon2id');
  const kek = await kekFromRaw(rec.raw);
  rec.raw.fill(0);
  const wrappedVek = await wrapVek(kek, currentVek());
  await metaSet('kdfParams', { ...p, recovery: { method: rec.method, salt, wrappedVek } });
  return { created: true, recoveryKey };
}

async function backfillRecovery() {
  const res = await ensureRecoveryBlock();
  if (res.created) globalThis.__dialockNewRecoveryKey = res.recoveryKey;
}

/** Deterministic digest of the record set (excludes the checksum itself). */
async function recordChecksum(records) {
  const canvas = records.map(r => ({ id: r.id, updatedAt: r.updatedAt, iv: r.payload?.iv, ct: r.payload?.ct }));
  canvas.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return sha256Hex(JSON.stringify(canvas));
}

export async function exportBackup() {
  await backfillRecovery();
  const kdfParams = await metaGet('kdfParams');
  const vaultInfo = await metaGet('vaultInfo');
  const records = await recordsAll();
  const body = {
    format: BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    // Never includes the VEK, KEK, combination, or recovery key.
    kdfParams: {
      version: kdfParams.version, method: kdfParams.method, salt: kdfParams.salt,
      wrappedVek: kdfParams.wrappedVek, recovery: kdfParams.recovery,
    },
    vaultInfo,
    // Settings are deliberately per-device: restoring them elsewhere would
    // silently change auto-lock and clipboard behaviour.
    records: records.map(r => ({ id: r.id, updatedAt: r.updatedAt, payload: r.payload })),
  };
  const checksum = await recordChecksum(body.records);
  return { ...body, checksum };
}

export function downloadBackup(blob) {
  const text = JSON.stringify(blob, null, 2);
  const file = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `dialock-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { bytes: file.size, checksum: blob.checksum };
}

export async function parseBackup(text) {
  let blob;
  try { blob = JSON.parse(text); } catch { throw Object.assign(new Error('Not valid JSON'), { code: 'BAD_FILE' }); }
  if (!blob || blob.format !== BACKUP_FORMAT) throw Object.assign(new Error('Not a DIALOCK backup'), { code: 'BAD_FORMAT' });
  if (!blob.kdfParams?.wrappedVek || !Array.isArray(blob.records)) throw Object.assign(new Error('Backup is incomplete'), { code: 'BAD_SHAPE' });
  const checksum = await recordChecksum(blob.records);
  if (blob.checksum && checksum !== blob.checksum) throw Object.assign(new Error('Backup checksum mismatch — file may be corrupted'), { code: 'BAD_CHECKSUM' });
  return blob;
}

/** Verify a backup can be decrypted with the current vault key, then optionally merge. */
export async function verifyBackup(blob) {
  const vek = currentVek();
  if (blob.checksum && (await recordChecksum(blob.records)) !== blob.checksum) {
    throw Object.assign(new Error('Backup checksum mismatch — file may be corrupted'), { code: 'BAD_CHECKSUM' });
  }
  let ok = 0, bad = 0;
  for (const r of blob.records) {
    try { await open(vek, r.payload, 'record'); ok++; } catch { bad++; }
  }
  return { ok, bad, total: blob.records.length };
}

export async function restoreBackup(blob, { merge = true } = {}) {
  const vek = currentVek();
  const existing = new Map((await recordsAll()).map(r => [r.id, r]));
  if (!merge) await recordsClear();
  let written = 0;
  for (const r of blob.records) {
    const current = existing.get(r.id);
    if (merge && current && current.updatedAt >= r.updatedAt) continue;
    await recordsPut({ id: r.id, updatedAt: r.updatedAt, payload: r.payload });
    written++;
  }
  // Never adopt the donor device's security settings.
  if (!(await metaGet('vaultInfo'))) {
    await metaSet('vaultInfo', blob.vaultInfo || { createdAt: Date.now(), version: 1, format: 'dialock-v1' });
  }
  return { written };
}

/** Danger zone: wipe ciphertext + params. Irreversible. */
export async function wipeVault() {
  const { metaClear, recordsClear: rc } = await import('../db/idb.js');
  await rc();
  await metaClear();
}

export { seal };
