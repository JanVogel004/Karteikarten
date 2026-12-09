import test from 'node:test';
import assert from 'node:assert/strict';
import { DataStore } from '../app/js/store.js';
import { LocalBackend } from '../app/js/backends/local.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('Store: Ordner anlegen, Vorlage erzeugen, CSV-Upload, Review & Neustart-Persistenz', async () => {
  const storage = createMemoryStorage();
  const backend = new LocalBackend(storage);
  const store = new DataStore(backend, storage, 'test');
  store.applyRemote(await backend.loadRemote());

  // 1. Themen-Ordner inkl. Unterordner anlegen (.gitkeep in pending)
  const folder = store.createFolder('Informatik/Algorithmen');
  assert.equal(folder.path, 'Informatik/Algorithmen');
  assert.equal(store.pending.fileWrites['themen/Informatik/Algorithmen/.gitkeep'], '');

  // 2. Vorlage-Datei im Ordner erzeugen
  const tplDeck = store.createTemplateFileInFolder('Informatik/Algorithmen', 'Sortierverfahren');
  assert.ok(tplDeck.cards.length >= 3);

  // 3. CSV-Datei in Ordner hochladen
  const imported = store.importToFolder(
    'Informatik/Algorithmen',
    'komplexitaet.csv',
    'Frage;Antwort\n"Quicksort Average Case?";"O(n log n)"'
  );
  assert.equal(imported.importedCount, 1);

  // 4. Review & Favorit setzen
  const queue = store.getStudyQueue({ scopePath: 'Informatik', mode: 'due' });
  assert.ok(queue.length >= 4);

  const firstCard = queue[0];
  store.recordReview(firstCard.id, 3);
  store.toggleStar(firstCard.id);

  // 5. Neue DataStore-Instanz überlebt Neustart aus Storage-Cache
  const storeReloaded = new DataStore(backend, storage, 'test');
  storeReloaded.loadFromCache();
  const reloadedDeck = storeReloaded.getDeck(firstCard.deckPath);
  const reloadedCard = reloadedDeck.cards.find((c) => c.id === firstCard.id);

  assert.equal(reloadedCard.progress.state, 'review');
  assert.equal(reloadedCard.progress.interval, 1);
  assert.equal(reloadedCard.progress.starred, true);
  assert.ok(storeReloaded.hasPendingChanges());

  const stats = storeReloaded.getStatsSummary();
  assert.equal(stats.totalReviews, 1);
  assert.equal(stats.streak, 1);
});

test('Store: Ordner umbenennen, löschen und Reset mit updatedAt', async () => {
  const storage = createMemoryStorage();
  const backend = new LocalBackend(storage);
  const store = new DataStore(backend, storage, 'test');
  store.applyRemote(await backend.loadRemote());

  store.createFolder('Physik/Optik');
  const deck = store.createDeck('Physik/Optik', 'Linsen', '', [{ front: 'F?', back: 'A!' }]);
  const cardId = deck.cards[0].id;

  store.recordReview(cardId, 3);
  store.toggleStar(cardId);

  // Ordner umbenennen
  const renamed = store.renameEntry('Physik/Optik', 'Wellenoptik');
  assert.equal(renamed.newPath, 'Physik/Wellenoptik');
  assert.ok(store.getDeck('Physik/Wellenoptik/Linsen.json'));
  assert.throws(() => store.getDeck('Physik/Optik/Linsen.json'));

  // Reset schreibt state: 'new' mit updatedAt statt zu löschen, und behält Favorit
  const beforeReset = Date.now();
  store.resetProgress({ scope: 'folder', targetPath: 'Physik/Wellenoptik' });
  const resetEntry = store.pending.progressDirty[cardId];
  assert.equal(resetEntry.state, 'new');
  assert.equal(resetEntry.starred, true);
  assert.ok(Date.parse(resetEntry.updatedAt) >= beforeReset - 1000);

  // Ordner löschen entfernt alle Dateien darunter
  store.deleteEntry('Physik/Wellenoptik');
  assert.throws(() => store.getDeck('Physik/Wellenoptik/Linsen.json'));
});

