"""Work every measurement out again from the newest published data."""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.measured import gb_grid, outages, store
from app.measured.daily import refresh_daily
from app.measured.hedges import measure_hedges
from app.measured.wind import measure_wind

logger = logging.getLogger(__name__)

HEDGES = "hedges"
WIND = "wind_effect"


def _from_daily_history(db: Session, now: datetime) -> None:
    history = refresh_daily(db, now)
    store.write(db, HEDGES, measure_hedges(history), now)
    store.write(db, WIND, measure_wind(history, now), now)


def refresh_measurements(db: Session, now: datetime | None = None) -> list[str]:
    """Returns the parts that failed. Each keeps its last result, with its date."""
    now = now or datetime.now(timezone.utc)
    failed = []
    for name, job in (
        ("hedges and wind", _from_daily_history),
        ("outages", outages.refresh_outages),
        ("GB grid", gb_grid.refresh_grid),
    ):
        try:
            job(db, now)
        except Exception:  # noqa: BLE001 - one source down must not stop the others
            db.rollback()
            failed.append(name)
            logger.exception("Could not update %s", name)
    return failed
