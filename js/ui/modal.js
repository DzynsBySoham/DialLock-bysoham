// Accessible dialog: focus trap, Escape to close, restores focus.
import { el, append, clear } from '../utils/dom.js';

let openCount = 0;
let lastFocus = null;

export function openModal({ title, subtitle, body, footer, size = 'md', onClose, dismissible = true, beforeClose = null }) {
  const root = document.getElementById('modal-root');
  if (openCount === 0) lastFocus = document.activeElement;
  openCount++;

  const panel = el('div.modal-panel', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title', dataset: { size } });
  const closeBtn = el('button.modal-close', { type: 'button', 'aria-label': 'Close dialog' }, '✕');
  const header = el('header.modal-head',
    el('div', {},
      el('h2#modal-title', { tabindex: '-1' }, title),
      subtitle ? el('p.modal-sub', {}, subtitle) : null
    ),
    closeBtn
  );
  const content = el('div.modal-body', {}, body);
  const foot = footer ? el('footer.modal-foot', {}, footer) : null;
  append(panel, [header, content, foot]);

  const scrim = el('div.modal-scrim', { dataset: { open: 'false' } }, panel);
  root.appendChild(scrim);
  requestAnimationFrame(() => scrim.dataset.open = 'true');
  header.querySelector('h2').focus();

  function close(reason = 'dismiss') {
    if (scrim.dataset.closing) return;
    scrim.dataset.closing = '1';
    document.removeEventListener('keydown', onKey);
    scrim.dataset.open = 'false';
    setTimeout(() => {
      scrim.remove();
      openCount = Math.max(0, openCount - 1);
      if (openCount === 0 && lastFocus?.isConnected) lastFocus.focus();
    }, 180);
    onClose?.(reason);
  }

  // Guarded close: an unsaved-changes dialog can veto a dismissal.
  async function requestClose(reason) {
    if (beforeClose) {
      let allowed = false;
      try { allowed = await beforeClose(reason); } catch { allowed = false; }
      if (!allowed) return;
    }
    close(reason);
  }

  closeBtn.addEventListener('click', () => requestClose('button'));
  if (dismissible) {
    scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) requestClose('scrim'); });
  }

  function onKey(e) {
    if (e.key === 'Escape' && dismissible) { e.preventDefault(); requestClose('escape'); return; }
    if (e.key !== 'Tab') return;
    const focusables = [...panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter(n => !n.disabled && n.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  document.addEventListener('keydown', onKey);
  return {
    close,
    panel,
    body: content,
    setBody(node) { clear(content); append(content, node); },
    setFooter(node) { if (foot) { clear(foot); append(foot, node); } },
    destroy() { close('destroy'); },
  };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false, requireText = null }) {
  return new Promise((resolve) => {
    let input = null;
    const ok = el('button.btn', { type: 'button', class: danger ? 'btn-danger' : 'btn-primary' }, confirmLabel);
    const cancel = el('button.btn.btn-ghost', { type: 'button' }, 'Cancel');
    if (requireText) {
      input = el('input.input', { type: 'text', placeholder: requireText, 'aria-label': `Type ${requireText} to confirm` });
      ok.disabled = true;
      input.addEventListener('input', () => { ok.disabled = input.value.trim() !== requireText; });
    }
    const m = openModal({
      title,
      body: el('div', {}, el('p', {}, message), input ? el('div.field', {}, el('label.field-label', {}, `Type “${requireText}” to confirm`), input) : null),
      footer: el('div.row-end', {}, cancel, ok),
      // close() fires onClose synchronously, so the reason decides the result.
      onClose: (reason) => resolve(reason === 'confirm'),
    });
    ok.addEventListener('click', () => m.close('confirm'));
    cancel.addEventListener('click', () => m.close('cancel'));
    if (input) setTimeout(() => input.focus(), 60);
  });
}
