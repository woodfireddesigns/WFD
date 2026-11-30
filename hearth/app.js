/* Hearth UI. Single-file, no build step. State lives in localStorage on this device. */

const KEY = 'hearth.v1';
const DEFAULT_STATE = {
  profile: {
    budget: 175,
    household: { adult: 2, kid: 1 },
    goals: ['protein', 'kid'],
    avoid: [],
    breakfast: true,
    lunch: 'leftovers',
    days: 7,
    shopEvery: 7,
    prepMode: 'nightly',
    prepEvery: 4,
    startDay: 0,
    maxTime: 45,
    stores: { walmart: true, samsclub: true, foodlion: true, groceryoutlet: true, aldi: true },
    maxStores: 2,
    goLimited: true,
    priceMode: 'week',
    buyStaples: false,
    zip: '21801',
    apiKey: '',
    notes: '',
  },
  plan: null,
  prices: {},
  pantry: {},
  itemStore: {},
  checked: {},
  custom: [],
  favorites: [],
  hidden: [],
  weeks: {},
  people: [],
  macroPerson: null,
  inventory: {},
  otherPantry: [],
  tab: 'setup',
  listGroup: 'store',
};

function withNewStores(profile) {
  for (const id of STORE_IDS) if (profile.stores && profile.stores[id] === undefined) profile.stores[id] = true;
  return profile;
}
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (raw) return { ...DEFAULT_STATE, ...raw, profile: withNewStores({ ...DEFAULT_STATE.profile, ...raw.profile }) };
  } catch (e) { /* fresh start */ }
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}
let st = load();
const ui = { sheet: null, toast: null, loading: null, q: '', meal: 'all', rgoal: null, favOnly: false, ai: null, trip: 0 };
const IN_CLAUDE = !!(window.claude && window.claude.use);

/* ---------- persistence + household sync ----------
   Local copy in localStorage (when allowed). Inside claude.ai the shared household copy lives in the
   page's db: home/state holds the plan and settings, home/checks holds list check-offs per item so two
   people shopping at once never overwrite each other. */
const LOCAL_ONLY = ['tab', 'listGroup', 'checked', 'macroPerson', 'inventory', 'otherPantry'];
// The pantry syncs in its own document (home/pantry) so pantry edits and plan edits never overwrite each other.
const sync = { ref: null, checksRef: null, pantryRef: null, pantryReady: false, lastPantry: null, pantryT: null, ready: false, lastSent: null, writing: false, again: false, status: IN_CLAUDE ? 'connecting' : 'local', t: null };

function saveLocal() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* storage blocked */ } }
function save() { saveLocal(); queuePush(); queuePantry(); }
function pantryJson() { return JSON.stringify({ items: st.inventory || {}, other: st.otherPantry || [] }); }
function queuePantry() {
  if (!sync.pantryRef || !sync.pantryReady || sync.status === 'readonly') return;
  clearTimeout(sync.pantryT);
  sync.pantryT = setTimeout(async () => {
    const json = pantryJson();
    if (json === sync.lastPantry) return;
    try { const v = JSON.parse(json); await sync.pantryRef.set({ items: v.items, other: v.other, at: Date.now() }); sync.lastPantry = json; } catch (e) { syncError(e); }
  }, 700);
}

function sharedJson() {
  const o = {};
  for (const k of Object.keys(st)) if (!LOCAL_ONLY.includes(k)) o[k] = st[k];
  o.profile = { ...st.profile, apiKey: '' };
  return JSON.stringify(o);
}
function queuePush() {
  if (!sync.ref || !sync.ready || sync.status === 'readonly') return;
  clearTimeout(sync.t);
  sync.t = setTimeout(pushState, 700);
}
async function pushState() {
  const json = sharedJson();
  if (json === sync.lastSent) return;
  if (sync.writing) { sync.again = true; return; }
  sync.writing = true;
  try {
    await sync.ref.set({ json, at: Date.now() });
    sync.lastSent = json;
    if (sync.status !== 'live') { sync.status = 'live'; render(); }
  } catch (e) { syncError(e); }
  sync.writing = false;
  if (sync.again) { sync.again = false; pushState(); }
}
function syncError(e) {
  const code = e && e.code;
  if (code === 'invalid_argument') sync.status = 'readonly';
  else if (code === 'quota_exceeded') { sync.status = 'full'; toast('Shared storage is full. Delete some saved recipes.'); }
  else if (code === 'revoked' || code === 'not_granted' || code === 'capability_disabled') sync.status = 'local';
  else return; // transient: the next change retries
  render();
}
function applyRemote(json) {
  try {
    const remote = JSON.parse(json);
    const keep = { tab: st.tab, listGroup: st.listGroup, checked: st.checked, apiKey: st.profile.apiKey, macroPerson: st.macroPerson, inventory: st.inventory, otherPantry: st.otherPantry };
    st = { ...DEFAULT_STATE, ...remote, tab: keep.tab, listGroup: keep.listGroup, checked: keep.checked, macroPerson: keep.macroPerson, inventory: keep.inventory, otherPantry: keep.otherPantry,
      profile: withNewStores({ ...DEFAULT_STATE.profile, ...remote.profile, apiKey: keep.apiKey }) };
    sync.lastSent = json;
    saveLocal();
    safeRender();
  } catch (e) { /* ignore a malformed copy */ }
}
// Don't yank a field out from under someone who is typing.
function safeRender() {
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && !ui.sheet) { clearTimeout(safeRender._t); safeRender._t = setTimeout(safeRender, 1200); return; }
  render();
}

async function initSync() {
  if (!IN_CLAUDE) return;
  let db = null;
  try { db = await window.claude.use('db'); } catch (e) { db = null; }
  if (!db) { sync.status = 'local'; render(); return; }
  sync.ref = db.doc('home/state');
  sync.checksRef = db.doc('home/checks');
  const timer = setTimeout(() => { if (!sync.ready) { sync.status = 'offline'; render(); } }, 10000);
  sync.ref.onSnapshot((snap) => {
    if (snap.metadata.fromCache && !snap.exists) return; // wait for the store's answer before seeding
    clearTimeout(timer);
    const first = !sync.ready;
    sync.ready = true;
    if (snap.exists) {
      const d = snap.data() || {};
      if (typeof d.json === 'string' && d.json !== sync.lastSent && !snap.metadata.hasPendingWrites) applyRemote(d.json);
      if (!snap.metadata.fromCache && sync.status !== 'readonly') sync.status = 'live';
    } else if (first) {
      pushState(); // first device: seed the household copy from this one
    }
    if (first) render();
  }, (e) => { clearTimeout(timer); syncError(e); if (sync.status === 'connecting') { sync.status = 'local'; render(); } });
  db.doc('market/live').onSnapshot((snap) => {
    const d = snap.exists && snap.data();
    if (d && d.stores && setMarket(JSON.parse(JSON.stringify(d)))) safeRender();
  }, () => {});
  sync.pantryRef = db.doc('home/pantry');
  sync.pantryRef.onSnapshot((snap) => {
    if (snap.metadata.fromCache && !snap.exists) return;
    const first = !sync.pantryReady;
    sync.pantryReady = true;
    if (snap.exists) {
      const d = snap.data() || {};
      const json = JSON.stringify({ items: d.items || {}, other: d.other || [] });
      if (json !== sync.lastPantry && !snap.metadata.hasPendingWrites) {
        sync.lastPantry = json;
        st.inventory = JSON.parse(JSON.stringify(d.items || {}));
        st.otherPantry = Array.isArray(d.other) ? d.other.slice() : [];
        saveLocal(); safeRender();
      }
    } else if (first && (Object.keys(st.inventory || {}).length || (st.otherPantry || []).length)) queuePantry();
  }, () => {});
  sync.checksRef.onSnapshot((snap) => {
    const items = (snap.exists && snap.data() && snap.data().items) || {};
    const next = {};
    for (const [k, v] of Object.entries(items)) if (v === true) next[k] = true;
    if (JSON.stringify(next) !== JSON.stringify(st.checked)) { st.checked = next; saveLocal(); safeRender(); }
  }, () => {});
}
async function pushCheck(id, val) {
  if (!sync.checksRef || sync.status === 'readonly') return;
  try { await sync.checksRef.update({ items: { [id]: val } }); }
  catch (e) {
    if (e && e.code === 'invalid_argument') {
      try { await sync.checksRef.set({ items: { ...st.checked } }); } catch (e2) { syncError(e2); }
    }
  }
}
async function resetChecks() {
  if (!sync.checksRef || sync.status === 'readonly') return;
  try { await sync.checksRef.set({ items: {} }); } catch (e) { syncError(e); }
}
const SYNC_LABEL = {
  live: 'Synced. Everyone you share this page with sees the same plan and list.',
  connecting: 'Connecting to your household copy...',
  offline: 'Can\'t reach the shared copy right now. Changes stay on this device until it reconnects.',
  readonly: 'View only. Ask the owner to share this page with you as a Contributor to make changes.',
  full: 'Shared storage is full.',
  local: 'Saved on this device.',
};

/* ---------- helpers ---------- */
const $app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + (Math.round(n * 100) / 100).toFixed(2);
const money0 = (n) => '$' + Math.round(n);
const MEAL_NAME = { b: 'Breakfast', l: 'Lunch', d: 'Dinner' };
const SLOT_MEAL = { breakfast: 'b', lunch: 'l', dinner: 'd' };
const PRO_COLOR = { chicken: '#C4552B', beef: '#8C3B2A', pork: '#B0704A', turkey: '#A0814B', fish: '#3E6A82', shrimp: '#C9774D', egg: '#C99A2E', veg: '#5F6F52' };
const UNIT_LABEL = { ct: '', clove: 'clove', slice: 'slice', lb: 'lb', oz: 'oz', cup: 'cup', tbsp: 'tbsp', tsp: 'tsp' };

function fmtQty(q, unit) {
  let v;
  if (['ct', 'clove', 'slice'].includes(unit)) v = Math.round(q * 2) / 2;
  else if (q >= 10) v = Math.round(q);
  else v = Math.round(q * 4) / 4;
  if (v === 0) v = Math.round(q * 100) / 100 || 0.25;
  const whole = Math.floor(v), frac = v - whole;
  const f = { 0.25: '¼', 0.5: '½', 0.75: '¾' }[Math.round(frac * 100) / 100] || (frac ? frac.toFixed(2).slice(1) : '');
  const n = (whole || !f ? whole : '') + f;
  let u = UNIT_LABEL[unit] ?? unit;
  if (u && v > 1 && ['clove', 'slice', 'cup'].includes(u)) u += 's';
  return u ? `${n} ${u}` : `${n}`;
}

const ICON = {
  flame: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 2.5c.6 3.2-1.9 4.9-3.4 7.2C7.3 11.6 7 13 7 14.4 7 17.8 9.2 21 12 21s5-3.2 5-6.6c0-2.4-1-4-2-5.3-.4 1.5-1.2 2.4-2.3 2.8.6-3.4-.2-6.6-.7-9.4Z" fill="currentColor"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5h10a4 4 0 0 1 4 4V20H9a4 4 0 0 1-4-4z"/><path d="M5 16a4 4 0 0 1 4-4h10"/></svg>',
  cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h2.2l2.3 11.2a1.5 1.5 0 0 0 1.5 1.2h8.3a1.5 1.5 0 0 0 1.5-1.1L20.5 8H6.4"/><circle cx="9.5" cy="20" r="1.2"/><circle cx="17" cy="20" r="1.2"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  swap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4 3.5 7.5 7 11M3.5 7.5H17M17 13l3.5 3.5L17 20M20.5 16.5H7"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>',
  unlock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 7.7-1.5"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
  starO: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
  ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5 13.8 9l6.7 1.8-6.7 1.9L12 19.5l-1.8-6.8L3.5 10.8 10.2 9z"/></svg>',
  target: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/></svg>',
  jar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.5h8M7.5 6h9"/><path d="M7.5 6C6 7.3 5.5 8.5 5.5 10.5v7a3 3 0 0 0 3 3h7a3 3 0 0 0 3-3v-7c0-2-.5-3.2-2-4.5"/><path d="M8.5 12.5h7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
};

function toast(msg) {
  ui.toast = msg;
  render();
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { ui.toast = null; render(); }, 2600);
}

