/* Claude layer. Inside claude.ai Claude is built in; elsewhere it uses YOUR API key (stored only on
   this device). Claude must build recipes from the store catalog ids, so every AI recipe is priced by
   the same engine as the built-in library.

   Reliability: recipes are requested in small themed chunks (about 3 each) instead of one giant call,
   every call has a time limit and can be cancelled, progress streams back, and partial results are
   kept if one chunk fails or gets cut off. */

const AI_MODEL = 'claude-opus-5-5';
const AI_TIMEOUT_MS = 120000;
let _client = null;

async function aiClient(key) {
  const { default: Anthropic } = await import('https://esm.sh/@anthropic-ai/sdk');
  if (!_client || _client._key !== key) {
    // Personal, single-user app: the key lives on your device and calls go straight to Anthropic.
    _client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
    _client._key = key;
  }
  return _client;
}

const PRO_ENUM = ['chicken', 'beef', 'pork', 'turkey', 'fish', 'shrimp', 'egg', 'veg'];

// Short format spec. A full JSON Schema with every catalog id made responses slow; we validate ourselves.
const RECIPE_FORMAT = `{"name":"Honey Garlic Chicken Rice Bowls","meal":"d","minutes":30,"protein_source":"chicken","kid_friendly":true,"heart_healthy":false,"meal_prep":true,"ingredients":[{"id":"chicken_thigh","qty":2},{"id":"rice","qty":1.5}],"steps":["Cook rice.","Sear chicken 8 min."],"calories":630,"protein_g":47,"carbs_g":85,"fat_g":12}
meal is "b" breakfast, "l" lunch or "d" dinner. protein_source is one of ${PRO_ENUM.join(', ')}. Macros are per adult portion.`;

function catalogForPrompt() {
  return Object.values(CATALOG)
    .map((it) => `${it.id}: ${it.name} (${it.unit}, ~$${it.price}/${it.pk})`)
    .join('\n');
}

function profileForPrompt(st) {
  const p = st.profile;
  const fam = AGE_GROUPS.filter((g) => p.household[g.id]).map((g) => `${p.household[g.id]} x ${g.label} (${g.sub})`).join(', ');
  return [
    `Household: ${fam}. About ${portionFactor(p).toFixed(1)} adult-sized portions per meal.`,
    `Weekly grocery budget: $${p.budget}.`,
    `Health goals: ${p.goals.map((g) => (GOALS.find((x) => x.id === g) || {}).label).filter(Boolean).join(', ') || 'none'}.`,
    `Must avoid: ${p.avoid.join(', ') || 'nothing'}.`,
    `Weeknight cook time limit: ${p.maxTime ? p.maxTime + ' minutes (slow cooker is fine)' : 'none'}.`,
    p.prepMode === 'batch' ? 'They batch prep: every recipe must reheat well and keep 4 days in the fridge.' : '',
    p.notes ? `Notes from the family: ${p.notes}` : '',
    pantryForPrompt(st),
  ].filter(Boolean).join('\n');
}

const SYSTEM = `You are the recipe developer inside a family meal-planning app.
Write practical, genuinely good home recipes a busy parent can cook.
Rules:
- Use ONLY ingredient ids from the catalog provided. Quantities are in that item's unit.
- Every recipe makes 4 adult portions. The app scales it to the household.
- Macros are per adult portion and realistic for the quantities listed.
- Steps are short, imperative and specific (temps, times, doneness cues). 3 to 6 steps.
- Respect allergies strictly. Never include an avoided ingredient.
- Default style: fun, easy, fitness meal-prep food (rice bowls, wraps, protein pasta, tortilla pizzas, burrito bowls, breakfast burritos, overnight oats). Unless the family eats low carb or carnivore, every meal is a balanced plate: a solid protein, a real carb (rice, pasta, tortillas, potatoes, oats, bread) and a fruit or vegetable. Cottage cheese and Greek yogurt sauces are welcome.`;

// Inside a claude.ai page, Claude is built in (no key). Elsewhere, fall back to the user's API key.
let _sample;
async function sampleFn() {
  if (_sample !== undefined) return _sample;
  try { _sample = window.claude && window.claude.use ? await window.claude.use('sample') : null; } catch (e) { _sample = null; }
  return _sample;
}

