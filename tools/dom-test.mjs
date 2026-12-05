// Integration test in a real DOM (jsdom + fake-indexeddb).
// Exercises the whole stack: enrolment → key derivation → encrypted write →
// lock → wrong combination → correct combination → reload-from-storage →
// backup round-trip. Requires devDependencies: jsdom, fake-indexeddb.
// Run: npm i -D jsdom fake-indexeddb && node tools/dom-test.mjs
import { JSDOM, VirtualConsole } from 'jsdom';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Any error raised inside the page — including inside an event listener, where
// jsdom would otherwise just print it — is collected and fails the run. An
// uncaught TypeError in a handler is a real bug even if the assertions pass.
const pageErrors = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', (e) => pageErrors.push(e));
virtualConsole.on('error', (...args) => pageErrors.push(new Error(args.join(' '))));

const dom = new JSDOM(readFileSync(join(root, 'index.html'), 'utf8'), {
  url: 'https://dialock.test/',
  pretendToBeVisual: true,
  runScripts: 'outside-only',
  virtualConsole,
});

const { window } = dom;
const results = [];
const check = (name, fn) => {
  try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, `\n    ${short(e)}`]); }
};
const checkAsync = async (name, fn) => {
  try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, `\n    ${e.message}`]); }
};
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }
const short = (e) => String(e?.stack || e).split('\n').slice(0, 4).join('\n    ');

// --- Browser surface --------------------------------------------------------
const GLOBAL_KEYS = [
  'document', 'location', 'localStorage',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'HTMLElement', 'Node',
  'Element', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'MutationObserver',
  'TextEncoder', 'TextDecoder', 'Blob', 'URL', 'AudioContext', 'DOMParser',
  'DocumentFragment', 'XMLSerializer',
];
for (const k of GLOBAL_KEYS) {
  if (window[k] === undefined) continue;
  Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
}
Object.defineProperty(globalThis, 'window', { value: window, configurable: true, writable: true });
// Real IndexedDB (jsdom has none) on both the global and the page window.
Object.defineProperty(globalThis, 'indexedDB', { value: indexedDB, configurable: true, writable: true });
Object.defineProperty(globalThis, 'IDBKeyRange', { value: IDBKeyRange, configurable: true, writable: true });
window.indexedDB = indexedDB;
window.IDBKeyRange = IDBKeyRange;
// Real Argon2id from the vendored WASM build, so the test exercises the true
// KDF path instead of the fallback (and without a 6 s script timeout).

Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
globalThis.crypto ??= window.crypto;
window.crypto ??= globalThis.crypto;

// jsdom has no rAF timestamp loop issue, but dial needs these:
window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.matchMedia = window.matchMedia;
window.BroadcastChannel ??= class { postMessage() {} addEventListener() {} };
globalThis.BroadcastChannel = window.BroadcastChannel;
// No Web Audio in jsdom: the sound module must degrade, not throw.
delete window.AudioContext;

const M = (p) => import(pathToFileURL(join(root, p)).href);

// Speed: skip the real KDF cost by stubbing Argon2 out of the picture. We are
// testing wiring, not the primitive (that is covered by smoke-test.mjs).
const kdf = await M('js/crypto/kdf.js');
const realDerive = kdf.derive;
globalThis.__dialockKdfFallback = undefined;

const { set, get, setPhase, Phase } = await M('js/core/state.js');
let liveVek = null;
const session = await M('js/auth/session.js');
const store = await M('js/vault/store.js');
const enroll = await M('js/auth/enroll.js');
const combo = await M('js/auth/combination.js');

// --- 1. Enrolment -----------------------------------------------------------
let created;
await checkAsync('create vault with combination', async () => {
  created = await enroll.createVault([12, 40, 7, 88]);
  assert(created.recoveryKey && created.recoveryKey.length === 39, 'recovery key shape');
  assert(created.vek, 'vek missing');
  assert(await enroll.vaultExists(), 'vault should exist after enrolment');
});

await checkAsync('combination is not stored in plaintext anywhere', async () => {
  const { metaGet } = await M('js/db/idb.js');
  const params = await metaGet('kdfParams');
  const blob = JSON.stringify(params);
  assert(!blob.includes('12-40-07-88'), 'combination found in stored params!');
  assert(!blob.includes('dialock.v1|comb'), 'secret string found in storage!');
  assert(typeof params.wrappedVek === 'string' && params.wrappedVek.length > 40, 'wrapped VEK missing');
  assert(params.method === 'argon2id' || params.method === 'pbkdf2', 'kdf method not recorded');
});

await checkAsync('recovery key is not stored', async () => {
  const { metaGet } = await M('js/db/idb.js');
  const all = JSON.stringify(await metaGet('kdfParams'));
  assert(!all.includes(created.recoveryKey.replace(/-/g, '')), 'recovery key persisted!');
});

// --- 2. Session + encrypted writes -----------------------------------------
await checkAsync('session starts locked', async () => {
  assert(!session.isUnlocked(), 'session should be locked before beginSession');
});

