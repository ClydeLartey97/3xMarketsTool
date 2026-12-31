#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p "$ROOT_DIR/.local/run"

BACKEND_PORT="${BACKEND_PORT:-8000}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"
APP_PATH="${APP_PATH:-/markets/GB_POWER}"
APP_URL="${APP_URL:-http://127.0.0.1:${FRONTEND_PORT}${APP_PATH}}"
FRONTEND_HEALTH_URL="${FRONTEND_HEALTH_URL:-http://127.0.0.1:${FRONTEND_PORT}}"
LOCAL_DB_PATH="$ROOT_DIR/.local/threex.dev.db"
DATABASE_URL="${DATABASE_URL:-sqlite:///$LOCAL_DB_PATH}"
RATE_LIMIT_ENABLED="${RATE_LIMIT_ENABLED:-false}"
OPEN_BROWSER="${OPEN_BROWSER:-1}"
REBUILD_FRONTEND="${REBUILD_FRONTEND:-0}"
RUN_MIGRATIONS="${RUN_MIGRATIONS:-0}"
USE_RUNTIME_BACKEND="${USE_RUNTIME_BACKEND:-0}"
USE_RUNTIME_FRONTEND="${USE_RUNTIME_FRONTEND:-1}"
REFRESH_RUNTIME="${REFRESH_RUNTIME:-0}"
RUNTIME_ROOT="${MARKET_SPEC_RUNTIME_ROOT:-/tmp/market-speculation-runtime}"
RUNTIME_REPO_URL="${MARKET_SPEC_RUNTIME_REPO_URL:-https://github.com/ClydeLartey97/3xMarketsTool.git}"
RUNTIME_BRANCH="${MARKET_SPEC_RUNTIME_BRANCH:-main}"
LOCAL_PYTHON_BIN="$ROOT_DIR/backend/.venv/bin/python"
PYTHON_BIN="$LOCAL_PYTHON_BIN"
BACKEND_LOG="$ROOT_DIR/.local/run/backend.log"
FRONTEND_LOG="$ROOT_DIR/.local/run/frontend.log"
BACKEND_PID_FILE="$ROOT_DIR/.local/run/backend.pid"
FRONTEND_PID_FILE="$ROOT_DIR/.local/run/frontend.pid"
RUNTIME_CLONE_LOG="$ROOT_DIR/.local/run/runtime-clone.log"
RUNTIME_PIP_LOG="$ROOT_DIR/.local/run/runtime-pip.log"
RUNTIME_NPM_LOG="$ROOT_DIR/.local/run/runtime-npm.log"
FRONTEND_DIR="$ROOT_DIR/frontend"

for arg in "$@"; do
  case "$arg" in
    --no-open) OPEN_BROWSER=0 ;;
    --refresh-runtime) REFRESH_RUNTIME=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

http_ok() {
  curl -fsS --max-time 2 "$1" >/dev/null 2>&1
}

open_app() {
  if [ "$OPEN_BROWSER" = "1" ] && command -v open >/dev/null 2>&1; then
    open "$APP_URL" >/dev/null 2>&1 || true
  fi
}

stop_port() {
  port="$1"
  pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    kill $pids 2>/dev/null || true
    sleep 0.4
    pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    if [ -n "$pids" ]; then
      kill -9 $pids 2>/dev/null || true
    fi
  fi
}

wait_for() {
  label="$1"
  url="$2"
  attempts="$3"
  for _ in $(seq 1 "$attempts"); do
    if http_ok "$url"; then
      return 0
    fi
    sleep 0.25
  done
  echo "$label did not become ready. Recent logs:" >&2
  tail -80 "$BACKEND_LOG" "$FRONTEND_LOG" 2>/dev/null >&2 || true
  return 1
}

