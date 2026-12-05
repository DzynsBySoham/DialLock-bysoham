// Tiny DOM helpers. No framework, no innerHTML for user data.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** el('div.class#id', {attrs}, ...children) */
const isPlainObject = (v) => v != null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const isNode = (v) => v != null && typeof v === 'object' && typeof v.nodeType === 'number';

export function el(tag, attrs = {}, ...children) {
  // Realm-safe: only a plain object is an attribute bag. Anything else in the
  // second slot (element, array, string) is content. `instanceof Node` would
  // break across documents/iframes and silently drop children.
  if (!isPlainObject(attrs)) {
    children.unshift(attrs);
    attrs = {};
  }
  let name = tag, id = null, classes = [];
  const m = tag.match(/^([a-zA-Z0-9-]+)?((?:[.#][\w-]+)*)$/);
  if (m) {
    name = m[1] || 'div';
    const parts = m[2].match(/[.#][\w-]+/g) || [];
    for (const p of parts) p[0] === '#' ? (id = p.slice(1)) : classes.push(p.slice(1));
  }
  const node = document.createElement(name);
  if (id) node.id = id;
  if (classes.length) node.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className += (node.className ? ' ' : '') + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'text') node.textContent = v;
    else if (k in node && k !== 'list' && k !== 'form') { try { node[k] = v; } catch { node.setAttribute(k, v); } }
    else node.setAttribute(k, v === true ? '' : v);
  }
  append(node, children);
  return node;
}
export function append(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    node.appendChild(isNode(c) ? c : document.createTextNode(String(c)));
  }
  return node;
}
export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
export function replace(node, ...children) { clear(node); append(node, children); return node; }
export function on(node, ev, fn, opts) { node.addEventListener(ev, fn, opts); return () => node.removeEventListener(ev, fn, opts); }

export function toast(msg, kind = 'info', ms = 2600) {
  const root = document.getElementById('toast-root');
  const t = el('div.toast', { role: 'status', dataset: { kind } }, msg);
  root.appendChild(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 250); }, ms);
}
export const fmtDate = (ts) => ts ? new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
export const fmtSize = (n) => n > 1023 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