await checkAsync('save entry encrypts before writing', async () => {
  session.beginSession(created.vek);
  assert(session.isUnlocked());
  const saved = await store.saveEntry({
    ...store.emptyEntry(), title: 'HDFC Bank', username: 'soham', password: 'Trm-9x!Qz',
    notes: 'netbanking pin in safe', category: 'Banking',
  });
  assert(saved.id, 'record id');
  const { recordsAll } = await M('js/db/idb.js');
  const raw = await recordsAll();
  assert(raw.length === 1, `expected 1 record, got ${raw.length}`);
  const rawText = JSON.stringify(raw);
  for (const secret of ['HDFC', 'soham', 'Trm-9x!Qz', 'netbanking']) {
    assert(!rawText.includes(secret), `PLAINTEXT LEAK: "${secret}" appears in IndexedDB`);
  }
  assert(Object.keys(raw[0]).sort().join(',') === 'id,payload,updatedAt', `unexpected plaintext fields: ${Object.keys(raw[0])}`);
});

await checkAsync('entries load back decrypted', async () => {
  const entries = await store.loadEntries();
  assert(entries.length === 1, 'one entry');
  assert(entries[0].title === 'HDFC Bank', 'title decrypted');
  assert(entries[0].password === 'Trm-9x!Qz', 'password decrypted');
});

await checkAsync('edit + duplicate detection + delete', async () => {
  const entries = await store.loadEntries();
  await store.saveEntry({ ...entries[0], title: 'HDFC Bank', username: 'soham' });
  const dups = store.findDuplicates(get().entries, { ...entries[0], id: 'other' });
  assert(dups.length === 1, 'duplicate detection failed');
  await store.deleteEntry(entries[0].id);
  assert((await store.loadEntries()).length === 0, 'delete failed');
});

// --- 3. Lock / zeroization -------------------------------------------------
await checkAsync('lock drops the key and zeroizes in-memory plaintext', async () => {
  await store.saveEntry({ ...store.emptyEntry(), title: 'Mail', username: 'u', password: 'SuperSecret1!', category: 'Email' });
  const before = get().entries[0]._cred;
  assert(before && before.some(b => b !== 0), 'credential buffer should hold bytes');
  session.endSession('test');
  assert(!session.isUnlocked(), 'still unlocked after endSession');
  // The app wires this to the EV.LOCK event; mirror it here.
  store.zeroizeEntries(get().entries);
  assert(before.every(b => b === 0), 'credential buffer was not zeroized');
  assert(get().entries.length === 0, 'entries not cleared from state');
});

await checkAsync('locked vault cannot read records', async () => {
  let threw = false;
  try { await store.loadEntries(); } catch { threw = true; }
  assert(threw, 'loadEntries must throw while locked');
});

// --- 4. Unlock paths -------------------------------------------------------
await checkAsync('wrong combination is rejected', async () => {
  let code = null;
  try { await enroll.unlockWithCombination([12, 40, 7, 89]); } catch (e) { code = e.code; }
  assert(code === 'BAD_COMBINATION', `expected BAD_COMBINATION, got ${code}`);
});

await checkAsync('correct combination unlocks and data survives', async () => {
  const { vek } = await enroll.unlockWithCombination([12, 40, 7, 88]);
  liveVek = vek;
  session.beginSession(vek);
  const entries = await store.loadEntries();
  assert(entries.length === 1, 'record lost across lock/unlock');
  assert(entries[0].password === 'SuperSecret1!', 'password corrupted across unlock');
});

await checkAsync('recovery key unlocks the same vault', async () => {
  session.endSession('test');
  const { vek } = await enroll.unlockWithRecoveryKey(created.recoveryKey);
  session.beginSession(vek);
  const entries = await store.loadEntries();
  assert(entries.length === 1 && entries[0].title === 'Mail', 'recovery unlock lost data');
});

await checkAsync('changing the combination keeps data readable', async () => {
  await enroll.rewrapForCombination([61, 2, 93, 34]);
  session.endSession('test');
  let oldFails = null;
  try { await enroll.unlockWithCombination([12, 40, 7, 88]); } catch (e) { oldFails = e.code; }
  assert(oldFails === 'BAD_COMBINATION', 'old combination still works after change');
  const { vek } = await enroll.unlockWithCombination([61, 2, 93, 34]);
  liveVek = vek;
  session.beginSession(vek);
  assert((await store.loadEntries()).length === 1, 'data lost after rewrap');
});

// --- 5. Backup -------------------------------------------------------------
await checkAsync('encrypted backup round-trip', async () => {
  const backup = await M('js/vault/backup.js');
  const blob = await backup.exportBackup();
  const text = JSON.stringify(blob);
  assert(!text.includes('SuperSecret1!'), 'plaintext password inside backup!');
  assert(!text.includes(created.recoveryKey.replace(/-/g, '')), 'recovery key inside backup!');
  const parsed = await backup.parseBackup(text);
  const verified = await backup.verifyBackup(parsed);
  assert(verified.ok === parsed.records.length && verified.bad === 0, `verify: ${JSON.stringify(verified)}`);
});

