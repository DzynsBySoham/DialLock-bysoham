// Hash router. Keeps the unlocked state out of the URL.
import { get, set } from './state.js';
import { isUnlocked } from '../auth/session.js';
import { emit, EV } from '../utils/bus.js';

const routes = new Map();
let current = null;
let mountEl = null;
let currentView = null;

export function define(name, factory) { routes.set(name, factory); }

export function mount(el) { mountEl = el; }

export function navigate(name, params = {}) {
  if (!routes.has(name)) { console.warn('unknown route', name); return; }
  // Hard guard: private screens are unreachable while locked.
  const isPublic = name === 'entrance';
  if (!isPublic && !isUnlocked()) {
    name = 'entrance';
  }
  if (name === current) return;

  currentView?.destroy?.();
  if (mountEl) mountEl.innerHTML = '';
  const view = routes.get(name)(params);
  currentView = view;
  current = name;
  set({ screen: name }, 'route');
  if (mountEl) mountEl.appendChild(view.el);
  emit(EV.STATE, { state: get(), patch: { screen: name }, reason: 'navigate' });
  window.scrollTo(0, 0);
}

export function currentRoute() { return current; }

/** Rebuild the current screen from scratch (used after locking). */
export function reload() {
  if (!current) return;
  const saved = current;
  current = null;
  navigate(saved);
}