function weekStartDate() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const diff = ((st.profile.startDay ?? 0) - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  return d;
}
function dayDate(i) {
  const base = st.plan && st.plan.weekOf ? new Date(st.plan.weekOf) : weekStartDate();
  const d = new Date(base);
  d.setDate(d.getDate() + i);
  return d;
}
const fmtDate = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const fmtShort = (d) => { const x = new Date(d); return isNaN(x) ? '' : x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
function srcBadge(x) {
  if (x.src === 'yours') return '<span class="src yours">Your price</span>';
  if (x.src === 'verified') return `<span class="src ver">Verified ${fmtShort(x.asOf)}</span>`;
  return '<span class="src est">Estimate</span>';
}
function weekKey() { return st.plan && st.plan.weekOf ? st.plan.weekOf.slice(0, 10) : null; }

function activePerson() {
  if (!st.people.length) return null;
  return st.people.find((x) => x.id === st.macroPerson) || st.people[0];
}
function effPortion(person) {
  return person.portion || (st.plan ? suggestedPortion(person, st.plan, st) : 1);
}
// Bigger or smaller plates change how much food the list buys.
function recalcExtra() {
  st.profile.extraPortions = Math.round(st.people.reduce((t, x) => t + (effPortion(x) - 1), 0) * 100) / 100;
}
function pctColor(pct, kind) {
  if (kind === 'cal' || kind === 'c' || kind === 'f') return pct > 110 ? 'var(--danger)' : pct >= 90 ? 'var(--sage)' : '#B8862B';
  return pct >= 95 ? 'var(--sage)' : pct >= 80 ? '#B8862B' : 'var(--danger)';
}

function currentCart() {
  if (!st.plan) return null;
  const tc = tripCarts(st.plan, st);
  return { items: [].concat(...tc.trips.map((t) => t.items)), total: tc.total, trips: tc.trips, stores: tc.full.stores, full: tc.full };
}
function tripLabel(t, i) {
  const a = dayDate(t.start), b = dayDate(t.end - 1);
  const wd = (d) => d.toLocaleDateString(undefined, { weekday: 'short' });
  return { title: `Trip ${i + 1}`, when: `${wd(a)} ${fmtShort(a)}`, covers: t.end - t.start > 1 ? `${wd(a)} to ${wd(b)}` : wd(a) };
}

/* ---------- views ---------- */
function viewSetup() {
  const p = st.profile;
  const F = portionFactor(p);
  const seg = (k, opts, isNum) => `<div class="seg">${opts.map(([v, l]) =>
    `<button class="${String(p[k]) === String(v) ? 'on' : ''}" data-a="set" data-k="${k}" data-v="${v}" ${isNum ? 'data-num="1"' : ''}>${l}</button>`).join('')}</div>`;
  const tog = (k, title, sub) => `<div class="toggle"><div><div style="font-weight:600">${title}</div>${sub ? `<div class="small muted">${sub}</div>` : ''}</div>
    <button class="switch ${p[k] ? 'on' : ''}" data-a="toggle" data-k="${k}" aria-label="${title}"></button></div>`;

  return `
  <div class="top"><div>
    <div class="brand">${ICON.flame}Hearth</div>
    <h1>Set up your kitchen</h1>
    <p class="lede">Tell it who you're feeding and what you want to spend. It builds the week, the recipes and a list split across your stores.</p>
  </div></div>

  <div class="card section">
    <div class="eyebrow">Weekly grocery budget</div>
    <div class="money"><span>$</span><input class="field" type="number" inputmode="numeric" min="20" step="5" value="${p.budget}" data-f="budget"></div>
    <input type="range" min="50" max="500" step="5" value="${p.budget}" data-f="budget">
    <div class="small muted">About ${money(p.budget / Math.max(1, 7 * F * ((p.breakfast ? 1 : 0) + (p.lunch !== 'none' ? 1 : 0) + 1)))} per adult portion</div>
  </div>

  <div class="card section">
    <div class="row between"><div class="eyebrow">Who you're feeding</div><div class="small muted">${F.toFixed(1)} adult portions per meal</div></div>
    ${AGE_GROUPS.map((g) => `<div class="stepper"><div><div style="font-weight:600">${g.label}</div><div class="small muted">${g.sub}</div></div>
      <div class="ctrl"><button data-a="hh" data-g="${g.id}" data-d="-1" aria-label="fewer">−</button><b>${p.household[g.id] || 0}</b><button data-a="hh" data-g="${g.id}" data-d="1" aria-label="more">+</button></div></div>`).join('')}
  </div>

  <div class="card section">
    <div class="eyebrow" style="margin-bottom:10px">Health goals</div>
    <div class="chips">${GOALS.map((g) => `<button class="chip ${p.goals.includes(g.id) ? 'on' : ''}" data-a="goal" data-v="${g.id}">${g.label}</button>`).join('')}</div>
    <div class="divider"></div>
    <div class="eyebrow" style="margin-bottom:10px">Allergies and avoids</div>
    <div class="chips">${ALLERGENS.map(([id, l]) => `<button class="chip warn ${p.avoid.includes(id) ? 'on' : ''}" data-a="avoid" data-v="${id}">${l}</button>`).join('')}</div>
  </div>

  <div class="card section">
    <div class="eyebrow" style="margin-bottom:10px">Meals to plan</div>
    ${tog('breakfast', 'Breakfast', 'Rotates 3 easy breakfasts through the week')}
    <h3 style="margin-top:8px">Lunch</h3>
    ${seg('lunch', [['none', 'Skip'], ['leftovers', 'Leftovers'], ['plan', 'Plan lunches']])}
    <div class="small muted" style="margin:6px 0 14px">${p.prepMode === 'batch' ? 'Lunches come from your prep containers.' : 'Leftovers makes dinner bigger so tomorrow\'s lunch is covered.'}</div>
    <h3>Cooking style</h3>
    ${seg('prepMode', [['nightly', 'Cook nightly'], ['batch', 'Batch prep']])}
    ${p.prepMode === 'batch' ? `<div style="margin-top:10px">${seg('prepEvery', [[3, 'Prep every 3 days'], [4, 'Prep every 4 days']], true)}</div>
    <div class="small muted" style="margin:6px 0 14px">Each prep day you cook ${p.breakfast ? '1 breakfast and ' : ''}2 mains and eat them until the next prep. Lunch and dinner alternate so you're never eating the same plate twice in a row. Prep days this plan: ${prepSessions(p.days || 7, p).map((x) => DAY_NAMES[((p.startDay || 0) + x.start) % 7]).join(' and ')}. Cooked food keeps about 4 days.</div>`
    : '<div class="small muted" style="margin:6px 0 14px">A fresh dinner most nights.</div>'}
    <h3>Plan length</h3>
    ${seg('days', [[3, '3'], [4, '4'], [5, '5'], [7, '7'], [10, '10'], [14, '14']], true)}
    <div class="small muted" style="margin:6px 0 14px">Days of meals per plan. Your budget is weekly, so a ${p.days || 7}-day plan targets ${money0(planBudget(p))}.</div>
    <h3>Grocery trips</h3>
    ${(() => {
      const n = p.days || 7;
      const opts = [[2, 'Every 2 days'], [3, 'Every 3'], [4, 'Every 4'], [7, 'Weekly'], [10, 'Every 10']].filter(([v]) => v < n);
      opts.push([n, n === 7 ? 'Once a week' : 'One big trip']);
      const cur = Math.min(p.shopEvery || n, n);
      return `<div class="chips">${opts.map(([v, l]) => `<button class="chip sm ${cur === v ? 'on' : ''}" data-a="set" data-k="shopEvery" data-v="${v}" data-num="1">${l}</button>`).join('')}</div>
      <div class="small muted" style="margin-top:6px">${Math.ceil(n / cur)} trip${Math.ceil(n / cur) > 1 ? 's' : ''} per plan. ${cur < n ? 'Pantry items come on trip 1; fresh food is bought right before you cook it.' : 'Everything in one run.'}</div>`;
    })()}
    <h3 style="margin-top:14px">Week starts</h3>
    ${seg('startDay', DAY_NAMES.map((d, i) => [i, d]), true)}
    <h3 style="margin-top:14px">Weeknight cook time</h3>
    ${seg('maxTime', [[20, '20m'], [30, '30m'], [45, '45m'], [0, 'Any']], true)}
  </div>

  <div class="card section">
    <div class="row between"><div class="eyebrow">Your stores</div>
      <input class="field" style="width:96px;padding:7px 10px;text-align:center" inputmode="numeric" maxlength="5" placeholder="ZIP" value="${esc(p.zip)}" data-f="zip"></div>
    ${STORE_IDS.map((s) => `<div class="store-tile"><span class="dot" style="background:${STORES[s].color}"></span>
      <div class="grow"><div style="font-weight:600">${STORES[s].name}</div>
      <div class="small muted">${storeAddress(s) ? esc(storeAddress(s)) : s === 'samsclub' ? 'Bulk packs, best unit price' : s === 'groceryoutlet' ? 'Deep discounts, stock varies week to week' : s === 'foodlion' ? 'Quick runs, MVP deals' : s === 'aldi' ? 'Low store-brand prices, smaller selection' : 'Pickup and delivery'}</div></div>
      <button class="switch ${p.stores[s] ? 'on' : ''}" data-a="store" data-v="${s}" aria-label="${STORES[s].name}"></button></div>`).join('')}
    <h3 style="margin-top:12px">Max stores per week</h3>
    ${seg('maxStores', [[1, '1'], [2, '2'], [3, '3'], [4, '4']], true)}
    <h3 style="margin-top:14px">Optimize for</h3>
    ${seg('priceMode', [['week', 'Lowest bill this week'], ['unit', 'Best unit price']])}
    <div style="margin-top:6px">
    ${tog('goLimited', 'Grocery Outlet for pantry and dairy only', 'Their meat and produce change weekly, so the plan won\'t count on them')}
    ${tog('buyStaples', 'Put staples on the list', 'Salt, oil, spices and soy sauce. Off means you already have them.')}
    </div>
  </div>

  <div class="card section">
    <div class="row" style="gap:8px;margin-bottom:6px"><span style="color:var(--ember);width:18px;display:inline-flex">${ICON.spark}</span><div class="eyebrow">AI recipes</div></div>
    ${ui.ai === 'sample'
      ? `<p class="small muted" style="margin:0 0 10px">Claude is built in here. It writes fresh recipes for your family each week, priced against your stores. Tell it anything it should know.</p>`
      : `<p class="small muted" style="margin:0 0 10px">Paste an Anthropic API key and Claude writes fresh recipes for your family each week, priced against your stores. Without one, Hearth plans from its built-in library. The key stays on this device.</p>
    <input class="field" type="password" autocomplete="off" placeholder="sk-ant-..." value="${esc(p.apiKey)}" data-f="apiKey">`}
    <textarea class="field" style="margin-top:10px;min-height:76px" placeholder="Notes for Claude: 'kids hate mushrooms', 'grill on weekends', 'more Mexican food'" data-f="notes">${esc(p.notes)}</textarea>
  </div>

  <button class="btn ember" data-a="generate">${ICON.flame}${st.plan ? 'Rebuild my week' : 'Build my week'}</button>
  ${ui.ai === 'sample' || p.apiKey ? `<button class="btn ghost" style="margin-top:10px" data-a="aiGenerate">${ICON.spark}Build it with fresh AI recipes</button>` : ''}
  <p class="small muted" style="text-align:center;margin-top:14px">Prices are estimates until you enter what you actually paid. Hearth learns your stores from there.</p>
  <p class="small muted" style="text-align:center;margin-top:4px">${SYNC_LABEL[sync.status] || ''}</p>`;
}

function loLabel(i, slot) {
  const src = sourceOf(st.plan, i, slot);
  if (!src) return 'Leftovers';
  if (st.plan.mode === 'batch') {
    const ses = (st.plan.sessions || []).find((x) => src[0] >= x.start && src[0] < x.end);
    return `From ${dayDate(ses ? ses.start : src[0]).toLocaleDateString(undefined, { weekday: 'long' })}'s prep · reheat and eat`;
  }
  return src[0] === i - 1 ? 'From last night' : `Leftovers from ${dayDate(src[0]).toLocaleDateString(undefined, { weekday: 'long' })}`;
}
function sessionInfo(ses) {
  const people = AGE_GROUPS.reduce((t, g) => t + (st.profile.household[g.id] || 0), 0) || 1;
  const items = ses.recipes.map((rid) => {
    const r = recipeById(st, rid);
    const at = slotSeq(st.plan).find(([d, s]) => d >= ses.start && d < ses.end && st.plan.days[d][s] === rid);
    const meals = at ? 1 + linkedLeftovers(st.plan, at[0], at[1]).length : 1;
    const portions = at ? batchMult(st.plan, at[0], at[1], st) * 4 : 4;
    return { r, meals, portions, containers: meals * people };
  }).filter((x) => x.r);
  const slow = items.filter((x) => x.r.t >= 120);
  const active = items.filter((x) => x.r.t < 120).map((x) => x.r.t);
  // Overlapping cook times, plus setup and portioning (about 1 min per 3 containers).
  const boxes = items.reduce((t, x) => t + x.containers, 0);
  const mins = Math.round((active.reduce((a, b) => a + b, 0) * 0.8 + (slow.length ? 20 : 0) + 10 + boxes / 3) / 5) * 5;
  return { items, mins, containers: items.reduce((t, x) => t + x.containers, 0), slow };
}
function prepCard(ses, idx) {
  const info = sessionInfo(ses);
  const day = dayDate(ses.start).toLocaleDateString(undefined, { weekday: 'long' });
  return `<div class="card prep">
    <div class="row between"><div class="eyebrow">${day} prep</div><span class="small muted">about ${info.mins} min${info.slow.length ? ' + slow cooker' : ''}</span></div>
    <h2 style="margin:6px 0 10px">Cook once, eat through ${dayDate(ses.end - 1).toLocaleDateString(undefined, { weekday: 'long' })}</h2>
    ${info.items.map((x) => `<div class="ing"><span>${esc(x.r.n)}</span><span class="q">${x.portions.toFixed(1)} portions · ${x.meals} meals</span></div>`).join('')}
    <div class="row between" style="margin-top:12px"><span class="small muted">${info.containers} containers</span>
      <button class="btn sm" data-a="prepGuide" data-i="${idx}">Prep guide</button></div>
  </div>`;
}