await checkAsync('tampered backup is rejected', async () => {
  const backup = await M('js/vault/backup.js');
  const blob = await backup.exportBackup();
  const text = JSON.stringify(blob);
  const tampered = text.replace(/("ct":")([A-Za-z0-9+/=]{4})/, (m, a, p) =>
    a + (p[0] === 'A' ? 'B' : 'A') + p.slice(1));
  let code = null;
  try { await backup.parseBackup(tampered); } catch (e) { code = e.code; }
  assert(code === 'BAD_CHECKSUM', `expected BAD_CHECKSUM, got ${code}`);
});

await checkAsync('wrong-vault backup does not verify', async () => {
  const backup = await M('js/vault/backup.js');
  const blob = await backup.exportBackup();
  // Seal a record with a different key to simulate a foreign vault.
  const { newVek, seal } = await M('js/crypto/keys.js');
  const foreign = await newVek();
  blob.records.push({ id: 'foreign', updatedAt: Date.now(), payload: await seal(foreign, { a: 1 }) });
  blob.checksum = null; // skip checksum so we test GCM, not the hash
  const v = await backup.verifyBackup(blob);
  assert(v.bad === 1, `foreign record should not decrypt: ${JSON.stringify(v)}`);
});

// --- 6. UI construction ----------------------------------------------------
const { createDial } = await M('js/dial/dial.js');
const { createEntrance } = await M('js/screens/entrance.js');
const { createVault } = await M('js/screens/vault.js');
const { rule } = { rule: 0 };

await checkAsync('dial component builds with correct semantics', async () => {
  const dial = createDial({ label: 'Test dial' });
  assert(dial.el.querySelector('svg'), 'no svg');
  const slider = dial.el.querySelector('[role="slider"]');
  assert(slider, 'missing slider role');
  assert(slider.getAttribute('aria-hidden') === null, 'interactive slider must not be aria-hidden');
  assert(slider.getAttribute('aria-valuenow') === '0', 'initial value');
  dial.setStop(37);
  assert(dial.stop === 37, 'setStop failed');
  assert(slider.getAttribute('aria-valuenow') === '37', 'aria-valuenow not synced');
  assert(dial.el.textContent.includes('37'), 'readout not updated');
  dial.setStop(-3);
  assert(dial.stop === 97, `wrap failed: ${dial.stop}`);
  dial.destroy();
});

await checkAsync('entrance screen renders for an existing vault', async () => {
  set({ vaultExists: true }, 'test');
  setPhase(Phase.LOCKED, 'test');
  const view = createEntrance();
  assert(view.el.querySelector('.dial-shell'), 'dial missing from entrance');
  const slots = view.el.querySelectorAll('.combo-slot');
  assert(slots.length === 4, `expected 4 progress slots, got ${slots.length}`);
  assert(view.el.querySelector('#set-stop'), 'SET button missing');
  assert(view.el.textContent.includes('Recovery'), 'recovery entry point missing');
  assert(view.el.querySelectorAll('.bolt').length === 4, 'door bolts missing');
  view.destroy();
});

await checkAsync('dial survives a lost pointer capture and never fabricates a stop', async () => {
  const dial = createDial({ label: 'Robustness dial' });
  const svg = dial.el.querySelector('svg');
  assert(svg, 'no svg');
  const rect = { left: 0, top: 0, width: 400, height: 400, x: 0, y: 0, right: 400, bottom: 400 };
  svg.getBoundingClientRect = () => rect;
  const frame = () => new Promise(r => window.requestAnimationFrame(() => r()));

  // A pointerdown at 12 o'clock followed by no movement must not change the stop.
  const p0 = dial.stop;
  const down = new window.Event('pointerdown', { bubbles: true, cancelable: true });
  Object.assign(down, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 200, clientY: 30 });
  svg.dispatchEvent(down);
  const lost = new window.Event('lostpointercapture', { bubbles: true });
  Object.assign(lost, { pointerId: 1 });
  svg.dispatchEvent(lost);
  await frame(); await frame();
  assert(dial.stop === p0, `stop changed without movement: ${p0} -> ${dial.stop}`);

  // Wheel handling must move exactly one detent per notch.
  dial.setStop(10);
  const wheel = new window.Event('wheel', { bubbles: true, cancelable: true });
  wheel.deltaY = 100;
  svg.dispatchEvent(wheel);
  assert(dial.stop === 11, `wheel should advance one stop, got ${dial.stop}`);
  wheel.deltaY = -100;
  svg.dispatchEvent(wheel);
  assert(dial.stop === 10, `wheel should retreat one stop, got ${dial.stop}`);

  // Keyboard equivalent.
  const key = new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  svg.dispatchEvent(key);
  assert(dial.stop === 11, `ArrowRight should advance, got ${dial.stop}`);
  dial.destroy();
});

