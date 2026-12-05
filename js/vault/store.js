// Encrypted record store. Everything except id/updatedAt is ciphertext.
import { recordsAll, recordsPut, recordsDelete, recordsClear } from '../db/idb.js';
import { seal, open } from '../crypto/keys.js';
import { currentVek } from '../auth/session.js';
import { set, get } from '../core/state.js';
import { emit, EV } from '../utils/bus.js';

export const CATEGORIES = Object.freeze([
  'Banking', 'Social Media', 'Email', 'Work', 'Shopping', 'Wi-Fi', 'Personal', 'Other',
]);

const blank = () => ({
  title: '', url: '', username: '', email: '', password: '', category: 'Personal',
  notes: '', favorite: false, customCategory: '', createdAt: 0, updatedAt: 0,
});

export function emptyEntry() { return { ...blank(), id: crypto.randomUUID(), createdAt: Date.now() }; }

export async function loadEntries() {
  const rows = await recordsAll();
  const vek = currentVek();
  const out = [];
  for (const row of rows) {
    try {
      const data = await open(vek, row.payload, 'record');
      // _cred keeps credentials in a mutable buffer so they can be zeroed on lock.
      const _cred = new Uint8Array(new TextEncoder().encode(String(data.password || '')));
      out.push({ ...blank(), ...data, id: row.id, updatedAt: row.updatedAt, _cred });
    } catch (err) {
      // A single corrupt record must not brick the vault.
      out.push({ ...blank(), id: row.id, title: '⚠ Unreadable record', corrupt: true, updatedAt: row.updatedAt });
    }
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  set({ entries: out }, 'entries:load');
  emit(EV.ENTRIES, out);
  return out;
}

export async function saveEntry(entry) {
  const vek = currentVek();
  const now = Date.now();
  const { _cred, ...clean } = entry;
  const record = { ...blank(), ...clean, updatedAt: now, createdAt: entry.createdAt || now };
  const payload = await seal(vek, record, 'record');
  await recordsPut({ id: record.id, updatedAt: now, payload });
  // Zero the credential buffer that is being replaced, then keep one copy so it
  // can be overwritten at lock time.
  if (_cred instanceof Uint8Array) _cred.fill(0);
  const cred = new Uint8Array(new TextEncoder().encode(String(record.password || '')));
  const entries = get().entries.filter(e => e.id !== record.id);
  entries.unshift({ ...record, _cred: cred });
  set({ entries }, 'entries:save');
  emit(EV.ENTRIES, entries);
  return record;
}

export async function deleteEntry(id) {
  await recordsDelete(id);
  const entries = get().entries.filter(e => e.id !== id);
  set({ entries }, 'entries:delete');
  emit(EV.ENTRIES, entries);
}

/** Overwrite plaintext credentials still held in memory before dropping references. */
export function zeroizeEntries(entries = get().entries) {
  for (const e of entries) {
    if (e._cred instanceof Uint8Array) e._cred.fill(0);
    // The live record copy is what the UI renders; zero it in place too.
    if (typeof e.password === 'string') e.password = '\u0000'.repeat(e.password.length);
    if (typeof e.notes === 'string') e.notes = '\u0000'.repeat(e.notes.length);
  }
  set({ entries: [], search: '' }, 'entries:zeroize');
  emit(EV.ENTRIES, []);
}

export async function deleteAllEntries() {
  await recordsClear();
  set({ entries: [] }, 'entries:clear');
  emit(EV.ENTRIES, []);
}

export function findDuplicates(entries, candidate) {
  const key = (e) => `${(e.title || '').trim().toLowerCase()}|${(e.username || e.email || '').trim().toLowerCase()}`;
  const k = key(candidate);
  return entries.filter(e => e.id !== candidate.id && key(e) === k);
}
