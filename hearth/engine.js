/* Hearth engine: household scaling, store pricing, cart optimization, meal planner. */

const AGE_GROUPS = [
  { id: 'toddler', label: 'Toddler', sub: '1 to 3', f: 0.35 },
  { id: 'kid', label: 'Kid', sub: '4 to 8', f: 0.55 },
  { id: 'tween', label: 'Kid', sub: '9 to 13', f: 0.8 },
  { id: 'teen', label: 'Teen', sub: '14 to 18', f: 1.15 },
  { id: 'adult', label: 'Adult', sub: '19 to 64', f: 1.0 },
  { id: 'active', label: 'Adult', sub: 'lifting / very active', f: 1.3 },
  { id: 'senior', label: 'Senior', sub: '65+', f: 0.85 },
];

const GOALS = [
  { id: 'protein', label: 'High protein' },
  { id: 'lean', label: 'Fat loss' },
  { id: 'lowcarb', label: 'Low carb' },
  { id: 'heart', label: 'Heart healthy' },
  { id: 'kid', label: 'Picky kids' },
  { id: 'carnivore', label: 'Mostly carnivore' },
  { id: 'veg', label: 'Vegetarian' },
  { id: 'quick', label: '30 min or less' },
  { id: 'prep', label: 'Meal prep style' },
];

const ALLERGENS = [
  ['dairy', 'Dairy'], ['gluten', 'Gluten'], ['egg', 'Eggs'], ['nuts', 'Nuts'],
  ['shellfish', 'Shellfish'], ['fish', 'Fish'], ['soy', 'Soy'], ['pork', 'Pork'],
];

const enc = encodeURIComponent;
const STORES = {
  walmart: { name: 'Walmart', color: '#2f6fb0', online: true,
    search: (q) => `https://www.walmart.com/search?q=${enc(q)}` },
  samsclub: { name: "Sam's Club", color: '#2c7a7b', online: true,
    search: (q) => `https://www.samsclub.com/s/${enc(q)}` },
  foodlion: { name: 'Food Lion', color: '#b8862b', online: true,
    search: (q) => `https://shop.foodlion.com/search?search_term=${enc(q)}` },
  groceryoutlet: { name: 'Grocery Outlet', color: '#8a4b7a', online: false,
    search: () => 'https://www.groceryoutlet.com/circulars' },
  aldi: { name: 'Aldi', color: '#5b6b2f', online: true, address: '30248 Dagsboro Rd, Salisbury, MD 21801',
    search: (q) => `https://www.aldi.us/results?q=${enc(q)}` },
};
const STORE_IDS = Object.keys(STORES);
const mapsLink = (store, zip) =>
  `https://www.google.com/maps/search/?api=1&query=${enc(STORES[store].name + ' near ' + (zip || ''))}`;

// Price multipliers vs. Walmart baseline, by aisle. Estimates; overrides win.
const STORE_MULT_DEFAULT = {
  walmart:       { produce: 1, meat: 1, seafood: 1, dairy: 1, bakery: 1, pantry: 1, frozen: 1, spice: 1 },
  foodlion:      { produce: 1.08, meat: 1.07, seafood: 1.1, dairy: 1.1, bakery: 1.08, pantry: 1.14, frozen: 1.1, spice: 1.15 },
  groceryoutlet: { produce: 0.92, meat: 0.93, seafood: 0.9, dairy: 0.84, bakery: 0.85, pantry: 0.78, frozen: 0.8, spice: 0.8 },
  samsclub:      { produce: 0.8, meat: 0.8, seafood: 0.82, dairy: 0.78, bakery: 0.8, pantry: 0.75, frozen: 0.78, spice: 0.75 },
  aldi:          { produce: 0.9, meat: 0.95, seafood: 0.95, dairy: 0.88, bakery: 0.85, pantry: 0.86, frozen: 0.88, spice: 0.85 },
};

const round2 = (n) => Math.round(n * 100) / 100;
const STORE_MULT = JSON.parse(JSON.stringify(STORE_MULT_DEFAULT));

/* ---------- verified market prices ----------
   MARKET holds real Salisbury shelf prices: the snapshot bundled in prices.js, replaced by a newer
   copy from the page's database (market/live) when the weekly refresh has run. Per-aisle store
   multipliers are recalibrated from it, so even unverified items get better estimates. */
let MARKET = typeof MARKET_SNAPSHOT !== 'undefined' ? MARKET_SNAPSHOT : { asOf: null, stores: {} };
const BASE_MULT = JSON.parse(JSON.stringify(STORE_MULT_DEFAULT));

