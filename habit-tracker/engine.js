'use strict';
// HEAT game engine. Pure functions, no DOM. Tested in tests/engine.test.js.
// Dates are local 'YYYY-MM-DD' keys. A habit's `days` lists weekdays it runs (0 = Sunday).

const CATS = {
  body:  { name: 'Body',  stat: 'Strength' },
  mind:  { name: 'Mind',  stat: 'Focus' },
  money: { name: 'Money', stat: 'Hustle' },
  home:  { name: 'Home',  stat: 'Loyalty' },
};

const PRESETS = [
  { name: 'Hit the gym',              cat: 'body',  reward: 500, days: [1, 2, 3, 4, 5] },
  { name: '10k steps',                cat: 'body',  reward: 250, days: [0, 1, 2, 3, 4, 5, 6] },
  { name: 'Hit protein target',       cat: 'body',  reward: 250, days: [0, 1, 2, 3, 4, 5, 6] },
  { name: 'In bed by 10:30',          cat: 'body',  reward: 200, days: [0, 1, 2, 3, 4] },
  { name: 'Deep work block, 90 min',  cat: 'money', reward: 400, days: [1, 2, 3, 4, 5] },
  { name: 'Send 5 outreach emails',   cat: 'money', reward: 400, days: [1, 2, 3, 4, 5] },
  { name: 'No phone first hour',      cat: 'mind',  reward: 200, days: [0, 1, 2, 3, 4, 5, 6] },
  { name: 'Read 10 pages',            cat: 'mind',  reward: 150, days: [0, 1, 2, 3, 4, 5, 6] },
  { name: 'Phone down, family time',  cat: 'home',  reward: 300, days: [0, 1, 2, 3, 4, 5, 6] },
  { name: 'Date night',               cat: 'home',  reward: 750, days: [5] },
];

const HEAT_MAX = 5;
const HEAT_WINDOW = 3; // full days looked back for heat

/* ---------- dates ---------- */
function dateKey(d) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function parseKey(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); }
function addDays(k, n) { const d = parseKey(k); d.setDate(d.getDate() + n); return dateKey(d); }
function weekday(k) { return parseKey(k).getDay(); }

/* ---------- scheduling ---------- */
// A habit counts on a day if it runs that weekday and existed by then.
function isScheduled(h, k) {
  if (h.archived && h.archived <= k) return false;
  if (h.created && k < h.created) return false;
  return h.days.includes(weekday(k));
}
function scheduledOn(habits, k) { return habits.filter(h => isScheduled(h, k)); }
function isDone(log, id, k) { return (log[k] || []).includes(id); }

/* ---------- money ---------- */
function earned(habits, log) {
  const byId = Object.fromEntries(habits.map(h => [h.id, h]));
  let total = 0;
  for (const ids of Object.values(log)) for (const id of ids) total += byId[id] ? byId[id].reward : 0;
  return total;
}
function spent(purchases) { return purchases.reduce((s, p) => s + p.price, 0); }
function cash(state) { return earned(state.habits, state.log) - spent(state.purchases); }

/* ---------- heat ---------- */
// Completion rate over the last HEAT_WINDOW full days (today excluded), mapped to 0..5.
// Days with nothing scheduled are skipped, not counted as clean.
function heatRate(habits, log, today) {
  let due = 0, done = 0;
  for (let i = 1; i <= HEAT_WINDOW; i++) {
    const k = addDays(today, -i);
    for (const h of scheduledOn(habits, k)) { due++; if (isDone(log, h.id, k)) done++; }
  }
  return due ? done / due : 1;
}
function heatLevel(habits, log, today) {
  const r = heatRate(habits, log, today);
  if (r >= 0.9) return 0;
  if (r >= 0.75) return 1;
  if (r >= 0.6) return 2;
  if (r >= 0.45) return 3;
  if (r >= 0.25) return 4;
  return HEAT_MAX;
}

/* ---------- streaks ---------- */
// Consecutive scheduled days done. Today only breaks nothing: if it's not done yet we count from yesterday.
function streak(h, log, today, limit = 3650) {
  let n = 0, k = today;
  if (isScheduled(h, k) && !isDone(log, h.id, k)) k = addDays(k, -1);
  for (let i = 0; i < limit; i++, k = addDays(k, -1)) {
    if (h.created && k < h.created) break;
    if (!isScheduled(h, k)) continue;
    if (isDone(log, h.id, k)) n++; else break;
  }
  return n;
}
function bestStreak(h, log, today) {
  if (!h.created) return streak(h, log, today);
  let best = 0, cur = 0;
  for (let k = h.created; k <= today; k = addDays(k, 1)) {
    if (!isScheduled(h, k)) continue;
    if (isDone(log, h.id, k)) best = Math.max(best, ++cur);
    else if (k !== today) cur = 0;
  }
  return best;
}

/* ---------- progression ---------- */
const XP_PER_JOB = 10;
// Level n starts at 25*(n-1)^2 XP: early levels come fast, later ones take real consistency.
function levelFromXp(xp) { return Math.floor(Math.sqrt(xp / 25)) + 1; }
function xpForLevel(n) { return 25 * (n - 1) ** 2; }
function progress(xp) {
  const lvl = levelFromXp(xp), lo = xpForLevel(lvl), hi = xpForLevel(lvl + 1);
  return { lvl, xp, into: xp - lo, span: hi - lo, pct: (xp - lo) / (hi - lo) };
}
function totalJobs(log) { return Object.values(log).reduce((s, ids) => s + ids.length, 0); }
function catXp(habits, log) {
  const out = Object.fromEntries(Object.keys(CATS).map(c => [c, 0]));
  const byId = Object.fromEntries(habits.map(h => [h.id, h]));
  for (const ids of Object.values(log)) for (const id of ids) if (byId[id]) out[byId[id].cat] += XP_PER_JOB;
  return out;
}

const RANKS = ['Nobody', 'Corner Kid', 'Runner', 'Associate', 'Soldier', 'Lieutenant', 'Captain', 'Underboss', 'Boss', 'Kingpin', 'Legend'];
function rankName(lvl) { return RANKS[Math.min(RANKS.length - 1, Math.floor((lvl - 1) / 2))]; }

/* ---------- day summary ---------- */
function daySummary(habits, log, k) {
  const due = scheduledOn(habits, k);
  const done = due.filter(h => isDone(log, h.id, k)).length;
  return { due: due.length, done, clean: due.length > 0 && done === due.length };
}

const Engine = {
  CATS, PRESETS, HEAT_MAX, XP_PER_JOB, RANKS,
  dateKey, parseKey, addDays, weekday,
  isScheduled, scheduledOn, isDone,
  earned, spent, cash,
  heatRate, heatLevel, streak, bestStreak,
  levelFromXp, xpForLevel, progress, totalJobs, catXp, rankName, daySummary,
};
if (typeof module !== 'undefined') module.exports = Engine;
