// Merge researcher JSON into hearth/prices.js. Drops low-confidence and implausible entries.
const fs = require('fs'), vm = require('vm');
// Usage: node tools/build_prices.js <dir with walmart.json samsclub.json foodlion.json groceryoutlet.json>
const path = require('path');
const SP = process.argv[2], ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'prices.js');
const c = {}; vm.createContext(c); vm.runInContext(fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8') + ';this.CAT=CATALOG', c);
const CAT = c.CAT;
const out = { asOf: null, stores: {} };
const report = [];
for (const store of ['walmart', 'samsclub', 'foodlion', 'groceryoutlet', 'aldi']) {
  const f = path.join(SP, store + ".json");
  if (!fs.existsSync(f)) { report.push(`${store}: missing`); continue; }
  let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { report.push(`${store}: bad json`); continue; }
  const items = {}; const dropped = [];
  for (const [id, m] of Object.entries(j.items || {})) {
    const it = CAT[id];
    if (!it || !m) continue;
    if (m.conf === 'not_carried') { items[id] = { conf: 'not_carried' }; continue; }
    if (!(m.p > 0) || !(m.pk > 0)) continue;
    if (m.conf === 'low') { dropped.push(id + '(low)'); continue; }
    // sanity: unit price within 0.25x..4x of the catalog baseline
    const r = (m.p / m.pk) / (it.price / it.pk);
    if (r < 0.25 || r > 4) { dropped.push(`${id}(ratio ${r.toFixed(2)})`); continue; }
    items[id] = { p: Math.round(m.p * 100) / 100, pk: Math.round(m.pk * 1000) / 1000, desc: String(m.desc || '').slice(0, 90), src: /^https:\/\//.test(m.src || '') ? m.src : '', conf: m.conf || 'medium' };
  }
  out.stores[store] = { address: j.address || '', asOf: j.asOf || '2026-11-30', basis: j.basis || '', items };
  if (j.categoryMult) out.stores[store].categoryMult = j.categoryMult;
  if (!out.asOf || (j.asOf && j.asOf > out.asOf)) out.asOf = j.asOf;
  const n = Object.values(items).filter((x) => x.p).length;
  report.push(`${store}: kept ${n}, dropped ${dropped.length} ${dropped.slice(0, 12).join(' ')}`);
}
fs.writeFileSync(OUT, `/* Verified Salisbury, MD shelf prices, gathered ${out.asOf}. Rebuilt by the weekly refresh; newer copies arrive via the page database (market/live). */\nconst MARKET_SNAPSHOT = ${JSON.stringify(out)};\n`);
fs.writeFileSync(path.join(SP, "market_live.json"), JSON.stringify(out));
console.log(report.join('\n'));
console.log('bytes', JSON.stringify(out).length);
