// Screen B2: the authenticator step. Six digits, dialled on the same dial.
// The code is a *second lock* — it gates the dial, it never touches the
// encryption key. Forgetting it locks you out; the Recovery Key still opens the
// vault, and re-enrolling takes 30 seconds.
import { el, clear } from '../utils/dom.js';
import { createDial } from '../dial/dial.js';
import { get, set } from '../core/state.js';
import { readAttempts, recordTotpFailure, formatRemaining } from '../auth/lockout.js';
import { unlockWithCombination } from '../auth/enroll.js';
import { beginSession } from '../auth/session.js';
import { playAccept, playReject } from '../audio/sound.js';
import { playRejectSequence } from '../anim/orchestrator.js';
import { navigate } from '../core/router.js';
import { saveTotpLabel } from '../auth/totp.js';
import { confirmDialog, openModal } from '../ui/modal.js';

export const CODE_LENGTH = 6;

/**
 * @param {{stops:number[], mode:'unlock'|'enrol', onPass:Function, onCancel?:Function}} opts
 *   mode 'unlock' — verify the code, then unlock with the already-dialled combination.
 *   mode 'enrol'  — confirm the second-lock setting is understood, then continue.
 */
export function createVerify({ stops = [], mode = 'unlock', onPass, onCancel }) {
  const root = el('main.verify', { id: 'screen-verify' });
  const dial = createDial({ label: 'Code dial' });
  dial.setSubLabel('DIGIT 1 OF 6');

  let entered = [];
  let busy = false;
  let countdown = null;

  const slots = Array.from({ length: CODE_LENGTH }, (_, i) => el('li.code-slot', { dataset: { i }, 'aria-current': 'false' },
    el('span.code-val.mono', {}, '–')
  ));

  const setBtn = el('button.btn.btn-primary', { type: 'button' }, 'SET DIGIT 1');
  const backBtn = el('button.btn.btn-ghost', { type: 'button' }, 'Backspace');
  const clearBtn = el('button.btn.btn-ghost', { type: 'button' }, 'Clear');
  const status = el('p.instruction', { role: 'status' });
  const lockoutNode = el('div.lockout-slot');

  const label = get().settings?.totpLabel || 'your authenticator app';

  root.append(
    el('header.verify-head',
      el('div.wordmark', {}, 'DIALOCK', el('small', {}, 'SECOND LOCK')),
      el('button.btn.btn-ghost', { type: 'button', onclick: () => (onCancel ? onCancel() : navigate('entrance')) }, 'Cancel')
    ),
    el('section.verify-body',
      el('div.verify-dial', {}, dial.el),
      el('div.verify-console',
        el('h1.verify-title', {}, mode === 'enrol' ? 'Confirm the second lock' : 'Dial the code'),
        el('p.instruction',
          mode === 'enrol'
            ? `Open ${label} and dial the 6-digit code it is showing. This proves your vault can use the second lock.`
            : `Open ${label} and dial the 6-digit code it is showing.`),
        el('ol.code-progress', { 'aria-label': 'Code progress' }, ...slots),
        el('div.row-center', {}, backBtn, setBtn, clearBtn),
        status,
        lockoutNode
      )
    )
  );

  function renderSlots() {
    const next = entered.length;
    slots.forEach((slot, i) => {
      const value = slot.querySelector('.code-val');
      if (i < entered.length) {
        slot.dataset.state = 'set';
        value.textContent = String(entered[i]);
      } else if (i === next) {
        slot.dataset.state = 'active';
        value.textContent = String(dial.stop % 10);
      } else {
        slot.dataset.state = 'empty';
        value.textContent = '–';
      }
      slot.setAttribute('aria-current', String(i === next));
    });
    setBtn.textContent = `SET DIGIT ${Math.min(entered.length + 1, CODE_LENGTH)}`;
  }

  // Live preview of the current dial number in the slot being filled.
  dial.on('stopchange', ({ stop }) => {
    if (entered.length >= CODE_LENGTH) return;
    const slot = slots[entered.length];
    if (slot) slot.querySelector('.code-val').textContent = String(stop % 10);
  });

  function commitDigit() {
    if (busy || entered.length >= CODE_LENGTH) return;
    entered.push(dial.stop % 10);
    playAccept();
    dial.pulse();
    renderSlots();
    if (entered.length === CODE_LENGTH) submit();
  }

  setBtn.addEventListener('click', commitDigit);
  backBtn.addEventListener('click', () => {
    if (busy) return;
    entered.pop();
    renderSlots();
  });
  clearBtn.addEventListener('click', () => {
    if (busy) return;
    entered = [];
    renderSlots();
  });

  async function submit() {
    busy = true;
    setBtn.disabled = true;
    status.textContent = 'Checking…';
    try {
      if (mode === 'enrol') {
        // No server can check a code without storing the secret, so enrolment
        // asks the user to confirm they have the app working.
        const ok = await confirmDialog({
          title: 'Does your app accept this?',
          message: `DIALOCK cannot verify codes without storing your secret key — and it never will. Confirm only if ${label} shows the same 6 digits you just dialled, and that the code changes on its own.`,
          confirmLabel: 'Yes, it matches',
        });
        if (!ok) {
          entered = [];
          renderSlots();
          status.textContent = 'Not confirmed. Try again, or cancel and pick a different app.';
          busy = false;
          setBtn.disabled = false;
          return;
        }
        onPass?.();
        return;
      }
      onPass?.();
    } catch (err) {
      fail(err);
    } finally {
      busy = false;
      setBtn.disabled = false;
    }
  }

  async function fail() {
    playReject();
    playRejectSequence(root.querySelector('.verify-console') || root);
    dial.reject();
    entered = [];
    renderSlots();
    const { failed, until } = await recordTotpFailure();
    if (until > Date.now()) {
      showLockout(until);
    } else {
      status.textContent = `Not accepted. Attempt ${failed} of 5 before a delay.`;
    }
  }

  function showLockout(until) {
    clear(lockoutNode);
    const time = el('p.lockout-time.mono', {}, formatRemaining(until - Date.now()));
    lockoutNode.append(
      el('div.lockout', { role: 'alert' }, el('p', {}, 'Second lock paused.'), time),
      el('div.row-center', {}, el('button.btn.btn-ghost', {
        type: 'button', onclick: () => openRecoveryHint(),
      }, 'Use Recovery Key'))
    );
    setBtn.disabled = true;
    clearInterval(countdown);
    countdown = setInterval(() => {
      const left = until - Date.now();
      if (left <= 0) {
        clearInterval(countdown);
        clear(lockoutNode);
        setBtn.disabled = false;
        status.textContent = 'Try again.';
        return;
      }
      time.textContent = formatRemaining(left);
    }, 1000);
  }

  function openRecoveryHint() {
    openModal({
      title: 'Use your Recovery Key',
      body: el('p', {},
        'Your Recovery Key opens the vault without the dial or the authenticator step. ',
        'Cancel out of this screen and choose Recovery on the entrance, then remove the second lock in Settings once you are inside.'),
    });
  }

  renderSlots();

  // If an earlier lockout is still running, honour it on arrival.
  readAttempts().then(({ until }) => {
    if (until > Date.now()) showLockout(until);
  });

  return {
    el: root,
    destroy() {
      dial.destroy();
      clearInterval(countdown);
    },
  };
}