function marketItem(id, store) {
  const s = MARKET.stores && MARKET.stores[store];
  const m = s && s.items && s.items[id];
  if (!m || !(m.p > 0) || !(m.pk > 0)) return null;
  return { ...m, asOf: m.asOf || s.asOf || MARKET.asOf };
}
function median(a) { const b = a.slice().sort((x, y) => x - y); const n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : null; }
function calibrate() {
  // Walmart baseline per unit: verified price when we have it, catalog otherwise.
  const wUnit = (id) => { const m = marketItem(id, 'walmart'); return m ? m.p / m.pk : CATALOG[id].price / CATALOG[id].pk; };
  for (const store of ['foodlion', 'groceryoutlet', 'samsclub', 'aldi']) {
    const byAisle = {};
    for (const id of Object.keys(CATALOG)) {
      const m = marketItem(id, store);
      if (!m) continue;
      const r = (m.p / m.pk) / wUnit(id);
      if (r > 0.3 && r < 3) (byAisle[CATALOG[id].aisle] = byAisle[CATALOG[id].aisle] || []).push(r);
    }
    const all = [].concat(...Object.values(byAisle));
    for (const aisle of Object.keys(STORE_MULT[store])) {
      // Shrink toward the prior: a handful of verified prices (often name-brand stand-ins) shouldn't swing a whole aisle.
      const list = byAisle[aisle] && byAisle[aisle].length >= 3 ? byAisle[aisle] : all.length >= 6 ? all : null;
      const base = BASE_MULT[store][aisle];
      STORE_MULT[store][aisle] = list ? Math.round(((list.length * median(list) + 8 * base) / (list.length + 8)) * 100) / 100 : base;
    }
  }
  const go = MARKET.stores && MARKET.stores.groceryoutlet;
  if (go && go.categoryMult) for (const [a, v] of Object.entries(go.categoryMult)) {
    if (v > 0.4 && v < 1.3 && !(MARKET.stores.groceryoutlet.items && Object.keys(MARKET.stores.groceryoutlet.items).length >= 15)) STORE_MULT.groceryoutlet[a] = v;
  }
}
function setMarket(m) {
  if (!m || !m.stores) return false;
  if (MARKET.asOf && m.asOf && m.asOf < MARKET.asOf) return false;
  MARKET = m;
  calibrate();
  return true;
}
function storeAddress(store) {
  const s = MARKET.stores && MARKET.stores[store];
  return (s && s.address) || (STORES[store] && STORES[store].address) || '';
}

calibrate();

/* ---------- recipes ---------- */
const MEAT_AISLES = new Set(['meat', 'seafood']);
function enrich(r) {
  if (r._e) return r;
  const al = new Set();
  let veg = true;
  for (const [id] of r.i) {
    const it = CATALOG[id];
    if (!it) continue;
    it.allergens.forEach((a) => al.add(a));
    if (MEAT_AISLES.has(it.aisle) || id === 'tuna') veg = false;
  }
  const known = r.mac && r.mac[0] > 0;
  const [cal, p, c] = known ? r.mac : [0, 0, 99, 0];
  const tags = new Set();
  if (known && p >= 35) tags.add('protein');
  if (known && cal <= 550) tags.add('lean');
  if (known && c <= 20) tags.add('lowcarb');
  if (r.h) tags.add('heart');
  if (r.k) tags.add('kid');
  if (r.cv || (known && c <= 15 && !veg)) tags.add('carnivore');
  if (veg) tags.add('veg');
  if (r.t <= 30) tags.add('quick');
  if (r.mp) tags.add('prep');
  // Balanced plate: real protein, a real carb, and a fruit or vegetable. These keep you full.
  const FRUITVEG = new Set(['mixed_veg', 'stir_fry_veg', 'corn', 'pineapple', 'spinach']);
  const hasPlant = r.i.some(([id]) => CATALOG[id] && (CATALOG[id].aisle === 'produce' || FRUITVEG.has(id)) && !['garlic', 'lemon', 'lime', 'green_onion', 'cilantro'].includes(id));
  r.balanced = !!(known && p >= (r.m === 'b' ? 22 : 28) && c >= (r.m === 'b' ? 25 : 30) && hasPlant);
  r.allergens = [...al];
  r.veg = veg;
  r.tags = [...tags];
  r._e = true;
  return r;
}

function allRecipes(st) {
  return [...RECIPES, ...(st.custom || [])].map(enrich);
}
function recipeById(st, id) {
  return allRecipes(st).find((r) => r.id === id);
}

/* ---------- household ---------- */
function portionFactor(profile) {
  const base = AGE_GROUPS.reduce((s, g) => s + (profile.household[g.id] || 0) * g.f, 0) || 1;
  // People tracking macros who eat bigger or smaller plates (set on the Macros tab).
  return Math.max(0.3, base + (profile.extraPortions || 0));
}
function hasKids(profile) {
  return ['toddler', 'kid', 'tween'].some((g) => (profile.household[g] || 0) > 0);
}