function slotRow(day, i, slot) {
  const id = day[slot];
  const lockKey = i + '-' + slot;
  const locked = st.plan.locked && st.plan.locked[lockKey];
  const label = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' }[slot];
  if (!id) return '';
  const isLo = id.startsWith('lo:');
  const r = recipeById(st, isLo ? id.slice(3) : id);
  if (!r) return '';
  const tags = r.tags.filter((t) => st.profile.goals.includes(t)).slice(0, 2)
    .map((t) => `<span class="tag">${GOALS.find((g) => g.id === t).label}</span>`).join('');
  return `<div class="meal ${slot} ${isLo ? 'lo' : ''}">
    <div class="slot">${label}</div>
    <div class="grow">
      <button class="title" data-a="open" data-id="${r.id}" data-day="${i}" data-slot="${slot}">${isLo && st.plan.mode !== 'batch' ? 'Leftovers: ' : ''}${esc(r.n)}</button>
      <div class="meta">${isLo ? loLabel(i, slot) : `${r.t >= 120 ? 'Slow cooker' : r.t + ' min'}${r.mac[0] > 0 ? ' · ' + r.mac[1] + 'g protein' : ''}`} ${r.ai ? '<span class="tag ai">AI</span>' : ''}${isLo ? '' : tags}</div>
    </div>
    <button class="icon-btn ${locked ? 'on' : ''}" data-a="lock" data-k="${lockKey}" aria-label="lock">${locked ? ICON.lock : ICON.unlock}</button>
    <button class="icon-btn" data-a="swap" data-day="${i}" data-slot="${slot}" aria-label="swap">${ICON.swap}</button>
  </div>`;
}