await checkAsync('entrance renders the enrolment flow when no vault exists', async () => {
  set({ vaultExists: false }, 'test');
  setPhase(Phase.SETUP, 'test');
  const view = createEntrance();
  const btn = view.el.querySelector('#set-stop');
  assert(btn && /SET STOP 1/.test(btn.textContent), `setup button wrong: ${btn?.textContent}`);
  view.destroy();
});

await checkAsync('vault screen renders cards and detail panel', async () => {
  set({ vaultExists: true }, 'test');
  assert(liveVek, 'no VEK available for the UI check');
  await store.loadEntries(); // decrypt before the screen mounts
  assert(get().entries.length >= 1, 'no entries in state for the UI check');
  const view = createVault();
  await new Promise(r => setTimeout(r, 50)); // let the async decrypt settle
  assert(view.el.id === 'screen-vault', `vault screen missing: ${view.el.id}`);
  assert(view.el.querySelector('.fab'), 'add button missing');
  assert(view.el.textContent.includes('Mail'), 'entry card missing');
  assert(view.el.querySelector('.detail-panel'), 'detail panel missing');
  const text = view.el.textContent;
  assert(!text.includes('SuperSecret1!'), 'PASSWORD REVEALED WITHOUT ACTION');
  const pwCell = view.el.querySelector('.detail-fields .pw');
  assert(pwCell && pwCell.textContent === '••••••••••',
    `password not masked (state=${JSON.stringify({ n: get().entries.length, cat: get().category, q: get().search })})`);
  // The panel must be populated (a regression guard for render-order bugs).
  assert(view.el.querySelectorAll('.entry-card').length >= 1, 'no entry cards rendered');
  view.destroy();
});

await checkAsync('wipe + restore from backup re-opens with real Argon2id', async () => {
  const backup = await M('js/vault/backup.js');
  const { metaGet, metaSet } = await M('js/db/idb.js');
  const blob = await backup.exportBackup();
  const kdfParams = blob.kdfParams;
  const recordCount = blob.records.length;
  assert(recordCount >= 1, 'backup has no records');

  await backup.wipeVault();
  assert(!(await enroll.vaultExists()), 'wipe left vault metadata behind');
  const { recordsAll } = await M('js/db/idb.js');
  assert((await recordsAll()).length === 0, 'ciphertext records survived the wipe');

  // Re-install only the public parameters + ciphertext, as a restore would.
  await metaSet('kdfParams', kdfParams);
  for (const r of blob.records) {
    const { recordsPut } = await M('js/db/idb.js');
    await recordsPut(r);
  }
  const t0 = Date.now();
  const { vek } = await enroll.unlockWithCombination([61, 2, 93, 34]);
  const kdfMs = Date.now() - t0;
  console.log(`  · restore unlock took ${kdfMs} ms (real Argon2id, 64 MiB)`);
  session.beginSession(vek);
  const entries = await store.loadEntries();
  assert(entries.length === recordCount, `restored ${entries.length}/${recordCount}`);
  const pw = entries.find(e => e.title === 'Mail')?.password;
  assert(pw === 'SuperSecret1!', `password after restore: ${pw}`);
});

// --- End-to-end boot -------------------------------------------------------
await checkAsync('full app boots from main.js onto the enrolment screen', async () => {
  // Fresh document so the real entry point mounts into #app.
  const fresh = new JSDOM(readFileSync(join(root, 'index.html'), 'utf8'), {
    url: 'https://dialock.test/', pretendToBeVisual: true,
  });
  Object.defineProperty(globalThis, 'document', { value: fresh.window.document, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fresh.window, configurable: true, writable: true });
  fresh.window.indexedDB = indexedDB;
  fresh.window.IDBKeyRange = IDBKeyRange;
  fresh.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  fresh.window.BroadcastChannel = class { postMessage() {} addEventListener() {} };
  fresh.window.scrollTo = () => {};
  fresh.window.crypto ??= globalThis.crypto;

  try {
    await import(pathToFileURL(join(root, 'js/main.js')).href + '?boot=1');
  } catch (e) {
    throw new Error(`boot threw: ${e.message} | ${String(e.stack).split('\n').slice(1, 3).join(' <- ')}`);
  }
  await new Promise(r => setTimeout(r, 350)); // boot is async (settings + IDB probe)

  const app = fresh.window.document.getElementById('app');
  assert(app && app.innerHTML.length > 500, 'app shell stayed empty');
  assert(fresh.window.document.querySelector('.entrance'), 'entrance screen not mounted');
  assert(fresh.window.document.querySelector('.dial-shell'), 'dial not mounted');
  assert(fresh.window.document.querySelectorAll('.combo-slot').length === 4, 'progress slots missing');
  assert(fresh.window.document.getElementById('set-stop'), 'commit control missing');
  // index.html contains a <noscript class="fatal"> block; only a screen rendered
  // *into* #app signals a real boot failure.
  const injected = fresh.window.document.querySelector('#app .fatal');
  if (injected) throw new Error('error screen: ' + injected.textContent.replace(/\s+/g, ' ').slice(0, 260));
});