// Pull the JSON out of a reply; if it was cut off, keep every complete recipe object we can find.
function parseLoose(text) {
  const t = String(text || '').replace(/^```(?:json)?/m, '').replace(/```\s*$/m, '').trim();
  const start = t.search(/[[{]/);
  if (start < 0) return null;
  const body = t.slice(start);
  try { return JSON.parse(body); } catch (e) { /* salvage below */ }
  // Cut off mid-reply: walk the braces and keep every complete object that looks like a recipe.
  const found = [];
  const stack = [];
  let inStr = false, esc = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') stack.push(i);
    else if (ch === '}' && stack.length) {
      const from = stack.pop();
      const chunk = body.slice(from, i + 1);
      if (chunk.includes('"name"') && chunk.includes('"steps"')) {
        try { const o = JSON.parse(chunk); if (o && typeof o.name === 'string' && Array.isArray(o.ingredients)) found.push(o); } catch (e) { /* skip */ }
      }
    }
  }
  return found.length ? { recipes: found } : null;
}

async function aiText(st, userText, { signal, onText, tier } = {}) {
  const s = await sampleFn();
  if (s) {
    try {
      const res = await s(`${SYSTEM}\n\n${userText}`, { modelTier: tier || 'default', signal, cache: false, onText: onText ? ({ text }) => onText(text) : undefined });
      return res.text || '';
    } catch (e) {
      if (signal && signal.aborted) throw new Error(signal.reason === 'timeout' ? 'Claude took too long. Try again.' : 'Cancelled.');
      if (e && e.code === 'rate_limited') throw new Error('Claude is busy right now. Try again in a minute.');
      if (e && e.code === 'not_granted') throw new Error('Allow Claude for this page to use AI recipes.');
      if (e && typeof e.text === 'string' && e.text.length > 50) return e.text; // keep partial output
      throw new Error((e && e.message) || 'Claude could not finish.');
    }
  }
  if (!st.profile.apiKey) throw new Error('Add an API key in Setup to use AI here.');
  const client = await aiClient(st.profile.apiKey);
  const stream = client.beta.messages.stream({
    model: AI_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: SYSTEM,
    messages: [{ role: 'user', content: userText }],
  }, { signal });
  let acc = '';
  if (onText) stream.on('text', (d) => { acc += d; onText(acc); });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request. Try rewording your notes.');
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}

// One call with a hard time limit that the caller can also cancel.
async function withTimeout(parent, fn) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort('timeout'), AI_TIMEOUT_MS);
  const onAbort = () => ctl.abort('cancel');
  if (parent) parent.addEventListener('abort', onAbort);
  try { return await fn(ctl.signal); }
  finally { clearTimeout(timer); if (parent) parent.removeEventListener('abort', onAbort); }
}

function toRecipe(a, prefix) {
  return {
    id: prefix + Math.random().toString(36).slice(2, 8),
    n: String(a.name).slice(0, 80), m: a.meal, t: Math.max(5, Number(a.minutes) || 30), pro: PRO_ENUM.includes(a.protein_source) ? a.protein_source : 'veg',
    k: a.kid_friendly ? 1 : 0, h: a.heart_healthy ? 1 : 0, mp: a.meal_prep ? 1 : 0,
    mac: [a.calories, a.protein_g, a.carbs_g, a.fat_g].map((v) => Math.max(0, Math.round(Number(v) || 0))),
    i: a.ingredients.filter((x) => x && CATALOG[x.id] && Number(x.qty) > 0).map((x) => [x.id, Number(x.qty)]),
    s: a.steps.map(String).slice(0, 8), ai: true,
  };
}
function validRecipe(a) {
  return a && typeof a.name === 'string' && ['b', 'l', 'd'].includes(a.meal) && Array.isArray(a.ingredients) && Array.isArray(a.steps);
}
function allergenFree(r, st) {
  return !r.i.some(([id]) => CATALOG[id].allergens.some((x) => st.profile.avoid.includes(x)));
}

// Themed chunks so parallel calls don't write the same dish.
const THEMES = {
  d: ['rice bowls and stir-fries', 'pasta, bakes and one-pot meals', 'tortillas: tacos, wraps, quesadillas, tortilla pizzas', 'sheet-pan and slow-cooker meals'],
  b: ['make-ahead breakfasts (burritos, egg bites, overnight oats, protein pancakes)'],
  l: ['packable lunches (wraps, bowls, salads with protein)'],
};