function viewPlan() {
  if (!st.plan) {
    return `<div class="empty">${ICON.flame}<h2>No week planned yet</h2><p class="muted">Set your budget and family, then build your week.</p>
      <button class="btn ember" style="max-width:280px;margin:10px auto 0" data-a="tab" data-v="setup">Set up</button></div>`;
  }
  const p = st.profile;
  const cart = currentCart();
  const budget = planBudget(p, st.plan.days.length);
  const pct = Math.min(100, (cart.total / budget) * 100);
  const over = cart.total > budget;
  const n = st.plan.days.map((d) => dayNutrition(st.plan, d, st));
  const avg = [0, 1, 2, 3].map((k) => Math.round(n.reduce((s, x) => s + x[k], 0) / n.length));
  const byStore = {};
  cart.items.forEach((x) => { const k = x.store || 'none'; byStore[k] = (byStore[k] || 0) + x.cost; });

  return `
  <div class="top"><div class="grow">
    <div class="brand">${ICON.flame}Hearth</div>
  </div><button class="btn ghost sm" data-a="generate" data-keep="1">${ICON.swap}New week</button></div>

  <div class="card summary">
    <div class="eyebrow">${st.plan.days.length === 7 ? 'Week' : st.plan.days.length + ' days'} from ${fmtDate(dayDate(0))}</div>
    <div class="row between" style="align-items:flex-end">
      <h1 class="num">${money0(cart.total)}</h1>
      <div class="small ${over ? '' : 'muted'}" style="${over ? 'color:var(--danger);font-weight:600' : ''};padding-bottom:8px">${over ? money0(cart.total - budget) + ' over' : money0(budget - cart.total) + ' under'} your ${money0(budget)} budget${st.plan.days.length !== 7 ? ` for ${st.plan.days.length} days` : ''}</div>
    </div>
    <div class="meter ${over ? 'over' : ''}"><i style="width:${pct}%"></i></div>
    ${cart.trips.length > 1 ? `<div class="small muted" style="margin-bottom:8px">${cart.trips.map((t, i) => { const L = tripLabel(t, i); return `${L.title} ${L.when}: <b class="num" style="color:var(--ink)">${money0(t.total)}</b>`; }).join(' · ')}</div>` : ''}
    <div class="chips">${Object.entries(byStore).map(([s, v]) => `<span class="chip sm" style="cursor:default"><span class="dot" style="display:inline-block;margin-right:6px;background:${STORES[s] ? STORES[s].color : '#999'}"></span>${STORES[s] ? STORES[s].name : 'Not found'} ${money0(v)}</span>`).join('')}</div>
    <div class="stats">
      <div class="stat"><b class="num">${avg[0].toLocaleString()}</b><span>cal / day</span></div>
      <div class="stat"><b class="num">${avg[1]}g</b><span>protein</span></div>
      <div class="stat"><b class="num">${avg[2]}g</b><span>carbs</span></div>
      <div class="stat"><b class="num">${avg[3]}g</b><span>fat</span></div>
    </div>
    <div class="small muted" style="margin-top:8px">Per adult portion, planned meals only. Snacks not included.</div>
    ${IN_CLAUDE ? `<div class="small muted" style="margin-top:4px">${SYNC_LABEL[sync.status] || ''}</div>` : ''}
    ${(() => {
      const ver = cart.items.filter((x) => x.src !== 'est');
      const pct = cart.items.length ? Math.round(ver.reduce((t, x) => t + x.cost, 0) / Math.max(1, cart.total) * 100) : 0;
      const wk = st.weeks[weekKey()] || { receipts: [] };
      const spent = wk.receipts.reduce((t, r) => t + r.total, 0);
      return `<div class="divider"></div>
      <div class="row between small"><span class="muted">Priced from real Salisbury prices</span><b class="num">${pct}%</b></div>
      <div class="meter" style="height:5px;margin:6px 0 12px"><i style="width:${pct}%;background:var(--ink-2)"></i></div>
      <div class="row between"><div><div class="small muted">Spent this ${st.plan.days.length === 7 ? 'week' : 'plan'}</div><b class="num" style="font-family:var(--serif);font-size:20px">${money(spent)}</b>${spent ? ` <span class="small ${spent > budget ? '' : 'muted'}" style="${spent > budget ? 'color:var(--danger)' : ''}">${spent > budget ? money0(spent - budget) + ' over budget' : money0(budget - spent) + ' left'}</span>` : ''}</div>
      <button class="btn ghost sm" data-a="receipt">${ICON.plus}Log receipt</button></div>`;
    })()}
    ${over ? `<div class="notice" style="margin:12px 0 0">Over budget. Tap <b>New week</b> to reshuffle, lock the meals you like first, add Sam's Club, or raise the max stores.</div>` : ''}
  </div>

  ${st.plan.days.map((d, i) => {
    const date = dayDate(i);
    const sesIdx = st.plan.mode === 'batch' && st.plan.sessions ? st.plan.sessions.findIndex((x) => x.start === i) : -1;
    return `${sesIdx >= 0 ? prepCard(st.plan.sessions[sesIdx], sesIdx) : ''}<div class="day">
      <div class="day-head"><h2>${date.toLocaleDateString(undefined, { weekday: 'long' })}</h2><span class="small muted grow">${fmtDate(date)}</span>
        ${(() => { const pr = activePerson(); if (!pr) return ''; const t = macroTargets(pr); const m = personDay(pr, d, st.plan, st);
          return `<span class="small num" title="${esc(pr.name)}"><b style="color:${pctColor(m[0] / t.cal * 100, 'cal')}">${m[0].toLocaleString()}</b> cal · <b style="color:${pctColor(m[1] / t.p * 100, 'p')}">${m[1]}g</b> P</span>`; })()}</div>
      <div class="card tight">${['breakfast', 'lunch', 'dinner'].map((s) => slotRow(d, i, s)).join('')}</div>
    </div>`;
  }).join('')}
  ${historyCard()}`;
}

function historyCard() {
  const rows = Object.entries(st.weeks).filter(([, w]) => w.receipts && w.receipts.length).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 8);
  if (!rows.length) return '';
  const max = Math.max(st.profile.budget, ...rows.map(([, w]) => Math.max(w.est || 0, w.receipts.reduce((t, r) => t + r.total, 0))));
  return `<div class="card"><div class="eyebrow" style="margin-bottom:12px">Budget history</div>
    ${rows.map(([k, w]) => {
      const spent = w.receipts.reduce((t, r) => t + r.total, 0);
      const over = spent > (w.budget || st.profile.budget);
      return `<div style="margin-bottom:12px"><div class="row between small"><span>Week of ${fmtShort(k + 'T12:00:00')}</span>
        <span class="num"><b style="color:${over ? 'var(--danger)' : 'var(--ink)'}">${money0(spent)}</b> <span class="muted">spent · ${money0(w.est || 0)} planned</span></span></div>
        <div class="meter" style="height:6px;margin:5px 0 0;position:relative"><i style="width:${Math.min(100, spent / max * 100)}%;${over ? 'background:var(--danger)' : ''}"></i></div></div>`;
    }).join('')}
    <div class="small muted">${(() => {
      const d = rows.map(([, w]) => w.receipts.reduce((t, r) => t + r.total, 0) - (w.est || 0)).filter((x) => isFinite(x));
      const avg = d.reduce((a, b) => a + b, 0) / d.length;
      return d.length ? `On average you spend ${money0(Math.abs(avg))} ${avg >= 0 ? 'more' : 'less'} than planned. ${avg > 8 ? 'Log real prices on your most-bought items to tighten the estimates.' : ''}` : '';
    })()}</div></div>`;
}

function macroBar(label, val, target, kind, unit) {
  const pct = target ? Math.round(val / target * 100) : 0;
  return `<div style="margin-bottom:10px"><div class="row between small"><span>${label}</span>
    <span class="num"><b>${Math.round(val).toLocaleString()}${unit}</b> <span class="muted">/ ${Math.round(target).toLocaleString()}${unit} · ${pct}%</span></span></div>
    <div class="meter" style="height:7px;margin:5px 0 0"><i style="width:${Math.min(100, pct)}%;background:${pctColor(pct, kind)}"></i></div></div>`;
}

function personForm(pr) {
  const seg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button class="${String(pr[k]) === String(v) ? 'on' : ''}" data-a="pset" data-k="${k}" data-v="${v}">${l}</button>`).join('')}</div>`;
  const ft = Math.floor(pr.heightIn / 12), inch = Math.round(pr.heightIn % 12);
  return `<div class="card section">
    <div class="row between"><div class="eyebrow">Stats</div><button class="mini" data-a="pdone">Done</button></div>
    <label class="small muted" style="display:block;margin-top:10px">Name</label><input class="field" data-pf="name" value="${esc(pr.name)}">
    <div class="row" style="gap:10px;margin-top:10px">
      <label class="grow"><span class="small muted">Age</span><input class="field" inputmode="numeric" data-pf="age" value="${pr.age}"></label>
      <label class="grow"><span class="small muted">Weight (lb)</span><input class="field" inputmode="decimal" data-pf="weightLb" value="${pr.weightLb}"></label>
    </div>
    <div class="row" style="gap:10px;margin-top:10px">
      <label class="grow"><span class="small muted">Height (ft)</span><input class="field" inputmode="numeric" data-pf="ft" value="${ft}"></label>
      <label class="grow"><span class="small muted">Height (in)</span><input class="field" inputmode="numeric" data-pf="in" value="${inch}"></label>
    </div>
    <h3 style="margin-top:14px">Sex (for the calorie formula)</h3>${seg('sex', [['m', 'Male'], ['f', 'Female']])}
    <h3 style="margin-top:14px">Goal</h3>${seg('goal', BODY_GOALS.map((g) => [g.id, g.label]))}
    <h3 style="margin-top:14px">Activity</h3>
    <div class="chips">${ACTIVITY.map((a) => `<button class="chip sm ${pr.activity === a.id ? 'on' : ''}" data-a="pset" data-k="activity" data-v="${a.id}">${a.label}</button>`).join('')}</div>
    <h3 style="margin-top:14px">Protein per lb of bodyweight</h3>${seg('proteinPerLb', [[0.7, '0.7 g'], [0.8, '0.8 g'], [1, '1.0 g'], [1.2, '1.2 g']])}
    <div class="small muted" style="margin-top:6px">1.0 g per lb is the standard for lifting while cutting. Use your goal weight if you're well above it.</div>
    <h3 style="margin-top:14px">Carb style</h3>${seg('style', [['balanced', 'Balanced'], ['lowcarb', 'Low carb']])}
    ${st.people.length > 1 ? `<button class="mini" style="margin-top:14px;color:var(--danger)" data-a="pdel">Remove ${esc(pr.name)}</button>` : ''}
  </div>`;
}

function viewMacros() {
  const head = `<div class="top"><div class="grow"><div class="brand">${ICON.flame}Hearth</div><h1>Macros</h1></div></div>`;
  if (!st.people.length) {
    return head + `<div class="card"><p style="margin-top:0">Set your stats and goal. Hearth works out your calorie and macro targets, sizes your plate so the week's meals hit them, and tells you exactly where you're short.</p>
      <button class="btn ember" data-a="padd">${ICON.target}Set up my macros</button></div>`;
  }
  const pr = activePerson();
  const t = macroTargets(pr);
  const goal = BODY_GOALS.find((g) => g.id === pr.goal);
  let out = head + `<div class="chips" style="margin-bottom:14px">${st.people.map((x) => `<button class="chip ${x.id === pr.id ? 'on' : ''}" data-a="psel" data-id="${x.id}">${esc(x.name)}</button>`).join('')}
    ${st.people.length < 4 ? '<button class="chip" data-a="padd">+ Person</button>' : ''}</div>`;
  if (ui.editPerson === pr.id) out += personForm(pr);

  out += `<div class="card summary">
    <div class="row between"><div class="eyebrow">${esc(pr.name)}'s daily target</div><button class="mini" data-a="pedit">Edit stats</button></div>
    <h1 class="num">${t.cal.toLocaleString()} <span style="font-size:18px;font-weight:400" class="muted">cal</span></h1>
    <div class="stats" style="grid-template-columns:repeat(3,1fr)">
      <div class="stat"><b>${t.p}g</b><span>protein</span></div><div class="stat"><b>${t.c}g</b><span>carbs</span></div><div class="stat"><b>${t.f}g</b><span>fat</span></div>
    </div>
    <div class="small muted" style="margin-top:10px">${pr.weightLb} lb · ${Math.floor(pr.heightIn / 12)}'${Math.round(pr.heightIn % 12)}" · ${pr.age}. Burns about ${t.tdee.toLocaleString()} cal a day (resting ${t.bmr.toLocaleString()}). ${goal.adj ? `${goal.label}: ${Math.abs(goal.adj * 100)}% ${goal.adj < 0 ? 'below' : 'above'} that, about ${Math.abs(Math.round(goal.adj * t.tdee * 7 / 3500 * 10) / 10)} lb a week.` : 'Maintenance calories.'}</div>
  </div>`;

  if (!st.plan) return out + `<div class="notice">Build a week to see how the plan measures up against these targets.</div>`;

  const k = effPortion(pr);
  const days = st.plan.days.map((d) => personDay(pr, d, st.plan, st));
  const avg = avgDay(days);
  const sug = suggestedPortion(pr, st.plan, st);
  const unknown = st.plan.days.some((d) => ['breakfast', 'lunch', 'dinner'].some((sl) => { const id = d[sl]; const r = id && recipeById(st, id.replace('lo:', '')); return r && !(r.mac && r.mac[0] > 0); }));

  out += `<div class="card">
    <div class="eyebrow" style="margin-bottom:6px">If you follow the plan exactly</div>
    <div class="small muted" style="margin-bottom:12px">Daily average this week${(pr.boosters || []).length ? ', snacks included' : ''}.</div>
    ${macroBar('Calories', avg[0], t.cal, 'cal', '')}
    ${macroBar('Protein', avg[1], t.p, 'p', 'g')}
    ${macroBar('Carbs', avg[2], t.c, 'c', 'g')}
    ${macroBar('Fat', avg[3], t.f, 'f', 'g')}
    <div class="divider"></div>
    <div class="row between"><div><div style="font-weight:600">Your plate size</div><div class="small muted">${pr.portion ? 'Set by you' : 'Auto: sized to hit your calories'}${Math.abs(k - 1) > 0.01 ? `. Adds ${k > 1 ? '+' : ''}${(k - 1).toFixed(2)} portions to the grocery list.` : ''}</div></div>
      <div class="stepper" style="border:0;padding:0"><div class="ctrl"><button data-a="pportion" data-d="-0.05">−</button><b style="min-width:44px">${k.toFixed(2)}×</b><button data-a="pportion" data-d="0.05">+</button></div></div></div>
    ${pr.portion ? `<button class="mini" style="margin-top:8px" data-a="pauto">Back to auto (${sug.toFixed(2)}×)</button>` : ''}
    ${unknown ? '<div class="notice" style="margin:12px 0 0">One or more meals this week has no nutrition data, so these totals run low.</div>' : ''}
  </div>`;

  // insights
  const tips = [];
  const gapP = t.p - avg[1];
  if (gapP >= 8) tips.push(`<b>${Math.round(gapP)}g short on protein</b> each day. Add a snack below or swap in higher-protein dinners.`);
  else tips.push(`<b>Protein is covered.</b> ${Math.round(avg[1])}g a day against a ${t.p}g target.`);
  if (avg[2] > t.c * 1.15) tips.push(`<b>Carbs run ${Math.round(avg[2] - t.c)}g high.</b> Halve the rice or pasta on your plate, or turn on Low carb in Setup goals.`);
  if (avg[3] > t.f * 1.2) tips.push(`<b>Fat runs ${Math.round(avg[3] - t.f)}g high.</b> Go easy on cheese and butter, or pick leaner dinners.`);
  if (k > 1.6) tips.push('Your plate is big compared with a standard portion. That works, but adding a snack keeps meals a normal size.');
  const picks = suggestBoosters(pr, st.plan, st);
  out += `<div class="card"><div class="eyebrow" style="margin-bottom:10px">What to adjust</div>
    ${tips.map((x) => `<p class="small" style="margin:0 0 8px">${x}</p>`).join('')}
    ${picks.length ? `<h3 style="margin-top:12px">Suggested daily snacks</h3>${picks.map((b) => `<div class="ing"><span>${esc(b.name)}<br><span class="small muted">${b.mac[0]} cal · ${b.mac[1]}g protein</span></span>
      <button class="btn sm" data-a="boost" data-id="${b.id}">${ICON.plus}Add</button></div>`).join('')}` : ''}
    ${(pr.boosters || []).length ? `<h3 style="margin-top:14px">Daily snacks on the list</h3>${pr.boosters.map((id) => { const b = BOOSTERS.find((x) => x.id === id); return b ? `<div class="ing"><span>${esc(b.name)}<br><span class="small muted">${b.mac[0]} cal · ${b.mac[1]}g protein</span></span>
      <button class="mini" data-a="unboost" data-id="${b.id}">Remove</button></div>` : ''; }).join('')}<div class="small muted" style="margin-top:6px">Snacks go on the grocery list for every day of the plan.</div>` : ''}
  </div>`;

  out += `<div class="card tight"><div class="store-head"><h2 class="grow">Day by day</h2><span class="small muted">cal · P · C · F</span></div>
    ${st.plan.days.map((d, i) => { const m = days[i]; return `<div class="item" style="align-items:center"><div class="grow"><b>${dayDate(i).toLocaleDateString(undefined, { weekday: 'short' })}</b>
      <div class="meter" style="height:5px;margin:6px 0 0"><i style="width:${Math.min(100, m[1] / t.p * 100)}%;background:${pctColor(m[1] / t.p * 100, 'p')}"></i></div></div>
      <div class="num small" style="text-align:right"><b style="color:${pctColor(m[0] / t.cal * 100, 'cal')}">${m[0].toLocaleString()}</b> · ${m[1]}g · ${m[2]}g · ${m[3]}g</div></div>`; }).join('')}
    <div class="small muted" style="padding:10px 16px 14px">Bar shows protein against target. Recipe nutrition is estimated per portion, so treat this as a close guide, not a lab result.</div></div>`;
  return out;
}

function invLabel(id) {
  const e = st.inventory[id];
  if (!e) return '';
  if (e.level === 'plenty') return 'Plenty';
  if (e.level === 'some') return 'Some';
  return fmtQty(Number(e.qty) || 0, CATALOG[id].unit);
}
function pantryRow(id, use) {
  const it = CATALOG[id];
  const e = st.inventory[id];
  const u = use[id];
  const have = invAvail(id, st);
  const short = st.plan ? (() => { const need = needsFor(st.plan, st)[id]; return need && have !== Infinity && need.qty > have + 1e-6 ? need.qty - have : 0; })() : 0;
  const unitWord = { ct: 'count', clove: 'cloves', slice: 'slices' }[it.unit] || it.unit;
  return `<div class="item" style="align-items:flex-start">
    <div class="grow">
      <div class="name">${esc(it.name)}</div>
      ${u ? `<div class="sub" style="color:var(--sage)">This plan uses ${fmtQty(u.amt, it.unit)} · ${esc([...u.for].slice(0, 2).join(', '))}</div>` : '<div class="sub">Not in this plan</div>'}
      ${short ? `<div class="sub" style="color:#B8862B">Short ${fmtQty(short, it.unit)}, the rest is on the list</div>` : ''}
      <div class="row wrap" style="gap:6px;margin-top:8px">
        <input class="field inv-qty" inputmode="decimal" data-inv="${id}" value="${e.level ? '' : (Number(e.qty) || '')}" placeholder="Amount">
        <span class="small muted">${unitWord}</span>
        <button class="chip sm ${e.level === 'some' ? 'on' : ''}" data-a="invLevel" data-id="${id}" data-v="some">Some</button>
        <button class="chip sm ${e.level === 'plenty' ? 'on' : ''}" data-a="invLevel" data-id="${id}" data-v="plenty">Plenty</button>
      </div>
    </div>
    <button class="mini" data-a="invDel" data-id="${id}">Remove</button>
  </div>`;
}
function viewPantry() {
  const ids = Object.keys(st.inventory).filter((id) => CATALOG[id]);
  const use = st.plan ? pantryUse(st.plan, st) : {};
  const saved = Object.entries(use).reduce((t, [id, u]) => t + (isFinite(u.amt) ? u.amt * CATALOG[id].price / CATALOG[id].pk : 0), 0);
  const options = Object.values(CATALOG).filter((it) => !st.inventory[it.id]).sort((a, b) => a.name.localeCompare(b.name));
  let body = AISLES.map(([a, label]) => {
    const list = ids.filter((id) => CATALOG[id].aisle === a).sort((x, y) => CATALOG[x].name.localeCompare(CATALOG[y].name));
    if (!list.length) return '';
    return `<div class="card tight"><div class="store-head"><h2 class="grow">${label}</h2><span class="small muted">${list.length}</span></div>${list.map((id) => pantryRow(id, use)).join('')}</div>`;
  }).join('');
  if (st.otherPantry.length) {
    body += `<div class="card"><div class="eyebrow" style="margin-bottom:8px">Other things on hand</div>
      <div class="chips">${st.otherPantry.map((x, i) => `<span class="chip sm" style="cursor:default">${esc(x)} <button class="mini" data-a="otherDel" data-i="${i}" aria-label="remove">×</button></span>`).join('')}</div>
      <div class="small muted" style="margin-top:8px">Claude sees these when it writes recipes.</div></div>`;
  }
  return `
  <div class="top"><div class="grow"><div class="brand">${ICON.flame}Hearth</div><h1>Pantry</h1>
    <div class="muted">${ids.length + st.otherPantry.length} items on hand${saved >= 1 ? ` · this plan uses about <b class="num" style="color:var(--sage)">${money0(saved)}</b> of it` : ''}</div></div></div>
  <div class="card">
    <div class="eyebrow" style="margin-bottom:8px">Tell Hearth what you have</div>
    <textarea class="field" id="pantryText" style="min-height:90px" placeholder="3 lb ground beef, 5 lb chicken breast, 20 oz shredded mozzarella, carrots, kale, plenty of cheese..."></textarea>
    <button class="btn ember" style="margin-top:10px" data-a="invParse">${ICON.plus}Add to pantry</button>
    <div class="small muted" style="margin-top:8px">Type it like you'd text it. No amount means "some". Hearth subtracts the pantry from your grocery list and plans meals around it.</div>
  </div>
  <div class="row" style="gap:8px;margin-bottom:14px">
    <select class="field grow" id="invPick"><option value="">Add one item...</option>${options.map((it) => `<option value="${it.id}">${esc(it.name)}</option>`).join('')}</select>
    <button class="btn sm" data-a="invPickAdd">Add</button>
  </div>
  ${body || '<div class="notice">Your pantry is empty. Add what you have above.</div>'}
  ${st.plan && Object.keys(use).length ? `<button class="btn ghost" style="margin-top:4px" data-a="invCooked">Cooked this plan: subtract what it used</button>` : ''}
  <p class="small muted" style="text-align:center;margin-top:12px">Spices, salt, oil and soy sauce count as on hand unless you turn on "Put staples on the list" in Setup.</p>`;
}

function recipeCard(r) {
  const fav = st.favorites.includes(r.id);
  return `<button class="rcard" data-a="open" data-id="${r.id}">
    <span class="badge" style="background:${PRO_COLOR[r.pro] || '#7A6F62'}">${esc(r.n[0])}</span>
    <span class="grow"><span class="t" style="display:block">${esc(r.n)}</span>
    <span class="small muted">${MEAL_NAME[r.m]} · ${r.t >= 120 ? 'Slow cooker' : r.t + ' min'}${r.mac[0] > 0 ? ` · ${r.mac[0]} cal · ${r.mac[1]}g protein` : ''} ${r.ai ? '<span class="tag ai">AI</span>' : ''}${r.id.startsWith('my-') ? '<span class="tag">Mine</span>' : ''}</span></span>
    ${fav ? `<span style="color:var(--ember);width:18px">${ICON.star}</span>` : ''}
  </button>`;
}

function viewRecipes() {
  const q = ui.q.toLowerCase();
  let list = allRecipes(st).filter((r) => !st.hidden.includes(r.id));
  if (ui.meal !== 'all') list = list.filter((r) => r.m === ui.meal);
  if (ui.rgoal) list = list.filter((r) => r.tags.includes(ui.rgoal));
  if (ui.favOnly) list = list.filter((r) => st.favorites.includes(r.id));
  if (q) list = list.filter((r) => r.n.toLowerCase().includes(q) || r.i.some(([id]) => CATALOG[id] && CATALOG[id].name.toLowerCase().includes(q)));
  const MEAL_ORDER = { b: 0, l: 1, d: 2 };
  list.sort((a, b) => MEAL_ORDER[a.m] - MEAL_ORDER[b.m]);
  const safe = list.filter((r) => !r.allergens.some((a) => st.profile.avoid.includes(a)));
  const blocked = list.length - safe.length;

  return `
  <div class="top"><div class="grow"><div class="brand">${ICON.flame}Hearth</div><h1>Recipes</h1></div>
    <button class="btn sm" data-a="import">${ICON.plus}Add</button></div>
  <input class="field" placeholder="Search recipes or ingredients" value="${esc(ui.q)}" data-ui="q" style="margin-bottom:12px">
  <div class="seg" style="margin-bottom:10px">${[['all', 'All'], ['b', 'Breakfast'], ['l', 'Lunch'], ['d', 'Dinner']].map(([v, l]) =>
    `<button class="${ui.meal === v ? 'on' : ''}" data-a="rmeal" data-v="${v}">${l}</button>`).join('')}</div>
  <div class="chips" style="margin-bottom:14px">
    <button class="chip sm ${ui.favOnly ? 'on' : ''}" data-a="rfav">★ Favorites</button>
    ${GOALS.map((g) => `<button class="chip sm ${ui.rgoal === g.id ? 'on' : ''}" data-a="rgoal" data-v="${g.id}">${g.label}</button>`).join('')}
  </div>
  <div class="card tight">${safe.map(recipeCard).join('') || '<div class="empty muted">Nothing matches.</div>'}</div>
  ${blocked ? `<p class="small muted" style="text-align:center">${blocked} recipe${blocked > 1 ? 's' : ''} hidden for your allergy settings.</p>` : ''}
  ${st.hidden.length ? `<p style="text-align:center"><button class="mini" data-a="unhideAll">Show ${st.hidden.length} recipe${st.hidden.length > 1 ? 's' : ''} you removed</button></p>` : ''}`;
}

function itemRow(x) {
  const it = CATALOG[x.id];
  const key = x.key || x.id;
  const done = !!st.checked[key];
  const s = x.store ? STORES[x.store] : null;
  const href = s ? s.search(it.term) : STORES.walmart.search(it.term);
  return `<div class="item ${done ? 'done' : ''}">
    <button class="check ${done ? 'on' : ''}" data-a="check" data-id="${key}" aria-label="check">${ICON.check}</button>
    <div class="grow">
      <div class="name">${esc(it.name)}</div>
      <div class="sub">Need ${fmtQty(x.qty, it.unit)}${x.gross && x.gross - x.qty > 0.01 ? ` more (have ${fmtQty(x.gross - x.qty, it.unit)})` : ''} · buy ${x.packs} × ${fmtQty(x.pk, it.unit)}</div>
      <div class="sub" style="font-size:11.5px">${esc(x.recipes.slice(0, 2).join(', '))}${x.recipes.length > 2 ? ` +${x.recipes.length - 2}` : ''}</div>
      ${x.desc ? `<div class="sub" style="font-size:11.5px">${esc(x.desc)}</div>` : ''}
      <div class="row" style="gap:12px;margin-top:4px">
        <a class="mini" href="${href}" target="_blank" rel="noopener">${s && !s.online ? 'Weekly ad' : 'Find it'}</a>
        <button class="mini" data-a="have" data-id="${x.id}">Have it</button>
      </div>
    </div>
    <div class="right">
      <button class="price" data-a="price" data-id="${x.id}" data-store="${x.store || ''}">${money(x.cost)}</button>
      ${srcBadge(x)}
      <button class="store-pill" style="background:${s ? s.color : '#999'}" data-a="cycleStore" data-id="${x.id}">${s ? s.name : 'Not found'}</button>
    </div>
  </div>`;
}

function viewList() {
  if (!st.plan) return viewPlan();
  const cart = currentCart();
  const ti = Math.min(ui.trip, cart.trips.length - 1);
  const trip = cart.trips[ti];
  const items = trip.items;
  const doneN = items.filter((x) => st.checked[x.key]).length;
  const neededPantry = Object.keys(needsFor(st.plan, st)).filter((id) => inPantry(id, st));
  let body = '';

  if (st.listGroup === 'store') {
    const groups = {};
    items.forEach((x) => { (groups[x.store || 'none'] = groups[x.store || 'none'] || []).push(x); });
    const order = [...STORE_IDS, 'none'].filter((s) => groups[s]);
    body = order.map((s) => {
      const list = groups[s].sort((a, b) => AISLES.findIndex((x) => x[0] === CATALOG[a.id].aisle) - AISLES.findIndex((x) => x[0] === CATALOG[b.id].aisle));
      const sub = list.reduce((t, x) => t + x.cost, 0);
      const S = STORES[s];
      return `<div class="card tight">
        <div class="store-head"><span class="dot" style="background:${S ? S.color : '#999'}"></span><h2 class="grow">${S ? S.name : 'Not at your stores'}</h2><b class="num">${money(sub)}</b></div>
        ${S && storeAddress(s) ? `<div class="small muted" style="padding:0 16px 8px">${esc(storeAddress(s))}</div>` : ''}
        ${S ? `<div class="links">
          <a class="link-pill" href="${S.online ? S.search('') : S.search()}" target="_blank" rel="noopener">${ICON.ext}${S.online ? 'Open site' : 'Weekly ad'}</a>
          <a class="link-pill" href="${mapsLink(s, st.profile.zip)}" target="_blank" rel="noopener">${ICON.pin}Directions</a>
        </div>` : ''}
        ${list.map(itemRow).join('')}
      </div>`;
    }).join('');
  } else {
    body = AISLES.map(([a, label]) => {
      const list = items.filter((x) => CATALOG[x.id].aisle === a);
      if (!list.length) return '';
      return `<div class="card tight"><div class="store-head"><h2 class="grow">${label}</h2><b class="num">${money(list.reduce((t, x) => t + x.cost, 0))}</b></div>${list.map(itemRow).join('')}</div>`;
    }).join('');
  }

  return `
  <div class="top"><div class="grow"><div class="brand">${ICON.flame}Hearth</div><h1>Grocery list</h1>
    <div class="muted">${items.length} items · ${doneN} in the cart · <b class="num" style="color:var(--ink)">${money(trip.total)}</b></div></div></div>
  ${cart.trips.length > 1 ? `<div class="trips">${cart.trips.map((t, i) => { const L = tripLabel(t, i); const left = t.items.filter((x) => !st.checked[x.key]).length;
    return `<button class="trip ${i === ti ? 'on' : ''}" data-a="trip" data-v="${i}"><b>${L.title}</b><span>${L.when}</span><span class="num">${money0(t.total)}${left ? '' : ' · done'}</span></button>`; }).join('')}</div>
  <div class="small muted" style="margin:-4px 0 12px">Covers meals ${tripLabel(trip, ti).covers}.${ti === 0 ? ' Includes all pantry and frozen items for the plan.' : ' Fresh food only.'}</div>` : ''}
  <div class="seg" style="margin-bottom:12px">
    <button class="${st.listGroup === 'store' ? 'on' : ''}" data-a="group" data-v="store">By store</button>
    <button class="${st.listGroup === 'aisle' ? 'on' : ''}" data-a="group" data-v="aisle">By aisle</button>
  </div>
  ${(() => { const u = pantryUse(st.plan, st); const n = Object.keys(u).filter((id) => !CATALOG[id].staple).length; return n ? `<div class="notice" style="background:var(--sage-soft);color:var(--sage)"><b>${n} items</b> come from your pantry and aren't on this list. <button class="mini" data-a="tab" data-v="pantry">See pantry</button></div>` : ''; })()}
  <div class="notice"><b>Verified</b> prices come from your Salisbury stores and refresh weekly. Tap any price to enter what you actually paid; your price always wins. Tap the store tag to move an item.</div>
  ${body}
  ${neededPantry.length ? `<div class="card"><div class="eyebrow" style="margin-bottom:8px">Assumed in your pantry</div>
    <div class="chips">${neededPantry.map((id) => `<button class="chip sm" data-a="need" data-id="${id}">${esc(CATALOG[id].name)} +</button>`).join('')}</div>
    <div class="small muted" style="margin-top:8px">Out of something? Tap it to add it to the list.</div></div>` : ''}
  <div class="row" style="gap:8px">
    <button class="btn ghost" data-a="copy">Copy list</button>
    <button class="btn ghost" data-a="share">Share</button>
    <button class="btn ghost" data-a="uncheck">Reset</button>
  </div>
  <button class="btn" style="margin-top:10px" data-a="receipt">${ICON.plus}Log a receipt</button>`;
}

/* ---------- sheets ---------- */
function sheetRecipe(sh) {
  const r = recipeById(st, sh.id);
  if (!r) return '';
  const F = portionFactor(st.profile);
  let mult = F / 4, meals = 1;
  if (st.plan && sh.day != null && sh.slot) {
    const v = st.plan.days[sh.day][sh.slot] || '';
    const src = v.startsWith('lo:') ? sourceOf(st.plan, sh.day, sh.slot) : [sh.day, sh.slot];
    if (src) { mult = batchMult(st.plan, src[0], src[1], st); meals = 1 + linkedLeftovers(st.plan, src[0], src[1]).length; }
  }
  const portions = mult * 4;
  const fav = st.favorites.includes(r.id);
  const inPlan = sh.day != null;
  const cartItems = st.plan ? Object.fromEntries(currentCart().full.items.map((x) => [x.id, x])) : {};
  return `
    <div class="eyebrow">${MEAL_NAME[r.m]} · ${r.t >= 120 ? 'Slow cooker, ' + Math.round(r.t / 60) + ' hr' : r.t + ' min'}</div>
    <div class="row" style="align-items:flex-start"><h1 class="grow">${esc(r.n)}</h1>
      <button class="icon-btn ${fav ? 'on' : ''}" data-a="fav" data-id="${r.id}" aria-label="favorite">${fav ? ICON.star : ICON.starO}</button></div>
    <div style="margin:4px 0 14px">${r.balanced ? '<span class="tag" style="background:#E3ECF4;color:#2F5F86">Balanced plate</span>' : ''}${r.tags.map((t) => { const g = GOALS.find((x) => x.id === t); return g ? `<span class="tag">${g.label}</span>` : ''; }).join('')}${r.ai ? '<span class="tag ai">AI</span>' : ''}</div>
    ${r.mac && r.mac[0] > 0 ? `<div class="stats" style="margin-top:0">
      <div class="stat"><b>${r.mac[0]}</b><span>calories</span></div><div class="stat"><b>${r.mac[1]}g</b><span>protein</span></div>
      <div class="stat"><b>${r.mac[2]}g</b><span>carbs</span></div><div class="stat"><b>${r.mac[3]}g</b><span>fat</span></div>
    </div>` : `<div class="notice">Nutrition not calculated for this recipe.${ui.ai || st.profile.apiKey ? ' Re-import it to have Claude work out the macros.' : ''}</div>`}
    ${(() => { const pr = activePerson(); if (!pr || !(r.mac && r.mac[0] > 0)) return ''; const k = effPortion(pr);
      return `<div class="notice" style="margin:10px 0 0"><b>${esc(pr.name)}'s plate (${k.toFixed(2)}×):</b> ${Math.round(r.mac[0] * k)} cal · ${Math.round(r.mac[1] * k)}g protein · ${Math.round(r.mac[2] * k)}g carbs · ${Math.round(r.mac[3] * k)}g fat</div>`; })()}
    <div class="divider"></div>
    <div class="row between"><h3 style="margin:0">Ingredients</h3><span class="small muted">${portions.toFixed(1)} adult portions${meals > 1 ? `, covers ${meals} meals` : ''}</span></div>
    ${r.i.map(([id, q]) => {
      const it = CATALOG[id];
      const c = cartItems[id];
      const cost = c ? (c.cost * (q * mult) / c.qty) : null;
      return `<div class="ing"><span>${esc(it.name)}${inPantry(id, st) ? ' <span class="small muted">· pantry</span>' : ''}</span><span class="q">${fmtQty(q * mult, it.unit)}${cost ? ` · ${money(cost)}` : ''}</span></div>`;
    }).join('')}
    <h3 style="margin-top:20px">Steps</h3>
    <ol class="steps">${r.s.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    <div class="row" style="gap:8px;margin-top:6px">
      ${inPlan ? `<button class="btn" data-a="swap" data-day="${sh.day}" data-slot="${sh.slot}">${ICON.swap}Swap</button>` : st.plan ? `<button class="btn" data-a="addTo" data-id="${r.id}">${ICON.plus}Add to week</button>` : ''}
      ${r.id.startsWith('my-') || r.ai ? `<button class="btn ghost" data-a="delRecipe" data-id="${r.id}">Delete</button>` : `<button class="btn ghost" data-a="hide" data-id="${r.id}">Never show</button>`}
    </div>`;
}

function sheetSwap(sh) {
  const alts = alternativesFor(st, sh.day, sh.slot);
  const now = bestCart(needsFor(st.plan, st), st).total;
  return `<div class="eyebrow">Swap ${sh.slot} · ${dayDate(sh.day).toLocaleDateString(undefined, { weekday: 'long' })}</div>
    <h1>Pick a replacement</h1><p class="small muted" style="margin:0 0 6px">Best fits for your goals first. The price shows how this week's total changes.</p>
    ${alts.map((a) => {
      const d = a.cost - now;
      return `<button class="alt" data-a="pick" data-id="${a.r.id}" data-day="${sh.day}" data-slot="${sh.slot}">
        <span class="badge" style="background:${PRO_COLOR[a.r.pro] || '#7A6F62'}">${esc(a.r.n[0])}</span>
        <span class="grow"><b style="font-family:var(--serif);font-size:16px">${esc(a.r.n)}</b><br><span class="small muted">${a.r.t >= 120 ? 'Slow cooker' : a.r.t + ' min'}${a.r.mac[0] > 0 ? ' · ' + a.r.mac[1] + 'g protein' : ''}${a.used ? ' · already this week' : ''}</span></span>
        <span class="small num" style="font-weight:600;color:${d > 0.5 ? 'var(--danger)' : d < -0.5 ? 'var(--sage)' : 'var(--muted)'}">${d > 0.5 ? '+' : d < -0.5 ? '−' : '±'}${money(Math.abs(d))}</span>
      </button>`;
    }).join('')}`;
}

function sheetAddTo(sh) {
  const r = recipeById(st, sh.id);
  const slot = { b: 'breakfast', l: 'lunch', d: 'dinner' }[r.m];
  return `<div class="eyebrow">Add to week</div><h1>${esc(r.n)}</h1><p class="small muted">Replaces the ${slot} on the day you pick.</p>
    ${st.plan.days.map((d, i) => `<button class="alt" data-a="pick" data-id="${r.id}" data-day="${i}" data-slot="${slot}">
      <span class="grow"><b>${dayDate(i).toLocaleDateString(undefined, { weekday: 'long' })}</b><br><span class="small muted">Now: ${d[slot] ? esc((recipeById(st, d[slot].replace('lo:', '')) || {}).n || '') : 'nothing planned'}</span></span></button>`).join('')}`;
}

function sheetPrep(sh) {
  const ses = st.plan.sessions[sh.i];
  const info = sessionInfo(ses);
  const day = dayDate(ses.start).toLocaleDateString(undefined, { weekday: 'long' });
  const oven = (r) => r.s.some((x) => /oven|bake|roast|°F|air fryer/i.test(x));
  const order = [...info.items].sort((a, b) => (b.r.t >= 120) - (a.r.t >= 120) || oven(b.r) - oven(a.r) || b.r.t - a.r.t);
  const rice = order.filter((x) => x.r.i.some(([id]) => ['rice', 'quinoa'].includes(id)));
  return `<div class="eyebrow">${day} prep · about ${info.mins} min</div><h1>Prep guide</h1>
    <div class="notice"><b>Game plan:</b> ${[
      info.slow.length ? `start the slow cooker first (${info.slow.map((x) => esc(x.r.n)).join(', ')})` : '',
      rice.length ? 'get one big pot of rice going for everything that needs it' : '',
      order.some((x) => oven(x.r)) ? 'heat the oven and get sheet pans in' : '',
      'work the stovetop recipes while those cook',
      `portion into ${info.containers} containers, let them cool, lid and fridge`,
    ].filter(Boolean).join(', then ')}.</div>
    ${order.map((x, n) => `<h3 style="margin-top:18px">${n + 1}. ${esc(x.r.n)} <span class="muted" style="font-weight:400">· ${x.portions.toFixed(1)} portions, ${x.containers} containers</span></h3>
      ${x.r.i.filter(([id]) => !inPantry(id, st)).map(([id, q]) => `<div class="ing"><span>${esc(CATALOG[id].name)}</span><span class="q">${fmtQty(q * x.portions / 4, CATALOG[id].unit)}</span></div>`).join('')}
      <ol class="steps" style="margin-top:10px">${x.r.s.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>`).join('')}
    <div class="notice" style="margin-top:6px">Reheat: 2 to 3 min in the microwave with the lid cracked. Anything left on day 4 goes in the freezer.</div>`;
}

function sheetPrice(sh) {
  const it = CATALOG[sh.id];
  const real = st.prices[sh.id] && st.prices[sh.id][sh.store];
  const est = priceAt(sh.id, sh.store, { ...st, prices: {} });
  const cur = real || est || { p: it.price, pk: it.pk };
  const unitWord = it.unit === 'ct' ? 'items' : it.unit;
  return `<div class="eyebrow">What you paid</div><h1>${esc(it.name)}</h1>
    <div class="chips" style="margin:6px 0 16px">${STORE_IDS.filter((s) => st.profile.stores[s]).map((s) =>
      `<button class="chip sm ${s === sh.store ? 'on' : ''}" data-a="priceStore" data-v="${s}">${STORES[s].name}</button>`).join('')}</div>
    <div class="row" style="gap:10px;align-items:flex-end">
      <label class="grow"><span class="small muted">Package price ($)</span><input id="pp" class="field" inputmode="decimal" value="${cur.p.toFixed(2)}"></label>
      <label class="grow"><span class="small muted">Amount in package (${unitWord})</span><input id="pk" class="field" inputmode="decimal" value="${cur.pk}"></label>
    </div>
    <p class="small muted">${est ? `${est.src === 'verified' ? `Verified ${fmtShort(est.asOf)}` : 'Estimate'} here: ${money(est.p)} for ${fmtQty(est.pk, it.unit)}${est.desc ? ` (${esc(est.desc)})` : ''}.` : 'Not normally stocked here.'}${real ? ` You entered ${money(real.p)} on ${new Date(real.at).toLocaleDateString()}.` : ''}
    ${(() => { const m = marketItem(sh.id, sh.store); return m && /^https:\/\//.test(m.src || '') ? ` <a href="${esc(m.src)}" target="_blank" rel="noopener">Source</a>` : ''; })()}</p>
    <button class="btn ember" data-a="savePrice">Save price</button>
    ${real ? '<button class="btn ghost" style="margin-top:8px" data-a="clearPrice">Use the estimate again</button>' : ''}`;
}

function sheetReceipt(sh) {
  const wk = st.weeks[weekKey()] || { receipts: [] };
  return `<div class="eyebrow">Week of ${fmtDate(dayDate(0))}</div><h1>Log a receipt</h1>
    <p class="small muted">Enter the total from your receipt. Hearth tracks real spending against the plan.</p>
    <div class="chips" style="margin:6px 0 14px">${STORE_IDS.map((s) => `<button class="chip sm ${s === sh.store ? 'on' : ''}" data-a="rcStore" data-v="${s}">${STORES[s].name}</button>`).join('')}</div>
    <div class="money"><span>$</span><input id="rcAmt" class="field" inputmode="decimal" placeholder="0.00"></div>
    <button class="btn ember" style="margin-top:12px" data-a="saveReceipt">Save receipt</button>
    ${wk.receipts.length ? `<div class="divider"></div><h3>This week</h3>${wk.receipts.map((r, i) => `<div class="ing"><span>${STORES[r.store] ? STORES[r.store].name : ''} · ${fmtShort(r.at)}</span>
      <span class="row" style="gap:10px"><b class="num">${money(r.total)}</b><button class="mini" data-a="delReceipt" data-i="${i}">Remove</button></span></div>`).join('')}` : ''}`;
}

function sheetImport() {
  return `<div class="eyebrow">Add a recipe</div><h1>Paste any recipe</h1>
    <p class="small muted">Copy a recipe from a website, Instagram caption or your notes app and paste it here. ${ui.ai === 'sample' || st.profile.apiKey ? 'Claude maps it to your stores and works out the nutrition.' : 'Hearth matches ingredients to your stores. Add an API key in Setup for smarter matching.'}</p>
    <textarea class="field" id="importText" style="min-height:220px" placeholder="Grandma's Chicken Pot Pie&#10;&#10;Ingredients&#10;1 lb chicken breast&#10;2 cups mixed vegetables&#10;...&#10;&#10;Instructions&#10;1. Heat oven to 400°F..."></textarea>
    <div class="seg" style="margin:12px 0"><button data-a="impMeal" data-v="b">Breakfast</button><button data-a="impMeal" data-v="l">Lunch</button><button class="on" data-a="impMeal" data-v="d">Dinner</button></div>
    <button class="btn ember" data-a="doImport">Save recipe</button>`;
}

/* ---------- render ---------- */
function render() {
  const view = { setup: viewSetup, plan: viewPlan, recipes: viewRecipes, list: viewList, macros: viewMacros, pantry: viewPantry }[st.tab] || viewSetup;
  const listCount = st.plan ? (() => { const c = currentCart(); const t = c.trips[Math.min(ui.trip, c.trips.length - 1)]; return t.items.filter((x) => !st.checked[x.key]).length; })() : 0;
  const tabs = [['plan', 'Week', ICON.cal], ['recipes', 'Recipes', ICON.book], ['list', 'List', ICON.cart], ['pantry', 'Pantry', ICON.jar], ['macros', 'Macros', ICON.target], ['setup', 'Setup', ICON.sliders]];
  let sheet = '';
  if (ui.sheet) {
    const fn = { recipe: sheetRecipe, swap: sheetSwap, addTo: sheetAddTo, import: sheetImport, price: sheetPrice, receipt: sheetReceipt, prep: sheetPrep }[ui.sheet.type];
    sheet = `<div class="scrim" data-a="close"></div><div class="sheet"><div class="grab"></div><button class="sheet-x" data-a="close" aria-label="Close">×</button>${fn(ui.sheet)}</div>`;
  }
  const scrollY = window.scrollY;
  const sheetEl = document.querySelector('.sheet');
  const sheetSig = ui.sheet ? ui.sheet.type + ':' + (ui.sheet.id || '') + ':' + ui.sheet.day + ':' + ui.sheet.slot : '';
  const sheetScroll = sheetEl && sheetSig === render._sig ? sheetEl.scrollTop : 0;
  render._sig = sheetSig;
  $app.innerHTML = view() + `
    <div class="tabbar"><nav>${tabs.map(([id, l, ic]) => `<button class="${st.tab === id ? 'on' : ''}" data-a="tab" data-v="${id}">${ic}${id === 'list' && listCount ? `<span class="count">${listCount}</span>` : ''}${l}</button>`).join('')}</nav></div>
    ${sheet}
    ${ui.toast ? `<div class="toast">${esc(ui.toast)}</div>` : ''}
    ${ui.loading ? `<div class="loading"><div><div class="spinner"></div><h2>${esc(ui.loading)}</h2>
      <p class="muted small" id="loadSub">${esc(ui.loadingSub || 'Usually under a minute.')}</p>
      ${ui.aiCtl ? '<button class="btn ghost sm" style="margin-top:14px" data-a="cancelAI">Cancel</button>' : ''}</div></div>` : ''}`;
  window.scrollTo(0, scrollY);
  const ns = document.querySelector('.sheet');
  if (ns && sheetEl) ns.scrollTop = sheetScroll;
}

/* ---------- actions ---------- */
function rebuild(keep) {
  st.plan = generatePlan(st, { keepLocked: keep });
  recalcExtra();
  st.plan.weekOf = weekStartDate().toISOString();
  st.checked = {};
  resetChecks();
  save();
}

const actions = {
  tab: (el) => { st.tab = el.dataset.v; ui.sheet = null; save(); render(); window.scrollTo(0, 0); },
  set: (el) => { st.profile[el.dataset.k] = el.dataset.num ? Number(el.dataset.v) : el.dataset.v; save(); render(); },
  toggle: (el) => { st.profile[el.dataset.k] = !st.profile[el.dataset.k]; save(); render(); },
  hh: (el) => { const h = st.profile.household; h[el.dataset.g] = Math.max(0, (h[el.dataset.g] || 0) + Number(el.dataset.d)); save(); render(); },
  goal: (el) => {
    const g = st.profile.goals, v = el.dataset.v;
    st.profile.goals = g.includes(v) ? g.filter((x) => x !== v) : [...g.filter((x) => !((v === 'veg' && x === 'carnivore') || (v === 'carnivore' && x === 'veg'))), v];
    save(); render();
  },
  avoid: (el) => { const a = st.profile.avoid, v = el.dataset.v; st.profile.avoid = a.includes(v) ? a.filter((x) => x !== v) : [...a, v]; save(); render(); },
  store: (el) => { st.profile.stores[el.dataset.v] = !st.profile.stores[el.dataset.v]; save(); render(); },
  generate: (el) => {
    ui.trip = 0;
    if (!Object.values(st.profile.household).some((n) => n > 0)) return toast('Add at least one person first.');
    rebuild(!!el.dataset.keep);
    st.tab = 'plan';
    save(); render(); window.scrollTo(0, 0);
    toast(el.dataset.keep ? 'New week built. Locked meals kept.' : 'Your week is ready.');
  },
  aiGenerate: async () => {
    if (ui.aiCtl) return; // already running
    const p = st.profile;
    const nDays = p.days || 7;
    // Batch prep needs 2 mains + 1 breakfast per session; nightly needs a dinner most nights.
    const sessions = p.prepMode === 'batch' ? prepSessions(nDays, p).length : 0;
    const counts = sessions
      ? { d: Math.min(9, sessions * 2 + 2), b: p.breakfast ? Math.min(3, sessions + 1) : 0, l: 0 }
      : { d: Math.min(9, Math.ceil(nDays * 0.8) + 1), b: p.breakfast ? 3 : 0, l: p.lunch === 'plan' ? 3 : 0 };
    const ctl = new AbortController();
    ui.aiCtl = ctl;
    ui.loading = 'Claude is writing your recipes';
    ui.loadingSub = 'Starting...';
    render();
    try {
      const recipes = await aiGenerateRecipes(st, counts, ({ done, total }) => {
        ui.loadingSub = done ? `Writing recipe ${Math.min(done + 1, total)} of ${total}` : `0 of ${total} written`;
        const el = document.getElementById('loadSub');
        if (el) el.textContent = ui.loadingSub; else render();
      }, ctl.signal);
      // Keep favorited AI recipes, replace the rest.
      st.custom = st.custom.filter((r) => !r.ai || st.favorites.includes(r.id)).concat(recipes);
      // Prefer the new AI recipes this week.
      const fav = st.favorites;
      st.favorites = [...fav, ...recipes.map((r) => r.id)];
      rebuild(true);
      st.favorites = fav;
      st.tab = 'plan';
      save();
      toast(recipes.cancelled ? `Stopped. Kept the ${recipes.length} recipes that finished.` : `${recipes.length} new recipes written for your family${recipes.partial ? ' (one request failed; kept the rest)' : ''}.`);
    } catch (e) {
      const msg = String((e && e.message) || e);
      toast(msg === 'Cancelled.' ? 'Cancelled. Your week is unchanged.' : 'AI error: ' + msg.slice(0, 140));
    }
    ui.aiCtl = null;
    ui.loading = null;
    render();
  },
  cancelAI: () => { if (ui.aiCtl) ui.aiCtl.abort('cancel'); },
  open: (el) => { ui.sheet = { type: 'recipe', id: el.dataset.id, day: el.dataset.day != null ? Number(el.dataset.day) : null, slot: el.dataset.slot || null }; render(); },
  close: () => { ui.sheet = null; render(); },
  lock: (el) => { const L = (st.plan.locked = st.plan.locked || {}); L[el.dataset.k] = !L[el.dataset.k]; save(); render(); },
  swap: (el) => { ui.sheet = { type: 'swap', day: Number(el.dataset.day), slot: el.dataset.slot }; render(); },
  pick: (el) => {
    const d = Number(el.dataset.day), slot = el.dataset.slot, id = el.dataset.id;
    const wasBatch = !!linkedLeftovers(st.plan, d, slot).length;
    swapInPlan(st.plan, d, slot, id);
    if (wasBatch) setTimeout(() => toast('Swapped the whole batch. Its leftover meals follow.'), 50);
    recalcExtra(); save(); ui.sheet = null; render(); toast('Swapped. List updated.');
  },
  addTo: (el) => { ui.sheet = { type: 'addTo', id: el.dataset.id }; render(); },
  fav: (el) => { const f = st.favorites, id = el.dataset.id; st.favorites = f.includes(id) ? f.filter((x) => x !== id) : [...f, id]; save(); render(); },
  hide: (el) => { st.hidden.push(el.dataset.id); ui.sheet = null; save(); render(); toast('Removed. It won\'t be planned again.'); },
  unhideAll: () => { st.hidden = []; save(); render(); },
  delRecipe: (el) => {
    const id = el.dataset.id;
    const used = st.plan && st.plan.days.some((d) => Object.values(d).some((v) => v && v.replace('lo:', '') === id));
    if (used) return toast('Swap it out of this week first.');
    st.custom = st.custom.filter((r) => r.id !== id);
    ui.sheet = null; save(); render();
  },
  rmeal: (el) => { ui.meal = el.dataset.v; render(); },
  rgoal: (el) => { ui.rgoal = ui.rgoal === el.dataset.v ? null : el.dataset.v; render(); },
  rfav: () => { ui.favOnly = !ui.favOnly; render(); },
  import: () => { ui.sheet = { type: 'import', meal: 'd' }; render(); },
  impMeal: (el) => {
    ui.sheet.meal = el.dataset.v;
    el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
  },
  doImport: async () => {
    const text = (document.getElementById('importText') || {}).value || '';
    if (text.trim().length < 20) return toast('Paste the whole recipe first.');
    const meal = ui.sheet.meal || 'd';
    let r;
    if (ui.ai === 'sample' || st.profile.apiKey) {
      const ctl = new AbortController();
      ui.aiCtl = ctl;
      ui.loading = 'Reading your recipe';
      ui.loadingSub = 'Matching ingredients to your stores';
      render();
      try {
        r = await aiParseRecipe(st, text, ctl.signal);
        r.m = meal;
        r.ai = false;
      } catch (e) {
        toast('AI error, using basic matching: ' + String(e.message || e).slice(0, 80));
      }
      ui.aiCtl = null;
      ui.loading = null;
    }
    if (!r) {
      const parsed = parseRecipeText(text);
      if (!parsed.ingredients.length) { render(); return toast('Couldn\'t match any ingredients. Put one ingredient per line.'); }
      r = { id: 'my-' + Math.random().toString(36).slice(2, 8), n: parsed.name, m: meal, t: 30, pro: 'veg', mac: [0, 0, 0, 0], i: parsed.ingredients, s: parsed.steps.length ? parsed.steps : ['Follow your original recipe.'] };
      const proMap = { chicken_breast: 'chicken', chicken_thigh: 'chicken', ground_beef: 'beef', steak: 'beef', chuck_roast: 'beef', ground_turkey: 'turkey', pork_chops: 'pork', pork_shoulder: 'pork', bacon: 'pork', sausage: 'pork', salmon: 'fish', tilapia: 'fish', shrimp: 'shrimp', eggs: 'egg' };
      const main = r.i.map(([id]) => proMap[id]).find(Boolean);
      if (main) r.pro = main;
      if (parsed.unmatched.length) setTimeout(() => toast(`Skipped: ${parsed.unmatched.slice(0, 3).join(', ')}`), 300);
    }
    st.custom.push(r);
    save();
    ui.sheet = { type: 'recipe', id: r.id, day: null, slot: null };
    st.tab = 'recipes';
    render();
  },
  check: (el) => {
    const id = el.dataset.id, val = !st.checked[id];
    if (val) st.checked[id] = true; else delete st.checked[id];
    saveLocal(); render(); pushCheck(id, val);
  },
  uncheck: () => { st.checked = {}; saveLocal(); render(); resetChecks(); },
  prepGuide: (el) => { ui.sheet = { type: 'prep', i: Number(el.dataset.i) }; render(); },
  trip: (el) => { ui.trip = Number(el.dataset.v); render(); window.scrollTo(0, 0); },
  group: (el) => { st.listGroup = el.dataset.v; save(); render(); },
  have: (el) => { st.inventory[el.dataset.id] = { level: 'plenty', at: Date.now() }; save(); render(); toast(`${CATALOG[el.dataset.id].name} added to your pantry.`); },
  need: (el) => { st.pantry[el.dataset.id] = false; delete st.inventory[el.dataset.id]; save(); render(); },
  cycleStore: (el) => {
    const id = el.dataset.id;
    const opts = STORE_IDS.filter((s) => st.profile.stores[s] && priceAt(id, s, st));
    if (!opts.length) return toast('Not available at your selected stores.');
    const cur = st.itemStore[id];
    const i = cur ? opts.indexOf(cur) : -1;
    if (i === opts.length - 1) { delete st.itemStore[id]; toast('Back to auto: cheapest store.'); }
    else { st.itemStore[id] = opts[i + 1]; toast(`${CATALOG[id].name} → ${STORES[opts[i + 1]].name}`); }
    save();
  },
  price: (el) => { ui.sheet = { type: 'price', id: el.dataset.id, store: el.dataset.store || 'walmart' }; render(); },
  priceStore: (el) => { ui.sheet.store = el.dataset.v; render(); },
  savePrice: () => {
    const { id, store } = ui.sheet;
    const price = parseFloat(String(document.getElementById('pp').value).replace(/[^0-9.]/g, ''));
    const pk = parseFloat(document.getElementById('pk').value);
    if (!(price > 0)) return toast('Enter a price like 4.29');
    if (!(pk > 0)) return toast('Enter how much is in the package');
    st.prices[id] = st.prices[id] || {};
    st.prices[id][store] = { p: Math.round(price * 100) / 100, pk, at: Date.now() };
    ui.sheet = null; save(); render(); toast('Saved. Future plans use this price.');
  },
  padd: () => {
    const pr = newPerson(st.people.length ? 'Person ' + (st.people.length + 1) : 'Me');
    st.people.push(pr); st.macroPerson = pr.id; ui.editPerson = pr.id; recalcExtra(); save(); render(); window.scrollTo(0, 0);
  },
  psel: (el) => { st.macroPerson = el.dataset.id; ui.editPerson = null; saveLocal(); render(); },
  pedit: () => { const pr = activePerson(); ui.editPerson = ui.editPerson === pr.id ? null : pr.id; render(); window.scrollTo(0, 0); },
  pdone: () => { ui.editPerson = null; recalcExtra(); save(); render(); },
  pset: (el) => { const pr = activePerson(); const v = el.dataset.v; pr[el.dataset.k] = isNaN(Number(v)) ? v : Number(v); recalcExtra(); save(); render(); },
  pdel: () => { const pr = activePerson(); st.people = st.people.filter((x) => x.id !== pr.id); st.macroPerson = null; ui.editPerson = null; recalcExtra(); save(); render(); },
  pportion: (el) => { const pr = activePerson(); pr.portion = Math.min(2.5, Math.max(0.4, Math.round((effPortion(pr) + Number(el.dataset.d)) * 100) / 100)); recalcExtra(); save(); render(); },
  pauto: () => { const pr = activePerson(); pr.portion = null; recalcExtra(); save(); render(); },
  boost: (el) => { const pr = activePerson(); pr.boosters = [...(pr.boosters || []), el.dataset.id]; recalcExtra(); save(); render(); toast('Added. It\'s on the grocery list for each day.'); },
  unboost: (el) => { const pr = activePerson(); pr.boosters = (pr.boosters || []).filter((x) => x !== el.dataset.id); recalcExtra(); save(); render(); },
  invLevel: (el) => { const id = el.dataset.id; const e = st.inventory[id]; st.inventory[id] = e && e.level === el.dataset.v ? { qty: CATALOG[id].pk, at: Date.now() } : { level: el.dataset.v, at: Date.now() }; save(); render(); },
  invDel: (el) => { delete st.inventory[el.dataset.id]; save(); render(); },
  otherDel: (el) => { st.otherPantry.splice(Number(el.dataset.i), 1); save(); render(); },
  invPickAdd: () => {
    const id = (document.getElementById('invPick') || {}).value;
    if (!id) return toast('Pick an item first.');
    st.inventory[id] = { level: 'some', at: Date.now() }; save(); render();
    toast(`${CATALOG[id].name} added. Set an amount if you know it.`);
  },
  invParse: async () => {
    const text = ((document.getElementById('pantryText') || {}).value || '').trim();
    if (text.length < 3) return toast('Type what you have first.');
    let items = null;
    if (ui.ai === 'sample' || st.profile.apiKey) {
      const ctl = new AbortController();
      ui.aiCtl = ctl; ui.loading = 'Sorting your pantry'; ui.loadingSub = 'Matching items and amounts'; render();
      try { items = await aiParsePantry(st, text, ctl.signal); } catch (e) { toast('AI error, using basic matching: ' + String(e.message || e).slice(0, 80)); }
      ui.aiCtl = null; ui.loading = null;
    }
    if (!items) items = parsePantryText(text);
    let added = 0;
    const other = [];
    for (const x of items) {
      if (x.id && CATALOG[x.id]) {
        const prev = st.inventory[x.id];
        if (x.level) st.inventory[x.id] = { level: x.level, at: Date.now() };
        else if (x.qty > 0) st.inventory[x.id] = { qty: Math.round(((prev && !prev.level ? Number(prev.qty) || 0 : 0) + x.qty) * 100) / 100, at: Date.now() };
        else st.inventory[x.id] = { level: 'some', at: Date.now() };
        added++;
      } else if (x.name) other.push(x.name);
    }
    for (const o of other) if (!st.otherPantry.includes(o)) st.otherPantry.push(o.slice(0, 40));
    save(); render();
    toast(`Added ${added} item${added === 1 ? '' : 's'}${other.length ? `, plus ${other.length} kept as notes` : ''}.`);
  },
  invCooked: () => {
    const use = pantryUse(st.plan, st);
    let n = 0;
    for (const [id, u] of Object.entries(use)) {
      const e = st.inventory[id];
      if (!e || e.level) continue; // "some" and "plenty" can't be counted down
      const left = Math.round(((Number(e.qty) || 0) - u.amt) * 100) / 100;
      if (left <= 0.01) delete st.inventory[id]; else e.qty = left;
      n++;
    }
    save(); render();
    toast(n ? `Subtracted ${n} measured items. Check "Some" items by eye.` : 'Nothing measured to subtract.');
  },
  receipt: () => {
    if (!st.plan) return toast('Build a week first.');
    const used = currentCart().stores;
    ui.sheet = { type: 'receipt', store: used[0] || 'walmart' }; render();
  },
  rcStore: (el) => {
    const v = (document.getElementById('rcAmt') || {}).value;
    ui.sheet.store = el.dataset.v; render();
    const f = document.getElementById('rcAmt'); if (f && v) f.value = v;
  },
  saveReceipt: () => {
    const total = parseFloat(String(document.getElementById('rcAmt').value).replace(/[^0-9.]/g, ''));
    if (!(total > 0)) return toast('Enter the receipt total.');
    const k = weekKey();
    const wk = st.weeks[k] = st.weeks[k] || { receipts: [] };
    wk.est = currentCart().total; wk.budget = planBudget(st.profile, st.plan.days.length);
    wk.receipts.push({ store: ui.sheet.store, total: Math.round(total * 100) / 100, at: Date.now() });
    // keep the last 26 weeks
    const keys = Object.keys(st.weeks).sort(); while (keys.length > 26) delete st.weeks[keys.shift()];
    ui.sheet = null; save(); render();
    const spent = wk.receipts.reduce((t, r) => t + r.total, 0);
    toast(spent > wk.budget ? `Logged. ${money0(spent - wk.budget)} over budget.` : `Logged. ${money0(wk.budget - spent)} left.`);
  },
  delReceipt: (el) => { const wk = st.weeks[weekKey()]; wk.receipts.splice(Number(el.dataset.i), 1); save(); render(); },
  clearPrice: () => {
    const { id, store } = ui.sheet;
    if (st.prices[id]) delete st.prices[id][store];
    ui.sheet = null; save(); render(); toast('Back to the estimate.');
  },
  copy: () => {
    navigator.clipboard.writeText(listText()).then(() => toast('List copied.'), () => toast('Copy failed.'));
  },
  share: () => {
    const text = listText();
    const copy = () => navigator.clipboard.writeText(text).then(() => toast('Copied. Paste it into a text.'), () => toast('Copy failed.'));
    if (navigator.share && !IN_CLAUDE) navigator.share({ title: 'Grocery list', text }).catch((e) => { if (e && e.name !== 'AbortError') copy(); });
    else copy();
  },
};

function listText() {
  const cart = currentCart();
  let out = `Grocery list, ${fmtDate(dayDate(0))} (est. ${money(cart.total)})\n`;
  cart.trips.forEach((t, i) => {
    if (cart.trips.length > 1) { const L = tripLabel(t, i); out += `\n=== ${L.title.toUpperCase()}, ${L.when} (${money(t.total)}) ===\n`; }
    const groups = {};
    t.items.forEach((x) => (groups[x.store || 'none'] = groups[x.store || 'none'] || []).push(x));
    for (const s of [...STORE_IDS, 'none']) {
      if (!groups[s]) continue;
      const sub = groups[s].reduce((a, x) => a + x.cost, 0);
      out += `\n${(STORES[s] ? STORES[s].name : 'Other').toUpperCase()} (${money(sub)})\n`;
      for (const x of groups[s]) {
        const it = CATALOG[x.id];
        out += `${st.checked[x.key] ? '☑' : '☐'} ${it.name}: ${x.packs} × ${fmtQty(x.pk, it.unit)}\n`;
      }
    }
  });
  return out;
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || !actions[el.dataset.a]) return;
  e.preventDefault();
  actions[el.dataset.a](el, e);
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.f) {
    const k = el.dataset.f;
    st.profile[k] = k === 'budget' ? Math.max(10, Number(el.value) || 0) : el.value;
    save();
    if (k === 'budget') {
      document.querySelectorAll('[data-f="budget"]').forEach((x) => { if (x !== el) x.value = el.value; });
    }
  } else if (el.dataset.inv) {
    const id = el.dataset.inv, v = parseFloat(el.value);
    if (v > 0) st.inventory[id] = { qty: v, at: Date.now() };
    save();
    clearTimeout(window._it); window._it = setTimeout(safeRender, 1200);
  } else if (el.dataset.pf) {
    const pr = activePerson(); if (!pr) return;
    const k = el.dataset.pf, v = el.value;
    if (k === 'name') pr.name = v.slice(0, 24) || 'Me';
    else if (k === 'ft' || k === 'in') {
      const ft = Number((document.querySelector('[data-pf="ft"]') || {}).value) || 0, inch = Number((document.querySelector('[data-pf="in"]') || {}).value) || 0;
      if (ft * 12 + inch > 36) pr.heightIn = ft * 12 + inch;
    } else if (Number(v) > 0) pr[k] = Number(v);
    save();
    clearTimeout(window._pt); window._pt = setTimeout(() => { recalcExtra(); safeRender(); }, 900);
  } else if (el.dataset.ui === 'q') {
    ui.q = el.value;
    clearTimeout(window._qt);
    window._qt = setTimeout(() => {
      render();
      const f = document.querySelector('[data-ui="q"]');
      if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
    }, 200);
  }
});

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.sheet) { ui.sheet = null; render(); } });

if (!IN_CLAUDE && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

render();
initSync();
sampleFn().then((s) => { if (s) { ui.ai = 'sample'; render(); } });