patch_runtime_frontend() {
  runtime_root="$1"
  python3 - "$runtime_root" <<'PY'
from pathlib import Path
import sys

root = Path(sys.argv[1])

stream = root / "frontend/lib/use-market-stream.ts"
text = stream.read_text()
text = text.replace(
    'const PUBLIC_WS_BASE_URL = process.env.NEXT_PUBLIC_WS_BASE_URL ?? "ws://localhost:8000";',
    'const PUBLIC_WS_BASE_URL = process.env.NEXT_PUBLIC_WS_BASE_URL ?? "ws://127.0.0.1:8000";',
)
stream.write_text(text)

power_bi = root / "frontend/components/power-bi-report.tsx"
text = power_bi.read_text()
if "const setupHeightClass =" not in text:
    text = text.replace(
        '  const heightClass = compact ? "h-[520px]" : "h-[680px]";',
        '  const heightClass = compact ? "h-[520px]" : "h-[680px]";\n'
        '  const setupHeightClass = compact ? "min-h-[120px]" : "min-h-[260px]";',
    )
text = text.replace(
    '        <div className={`${heightClass} flex items-center justify-center rounded-xl border border-dashed border-seam bg-well p-6`}>',
    '        <div className={`${setupHeightClass} flex items-center justify-center rounded-xl border border-dashed border-seam bg-well p-6`}>',
)
text = text.replace("Power BI is ready to connect.", "Power BI not connected")
text = text.replace(
    '{message || "Add the Power BI environment variables on the backend to enable embedded reports."}',
    '"Connect Power BI credentials to embed the live report here. The market model keeps running without it."',
)
power_bi.write_text(text)
PY
}

ensure_runtime_python() {
  if [ "$USE_RUNTIME_BACKEND" != "1" ]; then
    if [ ! -x "$LOCAL_PYTHON_BIN" ]; then
      bash scripts/bootstrap_local.sh
    fi
    PYTHON_BIN="$LOCAL_PYTHON_BIN"
    return
  fi

  PYTHON_BIN="$RUNTIME_ROOT/.venv/bin/python"
  if [ -x "$PYTHON_BIN" ]; then
    return
  fi

  python3 -m venv "$RUNTIME_ROOT/.venv"
  cat > "$RUNTIME_ROOT/backend/requirements-fast.txt" <<'REQ'
fastapi==0.116.1
uvicorn[standard]==0.35.0
sqlalchemy==2.0.43
psycopg[binary]==3.2.9
alembic==1.18.4
pydantic==2.11.7
pydantic-settings==2.10.1
pandas==2.2.3
numpy==2.0.2
scikit-learn>=1.6.0,<2
python-dotenv==1.1.1
httpx==0.28.1
feedparser==6.0.11
arq==0.28.0
jinja2==3.1.6
reportlab==4.5.0
openpyxl==3.1.5
opentelemetry-sdk==1.39.1
opentelemetry-exporter-otlp==1.39.1
opentelemetry-instrumentation-fastapi==0.60b1
opentelemetry-instrumentation-sqlalchemy==0.60b1
opentelemetry-instrumentation-httpx==0.60b1
structlog==25.5.0
slowapi==0.1.9
REQ
  "$PYTHON_BIN" -m pip install --upgrade pip >"$RUNTIME_PIP_LOG" 2>&1
  "$PYTHON_BIN" -m pip install -r "$RUNTIME_ROOT/backend/requirements-fast.txt" >>"$RUNTIME_PIP_LOG" 2>&1 || {
    echo "Could not install backend runtime dependencies. See $RUNTIME_PIP_LOG" >&2
    tail -80 "$RUNTIME_PIP_LOG" >&2 || true
    exit 1
  }
}

ensure_runtime_frontend() {
  if [ "$USE_RUNTIME_FRONTEND" != "1" ]; then
    FRONTEND_DIR="$ROOT_DIR/frontend"
    if [ ! -x "$FRONTEND_DIR/node_modules/.bin/next" ]; then
      bash scripts/bootstrap_local.sh
    fi
    return
  fi

  FRONTEND_DIR="$RUNTIME_ROOT/frontend"
  patch_runtime_frontend "$RUNTIME_ROOT"
  if [ ! -x "$FRONTEND_DIR/node_modules/.bin/next" ]; then
    (
      cd "$FRONTEND_DIR"
      npm install --package-lock-only=false
    ) >"$RUNTIME_NPM_LOG" 2>&1 || {
      echo "Could not install frontend runtime dependencies. See $RUNTIME_NPM_LOG" >&2
      tail -80 "$RUNTIME_NPM_LOG" >&2 || true
      exit 1
    }
  fi
}

ensure_runtime_backend() {
  if [ "$USE_RUNTIME_BACKEND" != "1" ]; then
    BACKEND_DIR="$ROOT_DIR/backend"
    PROJECT_DIR="$ROOT_DIR"
    return
  fi

  if [ "$REFRESH_RUNTIME" = "1" ]; then
    rm -rf "$RUNTIME_ROOT"
  fi

  if [ ! -f "$RUNTIME_ROOT/backend/app/main.py" ]; then
    rm -rf "$RUNTIME_ROOT"
    git clone --depth 1 --branch "$RUNTIME_BRANCH" "$RUNTIME_REPO_URL" "$RUNTIME_ROOT" >"$RUNTIME_CLONE_LOG" 2>&1 || {
      echo "Could not create backend runtime cache. See $RUNTIME_CLONE_LOG" >&2
      tail -80 "$RUNTIME_CLONE_LOG" >&2 || true
      exit 1
    }
  fi

  BACKEND_DIR="$RUNTIME_ROOT/backend"
  PROJECT_DIR="$RUNTIME_ROOT"
}

