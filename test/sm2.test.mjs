import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultProgress, isCardDue, previewIntervals, reviewCard } from '../app/js/sm2.js';

test('SM-2: neue Karte mit "Gut" (3) setzt Intervall auf 1 Tag und dann 6 Tage', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const p1 = reviewCard(createDefaultProgress(), 3, now);
  assert.equal(p1.state, 'review');
  assert.equal(p1.repetitions, 1);
  assert.equal(p1.interval, 1);
  assert.ok(p1.updatedAt);
  assert.equal(isCardDue(p1, now), false);

  const nextDay = new Date('2026-12-09T12:00:00.000Z');
  assert.equal(isCardDue(p1, nextDay), true);

  const p2 = reviewCard(p1, 3, nextDay);
  assert.equal(p2.repetitions, 2);
  assert.equal(p2.interval, 6);
});

test('SM-2: "Nochmal" (1) setzt repetitions zurück und erhöht lapses bei Review-Karten', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const reviewed = reviewCard(createDefaultProgress(), 3, now);
  const lapsed = reviewCard(reviewed, 1, now);

  assert.equal(lapsed.state, 'relearning');
  assert.equal(lapsed.repetitions, 0);
  assert.equal(lapsed.interval, 0);
  assert.equal(lapsed.lapses, 1);
  assert.ok(lapsed.easeFactor < 2.5);
});

test('SM-2: previewIntervals liefert lesbare deutsche Labels für alle 4 Stufen', () => {
  const previews = previewIntervals(createDefaultProgress());
  assert.equal(previews[1], '10 Min.');
  assert.equal(previews[2], '12 Std.');
  assert.equal(previews[3], '1 Tag');
  assert.equal(previews[4], '4 Tage');
});
