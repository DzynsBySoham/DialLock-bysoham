// Screen D: the opened vault — dashboard, search, categories, list, detail panel.
import { el, on, replace, toast, fmtDate } from '../utils/dom.js';
import { get, set } from '../core/state.js';
import { loadEntries, deleteEntry, CATEGORIES } from '../vault/store.js';
import { copyText } from '../utils/clipboard.js';
import { touch, endSession } from '../auth/session.js';
import { openEntryForm } from './entryForm.js';
import { openGenerator } from './generatorScreen.js';
import { openSettings } from './settings.js';
import { confirmDialog } from '../ui/modal.js';
import { playTick, playLock, playCopy } from '../audio/sound.js';
import { on as busOn, EV } from '../utils/bus.js';

const state = { selectedId: null };

export function createVault() {
  const root = el('main.vault', { id: 'screen-vault' });
  let renderList = () => {};

  const header = el('header.vault-head',
    el('div.wordmark.small', {}, 'DIALOCK'),
    el('div.head-actions',
      el('button.btn', { type: 'button', id: 'gen-btn' }, '⚙ Generator'),
      el('button.btn', { type: 'button', id: 'settings-btn' }, 'Settings'),
      el('button.btn.btn-danger', { type: 'button', id: 'lock-btn' }, '🔒 Lock')
    )
  );

  const searchInput = el('input.input.search', { type: 'search', placeholder: 'Search vault…', 'aria-label': 'Search vault' });
  const catBar = el('div.cat-bar', { role: 'group', 'aria-label': 'Categories' });
  const list = el('div.entry-list', { role: 'list', 'aria-label': 'Credentials' });
  const detail = el('aside.detail-panel', { 'aria-label': 'Credential details' });
  const stats = el('div.vault-stats');

  const addBtn = el('button.fab', { type: 'button', 'aria-label': 'Add credential' }, '＋');
  const addInline = el('button.btn.btn-primary', { type: 'button' }, '＋ Add credential');

  root.append(
    header,
    el('section.vault-toolbar', {}, searchInput, addInline, catBar),
    stats,
    el('section.vault-body', {}, list, detail),
    addBtn
  );

  // ---- data ----
  // Render the skeleton immediately (the vault can be legitimately empty), then
  // decrypt. A failure to read must not leave a blank screen.
  renderStats(); renderCats(); renderList();
  loadEntries()
    .then(() => { renderStats(); renderCats(); renderList(); })
    .catch(err => {
      toast(`Could not read vault: ${err.message}`, 'error', 6000);
      replace(list, el('div.empty', el('p', {}, `Vault data could not be decrypted: ${err.message}`)));
    });

  function renderStats() {
    const entries = get().entries;
    const favs = entries.filter(e => e.favorite).length;
    const recent = entries.slice(0, 3);
    replace(stats,
      el('div.stat', {}, el('span.stat-num', {}, String(entries.length)), el('span.stat-label', {}, 'credentials')),
      el('div.stat', {}, el('span.stat-num', {}, String(favs)), el('span.stat-label', {}, 'favourites')),
      el('div.stat', {}, el('span.stat-num', {}, String(entries.filter(e => e.category === 'Banking').length)), el('span.stat-label', {}, 'banking')),
      el('div.stat.recent', {}, el('span.stat-label', {}, 'Recent'),
        el('div.recent-list', {}, ...(recent.length ? recent.map(e =>
          el('button.link', { type: 'button', onclick: () => select(e.id) }, e.title || 'Untitled')) : [el('span.muted', {}, 'None yet')]))
      )
    );
  }

  function categoryList() {
    const custom = [...new Set(get().entries.map(e => e.customCategory).filter(Boolean))];
    return ['all', ...CATEGORIES.filter(c => c !== 'Other'), 'favorites', ...custom];
  }

  function renderCats() {
    const active = get().category;
    replace(catBar, ...categoryList().map(c => {
      const label = c === 'all' ? 'All' : c === 'favorites' ? '★ Favourites' : c;
      return el('button.chip', { type: 'button', 'aria-pressed': String(active === c), onclick: () => { set({ category: c }); renderCats(); renderList(); } }, label);
    }));
  }

  function filtered() {
    const { entries, search, category } = get();
    const q = search.trim().toLowerCase();
    return entries.filter(e => {
      if (category === 'favorites' && !e.favorite) return false;
      if (category !== 'all' && category !== 'favorites' && e.category !== category && e.customCategory !== category) return false;
      if (!q) return true;
      return [e.title, e.username, e.email, e.url, e.notes, e.category, e.customCategory]
        .filter(Boolean).some(v => String(v).toLowerCase().includes(q));
    });
  }

  renderList = () => {
    const items = filtered();
    if (!items.length) {
      replace(list, el('div.empty',
        el('p', {}, get().entries.length ? 'Nothing matches that search.' : 'Your vault is empty.'),
        el('button.btn.btn-primary', { type: 'button', onclick: () => openEntryForm(null, refresh) }, 'Add your first credential')
      ));
      renderDetail(null);
      return;
    }
    replace(list, ...items.map((e, i) => {
      const node = card(e);
      node.style.setProperty('--i', String(Math.min(i, 12)));
      return node;
    }));
    const sel = items.find(e => e.id === state.selectedId) || items[0];
    renderDetail(sel);
  };

  function card(e) {
    const initial = (e.title || '?').trim().charAt(0).toUpperCase();
    return el('button.entry-card', {
      type: 'button', role: 'listitem',
      'aria-label': `${e.title || 'Untitled'}, ${e.username || e.email || 'no user'}`,
      dataset: { selected: String(state.selectedId === e.id) },
      onclick: () => { state.selectedId = e.id; renderList(); },
    },
      el('span.entry-avatar', { 'aria-hidden': 'true' }, initial),
      el('span.entry-main',
        el('span.entry-title', {}, e.title || 'Untitled'),
        el('span.entry-sub', {}, e.username || e.email || e.url || '—')
      ),
      e.favorite ? el('span.entry-fav', { 'aria-label': 'Favourite' }, '★') : null,
      el('span.entry-cat', {}, e.customCategory || e.category)
    );
  }

  function renderDetail(entry) {
    if (!entry) { replace(detail, el('p.muted', {}, 'Select a credential.')); return; }
    // Always resolve the live record: detail may render from a filtered copy.
    entry = get().entries.find(e => e.id === entry.id) || entry;
    const revealId = `pw-${entry.id}`;
    const pwNode = el('span.pw.mono', { id: revealId }, '••••••••••');
    let revealed = false;
    const toggle = el('button.btn.btn-ghost', { type: 'button', 'aria-pressed': 'false', 'aria-controls': revealId }, 'Reveal');
    toggle.addEventListener('click', () => {
      revealed = !revealed;
      toggle.setAttribute('aria-pressed', String(revealed));
      toggle.textContent = revealed ? 'Hide' : 'Reveal';
      pwNode.textContent = revealed ? (entry.password || '—') : '••••••••••';
      if (!revealed) pwNode.textContent = '••••••••••';
      touch();
    });

    const favBtn = el('button.btn.btn-ghost', { type: 'button', 'aria-pressed': String(Boolean(entry.favorite)) },
      entry.favorite ? '★ Favourite' : '☆ Favourite');
    favBtn.addEventListener('click', async () => {
      const { saveEntry } = await import('../vault/store.js');
      await saveEntry({ ...entry, favorite: !entry.favorite });
      playTick();
    });

    replace(detail,
      el('div.detail-head',
        el('div.detail-avatar', { 'aria-hidden': 'true' }, (entry.title || '?').charAt(0).toUpperCase()),
        el('div', {}, el('h2', {}, entry.title || 'Untitled'),
          entry.url ? el('a.detail-url', { href: /^https?:|^mailto:/.test(entry.url) ? entry.url : '#', target: '_blank', rel: 'noopener noreferrer' }, entry.url) : null)
      ),
      el('dl.detail-fields', {},
        field('Username', entry.username, () => copyText(entry.username, 'Username copied')),
        field('Email', entry.email, () => copyText(entry.email, 'Email copied')),
        el('dt', {}, 'Password'),
        el('dd', {}, pwNode, toggle,
          el('button.btn.btn-ghost', { type: 'button', onclick: () => copyText(entry.password, 'Password copied') }, 'Copy')),
        el('dt', {}, 'Category'), el('dd', {}, entry.customCategory || entry.category || '—'),
        entry.notes ? el('dt', {}, 'Notes') : null,
        entry.notes ? el('dd.pre', {}, entry.notes) : null,
        el('dt', {}, 'Created'), el('dd', {}, fmtDate(entry.createdAt)),
        el('dt', {}, 'Modified'), el('dd', {}, fmtDate(entry.updatedAt))
      ),
      el('div.detail-actions',
        favBtn,
        el('button.btn', { type: 'button', onclick: () => openEntryForm(entry, () => { refresh(); }) }, 'Edit'),
        el('button.btn.btn-danger', { type: 'button', onclick: async () => {
          const ok = await confirmDialog({
            title: 'Delete credential?',
            message: `“${entry.title || 'Untitled'}” will be removed from the vault. This cannot be undone unless you have a backup.`,
            confirmLabel: 'Delete', danger: true, requireText: 'DELETE',
          });
          if (!ok) return;
          await deleteEntry(entry.id);
          state.selectedId = null;
          refresh();
          toast('Credential deleted');
        } }, 'Delete')
      )
    );
  }

  function field(label, value, onCopy) {
    return [
      el('dt', {}, label),
      el('dd', {}, el('span', {}, value || '—'), value ? el('button.btn.btn-ghost', { type: 'button', onclick: onCopy }, 'Copy') : null)
    ];
  }

  function refresh() {
    loadEntries().then(() => { renderStats(); renderCats(); renderList(); });
  }

  on(searchInput, 'input', (e) => { set({ search: e.target.value }); renderList(); });
  on(root.querySelector('#lock-btn'), 'click', () => { playLock(); endSession('manual'); });
  on(root.querySelector('#settings-btn'), 'click', () => openSettings(refresh));
  on(root.querySelector('#gen-btn'), 'click', () => openGenerator());
  on(addBtn, 'click', () => openEntryForm(null, refresh));
  on(addInline, 'click', () => openEntryForm(null, refresh));

  const unsubEntries = busOn(EV.ENTRIES, () => { renderStats(); renderList(); });

  return { el: root, destroy() { unsubEntries?.(); } };
}
