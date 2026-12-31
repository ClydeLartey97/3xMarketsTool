"""Loading published data: what is stored, and what happens to gaps."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pandas as pd
import pytest
from sqlalchemy import delete, select

from app.ingestion import feeds, real_data
from app.models import DemandPoint, Market, PricePoint, WeatherPoint

END = datetime(2026, 11, 3, tzinfo=timezone.utc)


def _hours(start: datetime, end: datetime) -> pd.DatetimeIndex:
    return pd.date_range(start, end, freq="h", inclusive="left", tz="UTC")


@pytest.fixture
def gb(db_session, monkeypatch):
    """Great Britain with stand-in feeds: 70 an hour, one hour missing, no wind."""
    market = db_session.scalar(select(Market).where(Market.code == "GB_POWER"))
    for model in (PricePoint, WeatherPoint, DemandPoint):
        db_session.execute(delete(model).where(model.market_id == market.id))
    db_session.commit()

    def price(start, end):
        hours = _hours(start, end)
        return pd.Series(70.0, index=hours).drop(hours[5])

    def grid(start, end):
        hours = _hours(start, end)
        return {
            "wind": pd.Series(dtype=float),
            "solar": pd.Series(100.0, index=hours),
            "demand": pd.Series(30_000.0, index=hours),
        }

    def weather(_lat, _lon, start, end):
        hours = _hours(start, end)
        return pd.DataFrame({"temperature_c": 9.0, "wind_speed": 5.0, "precipitation": 0.0}, index=hours)

    feed = real_data._feeds()["GB_POWER"]
    monkeypatch.setattr(real_data, "_feeds", lambda: {"GB_POWER": _replace(feed, price=price, grid=grid, wind=None, solar=None, demand=None)})
    monkeypatch.setattr(feeds, "weather", weather)
    return market


def _replace(feed, **changes):
    from dataclasses import replace

    return replace(feed, **changes)


def test_backfill_can_be_repeated_and_leaves_gaps_empty(db_session, gb) -> None:
    first = real_data.backfill_market("GB_POWER", lookback_days=2, db=db_session, end=END)
    second = real_data.backfill_market("GB_POWER", lookback_days=2, db=db_session, end=END)
    db_session.commit()

    points = list(db_session.scalars(select(PricePoint).where(PricePoint.market_id == gb.id)).all())
    assert second["inserted"] == 0
    assert first["inserted"] == len(points) == first["price_points_after"]
    # The hour the source did not publish is missing, not filled in.
    stamps = sorted(point.timestamp.replace(tzinfo=timezone.utc) for point in points)
    assert max(b - a for a, b in zip(stamps, stamps[1:])) == timedelta(hours=2)
    assert {point.price_value for point in points} == {70.0}

    weather = list(db_session.scalars(select(WeatherPoint).where(WeatherPoint.market_id == gb.id)).all())
    assert weather
    assert {row.wind_generation_estimate for row in weather} == {None}


def test_solar_is_kept_when_the_weather_service_is_down(db_session, gb, monkeypatch) -> None:
    working = feeds.weather
    monkeypatch.setattr(feeds, "weather", lambda *_: pd.DataFrame(columns=["temperature_c", "wind_speed", "precipitation"], dtype=float))
    real_data.populate_market_real_data(db_session, gb, "GB_POWER", now=END)
    db_session.commit()

    def rows():
        db_session.expire_all()
        return list(db_session.scalars(select(WeatherPoint).where(WeatherPoint.market_id == gb.id)).all())

    down = rows()
    assert len(down) == real_data.INITIAL_HISTORY_DAYS * 24
    assert {(row.temperature_c, row.solar_generation_estimate) for row in down} == {(None, 100.0)}

    # Once it answers again, the same hours are filled in rather than added twice.
    monkeypatch.setattr(feeds, "weather", working)
    real_data.populate_market_real_data(db_session, gb, "GB_POWER", now=END)
    db_session.commit()
    back = rows()
    assert len(back) == len(down)
    assert sum(row.temperature_c == 9.0 for row in back) >= (real_data.REFRESH_OVERLAP_DAYS - 1) * 24


def test_a_market_with_no_feed_gets_no_rows(db_session) -> None:
    market = db_session.scalar(select(Market).where(Market.code == "PJM_WESTERN_HUB"))
    db_session.execute(delete(PricePoint).where(PricePoint.market_id == market.id))
    db_session.commit()

    real_data.populate_market_real_data(db_session, market, "PJM_WESTERN_HUB")
    db_session.commit()

    assert db_session.scalar(select(PricePoint).where(PricePoint.market_id == market.id)) is None


def test_requests_are_split_into_short_windows() -> None:
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    windows = list(feeds._windows(start, start + timedelta(days=19), 7))
    assert windows[0][0] == start
    assert windows[-1][1] == start + timedelta(days=19)
    assert all(end - begin <= timedelta(days=7) for begin, end in windows)


def test_market_index_hours_with_no_trades_are_not_a_price() -> None:
    """Elexon publishes 0 with zero volume when a provider had no trades."""
    rows = [
        {"startTime": "2026-11-01T10:00:00Z", "dataProvider": "APXMIDP", "price": 80.0, "volume": 100.0},
        {"startTime": "2026-11-01T10:30:00Z", "dataProvider": "APXMIDP", "price": 90.0, "volume": 100.0},
        {"startTime": "2026-11-01T10:00:00Z", "dataProvider": "N2EXMIDP", "price": 0.0, "volume": 0.0},
        {"startTime": "2026-11-01T11:00:00Z", "dataProvider": "N2EXMIDP", "price": 0.0, "volume": 0.0},
    ]
    parsed = feeds.parse_market_index(rows)
    assert list(parsed) == [85.0]
