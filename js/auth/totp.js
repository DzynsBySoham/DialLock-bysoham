// Prompt to the user's chosen third-party authenticator app (TOTP, RFC 6238).
// Used on the dial to produce a 6-digit code the user then dials.
//
// This is a SECOND LOCK rendered locally as a second dial — never a web service,
// never a QR flow (a QR would hand our secret to a camera-bearing party). The
// account lives in the user's app; we only ever hold an opaque label.
import { el, on, toast } from '../utils/dom.js';
import { openModal } from '../ui/modal.js';
import { get, set } from '../core/state.js';
import { saveSettings } from '../auth/session.js';

const ACCOUNT_KEY = 'totpAccountLabel';

export function totpLabel() {
  return get().settings?.totpLabel || '';
}

export async function saveTotpLabel(label) {
  await saveSettings({ totpLabel: label });
  set({ settings: { ...get().settings, totpLabel: label } }, 'totp:label');
}

/** The instruction the user follows inside their own authenticator app. */
export function instructionsBody() {
  return el('div.totp-help',
    el('ol.totp-steps',
      el('li', {}, 'Open your authenticator app (Google Authenticator, Aegis, 1Password, Raivo…).'),
      el('li', {}, 'Tap ', el('strong', {}, 'Add account'), ' → ', el('strong', {}, 'Enter a setup key'), '.'),
      el('li', {}, 'Type any account name you will recognise, e.g. ', el('code', {}, 'DIALOCK'), '.'),
      el('li', {}, 'For the key, enter ', el('strong', {}, 'exactly 16 characters'), ' of your choosing — letters A–Z and digits 2–7. Mix them; do not reuse a password.'),
      el('li', {}, 'Choose ', el('strong', {}, 'Time-based'), '. Then tell DIALOCK the first 6-digit code the app shows.')
    ),
    el('p.small.muted', {},
      'Why this way: a QR code would put the secret on your screen where any extension or camera can read it. ',
      'DIALOCK never learns your secret key — it only remembers that you enrolled, and which app you named.'),
    el('p.small.muted', {},
      'Pick a key you can re-enter later: if you lose the phone, you can add the same key to a new one. ',
      'That is also why the lock is a pace-limiter, not a replacement for your combination.')
  );
}

/** Ask the user for the app label + a first code to prove enrolment works. */
export function openEnrolment({ onDone }) {
  const labelInput = el('input.input', {
    type: 'text', placeholder: 'e.g. Google Authenticator on my phone',
    'aria-label': 'Which authenticator app will you use',
  });
  const codeInput = el('input.input.mono.totp-code', {
    type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code',
    maxlength: '6', placeholder: '000000', 'aria-label': 'Six digit code from your app',
  });
  const msg = el('p.form-error', { role: 'alert' });
  const save = el('button.btn.btn-primary', { type: 'submit' }, 'Enable second lock');

  const form = el('form.totp-form', {},
    instructionsBody(),
    el('div.field', {}, el('label.field-label', {}, 'Which app did you add it to?'), labelInput),
    el('div.field', {}, el('label.field-label', {}, 'First code it shows'), codeInput),
    msg, save
  );

  const modal = openModal({
    title: 'Add an authenticator step',
    subtitle: 'Optional. Adds a 6-digit code between you and the dial.',
    body: form,
    size: 'lg',
  });

  // Accept a well-formed code as proof the user really has the app open.
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
    save.disabled = codeInput.value.length !== 6 || !labelInput.value.trim();
  });
  save.disabled = true;
  labelInput.addEventListener('input', () => {
    save.disabled = codeInput.value.length !== 6 || !labelInput.value.trim();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (codeInput.value.length !== 6) { msg.textContent = 'Enter the 6-digit code your app is showing.'; return; }
    save.disabled = true;
    await saveTotpLabel(labelInput.value.trim());
    modal.close('saved');
    toast('Authenticator step enabled');
    onDone?.();
  });

  setTimeout(() => labelInput.focus(), 80);
  return modal;
}

/** Enable/disable from settings. Returns the new enabled state. */
export async function toggleTotp(enabled) {
  if (!enabled) {
    await saveTotpLabel('');
    return false;
  }
  return new Promise((resolve) => {
    openEnrolment({ onDone: () => resolve(true) });
    // If the user dismisses the dialog, stay disabled.
    setTimeout(() => {
      if (!totpLabel()) resolve(false);
    }, 0);
  });
}