test('Store: Path-Traversal mit .. wird blockiert', () => {
  const storage = createMemoryStorage();
  const backend = new LocalBackend(storage);
  const store = new DataStore(backend, storage, 'test');
  assert.throws(() => store.createFolder('../../etc/passwd'));
  assert.throws(() => store.getDeck('../secret.json'));
});

test('Store: getStudyQueue mit deckPaths liefert nur Karten der ausgewählten Stapel', async () => {
  const storage = createMemoryStorage();
  const backend = new LocalBackend(storage);
  const store = new DataStore(backend, storage, 'test');
  store.applyRemote(await backend.loadRemote());

  store.createFolder('EV und E Storages');
  const deck1 = store.createDeck('EV und E Storages', 'Grundlagen', '', [
    { id: 'c1', front: 'Frage 1', back: 'Antwort 1' },
    { id: 'c2', front: 'Frage 2', back: 'Antwort 2' },
  ]);
  const deck2 = store.createDeck('EV und E Storages', 'Batterien', '', [
    { id: 'c3', front: 'Frage 3', back: 'Antwort 3' },
  ]);
  const deck3 = store.createDeck('EV und E Storages', 'Wirtschaftlichkeit', '', [
    { id: 'c4', front: 'Frage 4', back: 'Antwort 4' },
  ]);

  const queue = store.getStudyQueue({ deckPaths: [deck1.path, deck2.path], mode: 'all' });
  const ids = queue.map((c) => c.id);
  assert.deepEqual(ids, ['c1', 'c2', 'c3']);
  assert.equal(ids.includes(deck3.cards[0].id), false);
});

test('Store: Alt/Pausiert blendet einzelne Sets und ganze Ordner aus Fälligkeiten aus', async () => {
  const storage = createMemoryStorage();
  const backend = new LocalBackend(storage);
  const store = new DataStore(backend, storage, 'test');
  store.applyRemote(await backend.loadRemote());

  // Ausgangslage: 4 Karten aus Willkommen.json
  const initialTree = store.getTree();
  const baseDue = initialTree.summary.due;
  assert.equal(baseDue, 4);

  store.createFolder('EV/English');
  const deckA = store.createDeck('EV', 'Deutsch', '', [
    { id: 'd1', front: 'D1', back: 'A1' },
    { id: 'd2', front: 'D2', back: 'A2' },
  ]);
  const deckB = store.createDeck('EV/English', 'Altklausur', '', [
    { id: 'e1', front: 'E1', back: 'A1' },
    { id: 'e2', front: 'E2', back: 'A2' },
    { id: 'e3', front: 'E3', back: 'A3' },
  ]);

  assert.equal(store.getTree().summary.due, baseDue + 5);

  // 1. Einzelnes Set pausieren
  store.toggleArchive(deckA.path, true);
  assert.equal(store.getTree().summary.due, baseDue + 3);
  const globalDue1 = store.getStudyQueue({ mode: 'due' }).map((c) => c.id);
  assert.equal(globalDue1.includes('d1'), false);
  assert.equal(globalDue1.includes('e1'), true);

  // Direkter Aufruf des einzelnen Sets oder mode: 'all' funktioniert weiterhin
  assert.equal(store.getStudyQueue({ scopePath: deckA.path, mode: 'due' }).length, 2);
  assert.equal(store.getStudyQueue({ scopePath: 'EV', mode: 'all' }).length, 5);

  // 2. Ganzen Ordner EV/English pausieren (vererbt an deckB)
  store.toggleArchive('EV/English', true);
  assert.equal(store.getTree().summary.due, baseDue);
  const evDue = store.getStudyQueue({ scopePath: 'EV', mode: 'due' });
  assert.equal(evDue.length, 0);

  // 3. Wieder aktivieren stellt Fälligkeiten wieder her
  store.toggleArchive(deckA.path, false);
  store.toggleArchive('EV/English', false);
  assert.equal(store.getTree().summary.due, baseDue + 5);
  assert.equal(store.getStudyQueue({ scopePath: 'EV', mode: 'due' }).length, 5);
  assert.equal(store.isPathArchived(deckB.path), false);
});

