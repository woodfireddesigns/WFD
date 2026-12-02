'use strict';
/* global Engine */
const E = Engine;
const STORE_KEY = 'heat.v1';

/* ---------- state ---------- */
function defaultState() {
  return { v: 1, onboarded: false, alias: '', habits: [], log: {}, rewards: [], purchases: [], settings: { sound: true, haptics: true } };
}
function load() {
  try { return Object.assign(defaultState(), JSON.parse(localStorage.getItem(STORE_KEY)) || {}); }
  catch { return defaultState(); }
}
let S = load();
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(S)); }

const uid = () => Math.random().toString(36).slice(2, 10);
const today = () => E.dateKey(new Date());
const money = n => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const $ = sel => document.querySelector(sel);

let tab = 'jobs';
let viewDay = today(); // jobs tab can step back a few days to fix a missed log

/* ---------- sound + haptics ---------- */
let ac;
function chime(kind) {
  if (S.settings.haptics && navigator.vibrate) navigator.vibrate(kind === 'buy' ? [20, 40, 20] : 25);
  if (!S.settings.sound) return;
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    const notes = kind === 'buy' ? [523, 392, 659] : kind === 'clean' ? [392, 523, 659, 784] : [523, 784];
    notes.forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.09;
      o.type = 'square'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.08, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.25);
    });
  } catch { /* audio is a nice-to-have */ }
}

let bannerTimer;
const KICKS = ['Smooth.', 'Easy money.', 'Clean.', 'Respect.', 'Too easy.', 'Nice work.', 'Cold.'];
function banner(title, sub, tone = 'gold', kick) {
  kick = kick || KICKS[Math.floor(Math.random() * KICKS.length)];
  const b = $('#banner');
  b.className = 'banner show ' + tone;
  b.innerHTML = `<div class="b-kick">${esc(kick)}</div><div class="b-title">${esc(title)}</div>${sub ? `<div class="b-sub">${esc(sub)}</div>` : ''}`;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { b.className = 'banner'; }, 1900);
}

/* ---------- HUD ---------- */
function heatIcons(n) {
  let s = '';
  for (let i = 0; i < E.HEAT_MAX; i++) {
    s += `<svg viewBox="0 0 24 24" class="${i < n ? 'lit' : ''}"><path d="M12 2c1 4 5 6 5 11a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-6 1-9.5z"/></svg>`;
  }
  return s;
}
function renderHud() {
  const t = today(), d = E.daySummary(S.habits, S.log, t);
  const C = 2 * Math.PI * 44, pct = d.due ? d.done / d.due : 0;
  const fill = $('#radarFill');
  fill.style.strokeDasharray = `${C}`;
  fill.style.strokeDashoffset = `${C * (1 - pct)}`;
  fill.classList.toggle('clean', d.clean);
  $('#radarNum').textContent = `${d.done}/${d.due}`;
  $('#cash').textContent = money(E.cash(S));
  const h = E.heatLevel(S.habits, S.log, t);
  $('#heat').innerHTML = heatIcons(h);
  $('#heat').title = `Heat ${h}/5`;
  const p = E.progress(E.totalJobs(S.log) * E.XP_PER_JOB);
  $('#rank').textContent = `LVL ${p.lvl} · ${E.rankName(p.lvl).toUpperCase()}`;
}