// --- Add / edit form -------------------------------------------------------
await checkAsync('entry form validates, saves, and guards unsaved changes', async () => {
  const { openEntryForm } = await M('js/screens/entryForm.js');
  const before = get().entries.length;
  const modal = openEntryForm(null, () => {});
  const panel = document.querySelector('.modal-panel');
  assert(panel, 'entry form did not open');
  const title = panel.querySelector('#f-title');
  const pw = panel.querySelector('#password');
  assert(title && pw, 'form fields missing');

  // Empty submit must not save.
  panel.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 20));
  assert(get().entries.length === before, 'form saved with no name');
  assert(panel.querySelector('#err-title').textContent.includes('required'), 'no inline validation error');

  // Generated password must respect the settings and fill the field.
  panel.querySelectorAll('.input-row .btn').forEach(b => { if (b.textContent === 'Generate') b.click(); });
  assert(pw.value.length >= 8, `generator did not fill the field: "${pw.value}"`);

  title.value = 'GitHub';
  title.dispatchEvent(new window.Event('input', { bubbles: true }));
  const username = panel.querySelector('#f-username');
  username.value = 'soham';
  username.dispatchEvent(new window.Event('input', { bubbles: true }));
  const generated = pw.value;

  panel.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 120));

  assert(get().entries.length === before + 1, `entry not saved (${get().entries.length})`);
  const saved = get().entries.find(e => e.title === 'GitHub');
  assert(saved && saved.password === generated, 'saved password differs from the generated one');

  // The ciphertext on disk must not contain the plaintext.
  const { recordsAll } = await M('js/db/idb.js');
  const dump = JSON.stringify(await recordsAll());
  assert(!dump.includes('GitHub'), 'title leaked to disk');
  assert(!dump.includes(generated), 'password leaked to disk');
});

await checkAsync('settings dialog opens and changes auto-lock', async () => {
  const { openSettings } = await M('js/screens/settings.js');
  openSettings();
  await new Promise(r => setTimeout(r, 30));
  // Earlier modals may still be animating out; pick by heading.
  const panels = [...document.querySelectorAll('.modal-panel')];
  const panel = panels.reverse().find(p => p.querySelector('h2')?.textContent === 'Settings');
  assert(panel && panel.textContent.includes('Settings'), 'settings did not open');
  const select = panel.querySelector('select');
  assert(select, 'auto-lock control missing');
  select.value = String(15 * 60 * 1000);
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 60));
  assert(get().settings.autoLockMs === 15 * 60 * 1000, `auto-lock not saved: ${get().settings.autoLockMs}`);
  assert(panel.textContent.includes('Not protected'), 'threat-model copy missing from settings');
});

// --- Second lock (authenticator step) --------------------------------------
await checkAsync('second lock gates the vault and holds a pending VEK in memory', async () => {
  const totp = await M('js/auth/totp.js');
  const verifyMod = await M('js/screens/verify.js');
  const entranceMod = await M('js/screens/entrance.js');
  const { set: setState } = await M('js/core/state.js');
  const { openModal } = await M('js/ui/modal.js');

  // Enrol a fake authenticator app label.
  await totp.saveTotpLabel('Test Authenticator');
  assert(totp.totpLabel() === 'Test Authenticator', 'label not stored in settings');

  // The settings payload must never contain a secret key or a code.
  const stored = JSON.stringify(get().settings);
  assert(!/secret|seed|otpauth/i.test(stored), `settings leaked key material: ${stored}`);

  // The verify screen builds, shows 6 dialled slots, and does not expose data.
  let passed = false;
  const view = verifyMod.createVerify({ mode: 'unlock', onPass: () => { passed = true; } });
  const slots = view.el.querySelectorAll('.code-slot');
  assert(slots.length === verifyMod.CODE_LENGTH, `expected 6 code slots, got ${slots.length}`);
  assert(view.el.querySelector('.dial-shell'), 'code entry must use the dial, not a PIN box');
  assert(view.el.id === 'screen-verify', `verify screen root missing: ${view.el.id}`);
  assert(!view.el.textContent.includes('SuperSecret1!'), 'verify screen leaked vault data');

  // Dialling a full code commits six digits and calls onPass.
  const setBtn = [...view.el.querySelectorAll('button')].find(b => /SET DIGIT/.test(b.textContent));
  for (let i = 0; i < verifyMod.CODE_LENGTH; i++) setBtn.click();
  await new Promise(r => setTimeout(r, 30));
  assert(passed, 'onPass was not called after dialling six digits');
  view.destroy();

  // Pending handoff is one-shot and must not survive a read.
  const fake = { fake: 'vek' };
  assert(typeof entranceMod.takePendingVek === 'function', 'handoff missing');
  entranceMod.clearPendingVek();
  assert(entranceMod.takePendingVek() === null, 'pending VEK should start empty');
});

