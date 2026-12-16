import test from 'node:test';
import assert from 'node:assert/strict';
import { newSrs, review, GRADES, DAY, MINUTE, isDue, previewDelays, buildQueue, isNew, streak, dayKey, stage, formatDelay } from '../js/srs.js';

const T0 = Date.UTC(2026, 0, 10, 9, 0, 0);

test('a new card is due immediately and counts as new', () => {
  const s = newSrs(T0);
  assert.equal(isDue(s, T0), true);
  assert.equal(isNew(s), true);
  assert.equal(stage(s), 'new');
});

test('first answers follow the learning ladder', () => {
  assert.equal(review(newSrs(T0), GRADES.GOOD, T0).interval, 1);
  assert.equal(review(newSrs(T0), GRADES.EASY, T0).interval, 4);
  const second = review(review(newSrs(T0), GRADES.GOOD, T0), GRADES.GOOD, T0 + DAY);
  assert.equal(second.interval, 6);
  assert.equal(second.due, T0 + DAY + 6 * DAY);
});

test('later intervals grow by the ease factor', () => {
  let s = newSrs(T0);
  let t = T0;
  const intervals = [];
  for (let i = 0; i < 5; i++) {
    s = review(s, GRADES.GOOD, t);
    intervals.push(s.interval);
    t = s.due;
  }
  assert.deepEqual(intervals, [1, 6, 15, 38, 95]);
  for (let i = 1; i < intervals.length; i++) assert.ok(intervals[i] > intervals[i - 1]);
});

test('"again" resets the card, counts a lapse and lowers ease', () => {
  const learned = review(review(newSrs(T0), GRADES.GOOD, T0), GRADES.GOOD, T0);
  const failed = review(learned, GRADES.AGAIN, T0);
  assert.equal(failed.reps, 0);
  assert.equal(failed.lapses, 1);
  assert.equal(failed.due, T0 + 10 * MINUTE);
  assert.ok(failed.ease < learned.ease);
  assert.equal(isNew(failed), false, 'a forgotten card is no longer new');
});

test('ease never drops below 1.3 or rises above 3.0', () => {
  let s = newSrs(T0);
  for (let i = 0; i < 20; i++) s = review(s, GRADES.AGAIN, T0);
  assert.equal(s.ease, 1.3);
  for (let i = 0; i < 30; i++) s = review(s, GRADES.EASY, T0);
  assert.equal(s.ease, 3.0);
  assert.ok(s.interval <= 365, 'intervals are capped at a year');
});

test('hard grows slower than good, good slower than easy', () => {
  const base = review(review(newSrs(T0), GRADES.GOOD, T0), GRADES.GOOD, T0);
  const [, hard, good, easy] = [0, 1, 2, 3].map((g) => review(base, g, T0).interval);
  assert.ok(hard < good && good < easy, `${hard} < ${good} < ${easy}`);
});

test('invalid grades are rejected', () => {
  assert.throws(() => review(newSrs(T0), 5, T0), RangeError);
});

test('button previews show readable delays', () => {
  assert.deepEqual(previewDelays(newSrs(T0), T0), ['10 min', '1 d', '1 d', '4 d']);
  assert.equal(formatDelay(3 * 60 * MINUTE), '3 h');
  assert.equal(formatDelay(60 * DAY), '2 mo');
});

test('queue puts overdue reviews first and caps new cards', () => {
  const card = (id, srs, createdAt = 0) => ({ id, srs, createdAt });
  const reviewed = review(newSrs(T0), GRADES.GOOD, T0); // due T0 + 1 day
  const cards = [
    card('new-b', newSrs(T0), 2),
    card('new-a', newSrs(T0), 1),
    card('late', { ...reviewed, due: T0 - DAY }),
    card('later', { ...reviewed, due: T0 - 2 * DAY }),
    card('future', { ...reviewed, due: T0 + DAY }),
  ];
  assert.deepEqual(buildQueue(cards, T0).map((c) => c.id), ['later', 'late', 'new-a', 'new-b']);
  assert.deepEqual(buildQueue(cards, T0, 1).map((c) => c.id), ['later', 'late', 'new-a']);
  assert.deepEqual(buildQueue(cards, T0, 0).map((c) => c.id), ['later', 'late']);
});

test('streak counts consecutive days and survives until today is done', () => {
  const now = new Date(2026, 2, 30, 20, 0).getTime(); // spans the March DST change
  const d = (offset) => dayKey(new Date(2026, 2, 30 + offset, 12).getTime());
  assert.equal(streak({}, now), 0);
  assert.equal(streak({ [d(0)]: 3, [d(-1)]: 1, [d(-2)]: 5 }, now), 3);
  assert.equal(streak({ [d(-1)]: 1, [d(-2)]: 5 }, now), 2, 'not reviewed yet today');
  assert.equal(streak({ [d(0)]: 1, [d(-2)]: 5 }, now), 1, 'a gap breaks the streak');
});
