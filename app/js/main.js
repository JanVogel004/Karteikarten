import { DataStore } from './store.js';
import { GitHubBackend } from './backends/github.js';
import { LocalBackend } from './backends/local.js';
import { SyncManager } from './sync.js';
import { createApi } from './api-shim.js';

const CONFIG_KEY = 'kk:config';
const COLLAPSED_KEY = 'kk:collapsed-folders';
const SIDEBAR_WIDTH_KEY = 'kk:sidebar-width';
const SIDEBAR_COLLAPSED_KEY = 'kk:sidebar-collapsed';
const DEFAULT_SIDEBAR_WIDTH = 300;

let api = null;
let store = null;
let syncManager = null;
let backend = null;

function loadCollapsedSet() {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveCollapsedSet(set) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set]));
  } catch {
    // ignorieren
  }
}

function clampSidebarWidth(w) {
  const num = Number(w);
  if (!Number.isFinite(num)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.max(220, Math.min(520, Math.round(num)));
}

function applySidebarWidth(w) {
  const clamped = clampSidebarWidth(w);
  document.documentElement.style.setProperty('--sidebar-width', `${clamped}px`);
  return clamped;
}

const state = {
  config: null,
  tree: null,
  stats: null,
  templates: null,
  activeView: 'dashboard',
  selectedScope: { type: 'root', path: '', title: 'Alle Themen' },
  collapsedFolders: loadCollapsedSet(),
  selectedDecks: new Set(),
  _folderDecks: [],
  study: {
    scopePath: '',
    deckPaths: [],
    scopeTitle: 'Alle Themen',
    mode: 'due',
    shuffle: false,
    reverse: false,
    queue: [],
    index: 0,
    flipped: false,
    answeredMc: false,
  },
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function showToast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.style.borderColor = isError ? 'var(--danger)' : 'var(--primary)';
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMarkdown(text, clozeMode = 'none') {
  let html = escapeHtml(text);
  html = html.replace(/```([\s\S]*?)```/g, (_, code) => `<pre><code>${code.trim()}</code></pre>`);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  if (clozeMode === 'hide') {
    html = html.replace(/\{\{(.+?)\}\}/g, '<span class="cloze-blank">[ ... ]</span>');
  } else if (clozeMode === 'reveal') {
    html = html.replace(/\{\{(.+?)\}\}/g, '<span class="cloze-revealed">$1</span>');
  }

  html = html.replace(/\n/g, '<br>');
  return html;
}

// Eigene Dialoge statt prompt() / confirm()
function openDialog({ title, message = '', inputMode = false, defaultValue = '', okLabel = 'OK', danger = false }) {
  return new Promise((resolve) => {
    const modal = $('#ui-dialog');
    const titleEl = $('#ui-dialog-title');
    const msgEl = $('#ui-dialog-message');
    const inputEl = $('#ui-dialog-input');
    const okBtn = $('#ui-dialog-ok');
    const cancelBtn = $('#ui-dialog-cancel');

    titleEl.textContent = title;
    if (message) {
      msgEl.textContent = message;
      msgEl.classList.remove('hidden');
    } else {
      msgEl.classList.add('hidden');
    }

    if (inputMode) {
      inputEl.value = defaultValue;
      inputEl.classList.remove('hidden');
    } else {
      inputEl.classList.add('hidden');
    }

    okBtn.textContent = okLabel;
    okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    modal.classList.remove('hidden');

    const cleanup = (result) => {
      modal.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };

    const onOk = () => cleanup(inputMode ? inputEl.value : true);
    const onCancel = () => cleanup(inputMode ? null : false);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onOk();
      }
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    document.addEventListener('keydown', onKey);

    setTimeout(() => {
      if (inputMode) {
        inputEl.focus();
        inputEl.select();
      } else {
        okBtn.focus();
      }
    }, 10);
  });
}

function uiPrompt(title, defaultValue = '', message = '') {
  return openDialog({ title, message, inputMode: true, defaultValue, okLabel: 'Speichern' });
}

function uiConfirm(message, title = 'Bestätigen', danger = false) {
  return openDialog({ title, message, inputMode: false, okLabel: 'Bestätigen', danger });
}

// Drawer (Mobil)
function openSidebar() {
  $('#sidebar').classList.add('open');
  $('#sidebar-backdrop').classList.remove('hidden');
}

function closeSidebar() {
  $('#sidebar').classList.remove('open');
  $('#sidebar-backdrop').classList.add('hidden');
}

function updateSyncStatusUI(status) {
  const chip = $('#sync-status');
  if (!chip || !status) return;
  chip.className = `sync-chip ${status.state}`;

  if (status.state === 'ok') {
    chip.textContent = '✓ Synchronisiert';
  } else if (status.state === 'syncing') {
    chip.textContent = '⟳ Synchronisiere…';
  } else if (status.state === 'pending') {
    chip.textContent = `● ${status.pendingCount} ausstehend`;
  } else if (status.state === 'offline') {
    chip.textContent = `⚠ Offline${status.pendingCount ? ` (${status.pendingCount})` : ''}`;
  } else if (status.state === 'error') {
    chip.textContent = '✕ Sync-Fehler';
  }
  chip.title = status.message || '';

  if ($('#settings-sync-label')) {
    $('#settings-sync-label').textContent = status.message || status.state;
    $('#settings-pending-label').textContent = String(status.pendingCount || 0);
  }
}

function renderSettingsView() {
  const cfg = state.config;
  if (!cfg) return;
  if (cfg.mode === 'github') {
    $('#settings-mode-badge').textContent = 'GITHUB SYNC';
    $('#settings-repo-label').textContent = `${cfg.owner}/${cfg.repo} (${cfg.branch}) · privat ✓`;
    $('#btn-test-conn').classList.remove('hidden');
  } else {
    $('#settings-mode-badge').textContent = 'LOKAL (NUR DIESES GERÄT)';
    $('#settings-repo-label').textContent = 'Nur im Browser dieses Geräts gespeichert';
    $('#btn-test-conn').classList.add('hidden');
  }
  if (syncManager) {
    updateSyncStatusUI(syncManager.status);
  }
}

function setView(viewName) {
  state.activeView = viewName;
  $$('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${viewName}`).classList.add('active');

  $$('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  $$('.bottom-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.bnav === viewName);
  });

  closeSidebar();

  if (viewName === 'dashboard') {
    $('#breadcrumbs').textContent = 'Übersicht';
    loadDashboard();
  } else if (viewName === 'studio') {
    $('#breadcrumbs').textContent = 'Vorlagen, Eingabe & Upload';
    populateTargetSelects();
  } else if (viewName === 'browser') {
    $('#breadcrumbs').textContent = 'Alle Karten & Suche';
    runBrowserSearch();
  } else if (viewName === 'settings') {
    $('#breadcrumbs').textContent = 'Sync & Einstellungen';
    renderSettingsView();
  }
}

function collectAllFoldersAndDecks(node, folders = [''], decks = []) {
  if (!node) return { folders, decks };
  for (const f of node.folders || []) {
    folders.push(f.path);
    collectAllFoldersAndDecks(f, folders, decks);
  }
  for (const d of node.decks || []) {
    decks.push(d);
  }
  return { folders, decks };
}

function populateTargetSelects() {
  if (!state.tree) return;
  const { folders, decks } = collectAllFoldersAndDecks(state.tree);

  const folderOptions = folders
    .map((p) => `<option value="${escapeHtml(p)}">${p ? escapeHtml(p) : 'Themen (Hauptordner)'}</option>`)
    .join('');

  $('#paste-folder-select').innerHTML = folderOptions;
  $('#upload-folder-select').innerHTML = folderOptions;

  if (state.selectedScope.type === 'folder' && state.selectedScope.path) {
    $('#paste-folder-select').value = state.selectedScope.path;
    $('#upload-folder-select').value = state.selectedScope.path;
  }

  const deckOptions = decks.length
    ? decks
        .map(
          (d) =>
            `<option value="${escapeHtml(d.path)}">${escapeHtml(d.path.replace(/\.json$/i, ''))} (${d.summary.total})</option>`
        )
        .join('')
    : '<option value="">Noch kein Kartenset vorhanden</option>';

  $('#form-deck-select').innerHTML = deckOptions;
  $('#upload-target-deck').innerHTML = `<option value="">(Als neue Datei anlegen)</option>${deckOptions}`;

  if (state.selectedScope.type === 'deck' && state.selectedScope.path) {
    $('#form-deck-select').value = state.selectedScope.path;
  }
}

