import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DataStore } from '../app/js/store.js';
import { GitHubBackend } from '../app/js/backends/github.js';
import { SyncManager } from '../app/js/sync.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function sha1(text) {
  return createHash('sha1').update(text, 'utf8').digest('hex');
}

function createFakeGitHubServer(initialFiles = null) {
  const blobs = new Map();
  const trees = new Map();
  const commits = new Map();
  let headSha = null;
  let commitSeq = 0;
  let forceAuthError = false;

  function makeCommit(filesMap, message, parentSha = null) {
    commitSeq += 1;
    const treeEntries = [];
    for (const [p, content] of Object.entries(filesMap)) {
      const bSha = sha1(`blob:${p}:${content}`);
      blobs.set(bSha, Buffer.from(content, 'utf8').toString('base64'));
      treeEntries.push({ path: p, mode: '100644', type: 'blob', sha: bSha });
    }
    const tSha = sha1(`tree:${commitSeq}:${JSON.stringify(treeEntries)}`);
    trees.set(tSha, treeEntries);

    const cSha = sha1(`commit:${commitSeq}:${tSha}:${message}`);
    commits.set(cSha, { sha: cSha, tree: { sha: tSha }, message, parents: parentSha ? [parentSha] : [] });
    headSha = cSha;
    return { commitSha: cSha, treeSha: tSha, filesMap: { ...filesMap } };
  }

  let currentFiles = {};
  if (initialFiles) {
    currentFiles = { ...initialFiles };
    makeCommit(currentFiles, 'Initial');
  }

  const jsonRes = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  });

  const fetchImpl = async (url, options = {}) => {
    if (forceAuthError) {
      return jsonRes(401, { message: 'Bad credentials' });
    }

    const u = new URL(url);
    const sub = u.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '');
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};

    if (method === 'GET' && sub === '') {
      return jsonRes(200, { private: true, full_name: 'JanVogel004/Karteikarten_daten' });
    }

    if (method === 'GET' && sub.startsWith('/git/ref/heads/')) {
      if (!headSha) return jsonRes(409, { message: 'Git Repository is empty.' });
      return jsonRes(200, { object: { sha: headSha } });
    }

    if (method === 'GET' && sub.startsWith('/git/commits/')) {
      const cSha = sub.split('/').pop();
      const c = commits.get(cSha);
      return c ? jsonRes(200, c) : jsonRes(404, { message: 'Not Found' });
    }

    if (method === 'GET' && sub.startsWith('/git/trees/')) {
      const tSha = sub.split('/').pop();
      const entries = trees.get(tSha);
      return entries ? jsonRes(200, { sha: tSha, tree: entries }) : jsonRes(404, { message: 'Not Found' });
    }

    if (method === 'GET' && sub.startsWith('/git/blobs/')) {
      const bSha = sub.split('/').pop();
      const b64 = blobs.get(bSha);
      return b64 !== undefined
        ? jsonRes(200, { encoding: 'base64', content: b64 })
        : jsonRes(404, { message: 'Not Found' });
    }

    if (method === 'PUT' && sub.startsWith('/contents/')) {
      const filePath = sub.slice('/contents/'.length);
      const text = Buffer.from(body.content || '', 'base64').toString('utf8');
      currentFiles[filePath] = text;
      const res = makeCommit(currentFiles, body.message || 'Init');
      return jsonRes(201, { commit: { sha: res.commitSha } });
    }

    if (method === 'POST' && sub === '/git/trees') {
      const baseEntries = trees.get(body.base_tree) || [];
      const nextMap = {};
      for (const e of baseEntries) {
        nextMap[e.path] = Buffer.from(blobs.get(e.sha), 'base64').toString('utf8');
      }
      for (const entry of body.tree || []) {
        if (entry.sha === null) {
          delete nextMap[entry.path];
        } else {
          nextMap[entry.path] = entry.content;
        }
      }
      const nextEntries = [];
      for (const [p, content] of Object.entries(nextMap)) {
        const bSha = sha1(`blob:${p}:${content}`);
        blobs.set(bSha, Buffer.from(content, 'utf8').toString('base64'));
        nextEntries.push({ path: p, mode: '100644', type: 'blob', sha: bSha });
      }
      const tSha = sha1(`tree:staged:${Date.now()}:${Math.random()}`);
      trees.set(tSha, nextEntries);
      return jsonRes(201, { sha: tSha });
    }

    if (method === 'POST' && sub === '/git/commits') {
      commitSeq += 1;
      const cSha = sha1(`commit:${commitSeq}:${body.tree}:${body.message}`);
      commits.set(cSha, { sha: cSha, tree: { sha: body.tree }, message: body.message, parents: body.parents || [] });
      return jsonRes(201, { sha: cSha });
    }

    if (method === 'PATCH' && sub.startsWith('/git/refs/heads/')) {
      const c = commits.get(body.sha);
      if (!c) return jsonRes(404, { message: 'Commit not found' });
      const parentSha = c.parents?.[0] || null;
      if (parentSha !== headSha) {
        return jsonRes(422, { message: 'Update is not a fast forward' });
      }
      headSha = c.sha;
      const entries = trees.get(c.tree.sha) || [];
      const nextFiles = {};
      for (const e of entries) {
        nextFiles[e.path] = Buffer.from(blobs.get(e.sha), 'base64').toString('utf8');
      }
      currentFiles = nextFiles;
      return jsonRes(200, { object: { sha: headSha } });
    }

    return jsonRes(404, { message: `Unhandled: ${method} ${sub}` });
  };

  return {
    fetchImpl,
    getFiles: () => ({ ...currentFiles }),
    getCommitCount: () => commits.size,
    setAuthError: (flag) => {
      forceAuthError = flag;
    },
  };
}

