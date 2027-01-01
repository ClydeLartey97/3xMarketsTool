from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from threading import Thread

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.auth import router as auth_router
from app.api.measured import router as measured_router
from app.api.routes import public_router, router
from app.api.ws import router as ws_router
from app.core.config import get_settings, validate_runtime_settings
from app.core.observability import configure_logging, instrument_app
from app.core.rate_limit import configure_rate_limiting
from app.db.compat import apply_sqlite_compat_migrations
from app.db.migrate import migrate_if_behind
from app.db.schema import database_has_schema
from app.db.session import SessionLocal, engine
from app.services.fx import FxUnavailable

settings = get_settings()
validate_runtime_settings(settings)
configure_logging(settings)
logger = logging.getLogger(__name__)


def _load_prices() -> None:
    from app.workers.jobs import refresh_everything

    try:
        refresh_everything()
    except Exception:  # noqa: BLE001 - the app runs without prices and says so
        logger.exception("Prices could not be loaded at start-up")


def _seed() -> None:
    from app.ingestion.seeds import seed_database

    with SessionLocal() as db:
        seed_database(db)


def _seed_in_background() -> None:
    try:
        _seed()
    except Exception:  # noqa: BLE001 - the database was already set up
        logger.exception("Start-up set-up failed")


@asynccontextmanager
async def lifespan(_: FastAPI):
    waking = False
    if settings.migrate_on_start:
        # Raises if the database cannot be reached or a migration fails, so a
        # bad deploy never replaces a working one.
        waking = not migrate_if_behind(engine)
        schema_ready = True
    else:
        schema_ready = database_has_schema(engine)
    if schema_ready:
        apply_sqlite_compat_migrations(engine)
        if not settings.skip_startup_seed:
            if waking:
                # Answer first, check the market list after.
                Thread(target=_seed_in_background, name="seed", daemon=True).start()
            else:
                _seed()
            if settings.environment.lower() not in {"production", "prod"}:
                # In production the first health check does this.
                Thread(target=_load_prices, name="load-prices", daemon=True).start()
    else:
        logger.warning(
            "Database schema is not initialized. Run `alembic -c alembic.ini upgrade head`; "
            "startup seeding is disabled."
        )

    yield


app = FastAPI(title=settings.app_name, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
configure_rate_limiting(app)


@app.exception_handler(FxUnavailable)
def fx_unavailable(_: Request, exc: FxUnavailable) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


app.include_router(public_router, prefix=settings.api_v1_prefix)
app.include_router(auth_router, prefix=settings.api_v1_prefix)
app.include_router(router, prefix=settings.api_v1_prefix)
app.include_router(measured_router, prefix=settings.api_v1_prefix)
app.include_router(ws_router)
instrument_app(app, engine, settings)
