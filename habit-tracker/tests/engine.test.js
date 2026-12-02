'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine.js');

const ALL = [0, 1, 2, 3, 4, 5, 6];
const T = '2026-12-02'; // a Wednesday
const h = (id, extra = {}) => ({ id, name: id, cat: 'body', reward: 100, days: ALL, created: '2026-11-01', ...extra });
const logDays = (ids, from, n) => {
  const log = {};
  for (let i = 0; i < n; i++) log[E.addDays(from, -i)] = [...ids];
  return log;
};

test('dates roll across month and year boundaries', () => {
  assert.equal(E.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(E.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(E.weekday(T), 3);
});

test('scheduling respects weekdays, created and archived', () => {
  const x = h('a', { days: [1, 3, 5], created: '2026-12-01' });
  assert.ok(E.isScheduled(x, T));
  assert.ok(!E.isScheduled(x, '2026-11-30')); // before created
  assert.ok(!E.isScheduled(x, '2026-12-03')); // Thursday
  assert.ok(!E.isScheduled({ ...x, archived: '2026-12-02' }, T));
});

test('cash is earned minus spent, and ignores deleted habits', () => {
  const state = { habits: [h('a', { reward: 300 })], log: { [T]: ['a', 'ghost'] }, purchases: [{ price: 100 }] };
  assert.equal(E.cash(state), 200);
});

test('heat is zero with a clean record and for brand-new users', () => {
  const hs = [h('a')];
  assert.equal(E.heatLevel(hs, logDays(['a'], E.addDays(T, -1), 3), T), 0);
  assert.equal(E.heatLevel([h('a', { created: T })], {}, T), 0);
});

test('heat maxes out after three skipped days and ignores today', () => {
  const hs = [h('a'), h('b')];
  assert.equal(E.heatLevel(hs, { [T]: ['a', 'b'] }, T), 5);
  // half done over the window -> rate .5 -> heat 3
  assert.equal(E.heatLevel(hs, logDays(['a'], E.addDays(T, -1), 3), T), 3);
});

test('streak does not break just because today is still open', () => {
  const x = h('a');
  const log = logDays(['a'], E.addDays(T, -1), 5);
  assert.equal(E.streak(x, log, T), 5);
  log[T] = ['a'];
  assert.equal(E.streak(x, log, T), 6);
});

test('streak skips unscheduled days instead of breaking', () => {
  const x = h('a', { days: [1, 3, 5] }); // M W F
  const log = { '2026-11-27': ['a'], '2026-11-30': ['a'], [T]: ['a'] }; // Fri, Mon, Wed
  assert.equal(E.streak(x, log, T), 3);
});

test('best streak remembers a broken run', () => {
  const x = h('a', { created: '2026-11-25' });
  const log = { '2026-11-25': ['a'], '2026-11-26': ['a'], '2026-11-27': ['a'], '2026-12-01': ['a'] };
  assert.equal(E.bestStreak(x, log, T), 3);
  assert.equal(E.streak(x, log, T), 1);
});

test('levels: thresholds and progress', () => {
  assert.equal(E.levelFromXp(0), 1);
  assert.equal(E.levelFromXp(24), 1);
  assert.equal(E.levelFromXp(25), 2);
  assert.equal(E.levelFromXp(100), 3);
  const p = E.progress(50);
  assert.equal(p.lvl, 2);
  assert.ok(p.pct > 0 && p.pct < 1);
  assert.equal(E.rankName(1), 'Nobody');
  assert.equal(E.rankName(99), 'Legend');
});

test('day summary flags a clean sweep', () => {
  const hs = [h('a'), h('b')];
  assert.deepEqual(E.daySummary(hs, { [T]: ['a', 'b'] }, T), { due: 2, done: 2, clean: true });
  assert.equal(E.daySummary(hs, { [T]: ['a'] }, T).clean, false);
});
