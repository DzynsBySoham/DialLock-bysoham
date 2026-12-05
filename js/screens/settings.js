// Screen H: Secure Settings.
import { el, on, toast } from '../utils/dom.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { get } from '../core/state.js';
import { saveSettings } from '../auth/session.js';
import { exportBackup, downloadBackup, parseBackup, verifyBackup, restoreBackup, wipeVault } from '../vault/backup.js';
import { rewrapForCombination } from '../auth/enroll.js';
import { setAudioEnabled } from '../audio/sound.js';
import { toast as t } from '../utils/dom.js';
import { applyMotionPref, writeLocal } from '../core/prefs.js';
import { totpLabel, openEnrolment, saveTotpLabel } from '../auth/totp.js';

const AUTO_LOCK_OPTIONS = [
  [60 * 1000, '1 minute'], [5 * 60 * 1000, '5 minutes'], [15 * 60 * 1000, '15 minutes'],
  [60 * 60 * 1000, '1 hour'], [0, 'Never (not recommended)'],
];
const CLIP_OPTIONS = [[0, 'Never'], [15000, '15 seconds'], [30000, '30 seconds'], [60000, '1 minute']];

export function openSettings(onChanged) {
  const settings = get().settings;

  const autoLock = el('select.input', { onchange: (e) => saveSettings({ autoLockMs: Number(e.target.value) }).then(() => t('Auto-lock updated')) },
    ...AUTO_LOCK_OPTIONS.map(([v, l]) => el('option', { value: String(v), selected: settings.autoLockMs === v }, l))
  );
  const clip = el('select.input', { onchange: (e) => saveSettings({ clipboardClearMs: Number(e.target.value) }).then(() => t('Clipboard timeout updated')) },
    ...CLIP_OPTIONS.map(([v, l]) => el('option', { value: String(v), selected: settings.clipboardClearMs === v }, l))
  );
  const sound = el('input', { type: 'checkbox', id: 'set-sound', checked: settings.sound !== false });
  on(sound, 'change', () => { setAudioEnabled(sound.checked); saveSettings({ sound: sound.checked }); });

  const motion = el('select.input', { onchange: (e) => {
    const v = e.target.value;
    applyMotionPref(v === 'auto' ? null : v);
    writeLocal('reducedMotion', v === 'auto' ? null : v);
    saveSettings({ reducedMotion: v === 'auto' ? null : v });
  } },
    ...['auto', 'reduce', 'full'].map(v => el('option', { value: v, selected: (settings.reducedMotion || 'auto') === (v === 'auto' ? null : v) || (v === 'auto' && !settings.reducedMotion) },
      v === 'auto' ? 'Follow system' : v === 'reduce' ? 'Always reduce' : 'Always full'))
  );

  // --- Backup / restore ------------------------------------------------------
  const backupStatus = el('p.muted.small', {}, 'Backups contain encrypted records only — never your combination, key, or plaintext.');
  const exportBtn = el('button.btn', { type: 'button' }, 'Download encrypted backup');
  on(exportBtn, 'click', async () => {
    exportBtn.disabled = true;
    try {
      const blob = await exportBackup();
      const { bytes } = downloadBackup(blob);
      backupStatus.textContent = `Backup written (${bytes} bytes). Keep it offline — anyone with it plus your combination can open the vault.`;
      t('Encrypted backup downloaded');
    } catch (err) {
      t(`Backup failed: ${err.message}`, 'error');
    } finally { exportBtn.disabled = false; }
  });

  const fileInput = el('input', { type: 'file', accept: 'application/json,.json', class: 'hidden' });
  const importBtn = el('button.btn', { type: 'button' }, 'Restore from backup');
  on(importBtn, 'click', () => fileInput.click());
  on(fileInput, 'change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    try {
      const blob = await parseBackup(await f.text());
      const v = await verifyBackup(blob);
      const ok = await confirmDialog({
        title: 'Restore backup?',
        message: `${v.ok} of ${v.total} records decrypt with the current vault key${v.bad ? `; ${v.bad} will be skipped as unreadable` : ''}. Newer local copies are kept.`,
        confirmLabel: 'Merge backup',
      });
      if (!ok) return;
      const { written } = await restoreBackup(blob, { merge: true });
      t(`${written} record(s) restored`);
      onChanged?.();
    } catch (err) {
      t(err.message || 'Restore failed', 'error', 5000);
    } finally { fileInput.value = ''; }
  });

  // --- Change combination ----------------------------------------------------
  const changeBtn = el('button.btn', { type: 'button' }, 'Change combination');
  on(changeBtn, 'click', () => openChangeCombination(onChanged));

  // --- Danger zone -----------------------------------------------------------
  const wipeBtn = el('button.btn.btn-danger', { type: 'button' }, 'Erase this vault');
  on(wipeBtn, 'click', async () => {
    const ok = await confirmDialog({
      title: 'Erase vault permanently?',
      message: 'All encrypted records and key material on this device will be deleted. Without a backup and Recovery Key this is unrecoverable.',
      confirmLabel: 'Erase everything', danger: true, requireText: 'ERASE',
    });
    if (!ok) return;
    await wipeVault();
    toast('Vault erased');
    location.reload();
  });

  const privacy = el('details.privacy',
    el('summary', {}, 'What DIALOCK does and does not protect against'),
    el('div.privacy-body',
      el('h4', {}, 'Protected'),
      el('ul', {},
        el('li', {}, 'Vault data at rest is AES-256-GCM ciphertext; keys are derived from your combination via Argon2id.'),
        el('li', {}, 'Nothing is transmitted: there is no server, no account, no telemetry.'),
        el('li', {}, 'Refreshing or closing the tab destroys the in-memory key.'),
        el('li', {}, 'The vault refuses to run inside a frame; CSP blocks inline and third-party scripts.'),
      ),
      el('h4', {}, 'Not protected'),
      el('ul', {},
        el('li', {}, 'A compromised operating system, keylogger, or malicious browser extension can read what is on screen and in the clipboard.'),
        el('li', {}, 'A 4-number combination is ~26.6 bits. Argon2id and attempt delays raise the cost of guessing, but they do not make a weak combination strong.'),
        el('li', {}, 'Clipboard auto-clear is best-effort and can be defeated by other apps.'),
        el('li', {}, 'Anyone with your device storage and your combination (or Recovery Key) can read the vault.'),
        el('li', {}, 'Clearing browser storage erases the vault unless you have a backup.'),
      ),
      el('p.small.muted', {}, 'This software has not undergone an independent security audit.')
    )
  );

  const body = el('div.settings',
    secondLockSection(onChanged),
    section('Security', autoLock, el('p.hint', {}, 'Auto-locks after this much inactivity, and whenever the tab is hidden.')),
    section('Clipboard', clip, el('p.hint', {}, 'Best-effort clearing after a copy. Requires clipboard read permission.')),
    section('Feedback', el('label.check', { for: 'set-sound' }, sound, ' Mechanical sound effects'),
      el('label.field-label', {}, 'Motion'), motion),
    section('Backup & restore', exportBtn, importBtn, fileInput, backupStatus),
    section('Combination', changeBtn),
    section('Danger zone', wipeBtn),
    privacy
  );

  modal = openModal({ title: 'Settings', subtitle: 'Stored locally, encrypted with your vault.', body, size: 'lg' });
  return modal;
}

