# Hearth

Private family meal planner. You set the weekly budget, the household (by age), health goals and allergies. Hearth builds the week's meals, scales every recipe to your family, and produces one grocery list split across Walmart, Sam's Club, Food Lion and Grocery Outlet at the lowest combined price.

## Run it
- **Live (private):** https://claude.ai/artifact/Xw33Tf5TqDypMVkiP3NxUw. Inside claude.ai the plan, prices and list sync across everyone the page is shared with (Contributor access to edit), and Claude is built in, no API key needed.
- **Self-hosted phone app:** host the `hearth/` folder anywhere static (Vercel, Netlify, GitHub Pages), open it in Safari, then Share → Add to Home Screen. Works offline after the first load.
- **Local:** `cd hearth && python3 -m http.server 8000`, then open http://localhost:8000.

No build step, no backend. Self-hosted, data stays in the browser on that device. On claude.ai it syncs through the page's database (`home/state` for plan and settings, `home/checks` for per-item check-offs).

## How it works
| Piece | File |
|---|---|
| Ingredient catalog (93 items, Walmart-baseline prices) + 54 recipes | `data.js` |
| Household scaling, store pricing, store-combo optimizer, budget-fit planner | `engine.js` |
| Optional Claude recipe writer + recipe import | `ai.js` |
| UI | `app.js`, `styles.css`, `index.html` |

- **Portions:** toddler 0.35, kid 4 to 8 0.55, kid 9 to 13 0.8, teen 1.15, adult 1.0, active adult 1.3, senior 0.85.
- **Planner:** runs about 220 randomized weeks, scores each on goal fit, waste and budget, and keeps the best. Locked meals survive "New week".
- **Stores:** checks every combination of your stores up to "Max stores per week" and picks the cheapest. Sam's prices use bulk pack sizes. Grocery Outlet can be limited to pantry and dairy.
- **Prices:** estimates until you tap a price on the list and enter what you paid. Real prices are remembered per store and used for every future plan.

## Store connections, honestly
None of these four stores offers a public API for carts or live local prices. Hearth gives you search links into Walmart, Sam's Club and Food Lion's online shops for each item, a weekly ad link for Grocery Outlet, and directions. Live Walmart pricing would need approval for Walmart's affiliate program.

## AI mode
Paste an Anthropic API key in Setup to have Claude write fresh recipes each week (using catalog ingredients so they are priced like everything else) and to import pasted recipes with nutrition. The key is stored only in this browser.

## Real Salisbury prices
- `prices.js` holds verified shelf prices for Walmart #1890 (2702 N Salisbury Blvd), Sam's Club #6383 (2700 N Salisbury Blvd), Food Lion #1211 (1216 Nanticoke Rd), Grocery Outlet (2653 N Salisbury Blvd) and Aldi (30248 Dagsboro Rd). Raw research with sources lives in `tools/research-<date>/`.
- `node tools/build_prices.js <research dir>` rebuilds it. It drops low-confidence entries and any price wildly off the catalog baseline.
- The engine prefers: your entered price > verified price > estimate. Estimates for other stores are recalibrated from verified prices, shrunk toward defaults when few exist. Guessed prices at non-Walmart stores carry a 6% doubt penalty when picking stores.
- A weekly refresh writes a newer copy to the page database at `market/live` (owner-only write); the page uses whichever copy is newer.
