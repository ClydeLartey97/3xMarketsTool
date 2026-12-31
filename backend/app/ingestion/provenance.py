"""Which stored rows are real, and where each market's numbers come from.

The rule for the whole app: a number on screen is either published by a named
source, or our own calculation from published numbers. The database still holds
rows written before 31 Dec 2026 by a demo-data generator and by a faulty Elexon
loader. They are never deleted here, but nothing may read them: every query on
prices, weather, demand or forecasts goes through the filters below.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import ColumnElement, select

from app.models import Alert, DemandPoint, Event, Forecast, NewsArticle, PricePoint, WeatherPoint

# Not "elexon-bmrs": the old loader used that name for prices averaged with an
# exchange that reports 0 when it has no trades, so they came out at about half.
ELEXON = "elexon-mid"
SMARD = "smard"
ELPRISET = "elprisetjustnu"
NYISO = "nyiso"
RTE = "rte-eco2mix"
ESETT = "esett"
# Weather rows carry Open-Meteo temperature and wind speed, plus wind and solar
# output metered by the grid operator (null where it has not been published).
WEATHER_PREFIX = "open-meteo+"

# Sources whose rows may be read. Adding a name here is a statement that every
# row carrying it was published by that source.
REAL_SOURCES: set[str] = {
    ELEXON,
    SMARD,
    ELPRISET,
    NYISO,
    RTE,
    ESETT,
    *(f"{WEATHER_PREFIX}{name}" for name in (ELEXON, SMARD, NYISO, RTE, ESETT)),
}

# Forecast rows name the data they were built from. Rows without this suffix
# were built from generated prices.
FORECAST_TAG = "/real-1"

# Alerts an earlier version inserted by hand at start-up.
_INVENTED_ALERT_TITLES = (
    "Spike probability elevated into evening peak",
    "North Hub outage remains active",
    "Mid-Atlantic transmission constraint active",
    "Lower UK wind outlook tightens evening balance",
)


@dataclass(frozen=True)
class Feed:
    label: str
    url: str
    price_type: str
    attribution: str


MARKET_FEEDS: dict[str, Feed] = {
    "GB_POWER": Feed(
        label="Elexon market index",
        url="https://bmrs.elexon.co.uk/market-index-prices",
        price_type="Within-day market index",
        attribution="Contains BMRS data © Elexon Limited copyright and database right 2026",
    ),
    "EPEX_DE": Feed(
        label="Bundesnetzagentur | SMARD.de",
        url="https://www.smard.de/en",
        price_type="Day-ahead auction",
        attribution="Bundesnetzagentur | SMARD.de, CC BY 4.0",
    ),
    "EPEX_FR": Feed(
        label="Bundesnetzagentur | SMARD.de",
        url="https://www.smard.de/en",
        price_type="Day-ahead auction",
        attribution="Bundesnetzagentur | SMARD.de, CC BY 4.0",
    ),
    "NORDPOOL_SE3": Feed(
        label="Elpriset just nu.se",
        url="https://www.elprisetjustnu.se",
        price_type="Day-ahead auction",
        attribution="Elpriset just nu.se",
    ),
    "NYISO_ZONE_J": Feed(
        label="NYISO",
        url="https://www.nyiso.com/energy-market-operational-data",
        price_type="Real-time, hourly average",
        attribution="NYISO",
    ),
}


def curve_source(market_code: str) -> dict[str, Any] | None:
    feed = MARKET_FEEDS.get(market_code)
    if feed is None:
        return None
    return {"label": feed.label, "url": feed.url, "price_type": feed.price_type}


def real_prices() -> ColumnElement[bool]:
    return PricePoint.source.in_(REAL_SOURCES)


def real_weather() -> ColumnElement[bool]:
    return WeatherPoint.source.in_(REAL_SOURCES)


def real_demand() -> ColumnElement[bool]:
    return DemandPoint.source.in_(REAL_SOURCES)


def real_forecasts() -> ColumnElement[bool]:
    return Forecast.model_version.like(f"%{FORECAST_TAG}")


def real_articles() -> ColumnElement[bool]:
    """Articles written into the code (they carry a `seed_key`) are not news."""
    return NewsArticle.raw_json["seed_key"].as_string().is_(None)


def real_events() -> ColumnElement[bool]:
    seeded = select(NewsArticle.id).where(NewsArticle.raw_json["seed_key"].as_string().is_not(None))
    return Event.article_id.is_(None) | Event.article_id.not_in(seeded)


def real_alerts() -> ColumnElement[bool]:
    return Alert.title.not_in(_INVENTED_ALERT_TITLES)