/* ---------- Jobs ---------- */
function weekStrip(h) {
  let s = '';
  for (let i = 6; i >= 0; i--) {
    const k = E.addDays(today(), -i);
    const due = E.isScheduled(h, k), done = E.isDone(S.log, h.id, k);
    s += `<i class="${done ? 'done' : due ? (i === 0 ? 'open' : 'miss') : 'off'}" title="${k}"></i>`;
  }
  return `<span class="strip">${s}</span>`;
}
function heatLine(h) {
  return [
    'Clean record. Keep it that way.',
    'Someone noticed. Close today out.',
    'Heat is building. Two clean days cools it.',
    'You are on their radar. Stack wins today.',
    'Heavy heat. Every job you finish counts.',
    'Maximum heat. One clean day starts the comeback.',
  ][h];
}
function renderJobs() {
  const t = today();
  const k = viewDay;
  const due = E.scheduledOn(S.habits, k);
  const off = S.habits.filter(h => !h.archived && !E.isScheduled(h, k));
  const d = E.daySummary(S.habits, S.log, k);
  const h = E.heatLevel(S.habits, S.log, t);
  const label = k === t ? 'Today' : k === E.addDays(t, -1) ? 'Yesterday' : E.parseKey(k).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  const remaining = due.filter(x => !E.isDone(S.log, x.id, k)).reduce((s, x) => s + x.reward, 0);

  return `
    <section class="day-head">
      <button class="nav-day" data-step="-1" ${k <= E.addDays(t, -6) ? 'disabled' : ''} aria-label="Previous day">‹</button>
      <div>
        <h1 class="script">${esc(label)}</h1>
        <div class="vhs-stamp">${E.parseKey(k).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: '2-digit' }).replace(/,/g, '')} · ${d.done}/${d.due} jobs</div>
        <p class="muted">${money(remaining)} still on the table</p>
      </div>
      <button class="nav-day" data-step="1" ${k >= t ? 'disabled' : ''} aria-label="Next day">›</button>
    </section>
    ${k === t ? `<p class="heat-line h${h}">${heatLine(h)}</p>` : `<p class="heat-line">Logging a past day. Cash and streaks update.</p>`}
    <ul class="jobs">
      ${due.map(x => {
        const done = E.isDone(S.log, x.id, k);
        const st = E.streak(x, S.log, t);
        return `<li class="job ${done ? 'done' : ''} c-${x.cat}">
          <button class="job-btn" data-job="${x.id}" aria-pressed="${done}">
            <span class="tick" aria-hidden="true"></span>
            <span class="job-main">
              <span class="job-name">${esc(x.name)}</span>
              <span class="job-meta">${E.CATS[x.cat].name} · ${st ? `🔥 ${st}-day streak` : 'no streak yet'} ${weekStrip(x)}</span>
            </span>
            <span class="job-pay">${money(x.reward)}</span>
          </button>
        </li>`;
      }).join('') || `<li class="empty">No jobs scheduled ${k === t ? 'today' : 'this day'}. Lay low.</li>`}
    </ul>
    ${off.length ? `<p class="muted small">Off today: ${off.map(x => esc(x.name)).join(', ')}</p>` : ''}
  `;
}
function toggleJob(id) {
  const k = viewDay;
  const arr = S.log[k] = S.log[k] || [];
  const h = S.habits.find(x => x.id === id);
  const i = arr.indexOf(id);
  if (i >= 0) {
    arr.splice(i, 1);
    if (!arr.length) delete S.log[k];
    save(); render();
    return;
  }
  const before = E.progress(E.totalJobs(S.log) * E.XP_PER_JOB).lvl;
  arr.push(id);
  save(); render();
  const after = E.progress(E.totalJobs(S.log) * E.XP_PER_JOB).lvl;
  const d = E.daySummary(S.habits, S.log, k);
  if (after > before) { chime('clean'); banner(`Level ${after}`, `Now: ${E.rankName(after)}`, 'pink', 'Promoted.'); }
  else if (d.clean) { chime('clean'); banner('Clean sweep', `+${money(h.reward)} · day closed`, 'teal', 'All of it.'); }
  else { chime('job'); banner('Job done', `+${money(h.reward)}`); }
}

