# AGENTS.md

Context for AI coding assistants (ChatGPT/Codex, Claude, Cursor, Copilot) and
new contributors. Read this before changing code or deployment settings.

## What this is

3x Intelligent Markets — power-market risk analytics for nine wholesale
electricity markets. FastAPI backend (`backend/`) + Next.js 16 frontend
(`frontend/`). See `README.md` for features and `DEPLOYMENT.md` for hosting.

## Production (as of 27 Nov 2026)

- Frontend: Netlify → https://3xmarketstool.netlify.app (builds `frontend/` from `main`).
- Backend: Render free web service `3xmarketstool-api`, Docker (`backend/Dockerfile`), auto-deploys from `main`.
- Database: **Supabase Postgres (free, us-east-1) via the Session pooler.** Moved from Neon on 26 Nov 2026 after Neon's free compute quota ran out. Full story in `DEPLOYMENT.md` → "Database history".
- The browser never calls the backend directly: `frontend/app/api/backend/[...path]/route.ts` proxies to Render and logs in as the demo user (`DEMO_USER_EMAIL` / `DEMO_USER_PASSWORD`, which must match on Netlify and Render).
- Secrets live only in the Netlify/Render dashboards. Never commit them.

### Rules that keep production alive

- `/api/health` is Render's health check and is polled every few seconds. **It must not query the database** — that keeps a serverless Postgres awake permanently and burns the free quota. Use `/api/health/db` for an on-demand DB check.
- Keep `DATA_REFRESH_INTERVAL_MINUTES` high (180 in production). Each refresh wakes the database.
- Supabase: use the Session pooler URL. Direct connections are IPv6-only and fail from Render.
- Schema changes need an Alembic migration in `backend/alembic/versions/`. Locally, `app/db/compat.py` patches missing SQLite columns, which hides missing migrations until production.

### Debugging "Couldn't load markets" on the live site

1. `curl https://3xmarketstool.netlify.app/api/backend/health/db` → `ok` or `error: <ExceptionClass>`.
2. Render → `3xmarketstool-api` → Events → latest deploy log. A failed deploy usually means the database is unreachable (`alembic upgrade head` runs at start-up).
3. A login 500 means a DB error; a login 401 means the demo password differs between Netlify and Render.

## Local development

- Use Node 22 and Python 3.12. On the owner's Mac, Node is Homebrew `node@22` (keg-only: `export PATH=/opt/homebrew/opt/node@22/bin:$PATH`).
- `make setup` creates `backend/.venv` and installs everything; `make dev` runs both servers (frontend :3000, backend :8000, SQLite).
- **The repo currently sits in `~/Documents`, which iCloud syncs.** iCloud creates conflict copies like `node_modules 2` and can break `node_modules` and the venv. If installs act strangely, move the project outside iCloud (e.g. `~/Code`). `.trash_*` folders in the repo root are moved-aside broken copies and can be deleted.
- Checks: `cd frontend && npx tsc --noEmit && npm run lint:nocache`; backend `PYTHONPATH=. .venv/bin/python -m pytest -q`. `tests/test_rate_limit.py::test_rate_limits_are_per_user_and_route_specific` already fails on `main` (not caused by recent changes).
- Don't commit `frontend/next-env.d.ts` changes that point at `.next/dev/types` — the dev server rewrites it.

## UI conventions (owner's preference — keep to these)

The UI was deliberately redesigned to look like a plain trading tool, not a template.

- Flat: no gradients, glows, drop shadows, blur, or entrance/scroll animations.
- Square-ish corners (2–4px), hairline `border-seam` borders, neutral greys. Colour only for price up/down/warnings.
- One sans typeface for UI, monospace tabular numbers for data. Prefer tables and divided lists over cards-in-cards.
- Plain copy: short literal headings ("Scenarios", "Positions"), no eyebrow labels, taglines or marketing sentences.
- **Keep the logo:** the Newsreader serif "3xMarkets" wordmark with the green (#10b981) italic "x" in `components/app-shell.tsx`. The serif is for the logo only.
- Theme tokens live in `frontend/app/globals.css` and `frontend/tailwind.config.ts`.
