// Host + protocol guard. Runs before anything else and refuses to boot in
// contexts where a vault should never be unlocked (cross-origin frames).
export function assertTrustedContext() {
  if (window.top !== window.self) {
    // Embedding is blocked by CSP frame-ancestors 'none' too; this is belt & braces.
    document.body.innerHTML =
      '<div class="fatal"><h1>DIALOCK</h1><p>This vault will not run inside a frame.</p></div>';
    throw new Error('Refusing to run in a framed context');
  }
  if (location.protocol === 'file:') {
    // Works, but WebAuthn/IndexedDB behaviour varies; warn rather than refuse.
    console.warn('[DIALOCK] file:// origin — use a local static server for full behaviour.');
  }
  return true;
}