test('Store: moveDecksToFolder verschiebt mehrere Stapel in neuen Ordner und behält Lernstände & Archiv-Status', async () => {
  const storage = createMemoryStorage();
  const backend = new LocalBackend(storage);
  const store = new DataStore(backend, storage, 'test');
  store.applyRemote(await backend.loadRemote());

  store.createFolder('EV und E Storages');
  const d1 = store.createDeck('EV und E Storages', 'Stapel 1', '', [
    { id: 'm1', front: 'Frage 1', back: 'Antwort 1' },
  ]);
  const d2 = store.createDeck('EV und E Storages', 'Stapel 2', '', [
    { id: 'm2', front: 'Frage 2', back: 'Antwort 2' },
  ]);

  store.recordReview('m1', 3);
  store.toggleArchive(d2.path, true);

  const res = store.moveDecksToFolder([d1.path, d2.path], 'EV und E Storages/Deutsch');
  assert.equal(res.targetFolder, 'EV und E Storages/Deutsch');
  assert.equal(res.movedCount, 2);

  // Alte Pfade existieren nicht mehr
  assert.throws(() => store.getDeck(d1.path));
  assert.throws(() => store.getDeck(d2.path));

  // Neue Pfade enthalten Karten & behalten Lernstand und Archiv-Status
  const moved1 = store.getDeck('EV und E Storages/Deutsch/Stapel 1.json');
  const moved2 = store.getDeck('EV und E Storages/Deutsch/Stapel 2.json');
  assert.equal(moved1.cards[0].progress.state, 'review');
  assert.equal(moved2.archived, true);
});

test('Store: computeDeckSummary & Ordner-Rollup zählen mastered, good, inProgress und newCount exakt', async () => {
  const storage = createMemoryStorage();
  const backend = new LocalBackend(storage);
  const store = new DataStore(backend, storage, 'test');
  store.applyRemote(await backend.loadRemote());

  store.importToFolder(
    'Physik/Thermodynamik',
    'Set A.json',
    JSON.stringify({
      title: 'Set A',
      cards: [
        { id: 'c-new', question: 'Q1', answer: 'A1' },
        { id: 'c-learn', question: 'Q2', answer: 'A2' },
        { id: 'c-good', question: 'Q3', answer: 'A3' },
        { id: 'c-mast', question: 'Q4', answer: 'A4' },
      ],
    })
  );

  // c-learn: Nochmal -> learning
  store.recordReview('c-learn', 1);
  // c-good: 1x Gut -> review (interval = 1 < 3)
  store.recordReview('c-good', 3);
  // c-mast: 3x Gut -> review (interval = 3 >= 3)
  store.recordReview('c-mast', 3);
  store.recordReview('c-mast', 3);
  store.recordReview('c-mast', 3);

  const tree = store.getTree();
  assert.equal(
    tree.summary.mastered + tree.summary.good + tree.summary.inProgress + tree.summary.newCount,
    tree.summary.total
  );

  const physik = tree.folders.find((f) => f.path === 'Physik');
  const thermo = physik.folders.find((f) => f.path === 'Physik/Thermodynamik');
  assert.equal(physik.summary.total, 4);
  assert.equal(physik.summary.newCount, 1);
  assert.equal(physik.summary.inProgress, 1);
  assert.equal(physik.summary.good, 1);
  assert.equal(physik.summary.mastered, 1);
  assert.equal(thermo.summary.mastered, 1);
  assert.equal(thermo.summary.good, 1);
  assert.equal(thermo.summary.inProgress, 1);
  assert.equal(thermo.summary.newCount, 1);
});
