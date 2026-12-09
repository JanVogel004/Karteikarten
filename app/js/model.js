import { normalizeCard } from './parser.js';

export function emptyPending() {
  return {
    fileWrites: {},
    fileDeletes: [],
    progressDirty: {},
    statsDelta: { totalReviews: 0, daily: {}, ratings: {} },
  };
}

export function isStatsDeltaEmpty(delta) {
  if (!delta) return true;
  if ((delta.totalReviews || 0) > 0) return false;
  if (Object.keys(delta.daily || {}).length > 0) return false;
  if (Object.keys(delta.ratings || {}).length > 0) return false;
  return true;
}

export function isPendingEmpty(p) {
  if (!p) return true;
  if (Object.keys(p.fileWrites || {}).length > 0) return false;
  if ((p.fileDeletes || []).length > 0) return false;
  if (Object.keys(p.progressDirty || {}).length > 0) return false;
  return isStatsDeltaEmpty(p.statsDelta);
}

export function mergeProgress(remoteProg, dirty) {
  const merged = { ...(remoteProg && typeof remoteProg === 'object' ? remoteProg : {}) };
  for (const [cardId, dirtyEntry] of Object.entries(dirty || {})) {
    const remoteEntry = merged[cardId];
    if (!remoteEntry || (dirtyEntry.updatedAt || '') >= (remoteEntry.updatedAt || '')) {
      merged[cardId] = dirtyEntry;
    }
  }
  return merged;
}

export function defaultStats() {
  return {
    totalReviews: 0,
    daily: {},
    ratings: { 1: 0, 2: 0, 3: 0, 4: 0 },
  };
}

export function parseStatsJson(text) {
  try {
    const parsed = text ? JSON.parse(text) : {};
    return {
      totalReviews: Number(parsed?.totalReviews || 0),
      daily: { ...(parsed?.daily || {}) },
      ratings: { 1: 0, 2: 0, 3: 0, 4: 0, ...(parsed?.ratings || {}) },
    };
  } catch {
    return defaultStats();
  }
}

export function parseProgressJson(text) {
  try {
    const parsed = text ? JSON.parse(text) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function parseSettingsJson(text) {
  try {
    const parsed = text ? JSON.parse(text) : {};
    const rawArr = Array.isArray(parsed?.archived) ? parsed.archived : [];
    const archived = [
      ...new Set(
        rawArr
          .map((p) => String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
          .filter(Boolean)
      ),
    ].sort();
    return { archived };
  } catch {
    return { archived: [] };
  }
}

export function addStats(remoteStats, delta) {
  const base = {
    totalReviews: Number(remoteStats?.totalReviews || 0),
    daily: { ...(remoteStats?.daily || {}) },
    ratings: { 1: 0, 2: 0, 3: 0, 4: 0, ...(remoteStats?.ratings || {}) },
  };
  if (!delta) return base;

  base.totalReviews += Number(delta.totalReviews || 0);
  for (const [day, count] of Object.entries(delta.daily || {})) {
    base.daily[day] = (base.daily[day] || 0) + Number(count || 0);
  }
  for (const [rating, count] of Object.entries(delta.ratings || {})) {
    base.ratings[rating] = (base.ratings[rating] || 0) + Number(count || 0);
  }
  return base;
}

export function applyPending(remoteFiles, pending) {
  const files = { ...(remoteFiles || {}) };
  if (!pending) return files;

  for (const [p, content] of Object.entries(pending.fileWrites || {})) {
    files[p] = content;
  }
  for (const p of pending.fileDeletes || []) {
    delete files[p];
  }

  if (Object.keys(pending.progressDirty || {}).length > 0) {
    const remoteProg = parseProgressJson(files['data/progress.json']);
    files['data/progress.json'] = JSON.stringify(mergeProgress(remoteProg, pending.progressDirty), null, 2);
  }

  if (!isStatsDeltaEmpty(pending.statsDelta)) {
    const remoteStats = parseStatsJson(files['data/stats.json']);
    files['data/stats.json'] = JSON.stringify(addStats(remoteStats, pending.statsDelta), null, 2);
  }

  return files;
}

function addFolderPrefixes(foldersSet, relPath) {
  const parts = relPath.split('/').filter(Boolean);
  // Letzter Teil ist der Dateiname (.json oder .gitkeep); alle Präfixe davor sind Ordner
  for (let i = 1; i < parts.length; i += 1) {
    foldersSet.add(parts.slice(0, i).join('/'));
  }
}

export function buildModel(files) {
  const decks = {};
  const folders = new Set();

  for (const [repoPath, content] of Object.entries(files || {})) {
    if (!repoPath.startsWith('themen/')) continue;
    const relPath = repoPath.slice('themen/'.length);
    if (!relPath) continue;

    const segments = relPath.split('/');
    if (segments.some((s) => s.startsWith('.') && s !== '.gitkeep')) continue;

    addFolderPrefixes(folders, relPath);

    if (relPath.toLowerCase().endsWith('.json')) {
      try {
        const parsed = JSON.parse(content);
        const rawCards = Array.isArray(parsed) ? parsed : parsed.cards || [];
        let missingIds = false;
        const cards = rawCards.map((c) => {
          if (!c || !c.id) missingIds = true;
          return normalizeCard(c);
        });
        const baseFile = segments[segments.length - 1].replace(/\.json$/i, '');
        decks[relPath] = {
          title: String((!Array.isArray(parsed) && parsed.title) || baseFile),
          description: String((!Array.isArray(parsed) && parsed.description) || ''),
          cards,
          _missingIds: missingIds,
        };
      } catch {
        // Defekte JSON-Dateien überspringen
      }
    }
  }

  const progress = parseProgressJson(files?.['data/progress.json']);
  const stats = parseStatsJson(files?.['data/stats.json']);
  const settings = parseSettingsJson(files?.['data/settings.json']);

  return { decks, folders, progress, stats, archived: new Set(settings.archived) };
}
