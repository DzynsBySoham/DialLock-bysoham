// Screens E/F: Add / Edit credential, with validation, strength meter,
// duplicate detection, and unsaved-changes protection.
import { el, on, toast } from '../utils/dom.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { emptyEntry, saveEntry, findDuplicates, CATEGORIES } from '../vault/store.js';
import { generate, entropyBits, estimateTyped } from '../vault/generator.js';
import { get } from '../core/state.js';
import { playAccept, playTick } from '../audio/sound.js';

function strengthMeta(bits) {
  if (bits < 40) return { label: 'Weak', level: 1 };
  if (bits < 60) return { label: 'Fair', level: 2 };
  if (bits < 80) return { label: 'Strong', level: 3 };
  return { label: 'Excellent', level: 4 };
}

export function openEntryForm(existing, onSaved) {
  const isEdit = Boolean(existing);
  const draft = existing ? { ...existing } : emptyEntry();
  let dirty = false;
  const markDirty = () => { dirty = true; };

  const fields = {};
  const errors = {};

  function inputField(name, label, { type = 'text', placeholder = '', hint = '', autocomplete = 'off', required = false } = {}) {
    const err = el('p.form-error', { role: 'alert', dataset: { for: name } });
    const input = el('input.input', {
      type, name, placeholder, autocomplete, spellcheck: 'false',
      'aria-describedby': `hint-${name} err-${name}`,
      value: draft[name] || '',
      oninput: (e) => { draft[name] = e.target.value; markDirty(); if (errors[name]) validateOne(name); updateStrength(); },
    });
    err.id = `err-${name}`;
    fields[name] = input;
    errors[name] = err;
    return el('div.field',
      el('label.field-label', { for: `f-${name}` }, label, required ? el('span.req', {}, ' *') : null),
      (input.id = `f-${name}`, input),
      hint ? el('p.hint', { id: `hint-${name}` }, hint) : null,
      err
    );
  }

  // Password row with reveal + generate.
  const pwInput = el('input.input.mono', {
    type: 'password', name: 'password', autocomplete: 'new-password', spellcheck: 'false',
    value: draft.password || '',
    oninput: (e) => { draft.password = e.target.value; draft.generated = false; markDirty(); updateStrength(); },
  });
  const revealBtn = el('button.btn.btn-ghost', { type: 'button', 'aria-pressed': 'false' }, 'Reveal');
  on(revealBtn, 'click', () => {
    const show = pwInput.type === 'password';
    pwInput.type = show ? 'text' : 'password';
    revealBtn.setAttribute('aria-pressed', String(show));
    revealBtn.textContent = show ? 'Hide' : 'Reveal';
  });
  const genBtn = el('button.btn.btn-ghost', { type: 'button' }, 'Generate');
  on(genBtn, 'click', () => {
    draft.password = generate(get().settings.generator);
    draft.generated = true;
    pwInput.value = draft.password;
    pwInput.type = 'text';
    revealBtn.textContent = 'Hide';
    revealBtn.setAttribute('aria-pressed', 'true');
    markDirty();
    updateStrength();
    playTick();
  });

  const meterFill = el('div.meter-fill');
  const meterText = el('span.meter-text.muted', {}, '—');
  const meter = el('div.meter', { role: 'meter', 'aria-label': 'Password strength', 'aria-valuemin': '0', 'aria-valuemax': '4', 'aria-valuenow': '0' }, meterFill, meterText);

  function updateStrength() {
    const pw = draft.password || '';
    // Generated passwords use the generator's charset; typed ones use the
    // conservative class estimate.
    const bits = draft.generated ? entropyBits(pw, get().settings.generator) : estimateTyped(pw);
    const meta = strengthMeta(bits);
    meterFill.dataset.level = String(meta.level);
    meterFill.style.width = `${(meta.level / 4) * 100}%`;
    meterText.textContent = draft.password
      ? `${meta.label} · ~${bits} bits${draft.generated ? '' : ' (estimated)'}`
      : '—';
    meter.setAttribute('aria-valuenow', String(meta.level));
  }

  const catSelect = el('select.input', { name: 'category', onchange: (e) => { draft.category = e.target.value; markDirty(); syncCustom(); } },
    ...CATEGORIES.map(c => el('option', { value: c, selected: (draft.category || 'Personal') === c }, c))
  );
  const customWrap = el('div.field.hidden', {}, el('label.field-label', {}, 'Custom category name'),
    el('input.input', { placeholder: 'e.g. Homelab', value: draft.customCategory || '', oninput: (e) => { draft.customCategory = e.target.value; markDirty(); } }));
  function syncCustom() {
    const known = ['Banking', 'Social Media', 'Email', 'Work', 'Shopping', 'Wi-Fi', 'Personal'];
    customWrap.classList.toggle('hidden', known.includes(draft.category));
  }
  syncCustom();

  const favToggle = el('input', { type: 'checkbox', id: 'fav-toggle', checked: Boolean(draft.favorite) });
  on(favToggle, 'change', () => { draft.favorite = favToggle.checked; markDirty(); });

  const form = el('form.entry-form', { autocomplete: 'off', novalidate: '' },
    inputField('title', 'Name', { placeholder: 'e.g. HDFC Bank', required: true }),
    inputField('url', 'Website URL', { type: 'url', placeholder: 'https://…' }),
    inputField('username', 'Username', { placeholder: 'Optional' }),
    inputField('email', 'Email', { type: 'email', placeholder: 'Optional' }),
    el('div.field',
      el('label.field-label', { for: 'password' }, 'Password'),
      el('div.input-row', {}, pwInput, revealBtn, genBtn),
      meter
    ),
    el('div.field', el('label.field-label', { for: 'category' }, 'Category'), catSelect),
    customWrap,
    el('div.field', el('label.field-label', { for: 'notes' }, 'Notes'),
      el('textarea.input', { id: 'notes', rows: '3', placeholder: 'Optional', oninput: (e) => { draft.notes = e.target.value; markDirty(); } }, draft.notes || '')),
    el('label.check', { for: 'fav-toggle' }, favToggle, ' Mark as favourite')
  );
  pwInput.id = 'password';

  const formId = 'entry-form-el';
  form.id = formId;
  const saveBtn = el('button.btn.btn-primary', { type: 'submit', form: formId }, isEdit ? 'Save changes' : 'Save credential');
  const cancelBtn = el('button.btn.btn-ghost', { type: 'button' }, 'Cancel');

  const modal = openModal({
    title: isEdit ? 'Edit credential' : 'Add credential',
    subtitle: isEdit ? 'Changes are encrypted before they touch storage.' : 'Everything is encrypted locally with your vault key.',
    body: form,
    footer: el('div.row-end', {}, cancelBtn, saveBtn),
    // Unsaved-changes protection: every dismissal path goes through this guard.
    beforeClose: async () => {
      if (!dirty) return true;
      return confirmDialog({
        title: 'Discard changes?',
        message: 'You have unsaved changes. They will be lost.',
        confirmLabel: 'Discard', danger: true,
      });
    },
  });

  cancelBtn.addEventListener('click', () => { modal.close('cancel'); });

  function validateOne(name) {
    const value = (draft[name] || '').trim();
    let msg = '';
    if (name === 'title' && !value) msg = 'A name is required.';
    if (name === 'url' && value && !/^(https?:\/\/|mailto:)/i.test(value)) msg = 'Use a full URL (https://…) or leave blank.';
    if (name === 'email' && value && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) msg = 'That email looks incomplete.';
    errors[name].textContent = msg;
    fields[name].setAttribute('aria-invalid', msg ? 'true' : 'false');
    return !msg;
  }

  function validateAll() {
    const ok = ['title', 'url', 'email'].map(validateOne).every(Boolean);
    return ok;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!validateAll()) {
      const firstBad = Object.entries(errors).find(([, node]) => node.textContent);
      if (firstBad) fields[firstBad[0]]?.focus();
      return;
    }
    // Duplicate detection — warn, never block silently.
    const dups = findDuplicates(get().entries, { ...draft, title: draft.title });
    if (dups.length && !isEdit) {
      const cont = await confirmDialog({
        title: 'Possible duplicate',
        message: `A credential named “${dups[0].title}” with the same username already exists. Save anyway?`,
        confirmLabel: 'Save anyway',
      });
      if (!cont) return;
    }
    saveBtn.disabled = true;
    try {
      await saveEntry(draft);
      dirty = false;
      modal.close('saved');
      playAccept();
      toast(isEdit ? 'Changes saved' : 'Credential saved to the vault');
      onSaved?.();
    } catch (err) {
      saveBtn.disabled = false;
      toast(`Save failed: ${err.message}`, 'error', 5000);
    }
  });

  dirty = false;
  updateStrength();
  setTimeout(() => fields.title?.focus(), 80);
  return modal;
}
