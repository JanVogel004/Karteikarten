import {
  MASTERED_INTERVAL_DAYS,
  createDefaultProgress,
  isCardDue,
  previewIntervals,
  reviewCard,
} from './sm2.js';
import { normalizeCard, parseCardsFromContent } from './parser.js';
import { JSON_TEMPLATE } from './templates.js';
import { applyPending, buildModel, emptyPending, isPendingEmpty } from './model.js';

function sanitizeSegment(name) {
  return String(name || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\.+$/, '');
}

function cleanRelPath(relPath = '') {
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return '';
  const parts = normalized.split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '..' || part === '.') {
      throw new Error('Ungültiger Pfad außerhalb des Themen-Ordners.');
    }
  }
  return parts.join('/');
}

function emptyRemote() {
  return { commitSha: null, treeSha: null, paths: {}, files: {} };
}

export class DataStore {
  constructor(backend, storage = globalThis.localStorage, keyPrefix = 'default') {
    this.backend = backend;
    this.storage = storage || null;
    this.keyPrefix = keyPrefix;
    this.remoteKey = `kk:remote:${keyPrefix}`;
    this.pendingKey = `kk:pending:${keyPrefix}`;
    this.remote = emptyRemote();
    this.pending = emptyPending();
    this.model = buildModel({});
    this.onChange = null;
    this.onStorageError = null;
  }

  _safeGet(key) {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  _safeSet(key, value) {
    if (!this.storage) return;
    try {
      this.storage.setItem(key, JSON.stringify(value));
    } catch (err) {
      this.onStorageError?.(err);
    }
  }

  persistRemote() {
    this._safeSet(this.remoteKey, this.remote);
  }

  persistPending() {
    this._safeSet(this.pendingKey, this.pending);
  }

  loadFromCache() {
    const cachedRemote = this._safeGet(this.remoteKey);
    if (cachedRemote && typeof cachedRemote === 'object') {
      this.remote = {
        commitSha: cachedRemote.commitSha || null,
        treeSha: cachedRemote.treeSha || null,
        paths: cachedRemote.paths || {},
        files: cachedRemote.files || {},
      };
    }
    const cachedPending = this._safeGet(this.pendingKey);
    if (cachedPending && typeof cachedPending === 'object') {
      this.pending = {
        ...emptyPending(),
        ...cachedPending,
        statsDelta: {
          totalReviews: 0,
          daily: {},
          ratings: {},
          ...(cachedPending.statsDelta || {}),
        },
      };
    }
    this.recompute();
    this._fixMissingIds(false);
  }

  recompute() {
    const mergedFiles = applyPending(this.remote.files, this.pending);
    this.model = buildModel(mergedFiles);
  }

  _fixMissingIds(notify = true) {
    let fixedAny = false;
    for (const [relPath, deck] of Object.entries(this.model.decks)) {
      if (deck._missingIds) {
        const cleanDeck = {
          title: deck.title,
          description: deck.description,
          cards: deck.cards,
        };
        this._queueWrite(`themen/${relPath}`, JSON.stringify(cleanDeck, null, 2));
        fixedAny = true;
      }
    }
    if (fixedAny) {
      this.persistPending();
      this.recompute();
      if (notify) this.onChange?.();
    }
  }

  applyRemote(remote) {
    this.remote = {
      commitSha: remote?.commitSha || null,
      treeSha: remote?.treeSha || null,
      paths: remote?.paths || {},
      files: remote?.files || {},
    };
    this.persistRemote();
    this.recompute();
    this._fixMissingIds(true);
  }

  clearPending() {
    this.pending = emptyPending();
    this.persistPending();
    this.recompute();
  }

  hasPendingChanges() {
    return !isPendingEmpty(this.pending);
  }

  getPendingCount() {
    const p = this.pending;
    return (
      Object.keys(p.fileWrites || {}).length +
      (p.fileDeletes || []).length +
      Object.keys(p.progressDirty || {}).length
    );
  }

  _queueWrite(repoPath, content) {
    this.pending.fileWrites[repoPath] = content;
    this.pending.fileDeletes = (this.pending.fileDeletes || []).filter((d) => d !== repoPath);
  }

  _queueDelete(repoPath) {
    delete this.pending.fileWrites[repoPath];
    if (this.remote.files && Object.prototype.hasOwnProperty.call(this.remote.files, repoPath)) {
      if (!this.pending.fileDeletes.includes(repoPath)) {
        this.pending.fileDeletes.push(repoPath);
      }
    }
  }

  _commitLocalChange(notify = true) {
    this.persistPending();
    this.recompute();
    if (notify) {
      this.onChange?.();
    }
  }

  _currentMergedFiles() {
    return applyPending(this.remote.files, this.pending);
  }

  isDirectlyArchived(relPath) {
    const clean = cleanRelPath(relPath);
    return Boolean(clean && this.model.archived?.has(clean));
  }

  isPathArchived(relPath) {
    const clean = cleanRelPath(relPath);
    if (!clean || !this.model.archived?.size) return false;
    if (this.model.archived.has(clean)) return true;
    const parts = clean.split('/');
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      if (this.model.archived.has(prefix)) return true;
    }
    return false;
  }