/* ---------- pricing ---------- */
function priceAt(id, store, st) {
  const it = CATALOG[id];
  const ov = st.prices && st.prices[id] && st.prices[id][store];
  if (ov) return { p: ov.p, pk: ov.pk, real: true, src: 'yours', asOf: ov.at };
  const lim = store === 'groceryoutlet' && st.profile.goLimited && ['meat', 'seafood', 'produce'].includes(it.aisle);
  const m = marketItem(id, store);
  if (m && !lim) return { p: m.p, pk: m.pk, src: 'verified', asOf: m.asOf, desc: m.desc };
  if (store === 'samsclub') {
    const sams = MARKET.stores && MARKET.stores.samsclub;
    if (!it.bulk || (sams && sams.items && sams.items[id] && sams.items[id].conf === 'not_carried')) return null;
    const w = marketItem(id, 'walmart');
    const unit = w ? w.p / w.pk : it.price / it.pk;
    return { p: round2(unit * it.pk * it.bulkX * STORE_MULT.samsclub[it.aisle]), pk: it.pk * it.bulkX, src: 'est' };
  }
  if (lim) return null;
  if (store === 'walmart') return { p: it.price, pk: it.pk, src: 'est' };
  // Other stores: start from Walmart's verified per-unit price when known.
  const w = marketItem(id, 'walmart');
  const base = w ? (w.p / w.pk) * it.pk : it.price;
  return { p: round2(base * STORE_MULT[store][it.aisle]), pk: it.pk, src: 'est' };
}

// range: optional [startDay, endDay) to count only meals cooked on those days (one shopping trip).
function needsFor(plan, st, range) {
  const F = portionFactor(st.profile);
  const needs = {}; // id -> {qty, recipes:Set}
  const add = (rid, mult) => {
    const r = recipeById(st, rid);
    if (!r) return;
    for (const [id, q] of r.i) {
      if (!needs[id]) needs[id] = { qty: 0, recipes: new Set() };
      needs[id].qty += q * mult;
      needs[id].recipes.add(r.n);
    }
  };
  const [from, to] = range || [0, plan.days.length];
  for (let i = from; i < to; i++) {
    for (const slot of SLOTS) {
      const v = plan.days[i][slot];
      if (v && !v.startsWith('lo:')) add(v, batchMult(plan, i, slot, st));
    }
  }
  // Daily snacks chosen on the Macros tab.
  for (const person of st.people || []) {
    for (const bid of person.boosters || []) {
      const b = typeof BOOSTERS !== 'undefined' && BOOSTERS.find((x) => x.id === bid);
      if (!b || !b.cat || !CATALOG[b.cat[0]]) continue;
      const [id, q] = b.cat;
      if (!needs[id]) needs[id] = { qty: 0, recipes: new Set() };
      needs[id].qty += q * (to - from);
      needs[id].recipes.add(`${person.name}'s snacks`);
    }
  }
  return needs;
}
const SLOTS = ['breakfast', 'lunch', 'dinner'];
function slotSeq(plan) {
  const out = [];
  plan.days.forEach((d, i) => SLOTS.forEach((s) => out.push([i, s])));
  return out;
}
// The leftover slots a cooked slot feeds: every later 'lo:<id>' until the same recipe is cooked again.
function linkedLeftovers(plan, day, slot) {
  const rid = plan.days[day] && plan.days[day][slot];
  if (!rid || rid.startsWith('lo:')) return [];
  const seq = slotSeq(plan);
  const start = seq.findIndex(([d, s]) => d === day && s === slot);
  const out = [];
  for (let k = start + 1; k < seq.length; k++) {
    const [d, s] = seq[k];
    const v = plan.days[d][s];
    if (v === rid) break;
    if (v === 'lo:' + rid) out.push([d, s]);
  }
  return out;
}
// Where a leftover slot's food was cooked.
function sourceOf(plan, day, slot) {
  const v = plan.days[day][slot];
  if (!v || !v.startsWith('lo:')) return null;
  const rid = v.slice(3);
  const seq = slotSeq(plan);
  const at = seq.findIndex(([d, s]) => d === day && s === slot);
  for (let k = at - 1; k >= 0; k--) { const [d, s] = seq[k]; if (plan.days[d][s] === rid) return [d, s]; }
  return null;
}
function batchMult(plan, day, slot, st) {
  return (portionFactor(st.profile) / 4) * (1 + linkedLeftovers(plan, day, slot).length);
}
function dinnerMult(plan, day, st) { return batchMult(plan, plan.days.indexOf(day), 'dinner', st); }

/* ---------- batch prep sessions ----------
   Cooked food keeps about 4 days in the fridge, so a session covers at most 4 days. */
function prepSessions(nDays, profile) {
  const len = Math.max(2, Math.min(4, profile.prepEvery || 4));
  const out = [];
  for (let s = 0; s < nDays; s += len) out.push({ start: s, end: Math.min(nDays, s + len) });
  const last = out[out.length - 1];
  if (out.length > 1 && last.end - last.start === 1) { out.pop(); out[out.length - 1].end = nDays; }
  return out;
}

