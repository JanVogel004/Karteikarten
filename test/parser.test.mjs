import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCardsFromContent } from '../app/js/parser.js';

test('Parser: JSON-Kartenset wird korrekt normalisiert', () => {
  const json = JSON.stringify({
    title: 'Biologie',
    cards: [
      { front: 'Was ist ATP?', back: 'Energieträger der Zelle', tags: ['zellbiologie'] },
      { front: 'Die {{Mitochondrien}} sind die Kraftwerke.', back: 'Mitochondrien' },
    ],
  });

  const parsed = parseCardsFromContent('bio.json', json);
  assert.equal(parsed.title, 'Biologie');
  assert.equal(parsed.cards.length, 2);
  assert.equal(parsed.cards[0].type, 'basic');
  assert.equal(parsed.cards[1].type, 'cloze');
  assert.ok(parsed.cards[0].id);
});

test('Parser: CSV mit Semikolon und Multiple-Choice-Optionen wird geparst', () => {
  const csv = `Frage;Antwort;Hinweis;Erklaerung;Tags;Typ;Optionen
"Was ist 2+2?";"4";"Grundrechenart";"2 plus 2 ergibt 4";"mathe,basis";"mc";"2|3|4|5"`;

  const parsed = parseCardsFromContent('mathe.csv', csv);
  assert.equal(parsed.cards.length, 1);
  assert.equal(parsed.cards[0].type, 'mc');
  assert.deepEqual(parsed.cards[0].options, ['2', '3', '4', '5']);
  assert.deepEqual(parsed.cards[0].tags, ['mathe', 'basis']);
});

test('Parser: Markdown-Blöcke und Einzeiler (::) werden erkannt', () => {
  const md = `# Physik

Frage: Einheit der Kraft?
Antwort: Newton (N)
Hinweis: Benannt nach Isaac Newton
Tags: mechanik

---

Frage: Einheit der Energie?
Antwort: Joule (J)
`;

  const parsed = parseCardsFromContent('physik.md', md);
  assert.equal(parsed.title, 'Physik');
  assert.equal(parsed.cards.length, 2);
  assert.equal(parsed.cards[0].hint, 'Benannt nach Isaac Newton');

  const inlineMd = `Hauptstadt von Deutschland? :: Berlin :: An der Spree`;
  const parsedInline = parseCardsFromContent('geo.txt', inlineMd);
  assert.equal(parsedInline.cards.length, 1);
  assert.equal(parsedInline.cards[0].back, 'Berlin');
  assert.equal(parsedInline.cards[0].hint, 'An der Spree');
});
