// Spaced repetition scheduling, a simplified SM-2 variant (the algorithm behind Anki).
// Pure functions only: no DOM, no storage, so this module can be unit-tested in Node.

export const MINUTE = 60 * 1000;
export const DAY = 24 * 60 * MINUTE;

/** Answer grades shown on the review buttons. */
export const GRADES = Object.freeze({ AGAIN: 0, HARD: 1, GOOD: 2, EASY: 3 });

const MIN_EASE = 1.3;
const MAX_EASE = 3.0;
const EASE_DELTA = [-0.2, -0.15, 0, 0.15];

/** Scheduling state for a card that has never been reviewed. It is due immediately. */
export function newSrs(now = Date.now()) {
  return { ease: 2.5, interval: 0, reps: 0, lapses: 0, due: now, last: null };
}

function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

/**
 * Return the next scheduling state after answering a card.
 * `interval` is in days; `due` is a millisecond timestamp.
 */
export function review(state, grade, now = Date.now()) {
  if (![0, 1, 2, 3].includes(grade)) throw new RangeError(`Invalid grade: ${grade}`);
  const s = { ...newSrs(now), ...state };
  const ease = clamp(s.ease + EASE_DELTA[grade], MIN_EASE, MAX_EASE);

  if (grade === GRADES.AGAIN) {
    // Forgotten: relearn in 10 minutes and restart the ladder.
    return { ease, interval: 0, reps: 0, lapses: s.lapses + 1, due: now + 10 * MINUTE, last: now };
  }

  let interval;
  if (s.reps === 0) {
    interval = [0, 1, 1, 4][grade];
  } else if (s.reps === 1) {
    interval = [0, 3, 6, 8][grade];
  } else {
    const factor = grade === GRADES.HARD ? 1.2 : grade === GRADES.EASY ? s.ease * 1.3 : s.ease;
    interval = Math.max(s.interval + 1, Math.round(s.interval * factor));
  }
  interval = Math.min(interval, 365);
  return { ease, interval, reps: s.reps + 1, lapses: s.lapses, due: now + interval * DAY, last: now };
}

export function isDue(state, now = Date.now()) {
  return !state || state.due <= now;
}

/** Human label for the time until a card would come back, e.g. "10 min", "3 d", "2 mo". */
export function formatDelay(ms) {
  if (ms < 60 * MINUTE) return `${Math.max(1, Math.round(ms / MINUTE))} min`;
  if (ms < DAY) return `${Math.round(ms / (60 * MINUTE))} h`;
  const days = Math.round(ms / DAY);
  if (days < 30) return `${days} d`;
  if (days < 365) return `${Math.round(days / 30)} mo`;
  return `${(days / 365).toFixed(1)} y`;
}

/** Labels for each answer button, showing when the card would return. */
export function previewDelays(state, now = Date.now()) {
  return [0, 1, 2, 3].map((g) => formatDelay(review(state, g, now).due - now));
}

export function isNew(state) {
  return !state || (state.reps === 0 && state.lapses === 0 && !state.last);
}

/**
 * Cards to study now: overdue reviews first (most overdue first), then new cards
 * in creation order, capped by how many new cards are still allowed today.
 */
export function buildQueue(cards, now = Date.now(), newAllowed = Infinity) {
  const due = cards.filter((c) => isDue(c.srs, now));
  const reviews = due.filter((c) => !isNew(c.srs)).sort((a, b) => a.srs.due - b.srs.due);
  const fresh = due
    .filter((c) => isNew(c.srs))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id)))
    .slice(0, Math.max(0, newAllowed));
  return [...reviews, ...fresh];
}

/** Local calendar day key, e.g. "2026-12-16". */
export function dayKey(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Consecutive days (ending today or yesterday) with at least one review, from a {dayKey: count} log. */
export function streak(log, now = Date.now()) {
  let n = 0;
  const d = new Date(now);
  d.setHours(12, 0, 0, 0); // noon avoids daylight-saving edge cases when stepping back by days
  if (!log[dayKey(d)]) d.setDate(d.getDate() - 1); // today not done yet: the streak lives on from yesterday
  while (log[dayKey(d)]) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

/** Rough mastery bucket for progress display. */
export function stage(state) {
  if (!state || state.reps === 0) return state && state.lapses > 0 ? 'learning' : 'new';
  if (state.interval < 21) return 'learning';
  return 'mastered';
}