  toggleArchive(relPath, forceState = null) {
    const cleanRel = cleanRelPath(relPath);
    if (!cleanRel) throw new Error('Der Hauptordner kann nicht pausiert werden.');
    const next = new Set(this.model.archived || []);
    const shouldArchive = forceState === null ? !next.has(cleanRel) : Boolean(forceState);
    if (shouldArchive) {
      next.add(cleanRel);
    } else {
      next.delete(cleanRel);
    }
    this._queueWrite('data/settings.json', JSON.stringify({ archived: [...next].sort() }, null, 2));
    this._commitLocalChange(true);
    return { path: cleanRel, archived: next.has(cleanRel) };
  }

  _remapArchivedPaths(fn) {
    if (!this.model.archived?.size) return;
    const next = new Set();
    let changed = false;
    for (const p of this.model.archived) {
      const mapped = fn(p);
      if (mapped !== p) changed = true;
      if (mapped) next.add(mapped);
    }
    if (changed) {
      this._queueWrite('data/settings.json', JSON.stringify({ archived: [...next].sort() }, null, 2));
    }
  }

  computeDeckSummary(cards, progressMap, now = new Date()) {
    let total = cards.length;
    let due = 0;
    let newCount = 0;
    let inProgress = 0;
    let good = 0;
    let mastered = 0;
    let starred = 0;

    for (const card of cards) {
      const prog = progressMap[card.id] || createDefaultProgress();
      if (prog.state === 'new') {
        newCount += 1;
      } else if (prog.state === 'review') {
        if ((prog.interval || 0) >= MASTERED_INTERVAL_DAYS) {
          mastered += 1;
        } else {
          good += 1;
        }
      } else {
        inProgress += 1;
      }
      if (isCardDue(prog, now)) due += 1;
      if (prog.starred) starred += 1;
    }

    return { total, due, newCount, inProgress, good, mastered, starred };
  }