function renderFolderTree() {
  const container = $('#folder-tree');
  if (!state.tree) return;

  const parts = [];
  const renderNode = (node, depth = 0) => {
    for (const folder of node.folders || []) {
      const isSelected = state.selectedScope.type === 'folder' && state.selectedScope.path === folder.path;
      const isCollapsed = state.collapsedFolders.has(folder.path);
      const countBadge = folder.archived
        ? '<span class="tree-count archived" title="Alt / Pausiert (nicht fällig)">⏸</span>'
        : folder.summary.due > 0
          ? `<span class="tree-count due">${folder.summary.due}</span>`
          : `<span class="tree-count">${folder.summary.total}</span>`;
      parts.push(`
        <div class="tree-node ${isSelected ? 'active' : ''} ${folder.archived ? 'is-archived' : ''}" data-kind="folder" data-path="${escapeHtml(folder.path)}" style="padding-left: ${8 + depth * 14}px">
          <div class="tree-label">
            <button class="tree-folder-toggle" data-toggle-folder="${escapeHtml(folder.path)}" aria-label="${isCollapsed ? 'Ordner ausklappen' : 'Ordner einklappen'}" title="${isCollapsed ? 'Ordner ausklappen' : 'Ordner einklappen'}">
              <span class="tree-chevron">${isCollapsed ? '▸' : '▾'}</span>
              <span>📁</span>
            </button>
            <span title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</span>
          </div>
          <div class="tree-meta">
            <div class="tree-node-actions">
              <button class="icon-btn act-archive" data-path="${escapeHtml(folder.path)}" title="${folder.directlyArchived ? 'Wieder aktivieren' : 'Als Alt / Pausiert abhaken'}">${folder.directlyArchived ? '▶' : '⏸'}</button>
              <button class="icon-btn act-rename" data-path="${escapeHtml(folder.path)}" title="Umbenennen">✏️</button>
              <button class="icon-btn act-delete" data-path="${escapeHtml(folder.path)}" title="Löschen">🗑️</button>
            </div>
            ${countBadge}
          </div>
        </div>
      `);
      if (!isCollapsed) {
        renderNode(folder, depth + 1);
      }
    }

    for (const deck of node.decks || []) {
      const isSelected = state.selectedScope.type === 'deck' && state.selectedScope.path === deck.path;
      const countBadge = deck.archived
        ? '<span class="tree-count archived" title="Alt / Pausiert (nicht fällig)">⏸</span>'
        : deck.summary.due > 0
          ? `<span class="tree-count due">${deck.summary.due}</span>`
          : `<span class="tree-count">${deck.summary.total}</span>`;
      parts.push(`
        <div class="tree-node ${isSelected ? 'active' : ''} ${deck.archived ? 'is-archived' : ''}" data-kind="deck" data-path="${escapeHtml(deck.path)}" style="padding-left: ${8 + depth * 14}px">
          <div class="tree-label">
            <span>📄</span>
            <span title="${escapeHtml(deck.title)}">${escapeHtml(deck.title)}</span>
          </div>
          <div class="tree-meta">
            <div class="tree-node-actions">
              <button class="icon-btn act-archive" data-path="${escapeHtml(deck.path)}" title="${deck.directlyArchived ? 'Wieder aktivieren' : 'Als Alt / Pausiert abhaken'}">${deck.directlyArchived ? '▶' : '⏸'}</button>
              <button class="icon-btn act-rename" data-path="${escapeHtml(deck.path)}" title="Umbenennen">✏️</button>
              <button class="icon-btn act-delete" data-path="${escapeHtml(deck.path)}" title="Löschen">🗑️</button>
            </div>
            ${countBadge}
          </div>
        </div>
      `);
    }
  };

  renderNode(state.tree, 0);
  container.innerHTML = parts.length
    ? parts.join('')
    : '<div class="muted small" style="padding:8px;">Noch keine Themen. Lege oben einen Ordner an!</div>';
}

async function refreshTreeAndStats() {
  if (!api) return;
  const [tree, stats] = await Promise.all([api('/api/tree'), api('/api/stats')]);
  state.tree = tree;
  state.stats = stats;
  renderFolderTree();
  populateTargetSelects();
}

function renderActivityChart(last7Days = []) {
  const max = Math.max(1, ...last7Days.map((d) => d.count));
  $('#activity-chart').innerHTML = last7Days
    .map((d) => {
      const pct = Math.round((d.count / max) * 100);
      const label = d.date.slice(5).split('-').reverse().join('.');
      return `
        <div class="activity-bar-wrap" title="${d.date}: ${d.count} Wiederholungen">
          <span class="small muted">${d.count || ''}</span>
          <div class="activity-bar" style="height: ${Math.max(4, pct)}%"></div>
          <span class="activity-day">${label}</span>
        </div>
      `;
    })
    .join('');
}

function renderArchiveTileControl(item) {
  const checked = Boolean(item.archived);
  const inherited = checked && !item.directlyArchived;
  const labelTitle = inherited
    ? 'Über übergeordneten Ordner pausiert'
    : 'Alt / Pausiert (aus Fälligkeiten ausblenden)';
  return `
    <label class="tile-archive-wrap ${checked ? 'checked' : ''}" title="${labelTitle}">
      <input type="checkbox" class="tile-archive-cb" data-archive-path="${escapeHtml(item.path)}" ${checked ? 'checked' : ''} ${inherited ? 'disabled' : ''} />
      Alt / Aus
    </label>
  `;
}

async function loadDashboard() {
  await refreshTreeAndStats();
  const { stats, tree } = state;
  $('#stat-due').textContent = stats.summary.due;
  const archivedHint = $('#stat-archived-hint');
  const archivedCount = tree.summary.archivedCount || 0;
  if (archivedCount > 0) {
    archivedHint.textContent = `${archivedCount} ${archivedCount === 1 ? 'Bereich' : 'Bereiche'} pausiert`;
    archivedHint.classList.remove('hidden');
  } else {
    archivedHint.classList.add('hidden');
  }
  $('#stat-today').textContent = stats.todayReviews;
  $('#stat-streak').textContent = `${stats.streak} ${stats.streak === 1 ? 'Tag' : 'Tage'}`;
  $('#stat-mastered').textContent = `${stats.summary.mastered} / ${stats.summary.total}`;
  $('#stat-total-reviews').textContent = `${stats.totalReviews} Wiederholungen gesamt`;

  renderActivityChart(stats.last7Days);

  const tiles = [];
  for (const folder of tree.folders || []) {
    const p = getProgressStats(folder.summary);
    const badge = folder.archived
      ? '<span class="badge badge-archived">⏸ Pausiert</span>'
      : `<span class="badge">${folder.summary.due} fällig</span>`;
    tiles.push(`
      <div class="deck-tile ${folder.archived ? 'is-archived' : ''}" data-open-kind="folder" data-open-path="${escapeHtml(folder.path)}">
        <div class="deck-tile-top">
          <strong>📁 ${escapeHtml(folder.name)}</strong>
          ${badge}
        </div>
        <div class="deck-tile-footer">
          <span class="muted">${p.total} Karten · ${p.learnedPct}% gelernt</span>
          ${renderArchiveTileControl(folder)}
        </div>
        ${renderMiniProgressBar(folder.summary)}
      </div>
    `);
  }
  for (const deck of tree.decks || []) {
    const p = getProgressStats(deck.summary);
    const badge = deck.archived
      ? '<span class="badge badge-archived">⏸ Pausiert</span>'
      : `<span class="badge">${deck.summary.due} fällig</span>`;
    tiles.push(`
      <div class="deck-tile ${deck.archived ? 'is-archived' : ''}" data-open-kind="deck" data-open-path="${escapeHtml(deck.path)}">
        <div class="deck-tile-top">
          <strong>📄 ${escapeHtml(deck.title)}</strong>
          ${badge}
        </div>
        <div class="deck-tile-footer">
          <span class="muted">${p.total} Karten · ${p.learnedPct}% gelernt</span>
          ${renderArchiveTileControl(deck)}
        </div>
        ${renderMiniProgressBar(deck.summary)}
      </div>
    `);
  }

  $('#dashboard-folders').innerHTML = tiles.length
    ? tiles.join('')
    : '<p class="muted">Noch keine Themen vorhanden. Klicke auf „Thema anlegen“ oder „Vorlage &amp; Eingabe“.</p>';
}

