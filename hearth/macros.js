/* Hearth macros: personal targets (Mifflin-St Jeor), what the plan delivers at a given portion size,
   and protein "boosters" that close the gap. Recipe macros are per adult portion (estimates). */

const ACTIVITY = [
  { id: 'sedentary', label: 'Desk job, little exercise', f: 1.2 },
  { id: 'light', label: 'Light: 1 to 3 workouts a week', f: 1.375 },
  { id: 'moderate', label: 'Moderate: 3 to 5 workouts a week', f: 1.55 },
  { id: 'very', label: 'Hard training 6 to 7 days', f: 1.725 },
  { id: 'athlete', label: 'Physical job plus training', f: 1.9 },
];
const BODY_GOALS = [
  { id: 'cut', label: 'Lose fat', adj: -0.2 },
  { id: 'slowcut', label: 'Slow cut', adj: -0.1 },
  { id: 'maintain', label: 'Maintain', adj: 0 },
  { id: 'bulk', label: 'Lean bulk', adj: 0.1 },
];

// Snacks that close a protein gap. cat: catalog item + amount per serving (in that item's unit).
const BOOSTERS = [
  { id: 'yogurt', name: 'Greek yogurt, 1 cup', mac: [130, 23, 9, 0], cat: ['greek_yogurt', 8] },
  { id: 'cottage', name: 'Cottage cheese, 1 cup', mac: [180, 24, 8, 5], cat: ['cottage_cheese', 8] },
  { id: 'whey', name: 'Whey protein shake, 1 scoop', mac: [120, 24, 3, 1], cat: ['whey', 1] },
  { id: 'eggs2', name: '2 hard-boiled eggs', mac: [140, 12, 1, 10], cat: ['eggs', 2] },
  { id: 'turkey', name: 'Deli turkey roll-ups, 4 oz', mac: [120, 20, 4, 2], cat: ['deli_turkey', 4] },
  { id: 'jerky', name: 'Beef jerky, 1 oz', mac: [80, 12, 5, 1], cat: ['jerky', 1] },
  { id: 'tuna', name: 'Tuna, 1 can', mac: [100, 22, 0, 1], cat: ['tuna', 1] },
  { id: 'string', name: 'String cheese, 2 sticks', mac: [160, 14, 2, 12], cat: ['string_cheese', 2] },
];

function newPerson(name) {
  return { id: 'p' + Math.random().toString(36).slice(2, 7), name: name || 'Me', sex: 'm', age: 32, heightIn: 70, weightLb: 190,
    activity: 'moderate', goal: 'cut', proteinPerLb: 1.0, style: 'balanced', portion: null, boosters: [], override: null };
}

function macroTargets(p) {
  if (p.override && p.override.cal > 0) return { ...p.override, bmr: null, tdee: null, manual: true };
  const kg = p.weightLb * 0.4536, cm = p.heightIn * 2.54;
  const bmr = 10 * kg + 6.25 * cm - 5 * p.age + (p.sex === 'f' ? -161 : 5);
  const tdee = bmr * (ACTIVITY.find((a) => a.id === p.activity) || ACTIVITY[2]).f;
  const adj = (BODY_GOALS.find((g) => g.id === p.goal) || BODY_GOALS[2]).adj;
  const cal = Math.round((tdee * (1 + adj)) / 10) * 10;
  const protein = Math.round(p.weightLb * p.proteinPerLb);
  let fat, carbs;
  if (p.style === 'lowcarb') {
    carbs = Math.min(75, Math.max(30, Math.round((cal * 0.1) / 4)));
    fat = Math.round((cal - protein * 4 - carbs * 4) / 9);
  } else {
    fat = Math.round((cal * 0.28) / 9);
    carbs = Math.max(0, Math.round((cal - protein * 4 - fat * 9) / 4));
  }
  return { cal, p: protein, c: carbs, f: fat, bmr: Math.round(bmr), tdee: Math.round(tdee) };
}

// Average planned intake per day at portion 1.0 (adult portion), from the plan.
function planDays(plan, st) {
  return plan.days.map((d) => dayNutrition(plan, d, st));
}
function avgDay(days) {
  const n = days.length || 1;
  return [0, 1, 2, 3].map((k) => days.reduce((t, x) => t + x[k], 0) / n);
}
function boosterTotals(person) {
  const t = [0, 0, 0, 0];
  for (const id of person.boosters || []) {
    const b = BOOSTERS.find((x) => x.id === id);
    if (b) b.mac.forEach((v, i) => (t[i] += v));
  }
  return t;
}
// Plate size that lands the plan's calories (plus chosen snacks) on target.
function suggestedPortion(person, plan, st) {
  const t = macroTargets(person);
  const base = avgDay(planDays(plan, st))[0];
  if (!base) return 1;
  const snackCal = boosterTotals(person)[0];
  const r = (t.cal - snackCal) / base;
  return Math.min(2, Math.max(0.5, Math.round(r * 20) / 20));
}
function personDay(person, day, plan, st) {
  const portion = person.portion || suggestedPortion(person, plan, st);
  const d = dayNutrition(plan, day, st).map((v) => v * portion);
  const b = boosterTotals(person);
  return d.map((v, i) => Math.round(v + b[i]));
}
// Greedy snack picks to close the protein gap without blowing the calorie target.
function suggestBoosters(person, plan, st) {
  const t = macroTargets(person);
  const portion = person.portion || suggestedPortion(person, plan, st);
  const day = avgDay(planDays(plan, st)).map((v) => v * portion);
  const cur = boosterTotals(person).map((v, i) => v + day[i]);
  let gapP = t.p - cur[1];
  if (gapP < 8) return [];
  const avail = BOOSTERS.filter((b) => !(person.boosters || []).includes(b.id))
    .filter((b) => !(b.cat && CATALOG[b.cat[0]] && CATALOG[b.cat[0]].allergens.some((a) => st.profile.avoid.includes(a))))
    .sort((a, b) => b.mac[1] / b.mac[0] - a.mac[1] / a.mac[0]);
  const picks = [];
  for (const b of avail) {
    if (gapP < 8 || picks.length >= 3) break;
    picks.push(b);
    gapP -= b.mac[1];
  }
  return picks;
}