  getTree() {
    const now = new Date();
    const progressMap = this.model.progress;

    const makeFolderNode = (name, folderPath) => ({
      type: 'folder',
      name,
      path: folderPath,
      archived: this.isPathArchived(folderPath),
      directlyArchived: this.isDirectlyArchived(folderPath),
      folders: [],
      decks: [],
      summary: { total: 0, due: 0, rawDue: 0, newCount: 0, inProgress: 0, good: 0, mastered: 0, starred: 0 },
    });

    const root = makeFolderNode('Themen', '');
    const folderMap = new Map([['', root]]);

    const ensureFolderNode = (relFolder) => {
      if (!relFolder) return root;
      if (folderMap.has(relFolder)) return folderMap.get(relFolder);
      const parts = relFolder.split('/');
      let curPath = '';
      let parent = root;
      for (const part of parts) {
        curPath = curPath ? `${curPath}/${part}` : part;
        let node = folderMap.get(curPath);
        if (!node) {
          node = makeFolderNode(part, curPath);
          folderMap.set(curPath, node);
          parent.folders.push(node);
        }
        parent = node;
      }
      return parent;
    };

    for (const relFolder of this.model.folders) {
      ensureFolderNode(relFolder);
    }

    for (const [relPath, deck] of Object.entries(this.model.decks)) {
      const lastSlash = relPath.lastIndexOf('/');
      const parentFolder = lastSlash === -1 ? '' : relPath.slice(0, lastSlash);
      const fileName = lastSlash === -1 ? relPath : relPath.slice(lastSlash + 1);
      const parentNode = ensureFolderNode(parentFolder);
      const archived = this.isPathArchived(relPath);
      const directlyArchived = this.isDirectlyArchived(relPath);
      const rawSummary = this.computeDeckSummary(deck.cards, progressMap, now);
      const deckSummary = {
        ...rawSummary,
        rawDue: rawSummary.due,
        due: archived ? 0 : rawSummary.due,
      };
      parentNode.decks.push({
        type: 'deck',
        name: fileName,
        title: deck.title,
        description: deck.description,
        path: relPath,
        archived,
        directlyArchived,
        summary: deckSummary,
      });
    }

    const sortAndRollup = (node) => {
      node.folders.sort((a, b) => a.name.localeCompare(b.name, 'de'));
      node.decks.sort((a, b) => a.name.localeCompare(b.name, 'de'));

      const sum = { total: 0, due: 0, rawDue: 0, newCount: 0, inProgress: 0, good: 0, mastered: 0, starred: 0 };
      for (const child of node.folders) {
        sortAndRollup(child);
        sum.total += child.summary.total;
        sum.due += child.summary.due;
        sum.rawDue += child.summary.rawDue;
        sum.newCount += child.summary.newCount;
        sum.inProgress += child.summary.inProgress;
        sum.good += child.summary.good;
        sum.mastered += child.summary.mastered;
        sum.starred += child.summary.starred;
      }
      for (const d of node.decks) {
        sum.total += d.summary.total;
        sum.due += d.summary.due;
        sum.rawDue += d.summary.rawDue;
        sum.newCount += d.summary.newCount;
        sum.inProgress += d.summary.inProgress;
        sum.good += d.summary.good;
        sum.mastered += d.summary.mastered;
        sum.starred += d.summary.starred;
      }
      node.summary = sum;
    };

    sortAndRollup(root);
    root.summary.archivedCount = this.model.archived?.size || 0;
    return root;
  }

  createFolder(relPath) {
    const cleaned = cleanRelPath(relPath);
    const parts = cleaned
      .split('/')
      .map(sanitizeSegment)
      .filter(Boolean);
    if (parts.length === 0) {
      throw new Error('Bitte einen gültigen Ordnernamen angeben.');
    }
    const cleanRel = parts.join('/');
    this._queueWrite(`themen/${cleanRel}/.gitkeep`, '');
    this._commitLocalChange(true);
    return { path: cleanRel, name: parts[parts.length - 1] };
  }

  renameEntry(relPath, newName) {
    const cleanRel = cleanRelPath(relPath);
    if (!cleanRel) throw new Error('Ungültiger Pfad.');
    const cleanName = sanitizeSegment(newName);
    if (!cleanName) throw new Error('Ungültiger neuer Name.');

    const lastSlash = cleanRel.lastIndexOf('/');
    const parentRel = lastSlash === -1 ? '' : cleanRel.slice(0, lastSlash);
    const mergedFiles = this._currentMergedFiles();

    if (this.model.decks[cleanRel]) {
      const finalName = cleanName.toLowerCase().endsWith('.json') ? cleanName : `${cleanName}.json`;
      const newRel = parentRel ? `${parentRel}/${finalName}` : finalName;
      if (newRel === cleanRel) return { oldPath: cleanRel, newPath: newRel };
      const oldRepoPath = `themen/${cleanRel}`;
      const newRepoPath = `themen/${newRel}`;
      const content = mergedFiles[oldRepoPath];
      this._queueWrite(newRepoPath, content);
      this._queueDelete(oldRepoPath);
      this._remapArchivedPaths((p) => (p === cleanRel ? newRel : p));
      this._commitLocalChange(true);
      return { oldPath: cleanRel, newPath: newRel };
    }

    if (this.model.folders.has(cleanRel)) {
      const newRel = parentRel ? `${parentRel}/${cleanName}` : cleanName;
      if (newRel === cleanRel) return { oldPath: cleanRel, newPath: newRel };
      const oldPrefix = `themen/${cleanRel}/`;
      const newPrefix = `themen/${newRel}/`;
      let moved = 0;
      for (const [repoPath, content] of Object.entries(mergedFiles)) {
        if (repoPath.startsWith(oldPrefix)) {
          const rest = repoPath.slice(oldPrefix.length);
          this._queueWrite(`${newPrefix}${rest}`, content);
          this._queueDelete(repoPath);
          moved += 1;
        }
      }
      if (moved === 0) {
        this._queueWrite(`${newPrefix}.gitkeep`, '');
      }
      this._remapArchivedPaths((p) => {
        if (p === cleanRel) return newRel;
        if (p.startsWith(`${cleanRel}/`)) return `${newRel}/${p.slice(cleanRel.length + 1)}`;
        return p;
      });
      this._commitLocalChange(true);
      return { oldPath: cleanRel, newPath: newRel };
    }

    throw new Error('Ordner oder Kartenset nicht gefunden.');
  }