test('Sync: Umlaute (Übung, ß) werden korrekt Base64-dekodiert und geladen', async () => {
  const srv = createFakeGitHubServer({
    'themen/Deutsch/Übung.json': JSON.stringify({
      title: 'Große Übung',
      cards: [{ id: 'u1', front: 'Straße mit ß?', back: 'Ja, Grüße!' }],
    }),
  });
  const backend = new GitHubBackend({ token: 't', owner: 'JanVogel004', repo: 'Karteikarten_daten', fetchImpl: srv.fetchImpl });
  const store = new DataStore(backend, createMemoryStorage(), 'sync1');
  const sync = new SyncManager(store, backend, { debounceMs: 50 });

  await sync.sync();
  const deck = store.getDeck('Deutsch/Übung.json');
  assert.equal(deck.title, 'Große Übung');
  assert.equal(deck.cards[0].back, 'Ja, Grüße!');
});

test('Sync: Mehrere Änderungen erzeugen genau EINEN Commit und Löschung entfernt Datei', async () => {
  const srv = createFakeGitHubServer({
    'themen/Alt/Altset.json': JSON.stringify({ title: 'Alt', cards: [{ id: 'a1', front: 'F', back: 'A' }] }),
    'data/progress.json': '{}',
    'data/stats.json': '{"totalReviews":0,"daily":{},"ratings":{"1":0,"2":0,"3":0,"4":0}}',
  });
  const backend = new GitHubBackend({ token: 't', owner: 'JanVogel004', repo: 'Karteikarten_daten', fetchImpl: srv.fetchImpl });
  const store = new DataStore(backend, createMemoryStorage(), 'sync2');
  const sync = new SyncManager(store, backend, { debounceMs: 50 });

  await sync.sync();
  const initialCommits = srv.getCommitCount();

  // Mehrere lokale Änderungen gleichzeitig
  store.createFolder('Neu');
  const created = store.createDeck('Neu', 'Neuset', '', [{ id: 'n1', front: 'Frage', back: 'Antwort' }]);
  store.recordReview('n1', 3);
  store.deleteEntry('Alt/Altset.json');

  const res = await sync.sync();
  assert.equal(res.committed, true);
  assert.equal(srv.getCommitCount(), initialCommits + 1);

  const remoteFiles = srv.getFiles();
  assert.equal(remoteFiles['themen/Alt/Altset.json'], undefined);
  assert.ok(remoteFiles[`themen/${created.path}`]);
  assert.ok(remoteFiles['themen/Neu/.gitkeep'] !== undefined);
  assert.equal(JSON.parse(remoteFiles['data/stats.json']).totalReviews, 1);
});