function findFolderInTree(node, targetPath) {
  if (!node) return null;
  if (node.path === targetPath) return node;
  for (const f of node.folders || []) {
    const found = findFolderInTree(f, targetPath);
    if (found) return found;
  }
  return null;
}

function renderCardRow(card) {
  let statusBadge = '<span class="status-pill status-ok">Gelernt</span>';
  if (card.progress.state === 'new') {
    statusBadge = '<span class="status-pill status-new">Neu</span>';
  } else if (card.due) {
    statusBadge = '<span class="status-pill status-due">Fällig</span>';
  }

  const tagsHtml = (card.tags || []).map((t) => `<span class="tag-chip">#${escapeHtml(t)}</span>`).join('');
  return `
    <div class="card-row">
      <div class="card-row-content">
        <div class="card-row-front">${escapeHtml(card.front)}</div>
        <div class="card-row-back">${escapeHtml(card.back)}</div>
        <div class="card-row-meta">
          ${statusBadge}
          <span class="muted">${escapeHtml(card.deckTitle || '')}</span>
          ${tagsHtml}
        </div>
      </div>
      <div class="card-row-actions">
        <button class="icon-btn row-star" data-card-id="${escapeHtml(card.id)}" title="Favorit">${card.progress.starred ? '⭐' : '☆'}</button>
        <button class="icon-btn row-edit" data-deck-path="${escapeHtml(card.deckPath)}" data-card-id="${escapeHtml(card.id)}" title="Bearbeiten">✏️</button>
        <button class="icon-btn row-delete" data-deck-path="${escapeHtml(card.deckPath)}" data-card-id="${escapeHtml(card.id)}" title="Löschen">🗑️</button>
      </div>
    </div>
  `;
}

function updateMultiDeckBar() {
  const bar = $('#multi-deck-bar');
  const summaryEl = $('#multi-deck-summary');
  const selectAllBtn = $('#btn-select-all-decks');
  const count = state.selectedDecks.size;

  if (count === 0) {
    bar.classList.add('hidden');
  } else {
    let totalCards = 0;
    for (const d of state._folderDecks || []) {
      if (state.selectedDecks.has(d.path)) {
        totalCards += d.summary?.total || 0;
      }
    }
    summaryEl.textContent = `${count} ${count === 1 ? 'Stapel' : 'Stapel'} ausgewählt · ${totalCards} Karten`;
    bar.classList.remove('hidden');
  }

  if ((state._folderDecks || []).length >= 2) {
    const allSelected = state.selectedDecks.size === state._folderDecks.length;
    selectAllBtn.textContent = allSelected ? '☐ Auswahl aufheben' : '☑ Alle Stapel auswählen';
    selectAllBtn.classList.remove('hidden');
  } else {
    selectAllBtn.classList.add('hidden');
  }
}

function syncScopeArchiveControl(item) {
  const cb = $('#scope-archive-cb');
  const label = $('#scope-archive-label');
  const text = $('#scope-archive-text');
  const isArchived = Boolean(item?.archived);
  const isDirect = Boolean(item?.directlyArchived);
  cb.checked = isArchived;
  cb.disabled = isArchived && !isDirect;
  label.classList.toggle('is-archived', isArchived);
  text.textContent =
    isArchived && !isDirect
      ? 'Über übergeordneten Ordner pausiert'
      : 'Alt / Pausiert (nicht mehr fällig)';
}

function getProgressStats(summary) {
  const total = summary?.total || 0;
  const mastered = summary?.mastered || 0;
  const good = summary?.good || 0;
  const inProgress = summary?.inProgress || 0;
  const newCount = summary?.newCount ?? Math.max(0, total - mastered - good - inProgress);
  const learned = mastered + good;
  const learnedPct = total ? Math.round((learned / total) * 100) : 0;
  const masteredPct = total ? (mastered / total) * 100 : 0;
  const goodPct = total ? (good / total) * 100 : 0;
  const learningPct = total ? (inProgress / total) * 100 : 0;
  const newPct = total ? (newCount / total) * 100 : 0;
  return { total, mastered, good, inProgress, newCount, learned, learnedPct, masteredPct, goodPct, learningPct, newPct };
}

function renderMiniProgressBar(summary) {
  const s = getProgressStats(summary);
  return `<div class="progress-mini" title="${s.learnedPct}% gelernt (${s.mastered} gemeistert, ${s.good} gut gelernt)"><div class="mini-mastered" style="width:${s.masteredPct.toFixed(1)}%"></div><div class="mini-good" style="width:${s.goodPct.toFixed(1)}%"></div></div>`;
}

function getMasteryStatus(s) {
  if (s.total === 0) return { label: 'Leer', cls: 'badge-mastery-start' };
  if (s.mastered === s.total) return { label: 'Komplett gemeistert', cls: 'badge-mastery-done' };
  if (s.learned === 0 && s.inProgress === 0) return { label: 'Noch nicht gestartet', cls: 'badge-mastery-start' };
  if (s.learnedPct < 30) return { label: 'Gerade gestartet', cls: 'badge-mastery-learning' };
  if (s.learnedPct < 70) return { label: 'Gut im Lernen', cls: 'badge-mastery-good' };
  if (s.learnedPct < 90 || s.mastered / s.total < 0.5) return { label: 'Gut beherrscht', cls: 'badge-mastery-good' };
  return { label: 'Fast gemeistert', cls: 'badge-mastery-done' };
}

function renderScopeProgress(summary) {
  const panel = $('#scope-progress-panel');
  if (!panel) return;
  const s = getProgressStats(summary);
  const badge = $('#scope-mastery-badge');
  const pctEl = $('#scope-progress-pct');
  const subEl = $('#scope-progress-subtitle');
  const bar = $('#scope-progress-bar');
  const legend = $('#scope-progress-legend');

  const status = getMasteryStatus(s);
  badge.className = `badge ${status.cls}`;
  badge.textContent = status.label;

  pctEl.textContent = `${s.learnedPct}%`;
  subEl.textContent = s.total
    ? `${s.learned} von ${s.total} gelernt · ${s.mastered} gemeistert`
    : 'Keine Karten vorhanden';

  bar.setAttribute('aria-valuenow', String(s.learnedPct));
  bar.querySelector('.seg-mastered').style.width = `${s.masteredPct.toFixed(2)}%`;
  bar.querySelector('.seg-good').style.width = `${s.goodPct.toFixed(2)}%`;
  bar.querySelector('.seg-learning').style.width = `${s.learningPct.toFixed(2)}%`;
  bar.querySelector('.seg-new').style.width = `${(s.total ? s.newPct : 100).toFixed(2)}%`;

  const fmtPct = (v) => (s.total ? Math.round((v / s.total) * 100) : 0);
  legend.innerHTML = [
    `<span class="legend-item"><span class="legend-dot seg-mastered"></span>Gemeistert (≥ 3 Tage): <strong>${s.mastered}</strong> (${fmtPct(s.mastered)}%)</span>`,
    `<span class="legend-item"><span class="legend-dot seg-good"></span>Gut gelernt (&lt; 3 Tage): <strong>${s.good}</strong> (${fmtPct(s.good)}%)</span>`,
    `<span class="legend-item"><span class="legend-dot seg-learning"></span>Im Lernen: <strong>${s.inProgress}</strong> (${fmtPct(s.inProgress)}%)</span>`,
    `<span class="legend-item"><span class="legend-dot seg-new"></span>Neu: <strong>${s.newCount}</strong> (${fmtPct(s.newCount)}%)</span>`,
  ].join('');
}