/* ---------- pantry inventory ----------
   st.inventory[id] = { qty, level, at }  level: 'plenty' (never buy), 'some' (about one package), or exact qty.
   Close swaps count: ground chicken covers ground turkey, 80/20 and 93/7 beef cover each other. */
const SUBS = { ground_turkey: ['ground_chicken'], ground_chicken: ['ground_turkey'], lean_beef: ['ground_beef'], ground_beef: ['lean_beef'], green_beans: ['green_beans_frozen'], bread: ['gf_bread'], berries: ['berries_frozen'], greek_yogurt: [], vanilla_yogurt: [] };
function invAvail(id, st) {
  const e = st.inventory && st.inventory[id];
  if (!e || !CATALOG[id]) return 0;
  if (e.level === 'plenty') return Infinity;
  if (e.level === 'some') return CATALOG[id].pk;
  return Math.max(0, Number(e.qty) || 0);
}
function inPantry(id, st) {
  const it = CATALOG[id];
  if (st.inventory && st.inventory[id] && st.inventory[id].level === 'plenty') return true;
  if (st.pantry && id in st.pantry) return st.pantry[id];
  return it.staple && !st.profile.buyStaples;
}
// Split what the plan needs into what the pantry covers and what to buy.
function allocatePantry(needs, st) {
  const left = {};
  for (const id of Object.keys(st.inventory || {})) left[id] = invAvail(id, st);
  const net = {}, from = {};
  for (const id of Object.keys(needs)) { net[id] = needs[id].qty; from[id] = []; }
  const take = (id, src) => {
    const have = left[src] || 0;
    if (!have || net[id] <= 1e-9) return;
    const amt = Math.min(have, net[id]);
    left[src] = have - amt;
    net[id] -= amt;
    from[id].push({ id: src, amt });
  };
  for (const id of Object.keys(needs)) take(id, id); // own item first
  for (const id of Object.keys(needs)) for (const sub of SUBS[id] || []) take(id, sub);
  return { net, from, left };
}

function bestOffer(id, qty, stores, st, mode) {
  let best = null;
  for (const s of stores) {
    const o = priceAt(id, s, st);
    if (!o) continue;
    const packs = Math.max(1, Math.ceil(qty / o.pk - 1e-9));
    const cost = round2(packs * o.p);
    // A guessed price at a non-baseline store must beat a known price by a margin before we send you there.
    const doubt = o.src === 'est' && s !== 'walmart' ? 1.06 : 1;
    const key = (mode === 'unit' ? o.p / o.pk : cost) * doubt;
    if (!best || key < best.key - 1e-9) best = { store: s, packs, cost, p: o.p, pk: o.pk, real: !!o.real, src: o.src || 'est', asOf: o.asOf, desc: o.desc, key };
  }
  return best;
}

function cartFor(needs, stores, st) {
  const mode = st.profile.priceMode || 'week';
  const items = [];
  let total = 0, waste = 0, missing = 0, doubt = 0;
  const alloc = allocatePantry(needs, st);
  for (const id of Object.keys(needs)) {
    if (inPantry(id, st)) continue;
    const qty = alloc.net[id];
    if (qty <= 1e-6) continue; // fully covered by the pantry
    const forced = st.itemStore && st.itemStore[id];
    let offer = forced && st.profile.stores[forced] ? bestOffer(id, qty, [forced], st, mode) : null;
    if (!offer) offer = bestOffer(id, qty, stores, st, mode);
    if (!offer) {
      // Not available at chosen stores; estimate at baseline so totals stay honest.
      const it = CATALOG[id];
      const packs = Math.ceil(qty / it.pk - 1e-9);
      offer = { store: null, packs, cost: round2(packs * it.price), p: it.price, pk: it.pk, src: 'est' };
      missing++;
    }
    const it = CATALOG[id];
    const bought = offer.packs * offer.pk;
    if (['produce', 'meat', 'seafood', 'dairy', 'bakery'].includes(it.aisle)) {
      waste += ((bought - qty) / bought) * offer.cost;
    }
    total += offer.cost;
    if (offer.src === 'est' && offer.store && offer.store !== 'walmart') doubt += offer.cost * 0.06;
    items.push({ id, qty, gross: needs[id].qty, recipes: [...needs[id].recipes], ...offer });
  }
  const used = STORE_IDS.filter((s) => items.some((x) => x.store === s));
  return { items, total: round2(total), waste: round2(waste), missing, doubt, stores: used, alloc };
}

function subsets(arr, maxK) {
  const out = [];
  const n = arr.length;
  for (let mask = 1; mask < 1 << n; mask++) {
    const s = arr.filter((_, i) => mask & (1 << i));
    if (s.length <= maxK) out.push(s);
  }
  return out;
}

function bestCart(needs, st) {
  const sel = STORE_IDS.filter((s) => st.profile.stores[s]);
  const stores = sel.length ? sel : ['walmart'];
  const k = Math.min(st.profile.maxStores || 2, stores.length);
  let best = null;
  for (const set of subsets(stores, k)) {
    const c = cartFor(needs, set, st);
    const score = c.total + c.doubt + c.missing * 6;
    if (!best || score < best._score) best = Object.assign(c, { _score: score });
  }
  return best;
}