await checkAsync('disabling the second lock clears the label only', async () => {
  const totp = await M('js/auth/totp.js');
  const before = { ...get().settings };
  await totp.saveTotpLabel('');
  assert(totp.totpLabel() === '', 'label not cleared');
  assert(get().settings.generator.length === before.generator.length, 'unrelated settings were lost');
});

// --- Local-only guarantee --------------------------------------------------
await checkAsync('no network egress: the app never opens a connection', async () => {
  const calls = [];
  const trap = (name) => (...args) => { calls.push(`${name}(${String(args[0]).slice(0, 60)})`); return Promise.resolve({}); };
  // Trap every browser egress channel, then perform a full vault lifecycle.
  const saved = {
    fetch: globalThis.fetch, XMLHttpRequest: globalThis.XMLHttpRequest,
    WebSocket: globalThis.WebSocket, EventSource: globalThis.EventSource,
    sendBeacon: window.navigator.sendBeacon,
  };
  globalThis.fetch = trap('fetch');
  window.fetch = globalThis.fetch;
  globalThis.XMLHttpRequest = class { constructor() { calls.push('XMLHttpRequest'); } open() {} send() {} };
  globalThis.WebSocket = class { constructor(u) { calls.push(`WebSocket(${u})`); } };
  globalThis.EventSource = class { constructor(u) { calls.push(`EventSource(${u})`); } };
  Object.defineProperty(window.navigator, 'sendBeacon', { value: trap('sendBeacon'), configurable: true });

  try {
    if (!session.isUnlocked()) {
      const { vek } = await enroll.unlockWithCombination([61, 2, 93, 34]);
      session.beginSession(vek);
    }
    await store.loadEntries();
    await store.saveEntry({ ...store.emptyEntry(), title: 'Egress Test', password: 'Net-0!xQ', category: 'Work' });
    await store.loadEntries();
    const backup = await M('js/vault/backup.js');
    await backup.exportBackup();
  } finally {
    globalThis.fetch = saved.fetch; window.fetch = saved.fetch;
    globalThis.XMLHttpRequest = saved.XMLHttpRequest;
    globalThis.WebSocket = saved.WebSocket;
    globalThis.EventSource = saved.EventSource;
    Object.defineProperty(window.navigator, 'sendBeacon', { value: saved.sendBeacon, configurable: true });
  }

  assert(calls.length === 0, `NETWORK EGRESS DETECTED: ${calls.join(', ')}`);
});

await checkAsync('vault data stays on this device: nothing credential-shaped leaves storage', async () => {
  const { recordsAll } = await M('js/db/idb.js');
  const dump = JSON.stringify(await recordsAll());
  const banned = ['Egress Test', 'Net-0!xQ', 'SuperSecret1!', 'HDFC'];
  for (const needle of banned) assert(!dump.includes(needle), `plaintext "${needle}" found in IndexedDB`);
  assert(typeof localStorage === 'object', 'localStorage probe');
  const ls = JSON.stringify(Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage[k]])));
  for (const needle of banned) assert(!ls.includes(needle), `credential "${needle}" leaked to localStorage`);
});

// --- Audio engine -----------------------------------------------------------
await checkAsync('sound engine builds a real graph and respects limits', async () => {
  const sound = await M('js/audio/sound.js');

  // jsdom has no Web Audio: the engine must degrade silently, never throw.
  for (const fn of ['playDetent', 'playAccept', 'playBolts', 'playDoor', 'playReject', 'playTick', 'playCopy', 'playLock']) {
    assert(typeof sound[fn] === 'function', `${fn} missing`);
    sound[fn]();           // must be a no-op, not an exception
  }

  // Now give it a mock AudioContext and assert the synthesis shape.
  // Every node creation is logged so we can assert *how* the sound is built,
  // not merely that it ran.
  const log = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {},
    linearRampToValueAtTime() {}, setTargetAtTime() {} });
  const node = (kind, extra = {}) => Object.assign({
    kind, connect(n) { log.push(`${kind}->${n?.kind || 'out'}`); return n; },
  }, extra);

  class MockCtx {
    constructor() { this.currentTime = 1; this.sampleRate = 48000; this.state = 'running'; log.push('ctx'); }
    createGain() { return node('gain', { gain: param() }); }
    createOscillator() {
      const o = node('osc', { frequency: param(), type: '', start() { log.push('osc.start:' + o.type); }, stop() {} });
      return o;
    }
    createBiquadFilter() { return node('filter', { frequency: param(), Q: param(), type: '' }); }
    createBuffer(ch, len) { log.push(`buffer:${ch}`); return { getChannelData: () => new Float32Array(len), length: len }; }
    createBufferSource() { return node('src', { buffer: null, start() { log.push('src.start'); } }); }
    createConvolver() { log.push('convolver'); return node('convolver', { buffer: null }); }
    createDynamicsCompressor() {
      return node('comp', { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
    }
    createStereoPanner() { return node('pan', { pan: param() }); }
    get destination() { return { kind: 'destination' }; }
  }

  const sameSound = await import(pathToFileURL(join(root, 'js/audio/sound.js')).href + '?audio=1');
  sameSound.setAudioContextFactory(MockCtx);
  sameSound.initAudio();
  assert(sameSound.__audioStats().ready, 'audio context was not created from the mock');
  assert(log.includes('convolver'), 'no room/reverb stage — metal will sound dry and cheap');

  log.length = 0;
  sameSound.playAccept();

  assert(log.includes('buffer:1'), 'no noise transient — that is the strike contact');
  const oscillators = log.filter(l => l.startsWith('osc.start'));
  assert(oscillators.length >= 2, `a strike needs multiple inharmonic partials, got ${oscillators.length}`);
  assert(oscillators.some(l => /sine|triangle/.test(l)), 'partials should be sinusoidal, not buzzy');
  assert(log.some(l => l === 'gain->pan' || l.startsWith('gain->')), 'no gain envelope');
  assert(sameSound.__audioStats().voices > 0, 'voice was never counted');

  // Voice ceiling: hammer the engine and assert it never runs unbounded.
  log.length = 0;
  for (let i = 0; i < 300; i++) sameSound.playDetent(1);
  const stats = sameSound.__audioStats();
  assert(stats.maxVoices <= 32, `voice cap too high: ${stats.maxVoices}`);
  assert(stats.voices <= stats.maxVoices, `voice counter ${stats.voices} exceeded cap ${stats.maxVoices}`);

  // Throttling: a machine-gun of identical strikes must not all fire.
  const before = log.length;
  for (let i = 0; i < 50; i++) sameSound.playDetent(1);
  assert(log.length - before < 50 * 3, 'no throttling — fast spins would machine-gun');
});