  deleteEntry(relPath) {
    const cleanRel = cleanRelPath(relPath);
    if (!cleanRel) throw new Error('Der Hauptordner kann nicht gelöscht werden.');

    const mergedFiles = this._currentMergedFiles();
    const deckRepoPath = `themen/${cleanRel}`;
    if (Object.prototype.hasOwnProperty.call(mergedFiles, deckRepoPath)) {
      this._queueDelete(deckRepoPath);
      this._remapArchivedPaths((p) => (p === cleanRel ? null : p));
      this._commitLocalChange(true);
      return { deleted: cleanRel };
    }

    const prefix = `themen/${cleanRel}/`;
    for (const repoPath of Object.keys(mergedFiles)) {
      if (repoPath.startsWith(prefix)) {
        this._queueDelete(repoPath);
      }
    }
    this._remapArchivedPaths((p) => (p === cleanRel || p.startsWith(`${cleanRel}/`) ? null : p));
    this._commitLocalChange(true);
    return { deleted: cleanRel };
  }

  moveDecksToFolder(deckPaths, targetFolder) {
    if (!Array.isArray(deckPaths) || deckPaths.length === 0) {
      throw new Error('Bitte mindestens ein Kartenset auswählen.');
    }

    const folderParts = cleanRelPath(targetFolder)
      .split('/')
      .map(sanitizeSegment)
      .filter(Boolean);
    if (folderParts.length === 0) {
      throw new Error('Bitte einen gültigen Ordnernamen angeben.');
    }
    const cleanFolder = folderParts.join('/');

    const mergedFiles = this._currentMergedFiles();
    const occupied = new Set(Object.keys(mergedFiles));
    const uniqueInputs = [...new Set(deckPaths.map((p) => cleanRelPath(p)).filter(Boolean))];
    const remapMap = new Map();
    const movedPaths = [];

    for (const oldRel of uniqueInputs) {
      const oldRepoPath = `themen/${oldRel}`;
      const content = mergedFiles[oldRepoPath];
      if (content === undefined || !oldRel.toLowerCase().endsWith('.json')) {
        continue;
      }

      const fileName = oldRel.split('/').pop();
      const baseName = fileName.replace(/\.json$/i, '');
      let newRel = `${cleanFolder}/${fileName}`;
      if (newRel === oldRel) {
        continue;
      }

      let counter = 1;
      while (occupied.has(`themen/${newRel}`)) {
        newRel = `${cleanFolder}/${baseName}-${counter}.json`;
        counter += 1;
      }

      const newRepoPath = `themen/${newRel}`;
      occupied.delete(oldRepoPath);
      occupied.add(newRepoPath);
      this._queueWrite(newRepoPath, content);
      this._queueDelete(oldRepoPath);
      remapMap.set(oldRel, newRel);
      movedPaths.push({ oldPath: oldRel, newPath: newRel });
    }

    if (remapMap.size > 0) {
      this._remapArchivedPaths((p) => remapMap.get(p) || p);
    } else if (movedPaths.length === 0) {
      this._queueWrite(`themen/${cleanFolder}/.gitkeep`, '');
    }

    this._commitLocalChange(true);
    return {
      targetFolder: cleanFolder,
      movedCount: movedPaths.length,
      movedPaths,
    };
  }

  getDeck(relPath) {
    const cleanRel = cleanRelPath(relPath);
    const deck = this.model.decks[cleanRel];
    if (!deck) {
      throw new Error('Kartenset nicht gefunden.');
    }
    const progressMap = this.model.progress;
    const now = new Date();
    const cards = deck.cards.map((card) => {
      const progress = progressMap[card.id] || createDefaultProgress();
      return {
        ...card,
        deckPath: cleanRel,
        deckTitle: deck.title,
        progress,
        due: isCardDue(progress, now),
        intervalPreview: previewIntervals(progress, now),
      };
    });
    return {
      path: cleanRel,
      title: deck.title,
      description: deck.description,
      archived: this.isPathArchived(cleanRel),
      directlyArchived: this.isDirectlyArchived(cleanRel),
      summary: this.computeDeckSummary(deck.cards, progressMap, now),
      cards,
    };
  }

