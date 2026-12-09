import { getTemplatesPayload } from './templates.js';

export function createApi(store) {
  return async function api(url, options = {}) {
    const parsed = new URL(url, 'http://local.app');
    const pathname = decodeURIComponent(parsed.pathname);
    const method = String(options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};

    if (method === 'GET' && pathname === '/api/health') {
      return { ok: true };
    }

    if (method === 'GET' && pathname === '/api/tree') {
      return store.getTree();
    }

    if (method === 'GET' && pathname === '/api/stats') {
      return store.getStatsSummary();
    }

    if (method === 'GET' && pathname === '/api/templates') {
      return getTemplatesPayload();
    }

    if (method === 'POST' && pathname === '/api/folders') {
      return store.createFolder(body.path);
    }

    if (method === 'PATCH' && pathname === '/api/entries/rename') {
      return store.renameEntry(body.path, body.newName);
    }

    if (method === 'DELETE' && pathname === '/api/entries') {
      const targetPath = parsed.searchParams.get('path') || '';
      return store.deleteEntry(targetPath);
    }

    if (method === 'GET' && pathname === '/api/decks') {
      const deckPath = parsed.searchParams.get('path') || '';
      return store.getDeck(deckPath);
    }

    if (method === 'POST' && pathname === '/api/decks') {
      return store.createDeck(
        body.folderPath || '',
        body.title,
        body.description || '',
        body.cards || []
      );
    }

    if (method === 'POST' && pathname === '/api/decks/from-template') {
      return store.createTemplateFileInFolder(
        body.folderPath || '',
        body.fileName || 'Vorlage-Fragen'
      );
    }

    if (method === 'POST' && pathname === '/api/decks/move') {
      return store.moveDecksToFolder(body.deckPaths, body.targetFolder);
    }

    if (method === 'POST' && pathname === '/api/upload') {
      return store.importToFolder(
        body.folderPath || '',
        body.filename || 'import.txt',
        body.content || '',
        body.targetDeckPath || ''
      );
    }

    if (method === 'POST' && pathname === '/api/cards') {
      return store.addCard(body.deckPath, body.card);
    }

    if (method === 'PATCH' && pathname === '/api/cards') {
      return store.updateCard(body.deckPath, body.cardId, body.updates || {});
    }

    if (method === 'DELETE' && pathname === '/api/cards') {
      const deckPath = parsed.searchParams.get('deckPath') || '';
      const cardId = parsed.searchParams.get('cardId') || '';
      return store.deleteCard(deckPath, cardId);
    }

    if (method === 'GET' && pathname === '/api/study') {
      const scopePath = parsed.searchParams.get('scopePath') || '';
      const mode = parsed.searchParams.get('mode') || 'due';
      const tag = parsed.searchParams.get('tag') || '';
      const deckPathsRaw = parsed.searchParams.get('deckPaths');
      let deckPaths = null;
      if (deckPathsRaw) {
        const parsedPaths = JSON.parse(deckPathsRaw);
        if (Array.isArray(parsedPaths)) deckPaths = parsedPaths;
      }
      return { cards: store.getStudyQueue({ scopePath, deckPaths, mode, tag }) };
    }

    if (method === 'GET' && pathname === '/api/search') {
      const q = parsed.searchParams.get('q') || '';
      const filter = parsed.searchParams.get('filter') || 'all';
      const scopePath = parsed.searchParams.get('scopePath') || '';
      return { cards: store.searchCards(q, filter, scopePath) };
    }

    if (method === 'POST' && pathname === '/api/review') {
      return store.recordReview(body.cardId, body.rating);
    }

    if (method === 'POST' && pathname === '/api/cards/star') {
      return store.toggleStar(body.cardId);
    }

    if (method === 'POST' && pathname === '/api/archive') {
      return store.toggleArchive(body.path, body.archived ?? null);
    }

    if (method === 'POST' && pathname === '/api/progress/reset') {
      return store.resetProgress(body);
    }

    if (method === 'GET' && pathname === '/api/backup') {
      return store.exportBackup();
    }

    if (method === 'POST' && pathname === '/api/backup') {
      return store.importBackup(body);
    }

    throw new Error(`Unbekannter API-Endpunkt: ${method} ${pathname}`);
  };
}