function pantryUse(plan, st) {
  const needs = needsFor(plan, st);
  const { from } = allocatePantry(needs, st);
  const use = {};
  for (const [id, list] of Object.entries(from)) for (const { id: src, amt } of list) {
    if (!use[src]) use[src] = { amt: 0, for: new Set() };
    use[src].amt += amt;
    for (const r of needs[id].recipes) use[src].for.add(r);
  }
  return use;
}

/* ---------- shopping trips ---------- */
const PERISHABLE = new Set(['produce', 'meat', 'seafood', 'dairy', 'bakery']);
function planBudget(profile, nDays) { return profile.budget * (nDays || profile.days || 7) / 7; }
function tripsFor(plan, st) {
  const n = plan.days.length;
  const every = Math.max(1, Math.min(st.profile.shopEvery || n, n));
  const trips = [];
  for (let s = 0; s < n; s += every) trips.push({ start: s, end: Math.min(n, s + every) });
  // A stub trip at the end (shorter than half the interval) folds into the one before it.
  const last = trips[trips.length - 1];
  if (trips.length > 1 && last.end - last.start < every / 2) { trips.pop(); trips[trips.length - 1].end = n; }
  return trips;
}
/* Splits the plan's cart into trips. Store choice comes from the whole-plan optimization.
   Shelf-stable items are all bought on trip 1. Fresh items are bought on the trip before they're
   cooked, and any surplus from an earlier package carries forward so nothing is double-bought. */
function tripCarts(plan, st) {
  const full = bestCart(needsFor(plan, st), st);
  const trips = tripsFor(plan, st);
  if (trips.length === 1) {
    return { trips: [{ ...trips[0], items: full.items.map((x) => ({ ...x, trip: 0, key: x.id })), total: full.total }], total: full.total, full };
  }
  const tripNeeds = trips.map((t) => needsFor(plan, st, [t.start, t.end]));
  const out = trips.map((t) => ({ ...t, items: [], total: 0 }));
  for (const x of full.items) {
    const it = CATALOG[x.id];
    if (!PERISHABLE.has(it.aisle)) {
      out[0].items.push({ ...x, trip: 0, key: x.id });
      continue;
    }
    let carry = Math.max(0, (x.gross || x.qty) - x.qty); // pantry stock is eaten first
    trips.forEach((t, i) => {
      const n = tripNeeds[i][x.id];
      if (!n) return;
      let need = n.qty;
      if (carry >= need - 1e-9) { carry -= need; return; }
      need -= carry;
      const packs = Math.max(1, Math.ceil(need / x.pk - 1e-9));
      carry = packs * x.pk - need;
      out[i].items.push({ ...x, qty: n.qty, packs, cost: round2(packs * x.p), recipes: [...n.recipes], trip: i, key: i ? x.id + '@' + i : x.id });
    });
  }
  out.forEach((t) => { t.total = round2(t.items.reduce((a, x) => a + x.cost, 0)); });
  return { trips: out, total: round2(out.reduce((a, t) => a + t.total, 0)), full };
}

/* ---------- planner ---------- */
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function eligible(r, meal, st) {
  const p = st.profile;
  if (r.m !== meal) return false;
  if (r.allergens.some((a) => p.avoid.includes(a))) return false;
  if ((st.hidden || []).includes(r.id)) return false;
  if (p.goals.includes('veg') && !r.veg) return false;
  if (p.goals.includes('carnivore') && meal === 'd' && !r.tags.includes('carnivore') && !r.tags.includes('protein')) return false;
  if (meal === 'd' && p.maxTime && r.t > p.maxTime && r.t < 120) return false; // slow-cooker meals stay eligible
  return true;
}

function pantryBonus(r, st) {
  if (!st.inventory) return 0;
  let b = 0;
  for (const [id] of r.i) {
    const it = CATALOG[id];
    if (!it || it.staple) continue;
    const have = invAvail(id, st) + (SUBS[id] || []).reduce((t, x) => t + invAvail(x, st), 0);
    if (!have) continue;
    if (it.aisle === 'meat' || it.aisle === 'seafood') b += 2;
    else if (PERISHABLE.has(it.aisle)) b += 1;
    else b += 0.4;
  }
  return Math.min(4, b);
}
function recipeScore(r, st) {
  const p = st.profile;
  let s = 1 + pantryBonus(r, st);
  for (const g of p.goals) if (r.tags.includes(g)) s += g === 'kid' ? 3 : 2.5;
  if (hasKids(p) && r.tags.includes('kid')) s += 1.5;
  if ((st.favorites || []).includes(r.id)) s += 3;
  if (p.goals.includes('lowcarb') && !r.tags.includes('lowcarb')) s -= 1.5;
  if (p.goals.includes('carnivore') && r.veg) s -= 3;
  if (p.prepMode === 'batch') s += r.mp ? 2.5 : -1.5;
  // Unless they eat low carb on purpose, favor balanced plates and push down meals that won't hold them.
  const lowCarbMode = p.goals.includes('lowcarb') || p.goals.includes('carnivore');
  if (!lowCarbMode && r.mac && r.mac[0] > 0) {
    if (r.balanced) s += 2;
    else if (r.m === 'b' && (r.mac[2] < 20 || r.mac[1] < 20)) s -= 2.5;
    else if (r.m !== 'b' && r.mac[2] < 15) s -= 1;
  }
  return Math.max(0.2, s);
}

