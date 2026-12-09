import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MASTERED_INTERVAL_DAYS,
  createDefaultProgress,
  isCardDue,
  previewIntervals,
  reviewCard,
} from '../app/js/sm2.js';

test('SM-2 (Klausur-Profil): neue Karte mit "Gut" (3) läuft 1 Tag -> 2 Tage -> 3 Tage (gemeistert)', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const p1 = reviewCard(createDefaultProgress(), 3, now);
  assert.equal(p1.state, 'review');
  assert.equal(p1.repetitions, 1);
  assert.equal(p1.interval, 1);
  assert.ok(p1.updatedAt);
  assert.equal(isCardDue(p1, now), false);

  const day2 = new Date('2026-12-09T12:00:00.000Z');
  assert.equal(isCardDue(p1, day2), true);

  const p2 = reviewCard(p1, 3, day2);
  assert.equal(p2.repetitions, 2);
  assert.equal(p2.interval, 2);

  const day4 = new Date('2026-12-11T12:00:00.000Z');
  const p3 = reviewCard(p2, 3, day4);
  assert.equal(p3.repetitions, 3);
  assert.equal(p3.interval, 3);
  assert.ok(p3.interval >= MASTERED_INTERVAL_DAYS);
});

test('SM-2: "Nochmal" (1) setzt 30 Min. Fälligkeit, repetitions zurück und erhöht lapses bei Review-Karten', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const reviewed = reviewCard(createDefaultProgress(), 3, now);
  const lapsed = reviewCard(reviewed, 1, now);

  assert.equal(lapsed.state, 'relearning');
  assert.equal(lapsed.repetitions, 0);
  assert.equal(lapsed.interval, 0);
  assert.equal(lapsed.lapses, 1);
  assert.equal(Date.parse(lapsed.dueDate) - now.getTime(), 30 * 60 * 1000);
});

test('SM-2: previewIntervals liefert Klausur-Startintervalle (30 Min. / 12 Std. / 1 Tag / 2 Tage) und saubere Folgestufen', () => {
  const previews = previewIntervals(createDefaultProgress());
  assert.equal(previews[1], '30 Min.');
  assert.equal(previews[2], '12 Std.');
  assert.equal(previews[3], '1 Tag');
  assert.equal(previews[4], '2 Tage');

  const afterOneDay = reviewCard(createDefaultProgress(), 3);
  const nextPreviews = previewIntervals(afterOneDay);
  assert.equal(nextPreviews[1], '30 Min.');
  assert.equal(nextPreviews[2], '1 Tag');
  assert.equal(nextPreviews[3], '2 Tage');
  assert.equal(nextPreviews[4], '3 Tage');
});