/* counts: {d, b, l}. onProgress({done, total}) fires as recipes stream in. signal cancels everything. */
async function aiGenerateRecipes(st, counts, onProgress, signal) {
  const jobs = [];
  const per = 3;
  const plan = (meal, n) => {
    for (let k = 0; n > 0; k++) {
      const take = Math.min(per, n);
      jobs.push({ meal, n: take, theme: THEMES[meal][k % THEMES[meal].length] });
      n -= take;
    }
  };
  plan('d', counts.d || 0);
  plan('b', counts.b || 0);
  plan('l', counts.l || 0);
  const total = jobs.reduce((t, j) => t + j.n, 0);
  const progress = jobs.map(() => 0);
  const tick = () => onProgress && onProgress({ done: Math.min(total, progress.reduce((a, b) => a + b, 0)), total });
  const catalog = catalogForPrompt();
  const known = allRecipes(st).map((r) => r.n).join('; ');

  const run = (job, idx) => withTimeout(signal, async (sig) => {
    const label = { d: 'dinners', b: 'breakfasts', l: 'lunches' }[job.meal];
    const ask = `${profileForPrompt(st)}

Write ${job.n} ${label}, theme: ${job.theme}. Each must be different from these existing recipes: ${known}.

Reply with ONLY JSON: {"recipes":[ ... ]} where each recipe looks like:
${RECIPE_FORMAT}

CATALOG (id: name (unit, Walmart price/pack)):
${catalog}`;
    const text = await aiText(st, ask, { signal: sig, onText: (t) => { progress[idx] = Math.min(job.n, (t.match(/"name"\s*:/g) || []).length); tick(); } });
    const out = parseLoose(text);
    const list = Array.isArray(out) ? out : out && Array.isArray(out.recipes) ? out.recipes : [];
    progress[idx] = job.n; tick();
    return list.filter(validRecipe).map((r) => toRecipe({ ...r, meal: job.meal }, 'ai-')).filter((r) => r.i.length >= 2 && allergenFree(r, st));
  });

  tick();
  // First chunk alone (it may trigger the one-time permission prompt), then the rest two at a time.
  const results = [];
  const errors = [];
  const settle = async (job, idx) => { try { results.push(...(await run(job, idx))); } catch (e) { errors.push(e); } };
  if (jobs.length) await settle(jobs[0], 0);
  if (signal && signal.aborted) throw new Error('Cancelled.');
  for (let k = 1; k < jobs.length; k += 2) {
    await Promise.all(jobs.slice(k, k + 2).map((j, n) => settle(j, k + n)));
    if (signal && signal.aborted) break;
  }
  const seen = new Set();
  const recipes = results.filter((r) => { const key = r.n.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
  if (!recipes.length) throw errors[0] || new Error('Claude returned no usable recipes. Try again.');
  recipes.partial = errors.length > 0;
  recipes.cancelled = !!(signal && signal.aborted);
  return recipes;
}

async function aiParseRecipe(st, text, signal) {
  const ask = `Convert this recipe into the app's format. Map each ingredient to the closest catalog id (skip garnishes with no reasonable match). Rescale it to 4 adult portions and estimate macros per adult portion.

RECIPE:
${text}

Reply with ONLY one JSON object like:
${RECIPE_FORMAT}

CATALOG (id: name (unit, Walmart price/pack)):
${catalogForPrompt()}`;
  const out = await withTimeout(signal, async (sig) => parseLoose(await aiText(st, ask, { signal: sig })));
  const one = out && out.recipes ? out.recipes[0] : out;
  if (!validRecipe(one)) throw new Error('Could not read that recipe.');
  return toRecipe(one, 'my-');
}

function pantryForPrompt(st) {
  const inv = Object.entries(st.inventory || {}).filter(([id]) => CATALOG[id]).map(([id, e]) => `${id} (${e.level || e.qty + ' ' + CATALOG[id].unit})`);
  const other = st.otherPantry || [];
  if (!inv.length && !other.length) return '';
  return `Already in their kitchen, build recipes around these first: ${[...inv, ...other].join(', ')}.`;
}

/* Turn "3 lb ground beef, a tub of cottage cheese, plenty of cheese" into pantry entries. */
async function aiParsePantry(st, text, signal) {
  const ask = `Turn this list of food a family has at home into pantry entries.
For each thing: if it matches a catalog item, use its id and convert the amount into that item's unit (packages: use typical US sizes, e.g. a medium cottage cheese tub is 16 oz, a dozen eggs is 12 ct). If they gave no amount, use "level":"some". If they say they're well stocked or have lots, use "level":"plenty". If something isn't in the catalog, return just {"name":"short name"}.
Reply with ONLY JSON: {"items":[{"id":"chicken_breast","qty":5},{"id":"carrot","level":"some"},{"name":"bacon grease"}]}

THEIR LIST:
${text}

CATALOG (id: name (unit, typical pack)):
${Object.values(CATALOG).map((it) => `${it.id}: ${it.name} (${it.unit}, pack ${it.pk})`).join('\n')}`;
  const out = await withTimeout(signal, async (sig) => parseLoose(await aiText(st, ask, { signal: sig })));
  const list = out && Array.isArray(out.items) ? out.items : Array.isArray(out) ? out : null;
  if (!list) throw new Error('Could not read that list.');
  return list.map((x) => ({
    id: x && CATALOG[x.id] ? x.id : null,
    qty: Number(x && x.qty) > 0 ? Number(x.qty) : 0,
    level: x && ['some', 'plenty'].includes(x.level) ? x.level : null,
    name: x && typeof x.name === 'string' ? x.name : x && x.id && !CATALOG[x.id] ? String(x.id) : '',
  }));
}
