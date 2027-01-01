# AGENTS.md

Context for AI coding assistants (ChatGPT/Codex, Claude, Cursor, Copilot) and
new contributors. Read this before changing code or deployment settings.

## What this is

3x Intelligent Markets — power-market risk analytics for nine wholesale
electricity markets. FastAPI backend (`backend/`) + Next.js 16 frontend
(`frontend/`). See `README.md` for features and `DEPLOYMENT.md` for hosting.

## Production (as of 31 Dec 2026)

- Frontend: Netlify → https://3xmarketstool.netlify.app (builds `frontend/` from `main`).
- Backend: Render free web service `3xmarketstool-api`, Docker (`backend/Dockerfile`), auto-deploys from `main`.
- Database: **Supabase Postgres (free, us-east-1) via the Session pooler.** Moved from Neon on 26 Nov 2026 after Neon's free compute quota ran out. Full story in `DEPLOYMENT.md` → "Database history".
- The browser never calls the backend directly: `frontend/app/api/backend/[...path]/route.ts` proxies to Render and logs in as the demo user (`DEMO_USER_EMAIL` / `DEMO_USER_PASSWORD`, which must match on Netlify and Render).
- Secrets live only in the Netlify/Render dashboards. Never commit them.

### Rules that keep production alive

- `/api/health` is Render's health check and is polled every few seconds. **It must not query the database** — that keeps a serverless Postgres awake permanently and burns the free quota. Use `/api/health/db` for an on-demand DB check.
- Keep `DATA_REFRESH_INTERVAL_MINUTES` high (180 in production). Each refresh wakes the database.
- The home and market pages are static with a 5-minute refresh, and the other pages are static shells, so they open while Render sleeps. One `cache: "no-store"` fetch anywhere in its render (the login included) makes it dynamic again: after touching `app/page.tsx` or `lib/api.ts`, check that `npm run build` lists `/` as `○` and `/markets/[marketCode]` as `●`, not `ƒ`.
- Load read-only figures in the browser with `useLiveData` (`lib/use-live-data.ts`). It shows Netlify's stored copy, says when it is old, and waits for the backend to wake. New cacheable endpoints go in `CDN_CACHEABLE_PATHS` in the proxy; never add anything specific to one user.
- Start-up must stay light, because Render gives it about a tenth of a processor: no Alembic, scikit-learn or price loading before the first answer. `tests/test_start_up.py` checks this.
- Supabase: use the Session pooler URL. Direct connections are IPv6-only and fail from Render.
- Schema changes need an Alembic migration in `backend/alembic/versions/`. Locally, `app/db/compat.py` patches missing SQLite columns, which hides missing migrations until production.

### No made-up numbers (owner's rule)

- Every number is either published by a named source or our own calculation from published numbers, labelled as one. If there is neither, show a gap. Never generate, interpolate or default a figure to fill a hole, tests aside.
- `backend/app/ingestion/provenance.py` lists the sources that may be read. Every query on prices, weather, demand or forecasts must use its filters: the live database still holds old generated rows, plus `elexon-bmrs` rows from a faulty loader.
- `data_status` is `ready`, `stale` or `unavailable`. ERCOT, PJM and ISO-NE are `unavailable` until someone gets access to their prices.
- Scenarios are moves the market really made in the last 30 days. The news adjustment and gate weights are our own rules and the UI says so.
- The old grid model's endpoints (`/grid/topology`, `/grid/flows`) return 404 while the bundle's version starts with "seed". The Grid page uses `/grid/gb` instead: NESO's published flows and limits, and Elexon's cable flows.

### Measurements (`backend/app/measured/`)

- Hedge ratios, the wind effect, outage effects, company records and the GB grid. Worked out after each data refresh and stored as JSON in `measurements`; outage notices are kept in `outage_notices`.
- Each is scored on days it has not seen, and the page shows the range, the number of cases and the dates. Too few cases, or a failed source, leaves a gap. Don't lower `MIN_CUT`, `MIN_RATED_OUTAGES` or the other thresholds to fill a table.
- Outages have shown no clear price effect at any size. The page says so; don't reword it into a prediction.
- News publishers get a plain label, never a score: nothing measures how accurate they are.
- `backend/data/measured/` holds the first year of history, made by `scripts/build_measured_data.py` from the same public sources.

### Risk engine notes

