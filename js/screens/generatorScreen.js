// Screen G: Password Generator modal.
import { el, on } from '../utils/dom.js';
import { openModal } from '../ui/modal.js';
import { generate, DEFAULT_OPTS } from '../vault/generator.js';
import { get } from '../core/state.js';
import { saveSettings } from '../auth/session.js';
import { copyText } from '../utils/clipboard.js';
import { playTick } from '../audio/sound.js';

export function openGenerator() {
  let opts = { ...DEFAULT_OPTS, ...get().settings.generator };

  const output = el('div.gen-output.mono', { role: 'textbox', 'aria-label': 'Generated password', tabindex: '0' });
  const bitsLabel = el('p.muted.small');
  const lenLabel = el('span.len-value.mono', {}, String(opts.length));
  const slider = el('input', {
    type: 'range', min: '8', max: '64', step: '1', value: String(opts.length),
    'aria-label': 'Password length',
    oninput: (e) => { opts.length = Number(e.target.value); lenLabel.textContent = e.target.value; regen(); },
  });

  function toggles() {
    const defs = [
      ['upper', 'A–Z Uppercase'], ['lower', 'a–z Lowercase'],
      ['digits', '0–9 Numbers'], ['symbols', '!@# Symbols'],
      ['avoidAmbiguous', 'Exclude look-alikes (I l 1 O 0)'],
    ];
    return el('div.gen-toggles', {}, ...defs.map(([k, label]) => {
      const id = `gen-${k}`;
      const cb = el('input', { type: 'checkbox', id, checked: Boolean(opts[k]) });
      on(cb, 'change', () => { opts[k] = cb.checked; regen(); });
      return el('label.switch', { for: id }, cb, el('span.switch-track'), label);
    }));
  }

  function regen() {
    output.textContent = generate(opts);
    const n = opts.length * Math.log2(
      [opts.upper && 24, opts.lower && 24, opts.digits && 8, opts.symbols && 23].filter(Boolean).reduce((a, b) => a + b, 0) || 26
    );
    bitsLabel.textContent = `~${Math.round(n)} bits of entropy · generated with crypto.getRandomValues()`;
    saveSettings({ generator: opts }).catch(() => {});
    playTick();
  }

  const copyBtn = el('button.btn', { type: 'button' }, 'Copy');
  on(copyBtn, 'click', () => copyText(output.textContent, 'Password copied'));
  const reroll = el('button.btn', { type: 'button' }, '↻ Regenerate');
  on(reroll, 'click', regen);

  const body = el('div.generator',
    output,
    bitsLabel,
    el('div.gen-controls',
      el('label.field-label', {}, 'Length ', lenLabel),
      slider,
      toggles()
    )
  );

  const modal = openModal({
    title: 'Password Generator',
    subtitle: 'Cryptographically secure, generated on this device.',
    body,
    footer: el('div.row-end', {}, reroll, copyBtn),
  });

  regen();
  return modal;
}