/* ---------- Stats ---------- */
function renderStats() {
  const t = today();
  const xp = E.totalJobs(S.log) * E.XP_PER_JOB, p = E.progress(xp);
  const cx = E.catXp(S.habits, S.log);
  const active = S.habits.filter(h => !h.archived);

  // 28-day heat map, oldest first, aligned so columns are weekdays
  let cells = '';
  const start = E.addDays(t, -27 - E.weekday(E.addDays(t, -27)));
  for (let k = start; k <= t; k = E.addDays(k, 1)) {
    const d = E.daySummary(S.habits, S.log, k);
    const r = d.due ? d.done / d.due : -1;
    const lvl = r < 0 ? 'x' : r === 1 ? 4 : r >= 0.66 ? 3 : r >= 0.33 ? 2 : r > 0 ? 1 : 0;
    cells += `<i class="l${lvl}${k === t ? ' now' : ''}" title="${k}: ${d.done}/${d.due}"></i>`;
  }

  return `
    <section class="card rank-card">
      <div class="rank-kicker">Current rank</div><div class="rank-big">${E.rankName(p.lvl)}</div>
      <div class="muted">Level ${p.lvl} · ${E.totalJobs(S.log)} jobs done · ${money(E.earned(S.habits, S.log))} earned all-time</div>
      <div class="bar"><span style="width:${Math.round(p.pct * 100)}%"></span></div>
      <div class="muted small">${p.span - p.into} XP to level ${p.lvl + 1}</div>
    </section>

    <section class="card">
      <h2>Skills</h2>
      ${Object.entries(E.CATS).map(([c, meta]) => {
        const q = E.progress(cx[c]);
        return `<div class="skill c-${c}">
          <div class="skill-row"><span>${meta.stat}</span><span class="muted">${meta.name} · LVL ${q.lvl}</span></div>
          <div class="bar"><span style="width:${Math.round(q.pct * 100)}%"></span></div>
        </div>`;
      }).join('')}
    </section>

    <section class="card">
      <h2>Last 4 weeks</h2>
      <div class="cal-head">${DAY_LETTERS.map(l => `<b>${l}</b>`).join('')}</div>
      <div class="cal">${cells}</div>
    </section>

    <section class="card">
      <h2>Streaks</h2>
      <ul class="streaks">
        ${active.map(h => `<li><span>${esc(h.name)}</span><span><b>${E.streak(h, S.log, t)}</b> <span class="muted small">best ${E.bestStreak(h, S.log, t)}</span></span></li>`).join('') || '<li class="muted">No jobs yet.</li>'}
      </ul>
    </section>
  `;
}

/* ---------- Shop ---------- */
function renderShop() {
  const c = E.cash(S);
  const recent = S.purchases.slice(-5).reverse();
  return `
    <section class="day-head solo">
      <div><h1 class="script">The Shop</h1><p class="muted">Real rewards, bought with what you earned. Price them so they take a week or two.</p></div>
    </section>
    <ul class="shop">
      ${S.rewards.map(r => {
        const can = c >= r.price;
        const pct = Math.min(100, Math.round((Math.max(c, 0) / r.price) * 100));
        return `<li class="item ${can ? 'can' : ''}">
          <div class="item-main">
            <div class="item-name">${esc(r.name)}</div>
            <div class="bar thin"><span style="width:${pct}%"></span></div>
            <div class="muted small">${can ? 'You can afford this' : `${money(r.price - c)} to go`}</div>
          </div>
          <div class="item-side">
            <div class="item-price">${money(r.price)}</div>
            <button class="btn ${can ? 'gold' : ''}" data-buy="${r.id}" ${can ? '' : 'disabled'}>Buy</button>
            <button class="link" data-delreward="${r.id}" aria-label="Remove ${esc(r.name)}">Remove</button>
          </div>
        </li>`;
      }).join('') || '<li class="empty">Nothing in stock. Add something you actually want.</li>'}
    </ul>
    <form class="card add-row" id="addReward">
      <input name="name" placeholder="New golf glove, cheat meal, Saturday off…" maxlength="60" required>
      <input name="price" type="number" inputmode="numeric" min="100" step="100" placeholder="$" required>
      <button class="btn">Stock it</button>
    </form>
    ${recent.length ? `<section class="card"><h2>Recent buys</h2><ul class="streaks">${recent.map(p => `<li><span>${esc(p.name)}</span><span class="muted small">${p.date} · ${money(p.price)}</span></li>`).join('')}</ul></section>` : ''}
  `;
}