async function openScope(kind, targetPath) {
  await refreshTreeAndStats();
  state.selectedScope = { type: kind, path: targetPath };
  renderFolderTree();
  populateTargetSelects();

  setView('scope');
  $('#breadcrumbs').textContent = targetPath || 'Themen';

  if (kind === 'folder') {
    const folder = findFolderInTree(state.tree, targetPath);
    if (!folder) return setView('dashboard');

    state.selectedScope.title = folder.name;
    state.selectedDecks.clear();
    state._folderDecks = folder.decks || [];
    $('#scope-type-badge').textContent = 'THEMEN-ORDNER';
    $('#scope-title').textContent = `📁 ${folder.name}`;
    $('#scope-desc').textContent = `Ordnerpfad: themen/${folder.path}`;
    syncScopeArchiveControl(folder);
    $('#scope-total').textContent = folder.summary.total;
    $('#scope-due').textContent = folder.summary.due;
    $('#scope-new').textContent = folder.summary.newCount;
    $('#scope-mastered').textContent = folder.summary.mastered;
    renderScopeProgress(folder.summary);

    const subTiles = [
      ...(folder.folders || []).map((f) => {
        const p = getProgressStats(f.summary);
        const badge = f.archived
          ? '<span class="badge badge-archived">⏸ Pausiert</span>'
          : `<span class="badge">${f.summary.due} fällig</span>`;
        return `
        <div class="deck-tile ${f.archived ? 'is-archived' : ''}" data-open-kind="folder" data-open-path="${escapeHtml(f.path)}">
          <div class="deck-tile-top"><strong>📁 ${escapeHtml(f.name)}</strong>${badge}</div>
          <div class="deck-tile-footer">
            <span class="muted">${p.total} Karten · ${p.learnedPct}% gelernt</span>
            ${renderArchiveTileControl(f)}
          </div>
          ${renderMiniProgressBar(f.summary)}
        </div>`;
      }),
      ...(folder.decks || []).map((d) => {
        const p = getProgressStats(d.summary);
        const badge = d.archived
          ? '<span class="badge badge-archived">⏸ Pausiert</span>'
          : `<span class="badge">${d.summary.due} fällig</span>`;
        return `
        <div class="deck-tile selectable ${d.archived ? 'is-archived' : ''}" data-open-kind="deck" data-open-path="${escapeHtml(d.path)}">
          <div class="deck-tile-top">
            <div class="deck-tile-title-row">
              <label class="deck-select-wrap" title="Stapel für gemeinsames Lernen auswählen">
                <input type="checkbox" class="deck-select-cb" data-deck-path="${escapeHtml(d.path)}" data-deck-cards="${d.summary.total}" />
              </label>
              <strong>📄 ${escapeHtml(d.title)}</strong>
            </div>
            ${badge}
          </div>
          <div class="deck-tile-footer">
            <span class="muted">${p.total} Karten · ${p.learnedPct}% gelernt</span>
            ${renderArchiveTileControl(d)}
          </div>
          ${renderMiniProgressBar(d.summary)}
        </div>`;
      }),
    ];

    $('#scope-subdecks-panel').classList.toggle('hidden', subTiles.length === 0);
    $('#scope-subdecks').innerHTML = subTiles.join('');
    updateMultiDeckBar();

    const { cards } = await api(`/api/search?scopePath=${encodeURIComponent(targetPath)}`);
    state._scopeCards = cards;
    renderScopeCardsList();
  } else {
    const deck = await api(`/api/decks?path=${encodeURIComponent(targetPath)}`);
    state.selectedScope.title = deck.title;
    state.selectedDecks.clear();
    state._folderDecks = [];
    updateMultiDeckBar();
    $('#scope-type-badge').textContent = 'KARTENSET';
    $('#scope-title').textContent = `📄 ${deck.title}`;
    $('#scope-desc').textContent = deck.description || `Datei: themen/${deck.path}`;
    syncScopeArchiveControl(deck);
    $('#scope-total').textContent = deck.summary.total;
    $('#scope-due').textContent = deck.archived ? 0 : deck.summary.due;
    $('#scope-new').textContent = deck.summary.newCount;
    $('#scope-mastered').textContent = deck.summary.mastered;
    renderScopeProgress(deck.summary);
    $('#scope-subdecks-panel').classList.add('hidden');

    state._scopeCards = deck.cards;
    renderScopeCardsList();
  }
}

function renderScopeCardsList() {
  const q = ($('#scope-filter-input').value || '').trim().toLowerCase();
  const cards = (state._scopeCards || []).filter(
    (c) =>
      !q ||
      c.front.toLowerCase().includes(q) ||
      c.back.toLowerCase().includes(q) ||
      (c.tags || []).some((t) => t.toLowerCase().includes(q))
  );
  $('#scope-cards-list').innerHTML = cards.length
    ? cards.map(renderCardRow).join('')
    : '<p class="muted">Keine Karten gefunden. Lege über „+ Karte“ oder „Vorlage erzeugen“ neue Fragen an.</p>';
}

async function runBrowserSearch() {
  const q = $('#browser-search').value || '';
  const filter = $('#browser-filter').value || 'all';
  const { cards } = await api(
    `/api/search?q=${encodeURIComponent(q)}&filter=${encodeURIComponent(filter)}`
  );
  state._browserCards = cards;
  $('#browser-results').innerHTML = cards.length
    ? cards.map(renderCardRow).join('')
    : '<p class="muted">Keine passenden Karten gefunden.</p>';
}

// Study Mode
async function startStudy(scopeOrOpts = '', scopeTitle = 'Alle Themen', mode = 'due', shuffle = false) {
  let opts;
  if (scopeOrOpts && typeof scopeOrOpts === 'object') {
    opts = {
      scopePath: scopeOrOpts.scopePath || '',
      deckPaths: Array.isArray(scopeOrOpts.deckPaths) ? scopeOrOpts.deckPaths : [],
      scopeTitle: scopeOrOpts.scopeTitle || 'Alle Themen',
      mode: scopeOrOpts.mode || 'due',
      shuffle: Boolean(scopeOrOpts.shuffle),
    };
  } else {
    opts = {
      scopePath: scopeOrOpts || '',
      deckPaths: [],
      scopeTitle,
      mode,
      shuffle: Boolean(shuffle),
    };
  }

  state.study.scopePath = opts.scopePath;
  state.study.deckPaths = opts.deckPaths;
  state.study.scopeTitle = opts.scopeTitle;
  state.study.mode = opts.mode;
  state.study.shuffle = opts.shuffle;
  $('#study-mode-select').value = opts.mode;
  $('#opt-shuffle').checked = opts.shuffle;

  setView('study');
  $$('.bottom-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.bnav === 'study');
  });
  $('#breadcrumbs').textContent = `Lernen · ${opts.scopeTitle}`;
  $('#study-scope-label').textContent = opts.scopeTitle.toUpperCase();

  await loadStudyQueue();
}

async function loadStudyQueue() {
  const { scopePath, deckPaths, mode, shuffle } = state.study;
  let url = `/api/study?scopePath=${encodeURIComponent(scopePath)}&mode=${encodeURIComponent(mode)}`;
  if (Array.isArray(deckPaths) && deckPaths.length > 0) {
    url += `&deckPaths=${encodeURIComponent(JSON.stringify(deckPaths))}`;
  }
  const { cards } = await api(url);
  const queue = [...cards];
  if (shuffle) {
    for (let i = queue.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [queue[i], queue[j]] = [queue[j], queue[i]];
    }
  }
  state.study.queue = queue;
  state.study.index = 0;
  state.study.flipped = false;
  state.study.answeredMc = false;
  renderStudyCard();
}

function renderStudyCard() {
  const { queue, index, reverse } = state.study;
  if (index >= queue.length) {
    $('#study-stage').classList.add('hidden');
    $('#study-empty').classList.remove('hidden');
    $('#study-counter').textContent = `${queue.length} / ${queue.length}`;
    $('#study-progress-bar').style.width = '100%';
    return;
  }

  $('#study-stage').classList.remove('hidden');
  $('#study-empty').classList.add('hidden');

  const card = queue[index];
  state.study.flipped = false;
  state.study.answeredMc = false;

  $('#study-counter').textContent = `Karte ${index + 1} / ${queue.length}`;
  $('#study-progress-bar').style.width = `${Math.round((index / queue.length) * 100)}%`;
  $('#card-deck-tag').textContent = `${card.deckTitle} · ${card.type.toUpperCase()}`;
  $('#btn-card-star').textContent = card.progress?.starred ? '⭐' : '☆';

  const frontText = reverse ? card.back : card.front;
  const backText = reverse ? card.front : card.back;

  const frontClozeMode = !reverse && card.type === 'cloze' ? 'hide' : 'none';
  $('#card-front-area').innerHTML = renderMarkdown(frontText, frontClozeMode);

  $('#btn-card-hint').classList.toggle('hidden', !card.hint);
  $('#card-hint-box').classList.add('hidden');
  $('#card-hint-box').innerHTML = card.hint ? `<strong>Hinweis:</strong> ${renderMarkdown(card.hint)}` : '';

  const mcBox = $('#card-mc-options');
  if (!reverse && card.type === 'mc' && card.options?.length) {
    mcBox.classList.remove('hidden');
    mcBox.innerHTML = card.options
      .map((opt) => `<button class="mc-option-btn" data-opt="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`)
      .join('');
  } else {
    mcBox.classList.add('hidden');
    mcBox.innerHTML = '';
  }

  $('#card-back-area').classList.add('hidden');
  if (!reverse && card.type === 'cloze') {
    $('#card-back-content').innerHTML = renderMarkdown(card.front, 'reveal');
  } else {
    $('#card-back-content').innerHTML = renderMarkdown(backText);
  }

  if (card.explanation) {
    $('#card-explanation-box').classList.remove('hidden');
    $('#card-explanation-box').innerHTML = `<strong>Erklärung:</strong> ${renderMarkdown(card.explanation)}`;
  } else {
    $('#card-explanation-box').classList.add('hidden');
  }

  $('#card-tags-row').innerHTML = (card.tags || [])
    .map((t) => `<span class="tag-chip">#${escapeHtml(t)}</span>`)
    .join('');

  const prev = card.intervalPreview || { 1: '30 Min.', 2: '12 Std.', 3: '1 Tag', 4: '2 Tage' };
  $('#prev-1').textContent = prev[1];
  $('#prev-2').textContent = prev[2];
  $('#prev-3').textContent = prev[3];
  $('#prev-4').textContent = prev[4];

  $('#btn-show-answer').classList.remove('hidden');
  $('#rating-buttons').classList.add('hidden');
}