frontend_build_needed() {
  frontend_dir="${FRONTEND_DIR:-$ROOT_DIR/frontend}"
  build_id="$frontend_dir/.next/BUILD_ID"
  if [ ! -f "$build_id" ]; then
    return 0
  fi
  if [ "$REBUILD_FRONTEND" != "1" ]; then
    return 1
  fi
  if [ -n "$(find "$frontend_dir/app" "$frontend_dir/components" "$frontend_dir/lib" "$frontend_dir/types" "$frontend_dir/public" -type f -newer "$build_id" -print -quit 2>/dev/null)" ]; then
    return 0
  fi
  for file in \
    "$frontend_dir/package.json" \
    "$frontend_dir/package-lock.json" \
    "$frontend_dir/next.config.ts" \
    "$frontend_dir/tailwind.config.ts" \
    "$frontend_dir/postcss.config.js" \
    "$frontend_dir/tsconfig.json"
  do
    if [ -f "$file" ] && [ "$file" -nt "$build_id" ]; then
      return 0
    fi
  done
  return 1
}

ensure_runtime_backend
ensure_runtime_python
ensure_runtime_frontend

# Clear stale Python bytecode from local source tree (prevents disk-corruption hangs)
if [ "$USE_RUNTIME_BACKEND" != "1" ]; then
  find "$ROOT_DIR/backend" -type d -name __pycache__ -exec rm -rf {} + 2>/dev/null || true
fi

if http_ok "http://127.0.0.1:${BACKEND_PORT}/api/health" && http_ok "$FRONTEND_HEALTH_URL"; then
  open_app
  echo "Already running: $APP_URL"
  exit 0
fi

stop_port "$BACKEND_PORT"
stop_port "$FRONTEND_PORT"

if [ "$RUN_MIGRATIONS" = "1" ]; then
  (
    cd "$PROJECT_DIR"
    DATABASE_URL="$DATABASE_URL" \
    RATE_LIMIT_ENABLED="$RATE_LIMIT_ENABLED" \
    PYTHONPATH=backend \
      "$PYTHON_BIN" -m alembic -c alembic.ini upgrade head
  ) >/dev/null
fi

if [ "$DATABASE_URL" = "sqlite:///$LOCAL_DB_PATH" ]; then
  if ! "$PYTHON_BIN" - "$LOCAL_DB_PATH" <<'PY' >/dev/null 2>&1
import sqlite3
import sys

path = sys.argv[1]
with sqlite3.connect(path) as conn:
    market_count = conn.execute("select count(*) from markets").fetchone()[0]
    price_count = conn.execute("select count(*) from price_points").fetchone()[0]
if market_count <= 0 or price_count < 48:
    raise SystemExit(1)
PY
  then
    (
      cd "$PROJECT_DIR"
      DATABASE_URL="$DATABASE_URL" \
      RATE_LIMIT_ENABLED="$RATE_LIMIT_ENABLED" \
      PYTHONPATH=backend \
        "$PYTHON_BIN" - <<'PY'
from app.db.session import SessionLocal
from app.ingestion.seeds import seed_database

with SessionLocal() as db:
    seed_database(db)
PY
    ) >/dev/null
  fi
fi

if frontend_build_needed; then
  (
    cd "$FRONTEND_DIR"
    API_INTERNAL_BASE_URL="${API_INTERNAL_BASE_URL:-http://127.0.0.1:${BACKEND_PORT}/api}" \
    NEXT_PUBLIC_API_BASE_URL="${NEXT_PUBLIC_API_BASE_URL:-/api/backend}" \
    NEXT_PUBLIC_WS_BASE_URL="${NEXT_PUBLIC_WS_BASE_URL:-ws://127.0.0.1:${BACKEND_PORT}}" \
    SERVER_AUTO_LOGIN="${SERVER_AUTO_LOGIN:-true}" \
    DEMO_USER_EMAIL="${DEMO_USER_EMAIL:-demo@3x.local}" \
    DEMO_USER_PASSWORD="${DEMO_USER_PASSWORD:-demo-password}" \
    NEXT_TELEMETRY_DISABLED=1 \
      npm run build
  ) >/tmp/market-speculation-run-build.log 2>&1
