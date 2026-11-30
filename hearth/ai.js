/* Optional Claude layer. Runs in the browser with YOUR API key (stored only on this device).
   Claude must build recipes from the store catalog ids, so every AI recipe is priced by the
   same engine as the built-in library. */

const AI_MODEL = 'claude-opus-5-5';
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

function recipeSchema() {
  return {
    type: 'object',
    properties: {
      name: { type: 'string' },
      meal: { type: 'string', enum: ['b', 'l', 'd'] },
      minutes: { type: 'integer' },
      protein_source: { type: 'string', enum: PRO_ENUM },
      kid_friendly: { type: 'boolean' },
      heart_healthy: { type: 'boolean' },
      ingredients: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'string', enum: Object.keys(CATALOG) }, qty: { type: 'number' } },
          required: ['id', 'qty'],
          additionalProperties: false,
        },
      },
      steps: { type: 'array', items: { type: 'string' } },
      calories: { type: 'integer' },
      protein_g: { type: 'integer' },
      carbs_g: { type: 'integer' },
      fat_g: { type: 'integer' },
    },
    required: ['name', 'meal', 'minutes', 'protein_source', 'kid_friendly', 'heart_healthy', 'ingredients', 'steps', 'calories', 'protein_g', 'carbs_g', 'fat_g'],
    additionalProperties: false,
  };
}

function catalogForPrompt() {
  return Object.values(CATALOG)
    .map((it) => `${it.id} | ${it.name} | unit=${it.unit} | ~$${it.price} per ${it.pk} ${it.unit}${it.staple ? ' | pantry staple' : ''}`)
    .join('\n');
}

function profileForPrompt(st) {
  const p = st.profile;
  const fam = AGE_GROUPS.filter((g) => p.household[g.id]).map((g) => `${p.household[g.id]} x ${g.label} (${g.sub})`).join(', ');
  return [
    `Household: ${fam}. That is about ${portionFactor(p).toFixed(1)} adult-sized portions per meal.`,
    `Weekly grocery budget: $${p.budget}. This plan covers ${p.days || 7} days, so about $${Math.round(planBudget(p))} total.`,
    `Health goals: ${p.goals.map((g) => GOALS.find((x) => x.id === g).label).join(', ') || 'none'}.`,
    `Must avoid: ${p.avoid.join(', ') || 'nothing'}.`,
    `Weeknight cook time limit: ${p.maxTime ? p.maxTime + ' minutes (slow cooker meals are fine)' : 'none'}.`,
    p.notes ? `Notes from the family: ${p.notes}` : '',
  ].filter(Boolean).join('\n');
}

const SYSTEM = `You are the recipe developer inside a family meal-planning app.
Write practical, genuinely good home recipes a busy parent can cook.
Rules:
- Use ONLY ingredient ids from the catalog provided. Quantities are in that item's unit.
- Every recipe makes 4 adult portions. The app scales it to the household.
- Macros are per adult portion and should be realistic for the quantities you list.
- Steps are short, imperative and specific (temps, times, doneness cues).
- Respect allergies strictly. Never include an avoided ingredient.
- Reuse perishable ingredients across recipes to cut waste and stay on budget.
- Default style: fun, easy, fitness meal-prep food (rice bowls, wraps, protein pasta, tortilla pizzas, burrito bowls, breakfast burritos, overnight oats). Unless the family asked for low carb or carnivore, every meal is a balanced plate: a solid protein, a real carb (rice, pasta, tortillas, potatoes, oats, bread) and a fruit or vegetable, so it keeps them full. Cottage cheese and Greek yogurt sauces are welcome.`;

// Inside a claude.ai page, Claude is built in (no key). Elsewhere, fall back to the user's API key.
let _sample;
async function sampleFn() {
  if (_sample !== undefined) return _sample;
  try { _sample = window.claude && window.claude.use ? await window.claude.use('sample') : null; } catch (e) { _sample = null; }
  return _sample;
}

async function aiCall(st, userText, schema) {
  const s = await sampleFn();
  if (s) {
    const prompt = `${SYSTEM}\n\n${userText}\n\nRespond with ONLY a JSON value that matches this JSON Schema exactly (no prose, no code fences):\n${JSON.stringify(schema)}`;
    try {
      return await s.json(prompt, { modelTier: 'complex' });
    } catch (e) {
      if (e && e.code === 'rate_limited') throw new Error('Claude is busy. Try again in a minute.');
      if (e && e.code === 'not_granted') throw new Error('Allow Claude access for this page to use AI recipes.');
      throw new Error((e && e.message) || 'Claude could not finish.');
    }
  }
  if (!st.profile.apiKey) throw new Error('Add an API key in Setup to use AI here.');
  const client = await aiClient(st.profile.apiKey);
  const stream = client.beta.messages.stream({
    model: AI_MODEL,
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
    system: SYSTEM,
    messages: [{ role: 'user', content: userText }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request. Try rewording your notes.');
  if (msg.stop_reason === 'max_tokens') throw new Error('The response was cut off. Try again.');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

function toRecipe(a, prefix) {
  return {
    id: prefix + Math.random().toString(36).slice(2, 8),
    n: String(a.name).slice(0, 80), m: a.meal, t: Math.max(5, Number(a.minutes) || 30), pro: PRO_ENUM.includes(a.protein_source) ? a.protein_source : 'veg',
    k: a.kid_friendly ? 1 : 0, h: a.heart_healthy ? 1 : 0,
    mac: [a.calories, a.protein_g, a.carbs_g, a.fat_g].map((v) => Math.max(0, Math.round(Number(v) || 0))),
    i: a.ingredients.filter((x) => x && CATALOG[x.id] && Number(x.qty) > 0).map((x) => [x.id, Number(x.qty)]),
    s: a.steps.map(String), ai: true,
  };
}

// Generates a fresh batch of recipes tailored to the profile; the planner then builds the week.
async function aiGenerateRecipes(st, counts) {
  const schema = {
    type: 'object',
    properties: { recipes: { type: 'array', items: recipeSchema() } },
    required: ['recipes'],
    additionalProperties: false,
  };
  const ask = `${profileForPrompt(st)}

Write ${counts.d} dinners${counts.b ? `, ${counts.b} breakfasts` : ''}${counts.l ? ` and ${counts.l} lunches` : ''} for this family's week.
Keep the full week's groceries near the budget. Vary the proteins. Make at least half the dinners leftover-friendly.

CATALOG (id | name | unit | Walmart price):
${catalogForPrompt()}`;
  const out = await aiCall(st, ask, schema);
  const list = Array.isArray(out) ? out : out && Array.isArray(out.recipes) ? out.recipes : [];
  const recipes = list.filter(validRecipe).map((r) => toRecipe(r, 'ai-')).filter((r) => r.i.length >= 2);
  if (!recipes.length) throw new Error('Claude returned no usable recipes. Try again.');
  return recipes;
}

async function aiParseRecipe(st, text) {
  const ask = `Convert this recipe into the app's format. Map each ingredient to the closest catalog id (skip garnishes that have no reasonable match). Rescale it to 4 adult portions.

RECIPE:
${text}

CATALOG (id | name | unit | Walmart price):
${catalogForPrompt()}`;
  const out = await aiCall(st, ask, recipeSchema());
  if (!validRecipe(out)) throw new Error('Could not read that recipe.');
  return toRecipe(out, 'my-');
}

function validRecipe(a) {
  return a && typeof a.name === 'string' && ['b', 'l', 'd'].includes(a.meal) && Array.isArray(a.ingredients) && Array.isArray(a.steps);
}
