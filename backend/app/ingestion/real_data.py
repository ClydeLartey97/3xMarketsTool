"""Store published market data. Nothing in this module makes up a value.

Prices, wind, solar, demand and weather come from the feeds in `feeds.py`. If a
source does not answer, its hours stay missing and the app shows a gap. Markets
with no feed we may use (ERCOT, PJM, ISO New England) get no rows at all.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import pandas as pd
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.locks import lock_market_data
from app.ingestion import feeds
from app.ingestion.provenance import (
    ELEXON,
    ELPRISET,
    ESETT,
    MARKET_FEEDS,
    NYISO,
    RTE,
    SMARD,
    WEATHER_PREFIX,
    real_demand,
    real_prices,
    real_weather,
)
from app.models import DemandPoint, Market, PricePoint, WeatherPoint

logger = logging.getLogger(__name__)

SeriesReader = Callable[[datetime, datetime], pd.Series]

# History fetched for a market with no real prices yet. The forecast needs a
# few weeks and the risk engine reads the last 30 days.
INITIAL_HISTORY_DAYS = 45
# Each refresh re-reads this far back, because wind, solar and demand are
# published late and revised.
REFRESH_OVERLAP_DAYS = 9
# A market whose newest price is older than this is reported as out of date.
STALE_AFTER = timedelta(hours=6)

MARKET_CURRENCY: dict[str, str] = {
    "ERCOT_NORTH": "USD",
    "ERCOT_HOUSTON": "USD",
    "PJM_WESTERN_HUB": "USD",
    "NYISO_ZONE_J": "USD",
    "ISONE_MASS_HUB": "USD",
    "GB_POWER": "GBP",
    "EPEX_DE": "EUR",
    "EPEX_FR": "EUR",
    "NORDPOOL_SE3": "EUR",
}


def market_currency(market_code: str) -> str:
    return MARKET_CURRENCY.get(market_code, "USD")


@dataclass(frozen=True)
class MarketFeed:
    price_source: str
    grid_source: str
    price: SeriesReader
    location: tuple[float, float]
    # The price of an hour is known when it starts (auctions) or once it ends.
    known_in_advance: bool
    wind: SeriesReader | None = None
    solar: SeriesReader | None = None
    demand: SeriesReader | None = None
    # One request that returns demand, wind and solar together.
    grid: Callable[[datetime, datetime], pd.DataFrame] | None = None


def _feeds() -> dict[str, MarketFeed]:
    return {
        "GB_POWER": MarketFeed(
            ELEXON, ELEXON, feeds.gb_price, (51.51, -0.13), False,
            wind=feeds.gb_wind, solar=feeds.gb_solar, demand=feeds.gb_demand,
        ),
        "EPEX_DE": MarketFeed(
            SMARD, SMARD, feeds.de_price, (52.52, 13.41), True,
            wind=feeds.de_wind, solar=feeds.de_solar, demand=feeds.de_demand,
        ),
        "EPEX_FR": MarketFeed(
            SMARD, RTE, feeds.fr_price, (48.86, 2.35), True, grid=feeds.fr_grid,
        ),
        "NORDPOOL_SE3": MarketFeed(
            ELPRISET, ESETT, feeds.se3_price, (59.33, 18.07), True,
            wind=feeds.se3_wind, solar=feeds.se3_solar, demand=feeds.se3_demand,
        ),
        # NYISO publishes no metered statewide solar total, so solar stays blank.
        "NYISO_ZONE_J": MarketFeed(
            NYISO, NYISO, feeds.ny_price, (40.71, -74.01), False,
            wind=feeds.ny_wind, demand=feeds.ny_demand,
        ),
    }


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _set_status(market: Market, status: str) -> None:
    metadata = dict(market.metadata_json or {})
    if metadata.get("data_status") != status:
        metadata["data_status"] = status
        market.metadata_json = metadata


def latest_real_price_at(db: Session, market_id: int) -> datetime | None:
    stamp = db.scalar(
        select(func.max(PricePoint.timestamp)).where(PricePoint.market_id == market_id, real_prices())
    )
    return _utc(stamp) if stamp else None


def market_data_status(market_code: str, last_price_at: datetime | None, now: datetime | None = None) -> str:
    """`ready`, `stale` (real prices, but old) or `unavailable` (none)."""
    if last_price_at is None:
        return "unavailable"
    age = _utc(now or datetime.now(timezone.utc)) - _utc(last_price_at)
    return "ready" if age <= STALE_AFTER else "stale"


def _read(feed: MarketFeed, start: datetime, end: datetime) -> dict[str, Any]:
    jobs: dict[str, Callable[[], Any]] = {
        "price": lambda: feed.price(start, end),
        "weather": lambda: feeds.weather(*feed.location, start, end),
    }
    if feed.grid is not None:
        jobs["grid"] = lambda: feed.grid(start, end)
    for name in ("wind", "solar", "demand"):
        reader = getattr(feed, name)
        if reader is not None:
            jobs[name] = lambda reader=reader: reader(start, end)

    results: dict[str, Any] = {}
    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        futures = {name: pool.submit(job) for name, job in jobs.items()}
        for name, future in futures.items():
            try:
                results[name] = future.result()
            except Exception as exc:  # noqa: BLE001 - a failed series is a gap, not a crash
                logger.warning("%s could not be read: %s", name, exc)
    grid = results.pop("grid", None)
    if grid is not None:
        results.update({name: grid[name].dropna() for name in ("demand", "wind", "solar")})
    return results


def _clip(series: Any, start: datetime, end: datetime) -> Any:
    return series[(series.index >= start) & (series.index < end)]


def _upsert(db: Session, model: Any, is_real: Any, market_id: int, start: datetime, rows: dict[datetime, dict[str, Any]]) -> int:
    """Add new hours and correct revised ones. Only real rows are matched, so
    rows from the old generator neither block nor get touched."""
    existing: dict[datetime, Any] = {}
    for row in db.scalars(select(model).where(model.market_id == market_id, model.timestamp >= start, is_real)):
        existing[_utc(row.timestamp)] = row
    added = 0
    for stamp, values in rows.items():
        row = existing.get(stamp)
        if row is None:
            db.add(model(market_id=market_id, timestamp=stamp, **values))
            added += 1
            continue
        for key, value in values.items():
            # A feed that has gone quiet must not blank a value we already hold.
            if value is not None and getattr(row, key) != value:
                setattr(row, key, value)
    return added


def _store(db: Session, market: Market, feed: MarketFeed, start: datetime, end: datetime) -> dict[str, int]:
    start = _utc(start).replace(minute=0, second=0, microsecond=0)
    end = _utc(end)
    data = _read(feed, start, end)
    this_hour = end.replace(minute=0, second=0, microsecond=0)
    # Only whole hours of metered data; an auction price already covers this hour.
    complete = this_hour
    price_end = this_hour + timedelta(hours=1) if feed.known_in_advance else complete

    currency = market_currency(market.code)
    prices = {
        stamp.to_pydatetime(): {
            "price_value": round(float(value), 2),
            "currency": currency,
            "source": feed.price_source,
        }
        for stamp, value in _clip(data.get("price", pd.Series(dtype=float, index=pd.DatetimeIndex([], tz="UTC"))), start, price_end).items()
    }

    def optional(name: str) -> dict[pd.Timestamp, float]:
        series = data.get(name)
        return {} if series is None else {k: round(float(v), 1) for k, v in series.items()}

    wind, solar, demand = optional("wind"), optional("solar"), optional("demand")
    weather_frame = data.get("weather")
    weather_rows: dict[datetime, dict[str, Any]] = {}
    conditions = {} if weather_frame is None else weather_frame.to_dict("index")
    # Weather and metered output fail separately: keep whichever arrived.
    for stamp in sorted({*conditions, *wind, *solar}):
        if not start <= stamp < price_end:
            continue
        seen = conditions.get(stamp, {})
        weather_rows[stamp.to_pydatetime()] = {
            **{
                name: round(float(seen[name]), 2) if name in seen else None
                for name in ("temperature_c", "wind_speed", "precipitation")
            },
            "wind_generation_estimate": wind.get(stamp),
            "solar_generation_estimate": solar.get(stamp),
            "source": f"{WEATHER_PREFIX}{feed.grid_source}",
        }
    demand_rows = {
        stamp.to_pydatetime(): {"demand_mw": value, "source": feed.grid_source}
        for stamp, value in demand.items()
        if start <= stamp < complete
    }

    lock_market_data(db, market.id)
    counts = {
        "prices": _upsert(db, PricePoint, real_prices(), market.id, start, prices),
        "weather": _upsert(db, WeatherPoint, real_weather(), market.id, start, weather_rows),
        "demand": _upsert(db, DemandPoint, real_demand(), market.id, start, demand_rows),
    }
    db.flush()
    return counts


def populate_market_real_data(
    db: Session,
    market: Market,
    market_code: str,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Bring one market up to date, however long ago it was last refreshed."""
    feed = _feeds().get(market_code)
    if feed is None:
        _set_status(market, "unavailable")
        db.flush()
        return {"prices": "none", "added": 0}

    end = _utc(now or datetime.now(timezone.utc))
    latest = latest_real_price_at(db, market.id)
    oldest = end - timedelta(days=INITIAL_HISTORY_DAYS)
    has_weather = db.scalar(
        select(WeatherPoint.id).where(WeatherPoint.market_id == market.id, real_weather()).limit(1)
    )
    # Read the whole history again if an earlier load got prices but nothing else.
    first_load = latest is None or has_weather is None
    start = oldest if first_load else max(oldest, latest - timedelta(days=REFRESH_OVERLAP_DAYS))
    counts = _store(db, market, feed, start, end)
    _set_status(market, market_data_status(market_code, latest_real_price_at(db, market.id), end))
    db.flush()
    logger.info("%s: added %s", market_code, counts)
    return {
        "prices": feed.price_source,
        "grid": feed.grid_source,
        "source_label": MARKET_FEEDS[market_code].label,
        "added": counts["prices"],
    }


def backfill_market(
    market_code: str,
    lookback_days: int = 730,
    *,
    db: Session,
    end: datetime | None = None,
) -> dict[str, Any]:
    """Load a longer real history for one market. Safe to run again."""
    market = db.scalar(select(Market).where(Market.code == market_code))
    if market is None:
        raise ValueError(f"Unknown market: {market_code}")
    feed = _feeds().get(market_code)
    if feed is None:
        return {"market": market_code, "inserted": 0, "price_points_after": 0, "source": None}
    finish = _utc(end or datetime.now(timezone.utc))
    counts = _store(db, market, feed, finish - timedelta(days=lookback_days), finish)
    _set_status(market, market_data_status(market_code, latest_real_price_at(db, market.id), finish))
    db.flush()
    total = db.scalar(
        select(func.count()).select_from(PricePoint).where(PricePoint.market_id == market.id, real_prices())
    )
    return {
        "market": market_code,
        "inserted": counts["prices"],
        "price_points_after": int(total or 0),
        "source": feed.price_source,
    }