test('Sync: Konfliktfall (422) zwischen Gerät A und Gerät B führt Stände und Stats zusammen', async () => {
  const baseDeck = JSON.stringify({
    title: 'Konflikt',
    cards: [
      { id: 'card-x', front: 'Frage X', back: 'Antwort X' },
      { id: 'card-y', front: 'Frage Y', back: 'Antwort Y' },
    ],
  });
  const srv = createFakeGitHubServer({
    'themen/Test/Konflikt.json': baseDeck,
    'data/progress.json': '{}',
    'data/stats.json': '{"totalReviews":0,"daily":{},"ratings":{"1":0,"2":0,"3":0,"4":0}}',
  });

  const backendA = new GitHubBackend({ token: 't', owner: 'JanVogel004', repo: 'Karteikarten_daten', fetchImpl: srv.fetchImpl });
  const backendB = new GitHubBackend({ token: 't', owner: 'JanVogel004', repo: 'Karteikarten_daten', fetchImpl: srv.fetchImpl });

  const storeA = new DataStore(backendA, createMemoryStorage(), 'devA');
  const storeB = new DataStore(backendB, createMemoryStorage(), 'devB');
  const syncA = new SyncManager(storeA, backendA, { debounceMs: 50 });
  const syncB = new SyncManager(storeB, backendB, { debounceMs: 50 });

  // Beide Geräte laden initial denselben Stand
  await syncA.sync();
  await syncB.sync();

  // Gerät B lernt Karte X und synct zuerst
  storeB.recordReview('card-x', 3, new Date('2026-12-09T10:00:00.000Z'));
  await syncB.sync();

  // Gerät A hat noch den alten remote.commitSha im Speicher und lernt Karte Y
  // Trick: beim 1. Versuch kennt storeA noch den veralteten headSha in storeA.remote,
  // damit GitHub PATCH mit 422 ablehnt -> SyncManager holt neu & merged!
  // Dafür simulieren wir ein direktes commit mit veraltetem head durch kurzes Überschreiben von loadRemote:
  let loadCalls = 0;
  let patchCalls = 0;
  const origFetch = srv.fetchImpl;
  const backendA2 = new GitHubBackend({
    token: 't',
    owner: 'JanVogel004',
    repo: 'Karteikarten_daten',
    fetchImpl: async (url, opts) => {
      if ((opts?.method || 'GET').toUpperCase() === 'PATCH') patchCalls += 1;
      return origFetch(url, opts);
    },
  });
  syncA.backend = backendA2;

  const origLoadRemote = backendA2.loadRemote.bind(backendA2);
  const staleRemote = { ...storeA.remote };
  backendA2.loadRemote = async (prev) => {
    loadCalls += 1;
    if (loadCalls === 1) return staleRemote;
    return origLoadRemote(prev);
  };

  storeA.recordReview('card-y', 4, new Date('2026-12-09T10:05:00.000Z'));
  const resA = await syncA.sync();
  assert.equal(resA.synced, true);
  assert.equal(patchCalls, 2); // 1. Versuch 422, 2. Versuch 200
  assert.equal(loadCalls, 3);  // 1. Stale, 2. Retry-Reload, 3. Post-Commit-Reload

  const remoteFiles = srv.getFiles();
  const finalProg = JSON.parse(remoteFiles['data/progress.json']);
  const finalStats = JSON.parse(remoteFiles['data/stats.json']);

  assert.ok(finalProg['card-x']);
  assert.ok(finalProg['card-y']);
  assert.equal(finalStats.totalReviews, 2);
});

test('Sync: Leeres Repo (409 auf Ref) wird per PUT contents initialisiert und synct erfolgreich', async () => {
  const srv = createFakeGitHubServer(null); // komplett leeres Repo
  const backend = new GitHubBackend({ token: 't', owner: 'JanVogel004', repo: 'Karteikarten_daten', fetchImpl: srv.fetchImpl });
  const store = new DataStore(backend, createMemoryStorage(), 'empty');
  const sync = new SyncManager(store, backend, { debounceMs: 50 });

  await sync.sync();
  store.createDeck('', 'Erstes Set', '', [{ id: 'e1', front: 'Hallo', back: 'Welt' }]);
  const res = await sync.sync();

  assert.equal(res.synced, true);
  assert.equal(res.committed, true);
  const remoteFiles = srv.getFiles();
  assert.ok(remoteFiles['README.md']);
  assert.ok(remoteFiles['themen/Erstes Set.json']);
});

test('Sync: 401 Fehler setzt Status error mit "Token ungültig oder abgelaufen"', async () => {
  const srv = createFakeGitHubServer({ 'data/progress.json': '{}' });
  srv.setAuthError(true);

  let lastStatus = null;
  const backend = new GitHubBackend({ token: 'bad', owner: 'JanVogel004', repo: 'Karteikarten_daten', fetchImpl: srv.fetchImpl });
  const store = new DataStore(backend, createMemoryStorage(), 'authfail');
  const sync = new SyncManager(store, backend, {
    debounceMs: 50,
    onStatus: (s) => {
      lastStatus = s;
    },
  });

  const res = await sync.sync();
  assert.equal(res.synced, false);
  assert.equal(lastStatus.state, 'error');
  assert.equal(lastStatus.message, 'Token ungültig oder abgelaufen');
});
