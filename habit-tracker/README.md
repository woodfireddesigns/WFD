# HEAT · habit tracker with open-world game rules

Working title. Habits are **jobs**. Finishing one pays in-game **cash**. Cash buys real rewards you stock in the **Shop**. Skipping days raises your **heat** (0 to 5). Every job earns XP toward a **rank**, from Nobody to Legend.

## Rules
- **Cash:** each job has a payout you set. Cash = all payouts earned minus Shop purchases.
- **Heat:** your completion rate over the last 3 full days (today is not counted). 90%+ is 0 heat. Under 25% is max heat.
- **Streaks:** consecutive scheduled days done. Days a job doesn't run are skipped, not counted as misses. Today only counts once it's done.
- **Rank:** 10 XP per job. Level n starts at 25 × (n−1)² XP. Ranks change every 2 levels.
- **Skills:** Strength (Body), Focus (Mind), Hustle (Money), Loyalty (Home) level up from jobs in their category.
- **Past days:** the Jobs tab can step back 6 days to log something you forgot.
- **Retiring a job** stops it from today and keeps its history.

## Look: Ocean Drive, 1986
Dusk sky, striped retro sun, sea shimmer, deco skyline and palms (all hand-built SVG in `index.html`), with VHS scanlines on top.

Type pack, self-hosted in `fonts/` so it works offline (all SIL Open Font License):
- **Monoton**: neon-tube logo and rank
- **Mr Dafoe**: hotel-sign script for headings and banner kickers
- **Bungee**: signage caps for cash, payouts, buttons, tabs
- **VT323**: VHS deck readouts (dates, labels, meta)
- **Barlow Semi Condensed**: body text you actually have to read

## Stack
Vanilla JS, no build step, no framework. Same pattern as Kiln.
- `engine.js`: pure game logic, no DOM. Tested.
- `app.js`: UI, state in `localStorage` under `heat.v1`.
- `sw.js`: offline app shell. Bump `CACHE` when shipping changes.
- Export and import a JSON backup from Setup.

## Run
```
python3 -m http.server 8765   # then open http://localhost:8765
npm test                      # engine tests
```
Deploys as a static site (Vercel, Netlify, anywhere). Add to Home Screen on iPhone for the full-screen app.

## Naming note
No GTA or Rockstar names, logos, fonts or art in the product. The genre feel (cash, heat, missions, ranks) is fair game. The trademark is not.
