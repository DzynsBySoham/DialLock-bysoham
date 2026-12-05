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
globalThis.crypto ??= crypto;
globalThis.DOMParser = class {
  parseFromString(markup) {
    return { documentElement: { childNodes: [], importNode: (n) => n } };
  }
};
globalThis.document = {
  createElement: mkEl, createElementNS: mkEl, createTextNode: () => ({}),
  querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
  addEventListener() {}, removeEventListener() {}, head: mkEl(), body: mkEl(),
  activeElement: null, readyState: 'complete', visibilityState: 'visible',
};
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
globalThis.indexedDB = { open: () => ({}) };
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
console.log(`\n${files.length - failed}/${files.length} modules imported cleanly`);
process.exit(failed ? 1 : 0);