  _writeDeckInternal(relPath, deck) {
    const normalized = {
      title: String(deck.title || relPath.split('/').pop().replace(/\.json$/i, '')).trim(),
      description: String(deck.description || '').trim(),
      cards: (deck.cards || []).map(normalizeCard),
    };
    this._queueWrite(`themen/${relPath}`, JSON.stringify(normalized, null, 2));
    this._commitLocalChange(true);
    return normalized;
  }

  createDeck(folderPath, title, description = '', cards = []) {
    const cleanTitle = sanitizeSegment(title) || 'Neues Kartenset';
    const folderClean = cleanRelPath(folderPath);
    const folderRel = folderClean
      ? folderClean
          .split('/')
          .map(sanitizeSegment)
          .filter(Boolean)
          .join('/')
      : '';

    const baseFile = `${cleanTitle}.json`;
    let candidateRel = folderRel ? `${folderRel}/${baseFile}` : baseFile;
    let counter = 1;
    while (this.model.decks[candidateRel]) {
      candidateRel = folderRel
        ? `${folderRel}/${cleanTitle}-${counter}.json`
        : `${cleanTitle}-${counter}.json`;
      counter += 1;
    }

    const deck = this._writeDeckInternal(candidateRel, {
      title: String(title || cleanTitle).trim(),
      description,
      cards,
    });
    return { path: candidateRel, ...deck };
  }

  createTemplateFileInFolder(folderPath, fileName) {
    const cleanName = sanitizeSegment(fileName) || 'Vorlage-Fragen';
    return this.createDeck(
      folderPath,
      cleanName,
      'Erzeugt aus der Eingabe-Vorlage – passe die Fragen direkt an oder füge neue hinzu.',
      JSON_TEMPLATE.cards
    );
  }

  importToFolder(folderPath, filename, content, targetDeckPath = '') {
    const parsed = parseCardsFromContent(filename, content);
    if (targetDeckPath) {
      const cleanTarget = cleanRelPath(targetDeckPath);
      const existing = this.model.decks[cleanTarget];
      if (!existing) throw new Error('Ziel-Kartenset nicht gefunden.');
      const merged = this._writeDeckInternal(cleanTarget, {
        ...existing,
        cards: [...existing.cards, ...parsed.cards],
      });
      return {
        path: cleanTarget,
        title: merged.title,
        importedCount: parsed.cards.length,
        totalCards: merged.cards.length,
      };
    }

    const created = this.createDeck(
      folderPath,
      parsed.title,
      parsed.description,
      parsed.cards
    );
    return {
      path: created.path,
      title: created.title,
      importedCount: parsed.cards.length,
      totalCards: created.cards.length,
    };
  }

  addCard(deckPath, rawCard) {
    const cleanRel = cleanRelPath(deckPath);
    const deck = this.model.decks[cleanRel];
    if (!deck) throw new Error('Kartenset nicht gefunden.');
    const card = normalizeCard(rawCard);
    this._writeDeckInternal(cleanRel, {
      ...deck,
      cards: [...deck.cards, card],
    });
    return card;
  }

  updateCard(deckPath, cardId, updates) {
    const cleanRel = cleanRelPath(deckPath);
    const deck = this.model.decks[cleanRel];
    if (!deck) throw new Error('Kartenset nicht gefunden.');
    const idx = deck.cards.findIndex((c) => c.id === cardId);
    if (idx === -1) throw new Error('Karte nicht gefunden.');
    const updated = normalizeCard({ ...deck.cards[idx], ...updates, id: cardId });
    const nextCards = [...deck.cards];
    nextCards[idx] = updated;
    this._writeDeckInternal(cleanRel, { ...deck, cards: nextCards });
    return updated;
  }