- Realised σ is measured on h-hour price changes after removing the hour-of-day shape (`_realised_sigma_price` in `risk_engine.py`). Don't go back to scaling hourly log returns by √h: it reads the daily shape as risk and gave 150%+ σ on low-priced markets.
- Drift fed to the simulator includes a −½σ² convexity term so the *mean* simulated price lands on the forecast. Horizon σ is capped at 100% of the reference price.
- £ positions are sized at `reference_price` (`app/services/reference_price.py`): the spot price, but never below half the two-week median. Dividing by a near-zero spot turned £100k into a £1.2m "gain". Anything that turns a price move into £ must use it, including realised P&L, and the frontend must use `priceForPnl`. When it applies, the gate can't clear.
- The forecast cache is process-wide; cached rows are re-loaded into the caller's session (`_reattach_forecasts`).

### Debugging "Couldn't load markets" on the live site

1. `curl https://3xmarketstool.netlify.app/api/backend/health/db` → `ok` or `error: <ExceptionClass>`.
2. Render → `3xmarketstool-api` → Events → latest deploy log. A failed deploy usually means the database is unreachable or a migration failed (`app/db/migrate.py` runs at start-up).
3. A login 500 means a DB error; a login 401 means the demo password differs between Netlify and Render.

## Local development

- Use Node 22 and Python 3.12. On the owner's Mac, Node is Homebrew `node@22` (keg-only: `export PATH=/opt/homebrew/opt/node@22/bin:$PATH`).
- `make setup` creates `backend/.venv` and installs everything; `make dev` runs both servers (frontend :3000, backend :8000, SQLite).
- **The repo currently sits in `~/Documents`, which iCloud syncs.** iCloud creates conflict copies like `node_modules 2` and can break `node_modules` and the venv. If installs act strangely, move the project outside iCloud (e.g. `~/Code`). `.trash_*` folders in the repo root are moved-aside broken copies and can be deleted.
- Checks: `cd frontend && npx tsc --noEmit && npm run lint:nocache`; backend `PYTHONPATH=. .venv/bin/python -m pytest -q`. One known failure on `main`, unrelated to recent work: `tests/test_rate_limit.py::test_rate_limits_are_per_user_and_route_specific`.
- Run pytest in one process: the tests share `backend/test_threex.db`, so two runs at once fail with database errors.
- `npm run build` prerenders `/`. With the backend down it still builds, but without prices (the browser fetches them). For a full build, have the backend up plus `SERVER_AUTO_LOGIN=true` and `DEMO_USER_PASSWORD`.
- Don't commit `frontend/next-env.d.ts` changes that point at `.next/dev/types` — the dev server rewrites it.

## UI conventions (owner's preference — keep to these)

The UI was deliberately redesigned to look like a plain trading tool, not a template.

- Flat: no gradients, glows, drop shadows, blur, or entrance/scroll animations.
- Square-ish corners (2–4px), hairline `border-seam` borders, neutral greys. Colour only for price up/down/warnings.
- Fonts: **IBM Plex Sans** for everything, via `next/font` in `app/layout.tsx`. Numbers use its tabular figures (the `font-mono` class maps to Plex Sans + `tnum`); the owner does not want a monospace face, IBM Plex Mono included. Don't use the stock "AI template" fonts — Inter, Geist, Space Grotesk, Poppins, DM Sans, Plus Jakarta Sans, JetBrains Mono. Prefer tables and divided lists over cards-in-cards.
- Plain copy: short literal headings ("Scenarios", "Positions"), no eyebrow labels, taglines or marketing sentences.
- **Keep the logo:** the Newsreader serif "3xMarkets" wordmark with the green (#10b981) italic "x" in `components/app-shell.tsx`. The serif is for the logo only.
- Theme tokens live in `frontend/app/globals.css` and `frontend/tailwind.config.ts`.
- Market page (`components/market-workbench.tsx`): chart and tabs on the left, position ticket on the right. Every risk figure on the page comes from one `useRiskAssessment` call. Don't draw invented data: if an endpoint doesn't return it, leave it out. Moving over the chart must not change the risk figures.
- API timestamps have no timezone and are UTC. Parse them with `parseUtc` in `lib/format.ts`, never `new Date(...)`.
- The chart lets the page scroll: only Ctrl/⌘ + scroll, pinch and sideways movement reach klinecharts.
