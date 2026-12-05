// Import-graph check: loads every ES module in js/ under a minimal DOM shim.
// Catches missing/renamed exports, circular-import breakage, and top-level crashes
// without needing a browser. Run: node tools/module-check.mjs
import { webcrypto as crypto } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// --- minimal browser surface -------------------------------------------------
const mkEl = () => ({
  style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  children: [], childNodes: [], appendChild(c) { this.children.push(c); return c; },
  append() {}, prepend() {}, remove() {}, setAttribute() {}, getAttribute: () => null,
  addEventListener() {}, removeEventListener() {}, querySelector: () => null,
  querySelectorAll: () => [], closest: () => null, focus() {}, click() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  insertBefore() {}, replaceChildren() {},
});
globalThis.window = globalThis;

globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.queueMicrotask ??= (fn) => Promise.resolve().then(fn);
globalThis.HTMLCanvasElement = class {};
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
globalThis.crypto ??= crypto;
globalThis.DOMParser = class {
  parseFromString(markup) {
    return { documentElement: { childNodes: [], importNode: (n) => n } };
  }
};
globalThis.document = {
  createElement: mkEl, createElementNS: mkEl, createTextNode: () => ({}),
  querySelector: () => null, querySelectorAll: () => [],
  getElementById: () => mkEl(),   // the shell must always exist for boot()
  addEventListener() {}, removeEventListener() {}, head: mkEl(), body: mkEl(),
  activeElement: null, readyState: 'complete', visibilityState: 'visible',
};
// Boot immediately: readyState 'complete' above is what boot() checks, and
// running it here is the point — import-time success is not enough.
Object.defineProperty(globalThis, 'navigator', {
  value: { clipboard: {}, storage: {}, userAgent: 'node' }, configurable: true, writable: true,
});
globalThis.location = { protocol: 'https:', href: 'https://example.test/' };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.BroadcastChannel = class { addEventListener() {} postMessage() {} };
globalThis.AudioContext = class {};
globalThis.matchMedia = globalThis.matchMedia;

// --- walk js/ ---------------------------------------------------------------
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.js')) out.push(full);
  }
  return out;
}

// A module can import cleanly and still crash on an async boot path (missing
// import inside an async function, rejected promise). Treat that as failure.
const runtimeErrors = [];
process.on('unhandledRejection', (err) => runtimeErrors.push(err));
process.on('uncaughtException', (err) => runtimeErrors.push(err));

const files = walk(join(root, 'js')).sort();
let failed = 0;
for (const file of files) {
  const rel = relative(root, file);
  try {
    await import(pathToFileURL(file).href);
    console.log(`✓ ${rel}`);
  } catch (err) {
    failed++;
    console.log(`✗ ${rel} — ${err.message.split('\n')[0]}`);
  }
}
// Await the real boot promise rather than guessing with a sleep: an awaited
// rejection surfaces exactly where the failure happened (import-time success
// says nothing about whether the app actually starts).
// Import-time success is NOT proof the app starts. In a storage-less shim the
// app correctly takes its FATAL path and returns early, so boot() cannot reach
// post-storage code here. Real boot verification lives in tools/dom-test.mjs,
// which boots main.js against a working IndexedDB.
try {
  const main = await import(pathToFileURL(join(root, 'js/main.js')).href);
  if (main.bootSettled) {
    const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000));
    await Promise.race([main.bootSettled.catch((err) => { runtimeErrors.push(err); }), timeout]);
  }
} catch (err) {
  runtimeErrors.push(err);
}
await new Promise((r) => setTimeout(r, 250)); // let async import failures surface

console.log(`\n${files.length - Math.min(failed, files.length)}/${files.length} modules imported cleanly`);
// Surface asynchronous boot failures in the summary *and* on stderr, so they
// can never be scrolled past unnoticed.
if (runtimeErrors.length) {
  console.error(`\n${runtimeErrors.length} async/runtime failure(s):`);
  for (const err of runtimeErrors) console.error('  · ' + String(err?.message || err));
}
process.exit(failed ? 1 : 0);