function weightedPick(list, weights, rnd) {
  const total = weights.reduce((a, b) => a + b, 0);
  let x = rnd() * total;
  for (let i = 0; i < list.length; i++) {
    x -= weights[i];
    if (x <= 0) return i;
  }
  return list.length - 1;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickDistinct(pool, n, st, rnd, avoid = new Set(), proCap = 99) {
  const chosen = [];
  const proCount = {};
  let cands = pool.filter((r) => !avoid.has(r.id));
  while (chosen.length < n) {
    if (!cands.length) {
      // Pool exhausted (tight diet filters): allow repeats rather than leave empty nights.
      cands = pool.slice();
      if (!cands.length) break;
    }
    const w = cands.map((r) => recipeScore(r, st) ** 1.6 * ((proCount[r.pro] || 0) >= proCap ? 0.05 : 1));
    const i = weightedPick(cands, w, rnd);
    const r = cands.splice(i, 1)[0];
    chosen.push(r);
    proCount[r.pro] = (proCount[r.pro] || 0) + 1;
  }
  return chosen;
}

function generatePlan(st, opts = {}) {
  const p = st.profile;
  const nDays = p.days || 7;
  const recipes = allRecipes(st);
  const pool = { b: [], l: [], d: [] };
  for (const r of recipes) for (const m of ['b', 'l', 'd']) if (eligible(r, m, st)) pool[m].push(r);
  const old = opts.keepLocked ? st.plan : null;
  const locked = (old && old.locked) || {};
  const rnd = mulberry32(opts.seed || Date.now() & 0xffffffff);
  const trials = opts.trials || 220;
  let best = null;

  const batch = p.prepMode === 'batch';
  const mains = batch ? [...pool.d, ...pool.l.filter((r) => r.mac && r.mac[1] >= 30)] : null;
  for (let t = 0; t < trials; t++) {
    if (batch) {
      const plan = buildBatchPlan(st, nDays, pool, mains, rnd, old, locked);
      const cart = bestCart(needsFor(plan, st), st);
      let score = 0;
      for (const ses of plan.sessions) for (const rid of ses.recipes) score += recipeScore(recipeById(st, rid), st) * 1.5;
      const budget = planBudget(p, nDays);
      const over = Math.max(0, cart.total - budget);
      const fitness = score - cart.waste * 0.5 - over * 3 - (cart.total / budget) * 2;
      if (!best || fitness > best.fitness) best = { plan, cart, fitness };
      continue;
    }
    const days = Array.from({ length: nDays }, (_, i) => ({ breakfast: null, lunch: null, dinner: null }));
    const lockedD = new Set();
    if (old) old.days.forEach((d, i) => {
      if (i >= nDays) return;
      for (const slot of ['breakfast', 'lunch', 'dinner']) if (locked[i + '-' + slot]) {
        days[i][slot] = d[slot];
        if (slot === 'dinner') lockedD.add(d[slot]);
      }
    });
    const openDinners = days.filter((d) => !d.dinner).length;
    const dinners = pickDistinct(pool.d, openDinners, st, rnd, lockedD, nDays >= 6 ? 2 : 2);
    let k = 0;
    days.forEach((d) => { if (!d.dinner && dinners[k]) d.dinner = dinners[k++].id; });

    if (p.breakfast) {
      const bs = pickDistinct(pool.b, Math.min(3, pool.b.length), st, rnd);
      days.forEach((d, i) => { if (!d.breakfast && bs.length) d.breakfast = bs[i % bs.length].id; });
    }
    if (p.lunch === 'plan') {
      const ls = pickDistinct(pool.l, Math.min(3, pool.l.length), st, rnd);
      days.forEach((d, i) => { if (!d.lunch && ls.length) d.lunch = ls[i % ls.length].id; });
    } else if (p.lunch === 'leftovers') {
      const ls = pickDistinct(pool.l, 1, st, rnd);
      days.forEach((d, i) => {
        if (d.lunch) return;
        if (i === 0) d.lunch = ls[0] ? ls[0].id : null;
        else d.lunch = days[i - 1].dinner ? 'lo:' + days[i - 1].dinner : null;
      });
    }

    const plan = { days, locked: { ...locked }, start: p.startDay || 0, created: Date.now() };
    const cart = bestCart(needsFor(plan, st), st);
    let score = 0;
    for (const d of days) for (const slot of ['breakfast', 'lunch', 'dinner']) {
      const id = d[slot];
      if (id && !id.startsWith('lo:')) score += recipeScore(recipeById(st, id), st) * (slot === 'dinner' ? 1 : 0.4);
    }
    const budget = planBudget(p, nDays);
    const over = Math.max(0, cart.total - budget);
    const fitness = score - cart.waste * 0.5 - over * 3 - (cart.total / budget) * 2;
    if (!best || fitness > best.fitness) best = { plan, cart, fitness };
  }
  return best.plan;
}

function buildBatchPlan(st, nDays, pool, mains, rnd, old, locked) {
  const p = st.profile;
  const days = Array.from({ length: nDays }, () => ({ breakfast: null, lunch: null, dinner: null }));
  const sessions = prepSessions(nDays, p);
  const usedMains = new Set(), usedB = new Set();
  const lockedMain = (i, slot) => {
    if (!old || !locked[i + '-' + slot] || !old.days[i]) return null;
    const v = old.days[i][slot];
    return v && !v.startsWith('lo:') ? recipeById(st, v) : null;
  };
  for (const ses of sessions) {
    const len = ses.end - ses.start;
    const wantMains = p.lunch === 'none' ? (len >= 3 ? 2 : 1) : 2;
    const keep = [lockedMain(ses.start, 'lunch') || lockedMain(ses.start, 'dinner'), lockedMain(ses.start, 'dinner')].filter(Boolean);
    const picked = [...new Map(keep.map((r) => [r.id, r])).values()].slice(0, wantMains);
    // Two different proteins per session when the pool allows it.
    const ms = [...picked];
    while (ms.length < wantMains) {
      let pool2 = mains.filter((r) => !ms.some((x) => x.id === r.id) && !usedMains.has(r.id));
      const diff = pool2.filter((r) => !ms.some((x) => x.pro === r.pro));
      if (diff.length) pool2 = diff;
      const r = pickDistinct(pool2.length ? pool2 : mains, 1, st, rnd)[0];
      if (!r) break;
      ms.push(r);
    }
    ms.forEach((r) => usedMains.add(r.id));
    let bk = null;
    if (p.breakfast) {
      bk = lockedMain(ses.start, 'breakfast') || pickDistinct(pool.b, 1, st, rnd, usedB)[0] || pickDistinct(pool.b, 1, st, rnd)[0];
      if (bk) usedB.add(bk.id);
    }
    const A = ms[0], B = ms[1] || ms[0];
    const cooked = new Set();
    const put = (i, slot, r) => {
      if (!r) return;
      days[i][slot] = cooked.has(r.id) ? 'lo:' + r.id : r.id;
      cooked.add(r.id);
    };
    for (let i = ses.start; i < ses.end; i++) {
      const k = i - ses.start;
      if (bk) put(i, 'breakfast', bk);
      if (p.lunch === 'none') put(i, 'dinner', k % 2 ? B : A);
      else {
        // Alternate so lunch and dinner are never the same plate on one day.
        put(i, 'lunch', k % 2 ? B : A);
        put(i, 'dinner', k % 2 ? A : B);
      }
    }
    ses.recipes = [...cooked];
  }
  return { days, sessions, locked: { ...locked }, start: p.startDay || 0, created: Date.now(), mode: 'batch' };
}

function alternativesFor(st, dayIdx, slot) {
  const meal = slot[0];
  const used = new Set(st.plan.days.map((d) => d[slot]));
  const current = st.plan.days[dayIdx][slot];
  const batch = st.plan.mode === 'batch' && slot !== 'breakfast';
  const okMeal = (r) => (batch ? (eligible(r, 'd', st) || (eligible(r, 'l', st) && r.mac && r.mac[1] >= 30)) : eligible(r, meal, st));
  return allRecipes(st)
    .filter((r) => okMeal(r) && r.id !== current && 'lo:' + r.id !== current)
    .map((r) => {
      const trial = JSON.parse(JSON.stringify(st.plan));
      swapInPlan(trial, dayIdx, slot, r.id);
      const cost = bestCart(needsFor(trial, st), st).total;
      return { r, cost, used: used.has(r.id), score: recipeScore(r, st) };
    })
    .sort((a, b) => (a.used - b.used) || (b.score - a.score) || (a.cost - b.cost))
    .slice(0, 12);
}

// Replace a slot; if it was a cooked batch, its leftovers follow the new recipe.
function swapInPlan(plan, dayIdx, slot, newId) {
  const old = plan.days[dayIdx][slot];
  if (old && !old.startsWith('lo:')) {
    for (const [d, s] of linkedLeftovers(plan, dayIdx, slot)) plan.days[d][s] = 'lo:' + newId;
    if (plan.sessions) for (const ses of plan.sessions) ses.recipes = ses.recipes.map((x) => (x === old ? newId : x));
  }
  plan.days[dayIdx][slot] = newId;
}

function dayNutrition(plan, day, st) {
  const sum = [0, 0, 0, 0];
  for (const slot of ['breakfast', 'lunch', 'dinner']) {
    let id = day[slot];
    if (!id) continue;
    if (id.startsWith('lo:')) id = id.slice(3);
    const r = recipeById(st, id);
    if (r && r.mac && r.mac[0] > 0) r.mac.forEach((v, i) => (sum[i] += v));
  }
  return sum;
}

/* ---------- text recipe parsing (no-AI fallback) ---------- */
const UNIT_WORDS = /\b(cups?|tbsp|tablespoons?|tsp|teaspoons?|lbs?|pounds?|oz|ounces?|cloves?|cans?|slices?|packets?|large|medium|small)\b/gi;
function parseQty(s) {
  const m = s.match(/(\d+\s+\d\/\d|\d+\/\d|\d*\.?\d+)/);
  if (!m) return 1;
  const t = m[1].trim();
  if (t.includes(' ')) { const [w, f] = t.split(/\s+/); const [a, b] = f.split('/'); return +w + a / b; }
  if (t.includes('/')) { const [a, b] = t.split('/'); return a / b; }
  return parseFloat(t);
}
const GENERIC = new Set(['long','grain','fresh','frozen','canned','shredded','sliced','large','plain','whole','boneless','skinless','extra','firm','baby','green','yellow','dry','old','fashioned','salted','ground','hearts','crowns','packet','fillets','peeled','wheat','basil','russet','sauce']);
function matchIngredient(line) {
  const clean = ' ' + line.toLowerCase().replace(UNIT_WORDS, ' ').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ') + ' ';
  let best = null;
  for (const it of Object.values(CATALOG)) {
    const words = it.name.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
    let score = 0, core = false;
    for (const w of words) {
      const stem = w.replace(/(es|s)$/, '');
      if (clean.includes(' ' + stem)) {
        score += GENERIC.has(w) ? 1 : w.length;
        if (!GENERIC.has(w)) core = true;
      }
    }
    if (!core) continue;
    score = score / Math.sqrt(words.length);
    if (!best || score > best.score) best = { it, score };
  }
  return best && best.it;
}
function parseRecipeText(text) {
  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const name = lines[0] || 'My recipe';
  const ingredients = [], steps = [], unmatched = [];
  let mode = 'auto';
  for (const raw of lines.slice(1)) {
    const l = raw.replace(/^[-*•\d.)\s]+(?=[a-zA-Z])/, (m) => (/\d/.test(m) && mode !== 'steps' ? m : ''));
    if (/^ingredients?:?$/i.test(raw)) { mode = 'ing'; continue; }
    if (/^(directions|instructions|steps|method):?$/i.test(raw)) { mode = 'steps'; continue; }
    if (mode === 'steps' || (mode === 'auto' && raw.length > 70)) { steps.push(raw.replace(/^\d+[.)]\s*/, '')); continue; }
    const it = matchIngredient(l);
    if (it) {
      let q = parseQty(l);
      if (/lb|pound/i.test(l) && it.unit === 'oz') q *= 16;
      if (/oz|ounce/i.test(l) && it.unit === 'lb') q /= 16;
      if (/tsp|teaspoon/i.test(l) && it.unit === 'tbsp') q /= 3;
      if (/cup/i.test(l) && it.unit === 'tbsp') q *= 16;
      if (/cup/i.test(l) && it.unit === 'oz') q *= it.aisle === 'dairy' ? 4 : it.aisle === 'frozen' ? 5 : 8;
      ingredients.push([it.id, round2(q)]);
    } else if (mode === 'ing' || raw.length < 60) unmatched.push(raw);
    else steps.push(raw);
  }
  return { name, ingredients, steps, unmatched };
}

/* Pantry text without AI: split on commas, lines and "and"; match each piece to the catalog. */
function parsePantryText(text) {
  const parts = text.split(/[\n,;]+|\band\b/i).map((x) => x.trim()).filter((x) => x.length > 1);
  return parts.map((raw) => {
    if (/grease|drippings|\bfat\b/i.test(raw)) return { name: raw };
    const it = matchIngredient(raw);
    if (!it) return { name: raw };
    if (/plenty|stocked|lots|bunch of|all /i.test(raw)) return { id: it.id, level: 'plenty' };
    if (!/\d/.test(raw)) return { id: it.id, level: 'some' };
    let q = parseQty(raw);
    if (/(lb|pound)/i.test(raw) && it.unit === 'oz') q *= 16;
    else if (/(oz|ounce)/i.test(raw) && it.unit === 'lb') q /= 16;
    else if (/(tub|bag|pack|box|carton|jar|bottle|can)/i.test(raw) && it.unit !== 'ct') q *= it.pk;
    return { id: it.id, qty: Math.round(q * 100) / 100 };
  });
}