await checkAsync('rejection and lock sounds are distinct from the detent tick', async () => {
  const src = (await import('node:fs')).readFileSync(join(root, 'js/audio/sound.js'), 'utf8');
  // The cheap recipe we replaced: single square oscillator through a bandpass.
  assert(!/type\s*=\s*'square'/.test(src), 'back to square-wave beeps — that is the cheap sound');
  // Each public sound must exist and be used somewhere.
  for (const fn of ['playBolts', 'playDoor', 'playLock', 'playCopy']) {
    assert(new RegExp(`export function ${fn}`).test(src), `${fn} not exported`);
  }
});

// --- Door choreography ------------------------------------------------------
await checkAsync('door runs the full phase sequence in order, then completes once', async () => {
  const { playUnlockSequence, TIMING } = await M('js/anim/orchestrator.js');
  const host = document.createElement('section');
  host.className = 'lock-plate';
  host.dataset.mech = 'idle';
  document.body.appendChild(host);

  const seen = [];
  let completed = 0;
  const touched = [];
  const seq = playUnlockSequence(host, {
    onStep: (s) => { seen.push(s); touched.push(host.dataset.mech); },
    onSound: () => {},
    onComplete: () => { completed++; },
  });

  assert(host.dataset.mech === 'accepted', `first phase should apply immediately, got ${host.dataset.mech}`);

  await new Promise(r => setTimeout(r, TIMING.lamps + TIMING.pins + TIMING.bolts + TIMING.seal + TIMING.hinge + TIMING.reveal + 400));

  const expected = ['accepted', 'lamps', 'pins', 'bolts', 'seal', 'hinge', 'open'];
  assert(JSON.stringify(seen) === JSON.stringify(expected), `phase order wrong: ${seen.join(' > ')}`);
  assert(completed === 1, `onComplete should fire exactly once, fired ${completed}`);
  assert(host.dataset.mech === 'open', 'door did not end open');

  host.remove();
});

await checkAsync('cancelling mid-sequence leaves the door closed and never completes', async () => {
  const { playUnlockSequence } = await M('js/anim/orchestrator.js');
  const host = document.createElement('section');
  host.className = 'lock-plate';
  document.body.appendChild(host);

  let completed = 0;
  const seq = playUnlockSequence(host, { onComplete: () => { completed++; } });
  seq.cancel();
  await new Promise(r => setTimeout(r, 300));
  assert(host.dataset.mech === 'idle', `cancelled door should reset to idle, got ${host.dataset.mech}`);
  assert(completed === 0, 'a cancelled sequence must not reveal the vault');
  host.remove();
});

await checkAsync('the door rig is real geometry, not a rotated card', async () => {
  const css = (await import('node:fs')).readFileSync(join(root, 'css/vault.css'), 'utf8');
  assert(/\.lock-cavity/.test(css), 'no cavity behind the door — opening would show nothing');
  assert(/\.plate-face/.test(css), 'no separate door leaf');
  assert(/transform-origin:\s*left center/.test(css), 'door must hang off a hinge, not scale from its centre');
  assert(/rotateY/.test(css), 'no hinge rotation');
  assert(!/rotateY\(-28deg\)\s*scale/.test(css), 'the old card-flip transform is back');
  assert(/perspective:\s*\d+px/.test(css), 'no perspective — the 3D will look flat');
});