  deleteCard(deckPath, cardId) {
    const cleanRel = cleanRelPath(deckPath);
    const deck = this.model.decks[cleanRel];
    if (!deck) throw new Error('Kartenset nicht gefunden.');
    const nextCards = deck.cards.filter((c) => c.id !== cardId);
    if (nextCards.length === deck.cards.length) {
      throw new Error('Karte nicht gefunden.');
    }
    this._writeDeckInternal(cleanRel, { ...deck, cards: nextCards });
    return { deleted: cardId };
  }

  collectDeckPaths(scopePath = '') {
    const cleanScope = cleanRelPath(scopePath);
    const allPaths = Object.keys(this.model.decks).sort((a, b) => a.localeCompare(b, 'de'));
    if (!cleanScope) return allPaths;
    if (this.model.decks[cleanScope]) return [cleanScope];
    const prefix = `${cleanScope}/`;
    return allPaths.filter((p) => p.startsWith(prefix));
  }

  getStudyQueue({ scopePath = '', deckPaths = null, mode = 'due', tag = '', includeArchived = false } = {}) {
    const hasExplicitDeckPaths = Array.isArray(deckPaths) && deckPaths.length > 0;
    const cleanScope = cleanRelPath(scopePath);
    const isExplicitSingleDeck = Boolean(cleanScope && this.model.decks[cleanScope]);
    const resolvedDeckPaths = hasExplicitDeckPaths
      ? [...new Set(deckPaths.map((p) => cleanRelPath(p)).filter(Boolean))]
      : this.collectDeckPaths(scopePath);
    const progressMap = this.model.progress;
    const now = new Date();
    const queue = [];

    for (const dp of resolvedDeckPaths) {
      if (mode === 'due' && !includeArchived && !hasExplicitDeckPaths && !isExplicitSingleDeck && this.isPathArchived(dp)) {
        continue;
      }
      const deck = this.model.decks[dp];
      if (!deck) continue;
      for (const card of deck.cards) {
        if (tag && !card.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
          continue;
        }
        const progress = progressMap[card.id] || createDefaultProgress();
        const due = isCardDue(progress, now);

        if (mode === 'due' && !due) continue;
        if (mode === 'new' && progress.state !== 'new') continue;
        if (mode === 'starred' && !progress.starred) continue;

        queue.push({
          ...card,
          deckPath: dp,
          deckTitle: deck.title,
          progress,
          due,
          intervalPreview: previewIntervals(progress, now),
        });
      }
    }

    return queue;
  }