function flipCard() {
  if (state.study.flipped || state.study.index >= state.study.queue.length) return;
  state.study.flipped = true;
  $('#card-back-area').classList.remove('hidden');
  $('#btn-show-answer').classList.add('hidden');
  $('#rating-buttons').classList.remove('hidden');
}

async function rateCurrentCard(rating) {
  const card = state.study.queue[state.study.index];
  if (!card) return;
  const res = await api('/api/review', {
    method: 'POST',
    body: JSON.stringify({ cardId: card.id, rating }),
  });

  if (Number(rating) === 1) {
    state.study.queue.push({
      ...card,
      progress: res.progress,
      intervalPreview: res.intervalPreview,
    });
  }

  state.study.index += 1;
  renderStudyCard();
  refreshTreeAndStats();
}

// Edit Modal
function openEditModal(deckPath, cardId) {
  const pool = [...(state._scopeCards || []), ...(state._browserCards || []), ...(state.study.queue || [])];
  const card = pool.find((c) => c.id === cardId);
  if (!card) return;

  $('#edit-deck-path').value = deckPath || card.deckPath;
  $('#edit-card-id').value = card.id;
  $('#edit-type').value = card.type || 'basic';
  $('#edit-front').value = card.front || '';
  $('#edit-back').value = card.back || '';
  $('#edit-options').value = (card.options || []).join('\n');
  $('#edit-hint').value = card.hint || '';
  $('#edit-tags').value = (card.tags || []).join(', ');
  $('#edit-explanation').value = card.explanation || '';
  $('#edit-modal').classList.remove('hidden');
}

async function handleFileUploadList(files) {
  const folderPath = $('#upload-folder-select').value || '';
  const targetDeckPath = $('#upload-target-deck').value || '';
  let totalImported = 0;

  for (const file of files) {
    const content = await file.text();
    const res = await api('/api/upload', {
      method: 'POST',
      body: JSON.stringify({
        folderPath,
        filename: file.name,
        content,
        targetDeckPath,
      }),
    });
    totalImported += res.importedCount;
  }

  await refreshTreeAndStats();
  showToast(`${totalImported} Karten erfolgreich hochgeladen!`);
}

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// App-Initialisierung mit gewählter Konfiguration
async function bootWithConfig(cfg) {
  state.config = cfg;
  if (cfg.mode === 'github') {
    backend = new GitHubBackend({
      token: cfg.token,
      owner: cfg.owner,
      repo: cfg.repo,
      branch: cfg.branch || 'main',
    });
    store = new DataStore(backend, localStorage, `${cfg.owner}/${cfg.repo}`);
  } else {
    backend = new LocalBackend(localStorage);
    store = new DataStore(backend, localStorage, 'local');
  }

  store.onStorageError = () => {
    showToast('Browser-Speicher voll – bitte synchronisieren!', true);
  };

  store.loadFromCache();
  api = createApi(store);

  syncManager = new SyncManager(store, backend, {
    debounceMs: 15000,
    onStatus: (status) => updateSyncStatusUI(status),
  });

  store.onChange = () => syncManager.schedule();

  $('#view-setup').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');

  state.templates = await api('/api/templates');
  $('#ai-prompt-preview').value = state.templates.aiPrompt;

  await loadDashboard();
  renderSettingsView();

  // Im Hintergrund initial synchronisieren ohne aktive Lernsession zurückzusetzen
  syncManager.sync().then(async (res) => {
    if (res?.synced) {
      await refreshTreeAndStats();
      if (state.activeView === 'dashboard') {
        await loadDashboard();
      } else if (state.activeView === 'scope' && state.selectedScope.path) {
        await openScope(state.selectedScope.type, state.selectedScope.path);
      } else if (state.activeView === 'browser') {
        await runBrowserSearch();
      } else if (state.activeView === 'settings') {
        renderSettingsView();
      }
    }
  });
}

function showSetupScreen(prefill = {}) {
  $('#app-shell').classList.add('hidden');
  $('#view-setup').classList.remove('hidden');
  $('#setup-error').classList.add('hidden');
  if (prefill.owner) $('#setup-owner').value = prefill.owner;
  if (prefill.repo) $('#setup-repo').value = prefill.repo;
  if (prefill.branch) $('#setup-branch').value = prefill.branch;
  $('#setup-token').value = '';
}

