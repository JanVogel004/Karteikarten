/**
 * SM-2 Spaced Repetition Algorithmus — Klausur-Sprint-Profil (5–6 Tage vor der Klausur)
 * Start-Intervalle (neue Karte):
 *   1 = Nochmal (Again) -> 30 Min.
 *   2 = Schwer  (Hard)  -> 12 Std.
 *   3 = Gut     (Good)  -> 1 Tag   (danach 2 Tage -> 3 Tage -> ...)
 *   4 = Leicht  (Easy)  -> 2 Tage  (danach 4 Tage -> ...)
 */

const MIN_EASE = 1.3;
const DEFAULT_EASE = 1.6;
const MAX_EASE = 2.0;
const AGAIN_MINUTES = 30;
export const MASTERED_INTERVAL_DAYS = 3;

export function createDefaultProgress() {
  return {
    state: 'new', // 'new' | 'learning' | 'review' | 'relearning'
    repetitions: 0,
    interval: 0, // in Tagen (0 = Lern-Schritt in Minuten)
    easeFactor: DEFAULT_EASE,
    lapses: 0,
    dueDate: null,
    lastReviewed: null,
    starred: false,
    updatedAt: null,
  };
}

export function isCardDue(progress, now = new Date()) {
  if (!progress || progress.state === 'new' || !progress.dueDate) {
    return true;
  }
  return new Date(progress.dueDate).getTime() <= now.getTime();
}

export function reviewCard(existingProgress, rating, now = new Date()) {
  const numericRating = Number(rating);
  if (![1, 2, 3, 4].includes(numericRating)) {
    throw new Error(`Ungültige Bewertung: ${rating}. Erlaubt sind 1, 2, 3 oder 4.`);
  }

  const prev = { ...createDefaultProgress(), ...(existingProgress || {}) };
  let { state, repetitions, interval, easeFactor, lapses } = prev;
  const rawEase = typeof easeFactor === 'number' && !Number.isNaN(easeFactor) ? easeFactor : DEFAULT_EASE;
  easeFactor = Math.min(MAX_EASE, Math.max(MIN_EASE, rawEase));
  const prevInterval = typeof interval === 'number' && interval > 0 ? interval : 0;

  if (numericRating === 1) {
    if (state === 'review') {
      lapses += 1;
    }
    repetitions = 0;
    interval = 0;
    easeFactor = Math.max(MIN_EASE, Number((easeFactor - 0.15).toFixed(2)));
    state = state === 'new' ? 'learning' : 'relearning';
  } else if (numericRating === 2) {
    repetitions += 1;
    if (prevInterval < 1) {
      interval = 0.5; // 12 Stunden
      state = 'learning';
    } else if (prevInterval < 3) {
      interval = prevInterval; // 1 Tag bleibt 1 Tag, 2 Tage bleibt 2 Tage
      state = 'review';
    } else {
      interval = Math.max(prevInterval, Math.round(prevInterval * 1.15));
      state = 'review';
    }
    easeFactor = Math.max(MIN_EASE, Number((easeFactor - 0.1).toFixed(2)));
  } else if (numericRating === 3) {
    repetitions += 1;
    if (prevInterval < 1) {
      interval = 1;
    } else if (prevInterval < 2) {
      interval = 2;
    } else if (prevInterval < 3) {
      interval = 3;
    } else {
      const hardNext = Math.max(prevInterval, Math.round(prevInterval * 1.15));
      interval = Math.max(hardNext + 1, Math.round(prevInterval * easeFactor));
    }
    state = 'review';
  } else if (numericRating === 4) {
    repetitions += 1;
    if (prevInterval < 1) {
      interval = 2;
    } else if (prevInterval < 2) {
      interval = 3;
    } else if (prevInterval < 3) {
      interval = 4;
    } else {
      const hardNext = Math.max(prevInterval, Math.round(prevInterval * 1.15));
      const goodNext = Math.max(hardNext + 1, Math.round(prevInterval * easeFactor));
      interval = Math.max(goodNext + 1, Math.round(prevInterval * easeFactor * 1.25));
    }
    easeFactor = Math.min(MAX_EASE, Number((easeFactor + 0.1).toFixed(2)));
    state = 'review';
  }

  const dueMs =
    interval === 0
      ? now.getTime() + AGAIN_MINUTES * 60 * 1000
      : now.getTime() + interval * 24 * 60 * 60 * 1000;

  const isoNow = now.toISOString();
  return {
    ...prev,
    state,
    repetitions,
    interval,
    easeFactor,
    lapses,
    dueDate: new Date(dueMs).toISOString(),
    lastReviewed: isoNow,
    updatedAt: isoNow,
  };
}

export function formatIntervalLabel(intervalDays) {
  if (!intervalDays || intervalDays === 0) {
    return `${AGAIN_MINUTES} Min.`;
  }
  if (intervalDays < 1) {
    const hours = Math.round(intervalDays * 24);
    return `${hours} Std.`;
  }
  if (intervalDays === 1) {
    return '1 Tag';
  }
  if (intervalDays < 30) {
    return `${intervalDays} Tage`;
  }
  const months = Math.round(intervalDays / 30);
  if (months === 1) {
    return '1 Monat';
  }
  if (months < 12) {
    return `${months} Monate`;
  }
  const years = (intervalDays / 365).toFixed(1).replace(/\.0$/, '');
  return `${years} Jahr${years === '1' ? '' : 'e'}`;
}

export function previewIntervals(existingProgress, now = new Date()) {
  return {
    1: formatIntervalLabel(reviewCard(existingProgress, 1, now).interval),
    2: formatIntervalLabel(reviewCard(existingProgress, 2, now).interval),
    3: formatIntervalLabel(reviewCard(existingProgress, 3, now).interval),
    4: formatIntervalLabel(reviewCard(existingProgress, 4, now).interval),
  };
}
