"""One value a day for prices, wind output and exchange rates, over 14 months.

The hedge and wind measurements need a year of days, more than the hourly
tables hold. `data/measured/daily.json` is a download of the same published
sources (made by `scripts/build_measured_data.py`); each refresh re-reads the
last days and adds the new ones.

A day runs from midnight to midnight in Central European time, as the auctions
do, and is kept only if every hour of it was published.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
from sqlalchemy.orm import Session

from app.ingestion import feeds
from app.measured import store

logger = logging.getLogger(__name__)

BUNDLE = Path(__file__).resolve().parents[2] / "data" / "measured" / "daily.json"
NAME = "daily_history"
AUCTION_TIME = ZoneInfo("Europe/Berlin")
KEEP_DAYS = 470
# Wind is revised for about a week after it is first published.
OVERLAP_DAYS = 9

READERS: dict[str, Callable[[datetime, datetime], pd.Series]] = {
    "price:EPEX_DE": feeds.de_price,
    "price:EPEX_FR": feeds.fr_price,
    "price:GB_POWER": feeds.gb_price,
    "price:NORDPOOL_SE3": feeds.se3_price,
    "price:NYISO_ZONE_J": feeds.ny_price,
    "wind:EPEX_DE": feeds.de_wind,
    "wind:GB_POWER": feeds.gb_wind,
}


def whole_days(hourly: pd.Series) -> pd.Series:
    """Daily averages, leaving out any day with an hour missing."""
    if hourly.empty:
        return pd.Series(dtype=float)
    hourly = hourly.dropna()
    grouped = hourly.groupby(hourly.index.tz_convert(AUCTION_TIME).date)
    means, counts = grouped.mean(), grouped.count()
    # 23 or 25 hours on the days the clocks change.
    return means[[counts[day] == hours_in(day) for day in means.index]]


def midnight(day: date) -> datetime:
    return datetime.combine(day, datetime.min.time(), AUCTION_TIME).astimezone(timezone.utc)


def hours_in(day: date) -> int:
    return round((midnight(day + timedelta(days=1)) - midnight(day)).total_seconds() / 3600)


def read_days(start: date, end: date) -> pd.DataFrame:
    """Every series from `start` up to, not including, `end`."""
    lower, upper = midnight(start), midnight(end)

    def one(name: str) -> pd.Series:
        try:
            series = READERS[name](lower, upper)
        except Exception as exc:  # noqa: BLE001 - one source down must not lose the rest
            logger.warning("%s could not be read: %s", name, exc)
            return pd.Series(dtype=float)
        return whole_days(series[(series.index >= lower) & (series.index < upper)])

    with ThreadPoolExecutor(max_workers=4) as pool:
        columns = dict(zip(READERS, pool.map(one, READERS)))
    return pd.DataFrame(columns)


def add_rates(frame: pd.DataFrame, rates: pd.DataFrame) -> pd.DataFrame:
    """Put the last published ECB rate on each day; none are published at weekends."""
    days = pd.Index(sorted({*rates.index, *frame.index}))
    filled = rates.reindex(days).ffill(limit=6)
    for column, code in (("eur:GBP", "GBP"), ("eur:USD", "USD")):
        new = filled[code].reindex(frame.index)
        frame[column] = new.combine_first(frame[column]) if column in frame else new
    return frame


def to_payload(frame: pd.DataFrame) -> dict:
    frame = frame.sort_index()
    return {
        "days": [day.isoformat() for day in frame.index],
        "columns": {
            name: [None if pd.isna(value) else round(float(value), 5 if name.startswith("eur:") else 2) for value in frame[name]]
            for name in frame.columns
        },
    }


def from_payload(payload: dict) -> pd.DataFrame:
    index = [date.fromisoformat(day) for day in payload["days"]]
    return pd.DataFrame(payload["columns"], index=index, dtype=float).sort_index()


def combine(old: pd.DataFrame, new: pd.DataFrame) -> pd.DataFrame:
    """New readings win; a gap in them does not blank what we hold."""
    return new.combine_first(old).sort_index().iloc[-KEEP_DAYS:]


def refresh_daily(db: Session, now: datetime | None = None) -> pd.DataFrame:
    now = now or datetime.now(timezone.utc)
    stored = store.read(db, NAME)
    frame = from_payload(stored[0] if stored else json.loads(BUNDLE.read_text()))
    today = now.astimezone(AUCTION_TIME).date()
    # Two days ahead: auctions publish tomorrow's prices.
    end = today + timedelta(days=2)
    start = max(min(frame.index[-1], today) - timedelta(days=OVERLAP_DAYS), today - timedelta(days=KEEP_DAYS))
    frame = combine(frame, read_days(start, end))
    try:
        frame = add_rates(frame, feeds.ecb_daily_rates())
    except Exception as exc:  # noqa: BLE001 - days without a rate are left out of GB hedges
        logger.warning("ECB daily rates could not be read: %s", exc)
    store.write(db, NAME, to_payload(frame), now)
    return frame
