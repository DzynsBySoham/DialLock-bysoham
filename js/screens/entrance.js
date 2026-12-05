// Screens A + B: Vault Entrance and Authentication.
// The dial is the auth control. Each position is *committed* by pressing SET
// (or Enter) once the dial has settled on the intended number.
import { el, on, clear, toast } from '../utils/dom.js';
import { createDial } from '../dial/dial.js';
import { get, setBusy } from '../core/state.js';
import { POSITIONS, format, quality } from '../auth/combination.js';
import { createVault, unlockWithCombination } from '../auth/enroll.js';
import { beginSession } from '../auth/session.js';
import { readAttempts, recordFailure, formatRemaining } from '../auth/lockout.js';
import { playAccept, playReject, setAudioEnabled } from '../audio/sound.js';
import { confirmDialog } from '../ui/modal.js';
import { playRejectSequence } from '../anim/orchestrator.js';
import { navigate } from '../core/router.js';
import { totpLabel } from '../auth/totp.js';

// Handoff between the combination step and the authenticator step. Lives only
// in memory, and is dropped the moment the session locks.
let pendingVek = null;
export function takePendingVek() { const v = pendingVek; pendingVek = null; return v; }
export function clearPendingVek() { pendingVek = null; }

export function createEntrance() {
  const root = el('main.entrance', { id: 'screen-entrance' });
  const dial = createDial({ label: 'Combination dial' });
  dial.on('stopchange', ({ stop }) => previewStop(stop));
  let entered = [];            // committed stops
  let lockoutTimer = null;

  function build() {
    clear(root);
    const phase = get().phase;

    const dialWrap = el('div.entrance-dial');
    // Cavity sits behind the leaf so opening reveals depth, not a rotated card.
    const cavity = el('div.lock-cavity', { 'aria-hidden': 'true' });
    const leaf = el('div.plate-face', {},
      el('div.plate-bolts', { 'aria-hidden': 'true' },
        el('span.bolt.tl'), el('span.bolt.tr'), el('span.bolt.bl'), el('span.bolt.br')
      ),
      el('div.plate-rivets', { 'aria-hidden': 'true' }, ...Array.from({ length: 8 }, () => el('span.rivet'))),
      el('div.dial-mount')
    );
    const lock = el('section.lock-plate', { 'aria-label': 'Vault door', dataset: { mech: 'idle' } }, cavity, leaf);
    dialWrap.appendChild(lock);
    lock.querySelector('.dial-mount').appendChild(dial.el);
    dial.setStop(0);

    const progress = el('ol.combo-progress', { 'aria-label': 'Combination progress' },
      ...Array.from({ length: POSITIONS }, (_, i) => el('li.combo-slot', { dataset: { i }, 'aria-current': 'false' },
        el('span.slot-idx', {}, String(i + 1)),
        el('span.slot-val.mono', {}, '––'),
        el('span.slot-dir', {}, i % 2 === 0 ? 'CW' : 'CCW')
      ))
    );

    const instruction = el('p.instruction', { id: 'dial-instruction' });
    const actions = el('div.entrance-actions');
    const lamps = el('div.lamps', { 'aria-hidden': 'true' }, el('span.lamp'), el('span.lamp'), el('span.lamp'));

    const recoveryForm = el('div.recovery-slot');

    root.append(
      el('header.entrance-head',
        el('div.wordmark', {}, 'DIALOCK', el('small', {}, 'MECHANICAL VAULT')),
        el('div.entrance-head-right',
          el('button.btn.btn-ghost', { type: 'button', id: 'sound-toggle', 'aria-pressed': 'true', title: 'Toggle sound' }, '◉ Sound'),
          get().vaultExists ? el('button.btn.btn-ghost', { type: 'button', onclick: openRecovery }, 'Recovery') : null
        )
      ),
      dialWrap,
      el('section.entrance-console', {},
        lamps,
        el('h1.sr-only', {}, get().vaultExists ? 'Unlock your vault' : 'Create your vault'),
        instruction,
        progress,
        actions,
        recoveryForm
      )
    );

    on(root.querySelector('#sound-toggle'), 'click', (e) => {
      const btn = e.currentTarget;
      const nextOn = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(nextOn));
      btn.textContent = nextOn ? '◉ Sound' : '◌ Muted';
      setAudioEnabled(nextOn);
      import('../auth/session.js').then(({ saveSettings }) => saveSettings({ sound: nextOn }));
    });

    if (!get().vaultExists) buildSetup(instruction, progress, actions);
    else buildUnlock(instruction, progress, actions);
  }

  // ---------------------------------------------------------------- SETUP ----
  function buildSetup(instruction, progress, actions) {
    instruction.innerHTML = '';
    instruction.append(el('strong', {}, 'First use: engineering your vault.'));
    instruction.append(document.createTextNode(' Choose four stops. A stop is committed by pressing SET. Your combination can never be recovered — only your Recovery Key can.'));

    const setBtn = el('button.btn.btn-primary', { type: 'button', id: 'set-stop' }, 'SET STOP 1');
    const previewActions = el('div.row-center',
      el('button.btn.btn-ghost', { type: 'button', onclick: () => { dial.setStop((dial.stop + 1) % 100); } }, '＋1'),
      el('button.btn.btn-ghost', { type: 'button', onclick: () => { dial.setStop((dial.stop + 99) % 100); } }, '−1'),
      setBtn
    );
    clear(actions);
    actions.append(previewActions);
    dial.setSubLabel('STOP 1 OF 4');

    on(setBtn, 'click', async () => {
      const stop = dial.stop;
      entered.push(stop);
      playAccept();
      dial.pulse();
      renderProgress(progress);
      if (entered.length < POSITIONS) {
        setBtn.textContent = `SET STOP ${entered.length + 1}`;
        dial.setSubLabel(`STOP ${entered.length + 1} OF ${POSITIONS}`);
        const q = quality([...entered, ...Array(POSITIONS - entered.length).fill(0)]);
        if (entered.length === POSITIONS - 1) instruction.textContent = 'Final stop. Remember it.';
      } else {
        setBtn.disabled = true;
        await finishEnrolment(progress, actions);
      }
    });
  }

  async function finishEnrolment(progress, actions) {
    const q = quality(entered);
    const proceed = await confirmDialog({
      title: 'Lock this combination in?',
      message: `You chose ${format(entered)}. ${q.text} This is the only way to unlock the vault, apart from your Recovery Key.`,
      confirmLabel: 'Forge vault',
    });
    if (!proceed) {
      entered = [];
      renderProgress(progress);
      build();
      return;
    }
    setBusy(true, 'Deriving keys…');
    showOverlay('Forging vault', 'Running Argon2id key derivation. This takes a moment on purpose.');
    await new Promise(r => setTimeout(r, 30)); // let the overlay paint before the KDF blocks
    try {
      const { recoveryKey, vek, method, fallbackReason } = await createVault(entered);
      hideOverlay();
      setBusy(false);
      if (method === 'pbkdf2') {
        toast(`Argon2id unavailable (${fallbackReason}); using PBKDF2 600k instead.`, 'error', 7000);
      }
      showRecoveryKey(recoveryKey, async () => {
        beginSession(vek);
        navigate('vault');
      });
    } catch (err) {
      hideOverlay();
      setBusy(false);
      console.error(err);
      toast(`Could not create vault: ${err.message}`, 'error', 5000);
      entered = [];
      renderProgress(progress);
      build();
    }
  }

  // --------------------------------------------------------------- UNLOCK ----
  function buildUnlock(instruction, progress, actions) {
    instruction.textContent = 'Turn the dial to the first number, then SET. Each stop must be entered in order.';
    const setBtn = el('button.btn.btn-primary', { type: 'button', id: 'set-stop' }, 'SET STOP 1');
    const clearBtn = el('button.btn.btn-ghost', { type: 'button', id: 'reset-combo' }, 'Reset');
    clear(actions);
    actions.append(
      el('div.row-center',
        el('button.btn.btn-ghost', { type: 'button', 'aria-label': 'Turn one number counter-clockwise', onclick: () => dial.setStop((dial.stop + 99) % 100) }, '−1'),
        setBtn,
        el('button.btn.btn-ghost', { type: 'button', 'aria-label': 'Turn one number clockwise', onclick: () => dial.setStop((dial.stop + 1) % 100) }, '＋1')
      ),
      el('div.row-center', {}, clearBtn)
    );
    dial.setSubLabel('STOP 1 OF 4');

    on(clearBtn, 'click', () => {
      entered = [];
      renderProgress(progress);
      setBtn.textContent = 'SET STOP 1';
      setBtn.disabled = false;
      dial.setSubLabel('STOP 1 OF 4');
      instruction.textContent = 'Turn the dial to the first number, then SET.';
      clearLamps();
    });

    on(setBtn, 'click', async () => {
      entered.push(dial.stop);
      playAccept();
      dial.pulse();
      renderProgress(progress);
      if (entered.length < POSITIONS) {
        setBtn.textContent = `SET STOP ${entered.length + 1}`;
        dial.setSubLabel(`STOP ${entered.length + 1} OF ${POSITIONS}`);
        instruction.textContent = `Stop ${entered.length} accepted. Turn to the next number.`;
      } else {
        await attemptUnlock(progress, actions, setBtn);
      }
    });

    refreshLockout(actions, setBtn);
  }

  async function attemptUnlock(progress, actions, setBtn) {
    const { until } = await readAttempts();
    if (until > Date.now()) {
      showLockout(until - Date.now(), actions, setBtn);
      return;
    }
    setBtn.disabled = true;
    setBusy(true, 'Verifying…');
    try {
      const { vek } = await unlockWithCombination(entered);
      setBusy(false);
      if (totpLabel()) {
        // Combination is proven; now the second lock. The VEK stays out of the
        // session until the authenticator step passes.
        pendingVek = vek;
        navigate('verify', { mode: 'unlock' });
        return;
      }
      await runOpeningSequence(vek);
    } catch (err) {
      setBusy(false);
      const { failed, until: nextUntil } = await recordFailure();
      playReject();
      const plateEl = root.querySelector('.lock-plate');
      if (plateEl) playRejectSequence(plateEl);
      dial.reject();
      setLamps('red');
      entered = [];
      renderProgress(progress);
      setBtn.textContent = 'SET STOP 1';
      setBtn.disabled = false;
      dial.setSubLabel('STOP 1 OF 4');
      const msg = nextUntil > Date.now()
        ? `Rejected. Attempt ${failed}. Locked for ${formatRemaining(nextUntil - Date.now())}.`
        : `Rejected. Attempt ${failed} of 5 before a delay.`;
      root.querySelector('.instruction').textContent = msg;
      toast(msg, 'error', 4000);
      if (nextUntil > Date.now()) showLockout(nextUntil - Date.now(), actions, setBtn);
    }
  }

  function showLockout(ms, actions, setBtn) {
    clear(actions);
    const label = el('div.lockout', { role: 'alert' },
      el('p', {}, 'Dial locked. Too many rejected attempts.'),
      el('p.lockout-time.mono', {}, formatRemaining(ms))
    );
    actions.append(label, el('div.row-center', {}, el('button.btn.btn-ghost', { type: 'button', onclick: openRecovery }, 'Use Recovery Key')));
    setBtn.disabled = true;
    clearInterval(lockoutTimer);
    lockoutTimer = setInterval(() => {
      const left = Math.max(0, ms - 0);
      const target = Number(label.querySelector('.lockout-time').dataset.until || 0);
      void left;
      const now = target - Date.now();
      if (now <= 0) {
        clearInterval(lockoutTimer);
        build();
        return;
      }
      label.querySelector('.lockout-time').textContent = formatRemaining(now);
    }, 1000);
    label.querySelector('.lockout-time').dataset.until = String(Date.now() + ms);
  }

  function refreshLockout(actions, setBtn) {
    readAttempts().then(({ until }) => {
      if (until > Date.now()) showLockout(until - Date.now(), actions, setBtn);
    });
  }

  // ---------------------------------------------------------------- DOOR -----
  async function runOpeningSequence(vek) {
    const plate = root.querySelector('.lock-plate');
    const entrance = root;
    if (!plate) { beginSession(vek); navigate('vault'); return; }
    setLamps('green');
    entrance.dataset.phase = 'opening';
    root.querySelector('.instruction').textContent = 'Combination accepted.';

    const { playUnlockSequence } = await import('../anim/orchestrator.js');
    const { playBolts, playDoor } = await import('../audio/sound.js');
    const seq = playUnlockSequence(plate, {
      onSound(step) {
        if (step === 'pins') playBolts();
        if (step === 'hinge') playDoor();
      },
      onComplete: () => {
        // The door has already revealed the dark interior; the vault screen now
        // rises out of that darkness (see .screen-enter in vault.css).
        beginSession(vek);
        navigate('vault');
      },
    });
    // Interruption safety: if the tab is hidden mid-animation, go straight to the vault.
    const bail = () => { seq.cancel(); beginSession(vek); navigate('vault'); };
    const onHide = () => { if (document.visibilityState === 'hidden') { document.removeEventListener('visibilitychange', onHide); bail(); } };
    document.addEventListener('visibilitychange', onHide);
  }

  // ------------------------------------------------------------- RECOVERY ----
  function openRecovery() {
    import('../ui/modal.js').then(({ openModal }) => {
      const input = el('input.input.mono', { type: 'text', placeholder: 'XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Recovery Key' });
      const msg = el('p.form-error', { role: 'alert' });
      const submit = el('button.btn.btn-primary', { type: 'submit' }, 'Unlock with key');
      const form = el('form', { autocomplete: 'off' },
        el('p.muted', {}, 'Your Recovery Key was shown once when the vault was forged. It is 8 groups of 4 characters.'),
        el('div.field', {}, el('label.field-label', {}, 'Recovery Key'), input),
        msg, submit
      );
      const m = openModal({ title: 'Recovery Key', subtitle: 'Last resort access', body: form });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        submit.disabled = true;
        msg.textContent = '';
        try {
          const { unlockWithRecoveryKey } = await import('../auth/enroll.js');
          const { vek } = await unlockWithRecoveryKey(input.value);
          m.close('ok');
          beginSession(vek);
          toast('Vault unlocked with Recovery Key. Change your combination in Settings.');
          navigate('vault');
        } catch (err) {
          msg.textContent = err.code === 'BAD_RECOVERY' ? 'That key does not open this vault.' : err.message;
          playReject();
        } finally {
          submit.disabled = false;
        }
      });
      setTimeout(() => input.focus(), 80);
    });
  }

  // ------------------------------------------------------------- HELPERS -----
  function renderProgress(progress) {
    const slots = progress.querySelectorAll('.combo-slot');
    slots.forEach((slot, i) => {
      const filled = i < entered.length;
      slot.dataset.state = filled ? 'set' : i === entered.length ? 'active' : 'empty';
      slot.setAttribute('aria-current', String(i === entered.length));
      slot.querySelector('.slot-val').textContent = filled ? String(entered[i]).padStart(2, '0') : '––';
      const idx = slot.querySelector('.slot-idx');
      idx.textContent = filled ? '✓' : String(i + 1);
    });
    // Live preview of the dial's current number in the next slot to be committed.
    const active = slots[Math.min(entered.length, POSITIONS - 1)];
    const activeVal = active?.querySelector('.slot-val');
    if (activeVal && entered.length < POSITIONS) {
      activeVal.textContent = String(dial.stop).padStart(2, '0');
    }
  }

  /** Live preview of the dial number in the next unfilled slot. */
  function previewStop(stop) {
    const progress = root.querySelector('.combo-progress');
    if (!progress || entered.length >= POSITIONS) return;
    const slot = progress.querySelector(`.combo-slot[data-i="${entered.length}"]`);
    if (slot) slot.querySelector('.slot-val').textContent = String(stop).padStart(2, '0');
  }

  function setLamps(kind) {
    root.querySelectorAll('.lamps .lamp').forEach((l, i) => {
      setTimeout(() => { l.className = `lamp ${kind}`; }, i * 90);
    });
  }
  function clearLamps() {
    root.querySelectorAll('.lamps .lamp').forEach(l => { l.className = 'lamp'; });
  }

  let overlay = null;
  function showOverlay(title, sub) {
    overlay?.remove();
    overlay = el('div.overlay', { role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
      el('div.overlay-inner',
        el('div.spinner', { 'aria-hidden': 'true' }),
        el('h2', {}, title),
        el('p.muted', {}, sub)
      )
    );
    document.body.appendChild(overlay);
  }
  function hideOverlay() { overlay?.remove(); overlay = null; }

  function showRecoveryKey(key, onDone) {
    import('../ui/modal.js').then(({ openModal }) => {
      const groups = key.split('-');
      const keyNode = el('div.recovery-key.mono', { role: 'text', 'aria-label': `Recovery key: ${groups.join(' ')}` },
        ...groups.map(g => el('span.recovery-group', {}, g)));
      const ack = el('input', { type: 'checkbox', id: 'ack-key' });
      const copyBtn = el('button.btn', { type: 'button' }, 'Copy key');
      const done = el('button.btn.btn-primary', { type: 'button', disabled: true }, 'I have stored it — continue');
      ack.addEventListener('change', () => { done.disabled = !ack.checked; });
      copyBtn.addEventListener('click', async () => {
        const { copyText } = await import('../utils/clipboard.js');
        await copyText(key, 'Recovery Key copied');
      });
      done.addEventListener('click', () => { m.close('done'); onDone(); });

      const m = openModal({
        title: 'Your Recovery Key',
        subtitle: 'Shown once. Never stored.',
        dismissible: false,
        body: el('div', {},
          el('p', {}, 'Write this down and store it offline, separate from this device. It is the only way to recover your vault if you forget the combination.'),
          keyNode,
          el('p.small.muted', {}, 'Anyone holding this key and a copy of your encrypted data can open the vault. DIALOCK cannot recover it for you.'),
          copyBtn
        ),
        footer: el('div', {},
          el('label.check', { for: 'ack-key' }, ack, ' I have written down my Recovery Key'),
          el('div.row-end', {}, done)
        ),
      });
    });
  }

  build();
  return {
    el: root,
    destroy() {
      dial.destroy();
      clearInterval(lockoutTimer);
      overlay?.remove();
      overlay = null;
    },
  };
}