/** Optional authenticator step. Explains honestly what it can and cannot do. */
let modal = null;

function secondLockSection(onChanged) {
  const enabled = Boolean(totpLabel());
  const status = el('p.hint', {},
    enabled
      ? `Active — using ${totpLabel()}. The dial will ask for a 6-digit code before the vault opens.`
      : 'Off. The vault opens with the combination alone.');

  const reopen = () => { modal?.close('refresh'); openSettings(onChanged); };
  const toggle = el('button.btn', { type: 'button' }, enabled ? 'Change authenticator' : 'Add authenticator step');
  on(toggle, 'click', () => {
    openEnrolment({ onDone: () => { onChanged?.(); reopen(); } });
  });

  const remove = el('button.btn.btn-danger', { type: 'button' }, 'Remove second lock');
  remove.style.display = enabled ? '' : 'none';
  on(remove, 'click', async () => {
    const ok = await confirmDialog({
      title: 'Remove the second lock?',
      message: 'The vault will open with the combination alone. Your authenticator app keeps the account; DIALOCK just stops asking for the code.',
      confirmLabel: 'Remove', danger: true,
    });
    if (!ok) return;
    await saveTotpLabel('');
    t('Second lock removed');
    onChanged?.();
    reopen();
  });

  const confirmToggle = el('input', { type: 'checkbox', id: 'set-confirm-hidden', checked: Boolean(get().settings.confirmHiddenTab) });
  on(confirmToggle, 'change', () => saveSettings({ confirmHiddenTab: confirmToggle.checked }));
  const confirmRow = el('label.check', { for: 'set-confirm-hidden' }, confirmToggle,
    ' Relock when I return to a tab I left open');
  confirmRow.style.display = enabled ? '' : 'none';

  return el('section.set-block',
    el('h3', {}, 'Second lock (authenticator app)'),
    status,
    el('div.row-center', {}, toggle, remove),
    confirmRow,
    el('details.privacy',
      el('summary', {}, 'What this can and cannot do'),
      el('div.privacy-body',
        el('p', {}, 'This gate runs entirely in your browser. There is no server, so nothing can verify a code against a stored secret — and DIALOCK never stores the secret key.'),
        el('ul', {},
          el('li', {}, 'It does slow someone down who knows your combination but cannot reach your phone.'),
          el('li', {}, 'It does not make the vault harder to decrypt offline. Your combination and Argon2id still do that.'),
          el('li', {}, 'Losing the app is recoverable: the Recovery Key still opens the vault, then remove the second lock here.'),
          el('li', {}, 'A true server-verified second factor would require a backend. That is deliberately out of scope.'),
        )
      )
    )
  );
}