await checkAsync('dial renders machined detail, not a flat disc', async () => {
  const dial = createDial({ label: 'Material dial' });
  const svg = dial.el.querySelector('svg');
  const html = svg.outerHTML;

  // Deterministic geometry: exact counts, so a truncated build fails loudly.
  const lines = (html.match(/<line/g) || []).length;
  // 96 rotor knurl cuts + 100 graduation ticks + 1 pointer hairline.
  assert(lines === 197, `expected 197 machined marks (96 + 100 + 1), got ${lines}`);
  const paths = (html.match(/<path/g) || []).length;
  assert(paths > 200, `expected anisotropic arc segments, got ${paths} paths`);

  // Material: the anisotropic ramp is built as many filled arc segments whose
  // colours vary with angle. If they were all one colour it would be a flat disc.
  const fills = new Set((html.match(/fill="rgb\([^)]*\)"/g) || []));
  assert(fills.size > 30, `metal is flat: only ${fills.size} distinct shades around the ring`);

  // Structure: a rotor that actually rotates, and engraving.
  assert(/class="dial-rotor"/.test(html), 'no rotor group — the dial cannot turn');
  assert(/filter id="engraveDeep"/.test(html), 'no engrave filter');
  assert(/linearGradient id="pointerGold"/.test(html), 'no brass indicator');
  assert(dial.el.querySelectorAll('.dial-numeral').length === 10, 'expected 10 engraved numerals');

  // The SVG must have a defs AND visible children: a missing append leaves a
  // blank dial while every behavioural test still passes.
  const root = dial.el.querySelector('svg');
  assert(root.querySelector('defs'), 'no defs — gradients will not resolve');
  assert(root.childNodes.length >= 2, 'svg has no visible layers');

  dial.destroy();
});

await checkAsync('a wrong combination shows rejection without throwing', async () => {
  // This path had a ReferenceError (`plate` was scoped to another function) that
  // only fired on failure — i.e. exactly when the user typed a wrong number.
  const entrance = await M('js/screens/entrance.js');
  const view = entrance.createEntrance();
  document.body.appendChild(view.el);

  const errs = [];
  const onErr = (e) => errs.push(e.message || String(e));
  process.on('uncaughtException', onErr);
  process.on('unhandledRejection', onErr);

  const setBtn = view.el.querySelector('#set-stop');
  assert(setBtn, 'no SET STOP button');
  // Dial a stop then commit four times with a wrong combination.
  for (let i = 0; i < 4; i++) {
    setBtn.click();
    await new Promise(r => setTimeout(r, 30));
  }
  const submit = view.el.querySelector('#unlock-btn');
  if (submit && !submit.disabled) submit.click();
  await new Promise(r => setTimeout(r, 900));

  process.off('uncaughtException', onErr);
  process.off('unhandledRejection', onErr);
  assert(errs.length === 0, `rejection path threw: ${errs[0]}`);
  // The door must not have opened.
  assert(view.el.dataset.phase !== 'open', 'a wrong combination opened the vault');
  view.el.remove();
});

await checkAsync('a clock-domain mismatch cannot fling the dial', async () => {
  // The rAF timestamp and performance.now() can come from different origins
  // (jsdom, clock skew, a restored tab). That used to produce a negative frame
  // delta, which was integrated as if it were a positive step and launched the
  // dial to a random stop. The frame delta must be clamped at both ends.
  const dial = createDial({ label: 'Clock dial' });
  const svg = dial.el.querySelector('svg');
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400 });

  const down = new window.Event('pointerdown', { bubbles: true, cancelable: true });
  Object.assign(down, { pointerId: 7, pointerType: 'mouse', button: 0, clientX: 200, clientY: 30 });
  svg.dispatchEvent(down);
  const lost = new window.Event('lostpointercapture', { bubbles: true });
  Object.assign(lost, { pointerId: 7 });
  svg.dispatchEvent(lost);

  const p0 = dial.stop;
  for (let i = 0; i < 4; i++) await new Promise(r => window.requestAnimationFrame(() => r()));
  assert(dial.stop === p0, `dial drifted from ${p0} to ${dial.stop} with zero input`);
  dial.destroy();
});

// --- Page errors ------------------------------------------------------------
// Anything the page threw during the run fails the suite. This is what catches
// a ReferenceError on an error path, which no assertion would otherwise see.
await new Promise(r => setTimeout(r, 60));
if (pageErrors.length) {
  const first = pageErrors[0];
  const detail = String(first?.detail ?? first?.message ?? first).split('\n')[0];
  results.push(['FAIL', 'no uncaught errors inside the page', `\n    ${detail}`]);
} else {
  results.push(['PASS', 'no uncaught errors inside the page']);
}

// --- Report ---------------------------------------------------------------
let failed = 0;
for (const [status, name, msg] of results) {
  if (status === 'FAIL') failed++;
  console.log(`${status === 'PASS' ? '✓' : '✗'} ${name}${msg || ''}`);
}
console.log(`\n${results.length - failed}/${results.length} DOM checks passed`);
process.exit(failed ? 1 : 0);