function setupEvents() {
  // Setup-Screen Events
  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = $('#setup-token').value.trim();
    const owner = $('#setup-owner').value.trim();
    const repo = $('#setup-repo').value.trim();
    const branch = $('#setup-branch').value.trim() || 'main';
    const errBox = $('#setup-error');
    const btn = $('#btn-setup-connect');

    errBox.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Prüfe Verbindung...';

    try {
      const testBackend = new GitHubBackend({ token, owner, repo, branch });
      await testBackend.testConnection();
      const cfg = { mode: 'github', token, owner, repo, branch };
      localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
      await bootWithConfig(cfg);
      showToast('Erfolgreich mit GitHub verbunden!');
    } catch (err) {
      errBox.textContent = err.message || 'Verbindung fehlgeschlagen.';
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔗 Mit GitHub verbinden';
    }
  });

  $('#btn-setup-local').addEventListener('click', async () => {
    const cfg = { mode: 'local' };
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
    await bootWithConfig(cfg);
    showToast('Lokaler Test-Modus gestartet.');
  });

  // Sidebar Collapse State & Resizer (Desktop)
  if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1') {
    $('#app-shell').classList.add('sidebar-collapsed');
  }

  const savedWidth = localStorage.getItem(SIDEBAR_WIDTH_KEY);
  applySidebarWidth(savedWidth || DEFAULT_SIDEBAR_WIDTH);

  const resizer = $('#sidebar-resizer');
  const indicator = $('#resizer-indicator');
  if (resizer && indicator) {
    let activeWidth = clampSidebarWidth(savedWidth || DEFAULT_SIDEBAR_WIDTH);
    let pointerActive = false;
    let startX = 0;
    let hasDragged = false;

    const updateIndicator = (w, clientY) => {
      const pct = Math.round((w / Math.max(1, window.innerWidth)) * 100);
      indicator.textContent = `${w} px · ${pct}%`;
      const leftPos = Math.min(window.innerWidth - 110, w + 14);
      indicator.style.left = `${leftPos}px`;
      const clampedY = Math.max(16, Math.min(window.innerHeight - 44, (clientY || 120) - 14));
      indicator.style.top = `${clampedY}px`;
    };

    resizer.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      pointerActive = true;
      startX = e.clientX;
      hasDragged = false;
      resizer.setPointerCapture?.(e.pointerId);
    });

    resizer.addEventListener('pointermove', (e) => {
      if (!pointerActive) return;
      if (!hasDragged && Math.abs(e.clientX - startX) < 3) return;
      if (!hasDragged) {
        hasDragged = true;
        resizer.classList.add('dragging');
        document.body.classList.add('is-resizing');
        indicator.classList.remove('hidden');
      }
      activeWidth = applySidebarWidth(e.clientX);
      updateIndicator(activeWidth, e.clientY);
    });

    const endResize = () => {
      if (!pointerActive) return;
      pointerActive = false;
      resizer.classList.remove('dragging');
      document.body.classList.remove('is-resizing');
      indicator.classList.add('hidden');
      if (hasDragged) {
        try {
          localStorage.setItem(SIDEBAR_WIDTH_KEY, String(activeWidth));
        } catch {
          // ignorieren
        }
      }
      hasDragged = false;
    };

    resizer.addEventListener('pointerup', endResize);
    resizer.addEventListener('pointercancel', endResize);

    resizer.addEventListener('dblclick', () => {
      activeWidth = applySidebarWidth(DEFAULT_SIDEBAR_WIDTH);
      try {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(activeWidth));
      } catch {
        // ignorieren
      }
      showToast(`Seitenleiste zurückgesetzt (${DEFAULT_SIDEBAR_WIDTH} px)`);
    });
  }

  // Sidebar Toggle (Desktop 1-Klick ein-/ausklappen & Mobil Drawer)
  $('#btn-menu').addEventListener('click', () => {
    if (window.innerWidth <= 900) {
      if ($('#sidebar').classList.contains('open')) {
        closeSidebar();
      } else {
        openSidebar();
      }
    } else {
      const collapsed = $('#app-shell').classList.toggle('sidebar-collapsed');
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
      } catch {
        // ignorieren
      }
    }
  });
  $('#btn-close-sidebar').addEventListener('click', closeSidebar);
  $('#sidebar-backdrop').addEventListener('click', closeSidebar);

  // Sync Status Chip
  $('#sync-status').addEventListener('click', async () => {
    if (!syncManager) return;
    const res = await syncManager.sync();
    if (res?.synced) {
      await refreshTreeAndStats();
      if (state.activeView === 'dashboard') await loadDashboard();
      showToast('Synchronisiert!');
    } else if (res?.error) {
      showToast(res.error, true);
    }
  });

  // Navigation
  $$('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  // Bottom Navigation (Mobil)
  $$('.bottom-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.bnav;
      if (target === 'study') {
        const dueCount = state.stats?.summary?.due || 0;
        startStudy('', 'Alle Themen', dueCount > 0 ? 'due' : 'all');
      } else {
        setView(target);
      }
    });
  });

  // Tabs in Studio
  $$('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.tab-btn').forEach((b) => b.classList.remove('active'));
      $$('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`#${btn.dataset.tab}`).classList.add('active');
    });
  });

  // Theme Toggle
  const savedTheme = localStorage.getItem('karteikarten-theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  $('#btn-theme').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('karteikarten-theme', next);
  });

  // Sidebar Folder & Deck Creation
  $('#btn-new-folder').addEventListener('click', async () => {
    const base = state.selectedScope.type === 'folder' && state.selectedScope.path ? `${state.selectedScope.path}/` : '';
    const name = await uiPrompt(
      'Neuer Themen-Ordner',
      base,
      'Name oder Pfad eingeben (z. B. "Mathematik" oder "Mathematik/Stochastik"):'
    );
    if (!name || !name.trim()) return;
    try {
      const created = await api('/api/folders', {
        method: 'POST',
        body: JSON.stringify({ path: name.trim() }),
      });
      await openScope('folder', created.path);
      showToast(`Ordner "${created.name}" angelegt.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('#btn-new-deck').addEventListener('click', async () => {
    const folderPath = state.selectedScope.type === 'folder' ? state.selectedScope.path : '';
    const title = await uiPrompt('Neues Kartenset', '', 'Titel des neuen Kartensets:');
    if (!title || !title.trim()) return;
    try {
      const created = await api('/api/decks', {
        method: 'POST',
        body: JSON.stringify({ folderPath, title: title.trim() }),
      });
      await openScope('deck', created.path);
      showToast(`Kartenset "${created.title}" erstellt.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Folder Tree Clicks (Collapse / Open / Rename / Delete)
  $('#folder-tree').addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('.tree-folder-toggle');
    if (toggleBtn) {
      e.stopPropagation();
      const folderPath = toggleBtn.dataset.toggleFolder;
      if (state.collapsedFolders.has(folderPath)) {
        state.collapsedFolders.delete(folderPath);
      } else {
        state.collapsedFolders.add(folderPath);
      }
      saveCollapsedSet(state.collapsedFolders);
      renderFolderTree();
      return;
    }

    const archiveBtn = e.target.closest('.act-archive');
    if (archiveBtn) {
      e.stopPropagation();
      try {
        const res = await api('/api/archive', {
          method: 'POST',
          body: JSON.stringify({ path: archiveBtn.dataset.path }),
        });
        if (state.activeView === 'dashboard') {
          await loadDashboard();
        } else if (state.activeView === 'scope' && state.selectedScope.path) {
          await openScope(state.selectedScope.type, state.selectedScope.path);
        } else {
          await refreshTreeAndStats();
        }
        showToast(res.archived ? 'Als alt markiert – aus Fälligkeiten ausgeblendet.' : 'Wieder aktiviert – Fälligkeiten aktiv.');
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    const renameBtn = e.target.closest('.act-rename');
    if (renameBtn) {
      e.stopPropagation();
      const oldPath = renameBtn.dataset.path;
      const newName = await uiPrompt('Umbenennen', oldPath.split('/').pop());
      if (!newName || !newName.trim()) return;
      try {
        await api('/api/entries/rename', {
          method: 'PATCH',
          body: JSON.stringify({ path: oldPath, newName: newName.trim() }),
        });
        await loadDashboard();
        showToast('Erfolgreich umbenannt.');
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    const delBtn = e.target.closest('.act-delete');
    if (delBtn) {
      e.stopPropagation();
      const targetPath = delBtn.dataset.path;
      const ok = await uiConfirm(`"${targetPath}" wirklich löschen?`, 'Löschen bestätigen', true);
      if (!ok) return;
      try {
        await api(`/api/entries?path=${encodeURIComponent(targetPath)}`, { method: 'DELETE' });
        state.selectedScope = { type: 'root', path: '', title: 'Alle Themen' };
        setView('dashboard');
        showToast('Gelöscht.');
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    const node = e.target.closest('.tree-node');
    if (node) {
      openScope(node.dataset.kind, node.dataset.path);
    }
  });

  // Dashboard Quick Actions & Tiles
  $('#btn-quick-study').addEventListener('click', () => startStudy('', 'Alle Themen', 'due'));
  $('#qa-study-due').addEventListener('click', () => startStudy('', 'Alle Themen', 'due'));
  $('#qa-study-starred').addEventListener('click', () => startStudy('', 'Favoriten', 'starred'));
  $('#qa-open-studio').addEventListener('click', () => setView('studio'));
  $('#qa-new-folder').addEventListener('click', () => $('#btn-new-folder').click());

  document.addEventListener('click', (e) => {
    if (e.target.closest('.deck-select-wrap, .tile-archive-wrap')) return;
    const tile = e.target.closest('.deck-tile');
    if (tile) {
      openScope(tile.dataset.openKind, tile.dataset.openPath);
    }
  });

  // Archive / Pause Toggle auf Dashboard-Kacheln, Sub-Kacheln & Scope-Header
  document.addEventListener('change', async (e) => {
    const cb = e.target.closest('.tile-archive-cb');
    if (!cb) return;
    try {
      const res = await api('/api/archive', {
        method: 'POST',
        body: JSON.stringify({ path: cb.dataset.archivePath, archived: cb.checked }),
      });
      if (state.activeView === 'dashboard') {
        await loadDashboard();
      } else if (state.activeView === 'scope' && state.selectedScope.path) {
        await openScope(state.selectedScope.type, state.selectedScope.path);
      } else {
        await refreshTreeAndStats();
      }
      showToast(res.archived ? 'Als alt markiert – aus Fälligkeiten ausgeblendet.' : 'Wieder aktiviert – Fälligkeiten aktiv.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('#scope-archive-cb').addEventListener('change', async (e) => {
    if (!state.selectedScope.path) return;
    try {
      const res = await api('/api/archive', {
        method: 'POST',
        body: JSON.stringify({ path: state.selectedScope.path, archived: e.target.checked }),
      });
      await openScope(state.selectedScope.type, state.selectedScope.path);
      showToast(res.archived ? 'Als alt markiert – aus Fälligkeiten ausgeblendet.' : 'Wieder aktiviert – Fälligkeiten aktiv.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Multi-Deck Selection Events
  $('#scope-subdecks').addEventListener('change', (e) => {
    const cb = e.target.closest('.deck-select-cb');
    if (!cb) return;
    const path = cb.dataset.deckPath;
    if (cb.checked) {
      state.selectedDecks.add(path);
    } else {
      state.selectedDecks.delete(path);
    }
    cb.closest('.deck-tile')?.classList.toggle('selected', cb.checked);
    updateMultiDeckBar();
  });

  $('#btn-select-all-decks').addEventListener('click', () => {
    const allSelected = state.selectedDecks.size === (state._folderDecks || []).length;
    state.selectedDecks.clear();
    if (!allSelected) {
      for (const d of state._folderDecks || []) {
        state.selectedDecks.add(d.path);
      }
    }
    $$('#scope-subdecks .deck-select-cb').forEach((cb) => {
      const checked = state.selectedDecks.has(cb.dataset.deckPath);
      cb.checked = checked;
      cb.closest('.deck-tile')?.classList.toggle('selected', checked);
    });
    updateMultiDeckBar();
  });

  $('#btn-clear-selected-decks').addEventListener('click', () => {
    state.selectedDecks.clear();
    $$('#scope-subdecks .deck-select-cb').forEach((cb) => {
      cb.checked = false;
      cb.closest('.deck-tile')?.classList.remove('selected');
    });
    updateMultiDeckBar();
  });

  $('#btn-study-selected-all').addEventListener('click', () => {
    if (state.selectedDecks.size === 0) return;
    startStudy({
      scopePath: '',
      deckPaths: [...state.selectedDecks],
      scopeTitle: `${state.selectedDecks.size} Stapel (${state.selectedScope.title})`,
      mode: 'all',
      shuffle: true,
    });
  });

  $('#btn-study-selected-due').addEventListener('click', () => {
    if (state.selectedDecks.size === 0) return;
    startStudy({
      scopePath: '',
      deckPaths: [...state.selectedDecks],
      scopeTitle: `${state.selectedDecks.size} Stapel (${state.selectedScope.title})`,
      mode: 'due',
      shuffle: true,
    });
  });

  $('#btn-move-selected-decks').addEventListener('click', async () => {
    if (state.selectedDecks.size === 0) return;
    const base =
      state.selectedScope.type === 'folder' && state.selectedScope.path
        ? `${state.selectedScope.path}/`
        : '';
    const target = await uiPrompt(
      'In neuen Ordner verschieben',
      base,
      'Pfad / Name des neuen Ordners (z. B. "EV und E Storages/Deutsch"):'
    );
    if (!target || !target.trim()) return;
    try {
      const res = await api('/api/decks/move', {
        method: 'POST',
        body: JSON.stringify({
          deckPaths: [...state.selectedDecks],
          targetFolder: target.trim(),
        }),
      });
      state.selectedDecks.clear();
      await openScope('folder', res.targetFolder);
      showToast(`${res.movedCount} Stapel in "${res.targetFolder}" verschoben.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Scope View Buttons
  $('#btn-scope-study-due').addEventListener('click', () =>
    startStudy(state.selectedScope.path, state.selectedScope.title, 'due')
  );
  $('#btn-scope-study-all').addEventListener('click', () =>
    startStudy(state.selectedScope.path, state.selectedScope.title, 'all')
  );
  $('#btn-scope-study-shuffle').addEventListener('click', () =>
    startStudy({
      scopePath: state.selectedScope.path,
      deckPaths: [],
      scopeTitle: state.selectedScope.title,
      mode: 'all',
      shuffle: true,
    })
  );
  $('#btn-scope-add-card').addEventListener('click', () => {
    setView('studio');
    $$('.tab-btn')[0].click();
  });
  $('#btn-scope-gen-template').addEventListener('click', () => {
    setView('studio');
    $$('.tab-btn')[2].click();
  });
  $('#btn-scope-upload').addEventListener('click', () => {
    setView('studio');
    $$('.tab-btn')[2].click();
  });
  $('#btn-scope-reset').addEventListener('click', async () => {
    const ok = await uiConfirm(
      'Lernstand für diesen Bereich wirklich zurücksetzen?',
      'Lernstand zurücksetzen',
      true
    );
    if (!ok) return;
    await api('/api/progress/reset', {
      method: 'POST',
      body: JSON.stringify({
        scope: state.selectedScope.type === 'deck' ? 'deck' : 'folder',
        targetPath: state.selectedScope.path,
      }),
    });
    await openScope(state.selectedScope.type, state.selectedScope.path);
    showToast('Lernstand zurückgesetzt.');
  });

  $('#scope-filter-input').addEventListener('input', renderScopeCardsList);

  // Card Row Actions (Scope & Browser)
  document.addEventListener('click', async (e) => {
    const starBtn = e.target.closest('.row-star');
    if (starBtn) {
      const res = await api('/api/cards/star', {
        method: 'POST',
        body: JSON.stringify({ cardId: starBtn.dataset.cardId }),
      });
      starBtn.textContent = res.starred ? '⭐' : '☆';
      return;
    }

    const editBtn = e.target.closest('.row-edit');
    if (editBtn) {
      openEditModal(editBtn.dataset.deckPath, editBtn.dataset.cardId);
      return;
    }

    const delBtn = e.target.closest('.row-delete');
    if (delBtn) {
      const ok = await uiConfirm('Diese Karte wirklich löschen?', 'Karte löschen', true);
      if (!ok) return;
      await api(
        `/api/cards?deckPath=${encodeURIComponent(delBtn.dataset.deckPath)}&cardId=${encodeURIComponent(delBtn.dataset.cardId)}`,
        { method: 'DELETE' }
      );
      if (state.activeView === 'scope') {
        await openScope(state.selectedScope.type, state.selectedScope.path);
      } else {
        await runBrowserSearch();
      }
      showToast('Karte gelöscht.');
    }
  });

  // Studio: Formular-Vorlage
  $('#form-card-type').addEventListener('change', (e) => {
    $('#form-mc-group').classList.toggle('hidden', e.target.value !== 'mc');
  });

  $('#card-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const deckPath = $('#form-deck-select').value;
    if (!deckPath) {
      return showToast('Bitte lege zuerst ein Kartenset an.', true);
    }
    try {
      await api('/api/cards', {
        method: 'POST',
        body: JSON.stringify({
          deckPath,
          card: {
            type: $('#form-card-type').value,
            front: $('#form-front').value,
            back: $('#form-back').value,
            options: $('#form-options').value,
            hint: $('#form-hint').value,
            tags: $('#form-tags').value,
            explanation: $('#form-explanation').value,
          },
        }),
      });
      $('#form-front').value = '';
      $('#form-back').value = '';
      $('#form-options').value = '';
      $('#form-hint').value = '';
      $('#form-explanation').value = '';
      await refreshTreeAndStats();
      showToast('Karte gespeichert!');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('#btn-form-reset').addEventListener('click', () => $('#card-form').reset());

  // Studio: Schnell-Import Text
  $('#btn-paste-sample').addEventListener('click', () => {
    if (state.templates) {
      $('#paste-content').value = state.templates.markdown;
    }
  });

  $('#btn-paste-import').addEventListener('click', async () => {
    const folderPath = $('#paste-folder-select').value || '';
    const filename = $('#paste-filename').value.trim() || 'Import.md';
    const content = $('#paste-content').value;
    try {
      const res = await api('/api/upload', {
        method: 'POST',
        body: JSON.stringify({ folderPath, filename, content }),
      });
      $('#paste-content').value = '';
      await refreshTreeAndStats();
      showToast(`${res.importedCount} Karten in "${res.title}" importiert!`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Studio: Drag & Drop Upload
  const dropZone = $('#drop-zone');
  const fileInput = $('#file-upload-input');
  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) {
      try {
        await handleFileUploadList(e.dataTransfer.files);
      } catch (err) {
        showToast(err.message, true);
      }
    }
  });
  fileInput.addEventListener('change', async (e) => {
    if (e.target.files?.length) {
      try {
        await handleFileUploadList(e.target.files);
      } catch (err) {
        showToast(err.message, true);
      }
      e.target.value = '';
    }
  });

  // Studio: Vorlage im Ordner erzeugen & Downloads
  $('#btn-gen-tpl').addEventListener('click', async () => {
    const folderPath = $('#upload-folder-select').value || '';
    const fileName = $('#gen-tpl-name').value.trim() || 'Vorlage-Fragen';
    try {
      const res = await api('/api/decks/from-template', {
        method: 'POST',
        body: JSON.stringify({ folderPath, fileName }),
      });
      await refreshTreeAndStats();
      showToast(`Vorlage erzeugt: themen/${res.path}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('#btn-dl-json').addEventListener('click', () =>
    downloadTextFile('vorlage-karteikarten.json', state.templates.json)
  );
  $('#btn-dl-csv').addEventListener('click', () =>
    downloadTextFile('vorlage-karteikarten.csv', state.templates.csv)
  );
  $('#btn-dl-md').addEventListener('click', () =>
    downloadTextFile('vorlage-karteikarten.md', state.templates.markdown)
  );
  $('#btn-copy-ai-prompt').addEventListener('click', async () => {
    await navigator.clipboard.writeText(state.templates.aiPrompt);
    showToast('KI-Prompt-Vorlage in Zwischenablage kopiert!');
  });

  // Browser Search
  $('#browser-search').addEventListener('input', runBrowserSearch);
  $('#browser-filter').addEventListener('change', runBrowserSearch);

  // Study Controls
  $('#btn-show-answer').addEventListener('click', flipCard);
  $('#flashcard').addEventListener('click', (e) => {
    if (state.study.flipped) return;
    if (e.target.closest('button, a, input, select, textarea, .mc-option-btn')) return;
    flipCard();
  });

  $$('.rate-btn').forEach((btn) => {
    btn.addEventListener('click', () => rateCurrentCard(btn.dataset.rating));
  });

  $('#study-mode-select').addEventListener('change', (e) => {
    state.study.mode = e.target.value;
    loadStudyQueue();
  });
  $('#opt-shuffle').addEventListener('change', (e) => {
    state.study.shuffle = e.target.checked;
    loadStudyQueue();
  });
  $('#opt-reverse').addEventListener('change', (e) => {
    state.study.reverse = e.target.checked;
    renderStudyCard();
  });
  $('#btn-exit-study').addEventListener('click', () => setView('dashboard'));
  $('#btn-study-back-home').addEventListener('click', () => setView('dashboard'));
  $('#btn-study-cram-fallback').addEventListener('click', () => {
    state.study.mode = 'all';
    $('#study-mode-select').value = 'all';
    loadStudyQueue();
  });

  $('#btn-card-hint').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#card-hint-box').classList.toggle('hidden');
  });
  $('#btn-card-star').addEventListener('click', async (e) => {
    e.stopPropagation();
    const card = state.study.queue[state.study.index];
    if (!card) return;
    const res = await api('/api/cards/star', {
      method: 'POST',
      body: JSON.stringify({ cardId: card.id }),
    });
    card.progress.starred = res.starred;
    $('#btn-card-star').textContent = res.starred ? '⭐' : '☆';
  });
  $('#btn-card-edit').addEventListener('click', (e) => {
    e.stopPropagation();
    const card = state.study.queue[state.study.index];
    if (card) openEditModal(card.deckPath, card.id);
  });

  $('#card-mc-options').addEventListener('click', (e) => {
    const btn = e.target.closest('.mc-option-btn');
    if (!btn || state.study.answeredMc) return;
    state.study.answeredMc = true;
    const card = state.study.queue[state.study.index];
    const chosen = btn.dataset.opt;
    $$('.mc-option-btn').forEach((b) => {
      if (b.dataset.opt === card.back) b.classList.add('correct');
      else if (b.dataset.opt === chosen) b.classList.add('wrong');
    });
    flipCard();
  });

  // Keyboard Shortcuts & Drawer Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSidebar();
    }
    if (state.activeView !== 'study') return;
    if (!$('#edit-modal').classList.contains('hidden')) return;
    if (!$('#ui-dialog').classList.contains('hidden')) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      if (!state.study.flipped) flipCard();
    } else if (state.study.flipped && ['1', '2', '3', '4'].includes(e.key)) {
      rateCurrentCard(Number(e.key));
    } else if (e.key.toLowerCase() === 'h') {
      $('#btn-card-hint').click();
    } else if (e.key.toLowerCase() === 's') {
      $('#btn-card-star').click();
    } else if (e.key.toLowerCase() === 'e') {
      e.preventDefault();
      $('#btn-card-edit').click();
    }
  });

  // Edit Modal Events
  $('#btn-close-edit-modal').addEventListener('click', () => $('#edit-modal').classList.add('hidden'));
  $('#edit-card-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const deckPath = $('#edit-deck-path').value;
    const cardId = $('#edit-card-id').value;
    try {
      const updated = await api('/api/cards', {
        method: 'PATCH',
        body: JSON.stringify({
          deckPath,
          cardId,
          updates: {
            type: $('#edit-type').value,
            front: $('#edit-front').value,
            back: $('#edit-back').value,
            options: $('#edit-options').value,
            hint: $('#edit-hint').value,
            tags: $('#edit-tags').value,
            explanation: $('#edit-explanation').value,
          },
        }),
      });
      $('#edit-modal').classList.add('hidden');
      showToast('Änderungen gespeichert.');
      if (state.activeView === 'study') {
        const cur = state.study.queue[state.study.index];
        if (cur && cur.id === cardId) {
          state.study.queue[state.study.index] = { ...cur, ...updated };
          renderStudyCard();
        }
      } else if (state.activeView === 'scope') {
        await openScope(state.selectedScope.type, state.selectedScope.path);
      } else if (state.activeView === 'browser') {
        await runBrowserSearch();
      }
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('#btn-delete-edit-card').addEventListener('click', async () => {
    const ok = await uiConfirm('Karte wirklich löschen?', 'Karte löschen', true);
    if (!ok) return;
    const deckPath = $('#edit-deck-path').value;
    const cardId = $('#edit-card-id').value;
    await api(`/api/cards?deckPath=${encodeURIComponent(deckPath)}&cardId=${encodeURIComponent(cardId)}`, {
      method: 'DELETE',
    });
    $('#edit-modal').classList.add('hidden');
    showToast('Karte gelöscht.');
    if (state.activeView === 'study') {
      state.study.queue.splice(state.study.index, 1);
      renderStudyCard();
    } else if (state.activeView === 'scope') {
      await openScope(state.selectedScope.type, state.selectedScope.path);
    } else {
      await runBrowserSearch();
    }
  });

  // Settings Events
  $('#btn-sync-now').addEventListener('click', () => $('#sync-status').click());

  $('#btn-test-conn').addEventListener('click', async () => {
    if (!backend) return;
    try {
      const res = await backend.testConnection();
      showToast(`Verbindung OK: ${res.fullName}${res.private ? ' (privat)' : ''}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('#btn-change-token').addEventListener('click', () => {
    showSetupScreen(state.config || {});
  });

  $('#btn-disconnect').addEventListener('click', async () => {
    const ok = await uiConfirm(
      'Token und Verbindungseinstellungen von diesem Gerät entfernen?',
      'Verbindung trennen',
      true
    );
    if (!ok) return;
    localStorage.removeItem(CONFIG_KEY);
    state.config = null;
    showSetupScreen();
    showToast('Token entfernt.');
  });

  // Backup Export / Import
  $('#btn-export-backup').addEventListener('click', async () => {
    const backup = await api('/api/backup');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadTextFile(`karteikarten-backup-${dateStr}.json`, JSON.stringify(backup, null, 2));
    showToast('Backup heruntergeladen.');
  });

  $('#input-import-backup').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await api('/api/backup', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      await loadDashboard();
      showToast(`Backup wiederhergestellt (${res.restoredDecks} Sets).`);
    } catch (err) {
      showToast(err.message, true);
    }
    e.target.value = '';
  });

  // Auto-Sync bei Sichtbarkeits- & Online-Wechsel
  document.addEventListener('visibilitychange', () => {
    if (!syncManager) return;
    if (document.visibilityState === 'hidden' && store?.hasPendingChanges()) {
      syncManager.sync();
    } else if (document.visibilityState === 'visible') {
      syncManager.sync().then(async (res) => {
        if (res?.synced) {
          await refreshTreeAndStats();
          if (state.activeView === 'dashboard') await loadDashboard();
        }
      });
    }
  });

  window.addEventListener('online', () => {
    if (syncManager) syncManager.sync();
  });
}

async function init() {
  setupEvents();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  let savedCfg = null;
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) savedCfg = JSON.parse(raw);
  } catch {
    savedCfg = null;
  }

  if (!savedCfg || !savedCfg.mode || (savedCfg.mode === 'github' && !savedCfg.token)) {
    showSetupScreen(savedCfg || {});
    return;
  }

  await bootWithConfig(savedCfg);
}

init().catch((err) => {
  console.error(err);
  showToast(`Startfehler: ${err.message}`, true);
});