function section(title, ...children) {
  return el('section.set-block', el('h3', {}, title), ...children);
}

function openChangeCombination(onChanged) {
  const slots = [];
  const display = el('div.combo-display.mono', {}, '–– · –– · –– · ––');
  const msg = el('p.form-error');
  const pickers = el('div.combo-pickers');
  for (let i = 0; i < 4; i++) {
    const sel = el('input.input.mono', {
      type: 'number', min: '0', max: '99', placeholder: String(i + 1),
      'aria-label': `Stop ${i + 1} (${i % 2 === 0 ? 'clockwise' : 'counter-clockwise'})`,
      oninput: (e) => {
        slots[i] = e.target.value === '' ? null : Math.max(0, Math.min(99, Math.round(Number(e.target.value))));
        e.target.value = slots[i] == null ? '' : String(slots[i]);
        display.textContent = [0, 1, 2, 3].map(k => slots[k] == null ? '––' : String(slots[k]).padStart(2, '0')).join(' · ');
      },
    });
    pickers.append(el('div.field', el('label.field-label', {}, `Stop ${i + 1} · ${i % 2 === 0 ? 'CW' : 'CCW'}`), sel));
  }

  const save = el('button.btn.btn-primary', { type: 'submit' }, 'Set new combination');
  const form = el('form', {}, el('p.muted', {}, 'Re-wraps your existing vault key. Your credentials are not re-encrypted, so this is fast and lossless.'), pickers, display, msg, save);
  const m = openModal({ title: 'Change combination', body: form, size: 'md' });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (slots.length !== 4 || slots.some(v => v == null)) { msg.textContent = 'Enter all four stops (0–99).'; return; }
    save.disabled = true;
    try {
      await rewrapForCombination(slots);
      m.close('saved');
      toast('Combination updated');
      onChanged?.();
    } catch (err) {
      msg.textContent = err.message;
    } finally { save.disabled = false; }
  });
}