  searchCards(query = '', filter = 'all', scopePath = '') {
    const allCards = this.getStudyQueue({ scopePath, mode: 'all' });
    const q = String(query || '').trim().toLowerCase();

    return allCards.filter((card) => {
      if (filter === 'due' && !card.due) return false;
      if (filter === 'new' && card.progress.state !== 'new') return false;
      if (filter === 'starred' && !card.progress.starred) return false;
      if (
        filter === 'mastered' &&
        !(card.progress.state === 'review' && (card.progress.interval || 0) >= MASTERED_INTERVAL_DAYS)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        card.front.toLowerCase().includes(q) ||
        card.back.toLowerCase().includes(q) ||
        card.hint.toLowerCase().includes(q) ||
        card.explanation.toLowerCase().includes(q) ||
        card.deckTitle.toLowerCase().includes(q) ||
        card.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }

  recordReview(cardId, rating, now = new Date()) {
    const nextProgress = reviewCard(this.model.progress[cardId], rating, now);
    nextProgress.updatedAt = now.toISOString();
    this.pending.progressDirty[cardId] = nextProgress;

    const dayKey = now.toISOString().slice(0, 10);
    const delta = this.pending.statsDelta;
    delta.totalReviews = (delta.totalReviews || 0) + 1;
    delta.daily[dayKey] = (delta.daily[dayKey] || 0) + 1;
    const rKey = String(rating);
    delta.ratings[rKey] = (delta.ratings[rKey] || 0) + 1;

    this._commitLocalChange(true);

    return {
      cardId,
      progress: nextProgress,
      intervalPreview: previewIntervals(nextProgress, now),
      stats: this.getStatsSummary(now),
    };
  }

  toggleStar(cardId) {
    const current = this.model.progress[cardId] || createDefaultProgress();
    const next = {
      ...current,
      starred: !current.starred,
      updatedAt: new Date().toISOString(),
    };
    this.pending.progressDirty[cardId] = next;
    this._commitLocalChange(true);
    return { cardId, starred: next.starred };
  }

  resetProgress({ scope = 'all', cardId = '', targetPath = '' } = {}, now = new Date()) {
    const nowIso = now.toISOString();
    const makeResetEntry = (id) => {
      const prev = this.model.progress[id];
      return {
        ...createDefaultProgress(),
        starred: Boolean(prev?.starred),
        updatedAt: nowIso,
      };
    };

    if (scope === 'card' && cardId) {
      this.pending.progressDirty[cardId] = makeResetEntry(cardId);
      this._commitLocalChange(true);
      return { resetCount: 1 };
    }

    if (scope === 'all' || ((scope === 'deck' || scope === 'folder') && targetPath !== undefined)) {
      const deckPaths = this.collectDeckPaths(scope === 'all' ? '' : targetPath);
      const cardIds = new Set();
      for (const dp of deckPaths) {
        const deck = this.model.decks[dp];
        if (!deck) continue;
        for (const c of deck.cards) cardIds.add(c.id);
      }
      if (scope === 'all') {
        for (const id of Object.keys(this.model.progress)) {
          cardIds.add(id);
        }
      }
      for (const id of cardIds) {
        this.pending.progressDirty[id] = makeResetEntry(id);
      }
      this._commitLocalChange(true);
      return { resetCount: cardIds.size };
    }

    throw new Error('Ungültiger Reset-Bereich.');
  }

  computeStreak(dailyMap, now = new Date()) {
    let streak = 0;
    const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const todayKey = cursor.toISOString().slice(0, 10);
    if (!dailyMap[todayKey]) {
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    while (true) {
      const key = cursor.toISOString().slice(0, 10);
      if (dailyMap[key] > 0) {
        streak += 1;
        cursor.setUTCDate(cursor.getUTCDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  getStatsSummary(now = new Date()) {
    const stats = this.model.stats;
    const todayKey = now.toISOString().slice(0, 10);
    const tree = this.getTree();

    const last7Days = [];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
      const key = d.toISOString().slice(0, 10);
      last7Days.push({ date: key, count: stats.daily[key] || 0 });
    }

    return {
      totalReviews: stats.totalReviews,
      todayReviews: stats.daily[todayKey] || 0,
      streak: this.computeStreak(stats.daily, now),
      ratings: stats.ratings,
      last7Days,
      summary: tree.summary,
    };
  }

  exportBackup() {
    const decks = {};
    for (const [dp, deck] of Object.entries(this.model.decks)) {
      decks[dp] = {
        title: deck.title,
        description: deck.description,
        cards: deck.cards,
      };
    }
    return {
      exportedAt: new Date().toISOString(),
      version: 1,
      decks,
      progress: this.model.progress,
      stats: this.model.stats,
      settings: {
        archived: [...(this.model.archived || [])].sort(),
      },
    };
  }

  importBackup(backup) {
    if (!backup || typeof backup !== 'object' || !backup.decks) {
      throw new Error('Ungültige Backup-Datei.');
    }
    let restoredDecks = 0;
    for (const [relPath, deck] of Object.entries(backup.decks)) {
      const cleanRel = cleanRelPath(relPath);
      if (!cleanRel) continue;
      const normalized = {
        title: String(deck.title || cleanRel.split('/').pop().replace(/\.json$/i, '')).trim(),
        description: String(deck.description || '').trim(),
        cards: (deck.cards || []).map(normalizeCard),
      };
      this._queueWrite(`themen/${cleanRel}`, JSON.stringify(normalized, null, 2));
      restoredDecks += 1;
    }
    if (backup.progress && typeof backup.progress === 'object') {
      const nowIso = new Date().toISOString();
      for (const [cardId, prog] of Object.entries(backup.progress)) {
        this.pending.progressDirty[cardId] = {
          ...createDefaultProgress(),
          ...prog,
          updatedAt: prog?.updatedAt || nowIso,
        };
      }
    }
    if (backup.stats && typeof backup.stats === 'object') {
      this._queueWrite('data/stats.json', JSON.stringify(backup.stats, null, 2));
    }
    if (backup.settings && Array.isArray(backup.settings.archived)) {
      this._queueWrite(
        'data/settings.json',
        JSON.stringify({ archived: [...new Set(backup.settings.archived)].sort() }, null, 2)
      );
    }
    this._commitLocalChange(true);
    return { restoredDecks };
  }
}
