"""What a change in wind does to the price, in Germany and Great Britain.

The effect is the slope of daily price changes on daily changes in wind output
over the last 90 days, scored on the following day for a year. The live figure
applies it to the grid operators' own wind forecasts.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone
from typing import Any

import numpy as np
import pandas as pd

from app.ingestion import feeds
from app.measured.daily import AUCTION_TIME, whole_days
from app.measured.stats import TEST_DAYS, WINDOW_DAYS, rolling_slope

logger = logging.getLogger(__name__)

MARKETS = ("EPEX_DE", "GB_POWER")
MIN_TESTED_DAYS = 180
# "Big" wind changes are the largest fifth.
BIG = 0.8


def measure_effect(price: pd.Series, wind_mw: pd.Series) -> dict[str, Any] | None:
    """Daily averages on a full run of days: price per MWh, wind in MW."""
    price_change = price.diff()
    wind_change = wind_mw.diff() / 1000
    effect = rolling_slope(price_change, wind_change)
    tested = (
        pd.DataFrame({"effect": effect.shift(1), "price": price_change, "wind": wind_change}).dropna().iloc[-TEST_DAYS:]
    )
    current = effect.dropna()
    if len(tested) < MIN_TESTED_DAYS or current.empty:
        return None
    expected = tested["effect"] * tested["wind"]
    miss = (tested["price"] - expected).abs()
    threshold = tested["wind"].abs().quantile(BIG)
    big = tested["wind"].abs() >= threshold
    return {
        "per_gw": round(float(current.iloc[-1]), 2),
        "per_gw_low": round(float(tested["effect"].min()), 2),
        "per_gw_high": round(float(tested["effect"].max()), 2),
        "error_cut": round(float(1 - miss.mean() / tested["price"].abs().mean()), 3),
        "usual_miss": round(float(miss.mean()), 2),
        "big_change_gw": round(float(threshold), 1),
        "big_days": int(big.sum()),
        "big_days_right": round(float((np.sign(expected) == np.sign(tested["price"]))[big].mean()), 3),
        "days": len(tested),
        "tested_from": tested.index[0].isoformat(),
        "tested_to": tested.index[-1].isoformat(),
    }


def next_change(forecast: pd.Series, today: date) -> dict[str, Any] | None:
    """Tomorrow against today, or today against yesterday if that is all there is."""
    days = whole_days(forecast)
    for day in (today + timedelta(days=1), today):
        before = day - timedelta(days=1)
        if day in days.index and before in days.index:
            return {
                "day": day.isoformat(),
                "wind_gw": round(float(days[day]) / 1000, 1),
                "wind_before_gw": round(float(days[before]) / 1000, 1),
                "change_gw": round(float(days[day] - days[before]) / 1000, 1),
            }
    return None


def _forecast(market: str, now: datetime) -> pd.Series:
    if market == "GB_POWER":
        return feeds.gb_wind_forecast(now)
    return feeds.de_wind_forecast(now - timedelta(days=3), now + timedelta(days=3))


def measure_wind(
    frame: pd.DataFrame,
    now: datetime | None = None,
    forecast: Callable[[str, datetime], pd.Series] = _forecast,
) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    days = pd.Index([day.date() for day in pd.date_range(frame.index[0], frame.index[-1])])
    full = frame.reindex(days)
    markets: dict[str, Any] = {}
    for market in MARKETS:
        price = full[f"price:{market}"]
        effect = measure_effect(price, full[f"wind:{market}"])
        if effect is None:
            continue
        try:
            upcoming = next_change(forecast(market, now), now.astimezone(AUCTION_TIME).date())
        except Exception as exc:  # noqa: BLE001 - show the measured effect without a forecast
            logger.warning("%s wind forecast could not be read: %s", market, exc)
            upcoming = None
        if upcoming:
            change = upcoming["change_gw"]
            upcoming["expected_price_change"] = round(effect["per_gw"] * change, 2)
            upcoming["big"] = abs(change) >= effect["big_change_gw"]
            actual = price.diff().get(date.fromisoformat(upcoming["day"]))
            upcoming["published_price_change"] = None if actual is None or pd.isna(actual) else round(float(actual), 2)
        markets[market] = {**effect, "next": upcoming}
    return {"window_days": WINDOW_DAYS, "markets": markets}
