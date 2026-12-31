"""Made-up market data for tests only.

The app itself has no generator. These rows carry the source name
`test-fixture`, which `conftest.py` adds to the trusted list for the test run.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Any

import numpy as np
from sqlalchemy import insert, select
from sqlalchemy.orm import Session

from app.ingestion.real_data import market_currency
from app.models import DemandPoint, Market, PricePoint, WeatherPoint

SOURCE = "test-fixture"
HOURS = 24 * 28
# Level and daily swing per market, so that no two look alike.
SHAPE = {
    "ERCOT_NORTH": (42.0, 14.0),
    "ERCOT_HOUSTON": (46.0, 16.0),
    "PJM_WESTERN_HUB": (51.0, 11.0),
    "NYISO_ZONE_J": (63.0, 13.0),
    "ISONE_MASS_HUB": (71.0, 12.0),
    "GB_POWER": (88.0, 19.0),
    "EPEX_DE": (96.0, 28.0),
    "EPEX_FR": (81.0, 24.0),
    "NORDPOOL_SE3": (55.0, 18.0),
}


@lru_cache(maxsize=32)
def _rows(code: str, end: datetime) -> list[dict[str, Any]]:
    level, swing = SHAPE.get(code, (60.0, 15.0))
    rng = np.random.default_rng(sorted(SHAPE).index(code) + 1 if code in SHAPE else 0)
    noise = 0.0
    rows = []
    for step in range(HOURS):
        when = end - timedelta(hours=HOURS - 1 - step)
        noise = 0.7 * noise + float(rng.normal(0, level * 0.05))
        daily = math.sin((when.hour - 9) / 24 * 2 * math.pi)
        demand = 30_000 + 5_000 * daily + float(rng.normal(0, 400))
        wind = max(0.0, 6_000 + 2_500 * math.sin(step / 37) + float(rng.normal(0, 300)))
        rows.append(
            {
                "timestamp": when,
                "price": round(level + swing * daily + noise, 2),
                "demand": round(demand, 1),
                "wind": round(wind, 1),
                "solar": round(max(0.0, 4_000 * math.sin((when.hour - 6) / 12 * math.pi)), 1) if 6 <= when.hour <= 18 else 0.0,
                "temperature": round(8 + 4 * daily, 2),
            }
        )
    return rows


def add_market_data(db: Session) -> None:
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    prices, weather, demand = [], [], []
    for market in db.scalars(select(Market)).all():
        for row in _rows(market.code, end):
            key = {"market_id": market.id, "timestamp": row["timestamp"], "source": SOURCE}
            prices.append({**key, "price_value": row["price"], "currency": market_currency(market.code)})
            demand.append({**key, "demand_mw": row["demand"]})
            weather.append(
                {
                    **key,
                    "temperature_c": row["temperature"],
                    "wind_speed": 7.0,
                    "precipitation": 0.0,
                    "wind_generation_estimate": row["wind"],
                    "solar_generation_estimate": row["solar"],
                }
            )
    db.execute(insert(PricePoint), prices)
    db.execute(insert(WeatherPoint), weather)
    db.execute(insert(DemandPoint), demand)
    db.commit()
