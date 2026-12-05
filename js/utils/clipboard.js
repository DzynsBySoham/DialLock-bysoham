// Clipboard with best-effort auto-clear.
// Honest limitation: the Clipboard API cannot guarantee clearing — if the user
// copies something else first, we must not destroy their new clipboard content.
import { toast } from './dom.js';
import { get } from '../core/state.js';
import { playCopy } from '../audio/sound.js';

let clearTimer = null;
let lastCopied = null;

export async function copyText(text, label = 'Copied') {
  if (!text) { toast('Nothing to copy'); return false; }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      // Legacy fallback for non-secure contexts.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('execCommand failed');
    }
  } catch {
    toast('Clipboard blocked by the browser');
    return false;
  }

  lastCopied = text;
  playCopy();
  toast(`${label} — clears in ${Math.round((get().settings?.clipboardClearMs ?? 30000) / 1000)}s`);

  clearTimeout(clearTimer);
  const ms = get().settings?.clipboardClearMs ?? 30000;
  if (ms > 0) {
    clearTimer = setTimeout(async () => {
      try {
        const current = await navigator.clipboard.readText();
        if (current === lastCopied) await navigator.clipboard.writeText('');
      } catch { /* read permission denied — nothing else we can safely do */ }
    }, ms);
  }
  return true;
}

export function cancelClipboardClear() {
  clearTimeout(clearTimer);
  clearTimer = null;
}