fi

BACKEND_DIR="$BACKEND_DIR" \
FRONTEND_DIR="$FRONTEND_DIR" \
BACKEND_LOG="$BACKEND_LOG" \
FRONTEND_LOG="$FRONTEND_LOG" \
BACKEND_PID_FILE="$BACKEND_PID_FILE" \
FRONTEND_PID_FILE="$FRONTEND_PID_FILE" \
PYTHON_BIN="$PYTHON_BIN" \
BACKEND_PORT="$BACKEND_PORT" \
FRONTEND_PORT="$FRONTEND_PORT" \
DATABASE_URL="$DATABASE_URL" \
RATE_LIMIT_ENABLED="$RATE_LIMIT_ENABLED" \
API_INTERNAL_BASE_URL="${API_INTERNAL_BASE_URL:-http://127.0.0.1:${BACKEND_PORT}/api}" \
NEXT_PUBLIC_API_BASE_URL="${NEXT_PUBLIC_API_BASE_URL:-/api/backend}" \
NEXT_PUBLIC_WS_BASE_URL="${NEXT_PUBLIC_WS_BASE_URL:-ws://127.0.0.1:${BACKEND_PORT}}" \
SERVER_AUTO_LOGIN="${SERVER_AUTO_LOGIN:-true}" \
DEMO_USER_EMAIL="${DEMO_USER_EMAIL:-demo@3x.local}" \
DEMO_USER_PASSWORD="${DEMO_USER_PASSWORD:-demo-password}" \
python3 - <<'PY'
import os
import subprocess

backend_log = open(os.environ["BACKEND_LOG"], "wb")
frontend_log = open(os.environ["FRONTEND_LOG"], "wb")

backend_env = os.environ.copy()
backend_env.update(
    {
        "DATABASE_URL": os.environ["DATABASE_URL"],
        "SKIP_STARTUP_SEED": "true",
        "RATE_LIMIT_ENABLED": os.environ["RATE_LIMIT_ENABLED"],
        "PYTHONPATH": ".",
    }
)
backend = subprocess.Popen(
    [
        os.environ["PYTHON_BIN"],
        "-m",
        "uvicorn",
        "app.main:app",
        "--host",
        "127.0.0.1",
        "--port",
        os.environ["BACKEND_PORT"],
    ],
    cwd=os.environ["BACKEND_DIR"],
    env=backend_env,
    stdin=subprocess.DEVNULL,
    stdout=backend_log,
    stderr=subprocess.STDOUT,
    start_new_session=True,
)

frontend_env = os.environ.copy()
frontend_env.update(
    {
        "API_INTERNAL_BASE_URL": os.environ["API_INTERNAL_BASE_URL"],
        "NEXT_PUBLIC_API_BASE_URL": os.environ["NEXT_PUBLIC_API_BASE_URL"],
        "NEXT_PUBLIC_WS_BASE_URL": os.environ["NEXT_PUBLIC_WS_BASE_URL"],
        "SERVER_AUTO_LOGIN": os.environ["SERVER_AUTO_LOGIN"],
        "DEMO_USER_EMAIL": os.environ["DEMO_USER_EMAIL"],
        "DEMO_USER_PASSWORD": os.environ["DEMO_USER_PASSWORD"],
        "NEXT_TELEMETRY_DISABLED": "1",
    }
)
frontend = subprocess.Popen(
    ["./node_modules/.bin/next", "start", "--hostname", "127.0.0.1", "-p", os.environ["FRONTEND_PORT"]],
    cwd=os.environ["FRONTEND_DIR"],
    env=frontend_env,
    stdin=subprocess.DEVNULL,
    stdout=frontend_log,
    stderr=subprocess.STDOUT,
    start_new_session=True,
)

with open(os.environ["BACKEND_PID_FILE"], "w", encoding="utf-8") as handle:
    handle.write(f"{backend.pid}\n")
with open(os.environ["FRONTEND_PID_FILE"], "w", encoding="utf-8") as handle:
    handle.write(f"{frontend.pid}\n")
PY

wait_for "Backend" "http://127.0.0.1:${BACKEND_PORT}/api/health" 160
wait_for "Frontend" "$FRONTEND_HEALTH_URL" 480
open_app
echo "Running: $APP_URL"
