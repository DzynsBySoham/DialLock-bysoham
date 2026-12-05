// Event bus — decouples screens, dial, vault, and auth.
const subs = new Map();
export function on(event, fn) {
  if (!subs.has(event)) subs.set(event, new Set());
  subs.get(event).add(fn);
  return () => subs.get(event)?.delete(fn);
}
export function emit(event, payload) {
  const set = subs.get(event);
  if (!set) return;
  for (const fn of [...set]) {
    try { fn(payload); } catch (e) { console.error(`[bus:${event}]`, e); }
  }
}
export const EV = {
  STATE: 'app:state',
  LOCK: 'vault:lock',
  UNLOCKED: 'vault:unlocked',
  ENTRIES: 'vault:entries',
  TOAST: 'ui:toast',
  BAIL: 'dial:init',
};