/* ---------- Setup ---------- */
function daysPicker(days, name = 'days') {
  return `<div class="days">${DAY_LETTERS.map((l, i) => `<label><input type="checkbox" name="${name}" value="${i}" ${days.includes(i) ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
}
function catSelect(sel) {
  return `<select name="cat">${Object.entries(E.CATS).map(([c, m]) => `<option value="${c}" ${c === sel ? 'selected' : ''}>${m.name}</option>`).join('')}</select>`;
}
function renderCrew() {
  const active = S.habits.filter(h => !h.archived);
  return `
    <section class="day-head solo"><div><h1 class="script">Setup</h1><p class="muted">Your jobs, your payouts. Harder habits should pay more.</p></div></section>
    <ul class="edit-list">
      ${active.map(h => `<li class="c-${h.cat}">
        <div><b>${esc(h.name)}</b><div class="muted small">${E.CATS[h.cat].name} · ${money(h.reward)} · ${h.days.length === 7 ? 'Daily' : h.days.map(d => DAY_LETTERS[d]).join(' ')}</div></div>
        <button class="link" data-edit="${h.id}">Edit</button>
      </li>`).join('') || '<li class="empty">No jobs yet.</li>'}
    </ul>
    <button class="btn wide" data-new>+ New job</button>
    <button class="btn wide ghost" data-presets>Add from playbook</button>

    <section class="card">
      <h2>Settings</h2>
      <label class="toggle"><input type="checkbox" data-set="sound" ${S.settings.sound ? 'checked' : ''}><span>Sound</span></label>
      <label class="toggle"><input type="checkbox" data-set="haptics" ${S.settings.haptics ? 'checked' : ''}><span>Vibration</span></label>
    </section>
    <section class="card">
      <h2>Your data</h2>
      <p class="muted small">Everything lives on this device. Export a backup before switching phones.</p>
      <div class="row">
        <button class="btn" data-export>Export</button>
        <label class="btn">Import<input type="file" accept="application/json" data-import hidden></label>
        <button class="btn danger" data-reset>Wipe</button>
      </div>
    </section>
  `;
}

function openEditor(h) {
  const isNew = !h;
  h = h || { name: '', cat: 'body', reward: 250, days: [0, 1, 2, 3, 4, 5, 6] };
  const dlg = $('#sheet');
  dlg.innerHTML = `
    <form method="dialog" class="sheet-form" id="jobForm">
      <h2>${isNew ? 'New job' : 'Edit job'}</h2>
      <label>Name<input name="name" value="${esc(h.name)}" maxlength="40" required></label>
      <div class="row2">
        <label>Category${catSelect(h.cat)}</label>
        <label>Payout<input name="reward" type="number" inputmode="numeric" min="50" step="50" value="${h.reward}" required></label>
      </div>
      <label>Runs on</label>
      ${daysPicker(h.days)}
      <div class="row">
        <button class="btn gold" value="save">Save</button>
        <button class="btn ghost" value="cancel" formnovalidate>Cancel</button>
        ${isNew ? '' : '<button class="btn danger" value="archive" formnovalidate>Retire</button>'}
      </div>
    </form>`;
  dlg.showModal();
  dlg.onclose = () => {
    const v = dlg.returnValue;
    if (v === 'archive') {
      // Retired jobs keep their history (cash, XP) but stop being scheduled from today.
      const x = S.habits.find(q => q.id === h.id); x.archived = today();
    } else if (v === 'save') {
      const f = new FormData($('#jobForm'));
      const days = f.getAll('days').map(Number);
      const data = { name: f.get('name').trim(), cat: f.get('cat'), reward: Math.max(50, Number(f.get('reward')) || 50), days: days.length ? days : [0, 1, 2, 3, 4, 5, 6] };
      if (isNew) S.habits.push({ id: uid(), created: today(), ...data });
      else Object.assign(S.habits.find(q => q.id === h.id), data);
    } else return;
    save(); render();
  };
}

function openPresets(onboarding) {
  const have = new Set(S.habits.filter(h => !h.archived).map(h => h.name));
  const dlg = $('#sheet');
  dlg.innerHTML = `
    <form method="dialog" class="sheet-form" id="presetForm">
      <h2>${onboarding ? 'Pick your first jobs' : 'Playbook'}</h2>
      <p class="muted small">Start with 3 to 5. You can tune names, payouts and days after.</p>
      <ul class="preset-list">
        ${E.PRESETS.map((p, i) => `<li class="c-${p.cat}"><label>
          <input type="checkbox" name="p" value="${i}" ${have.has(p.name) ? 'disabled' : ''}>
          <span><b>${esc(p.name)}</b><span class="muted small">${E.CATS[p.cat].name} · ${money(p.reward)} · ${p.days.length === 7 ? 'Daily' : p.days.map(d => DAY_LETTERS[d]).join(' ')}</span></span>
        </label></li>`).join('')}
      </ul>
      <div class="row"><button class="btn gold" value="add">Add selected</button>${onboarding ? '' : '<button class="btn ghost" value="cancel" formnovalidate>Cancel</button>'}</div>
    </form>`;
  dlg.showModal();
  dlg.onclose = () => {
    if (dlg.returnValue !== 'add') return;
    const picked = new FormData($('#presetForm')).getAll('p').map(Number);
    for (const i of picked) S.habits.push({ id: uid(), created: today(), ...structuredClone(E.PRESETS[i]) });
    if (onboarding) {
      S.onboarded = true;
      if (!S.rewards.length) S.rewards = [
        { id: uid(), name: 'Takeout night', price: 8000 },
        { id: uid(), name: 'Round of golf', price: 20000 },
        { id: uid(), name: 'Full Saturday off, no guilt', price: 35000 },
      ];
    }
    save(); render();
    if (onboarding && !picked.length) openEditor();
  };
}

/* ---------- onboarding ---------- */
function renderIntro() {
  return `
    <section class="intro">
      <div class="intro-top vhs-stamp"><span class="rec">Rec</span><span>▶ Play · SP</span></div>
      <h1 class="logo"><span class="logo-heat">HEAT</span><span class="logo-script">run your city</span></h1>
      <p class="intro-tag">A habit tracker with street rules</p>
      <ul class="intro-rules">
        <li class="c-money"><b>Jobs</b><span>Your daily habits. Finish one, get paid.</span></li>
        <li style="--c:var(--sun)"><b>Cash</b><span>Buys real rewards you stock in the Shop.</span></li>
        <li style="--c:var(--red)"><b>Heat</b><span>Rises when you skip days. Clean days cool it off.</span></li>
        <li class="c-mind"><b>Rank</b><span>Climbs with every job. Nobody to Legend.</span></li>
      </ul>
      <button class="btn gold wide big" data-start>Press start</button>
    </section>`;
}

/* ---------- render + events ---------- */
function render() {
  document.body.classList.toggle('onboarding', !S.onboarded);
  renderHud();
  const v = $('#view');
  if (!S.onboarded) { v.innerHTML = renderIntro(); return; }
  v.innerHTML = { jobs: renderJobs, stats: renderStats, shop: renderShop, crew: renderCrew }[tab]();
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

document.addEventListener('click', e => {
  const t = e.target.closest('button, [data-tab]');
  if (!t) return;
  if (t.dataset.tab) { tab = t.dataset.tab; viewDay = today(); render(); window.scrollTo(0, 0); return; }
  if (t.dataset.start !== undefined) return openPresets(true);
  if (t.dataset.job) return toggleJob(t.dataset.job);
  if (t.dataset.step) { viewDay = E.addDays(viewDay, Number(t.dataset.step)); return render(); }
  if (t.dataset.new !== undefined) return openEditor();
  if (t.dataset.presets !== undefined) return openPresets(false);
  if (t.dataset.edit) return openEditor(S.habits.find(h => h.id === t.dataset.edit));
  if (t.dataset.buy) {
    const r = S.rewards.find(x => x.id === t.dataset.buy);
    if (!r || E.cash(S) < r.price) return;
    if (!confirm(`Buy "${r.name}" for ${money(r.price)}?`)) return;
    S.purchases.push({ id: uid(), rewardId: r.id, name: r.name, price: r.price, date: today() });
    save(); render(); chime('buy'); banner('Purchased', r.name, 'pink', 'Treat yourself.');
    return;
  }
  if (t.dataset.delreward) { S.rewards = S.rewards.filter(r => r.id !== t.dataset.delreward); save(); return render(); }
  if (t.dataset.export !== undefined) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' }));
    a.download = `heat-backup-${today()}.json`; a.click();
    return;
  }
  if (t.dataset.reset !== undefined) {
    if (confirm('Wipe every job, log and purchase on this device? Export first if you want a backup.')) { S = defaultState(); save(); tab = 'jobs'; render(); }
  }
});

document.addEventListener('submit', e => {
  if (e.target.id !== 'addReward') return;
  e.preventDefault();
  const f = new FormData(e.target);
  S.rewards.push({ id: uid(), name: f.get('name').trim(), price: Math.max(100, Number(f.get('price')) || 100) });
  save(); render();
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.set) { S.settings[t.dataset.set] = t.checked; save(); }
  if (t.dataset.import !== undefined && t.files[0]) {
    t.files[0].text().then(txt => {
      const data = JSON.parse(txt);
      if (!Array.isArray(data.habits) || typeof data.log !== 'object') throw new Error('bad file');
      S = Object.assign(defaultState(), data); save(); render(); banner('Restored', 'Backup loaded', 'teal', 'Welcome back.');
    }).catch(() => alert('That file is not a HEAT backup.'));
  }
});

// Roll the day over if the app stays open past midnight.
let lastDay = today();
setInterval(() => { if (today() !== lastDay) { lastDay = today(); viewDay = lastDay; render(); } }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && today() !== lastDay) { lastDay = today(); viewDay = lastDay; render(); } });

render();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');
