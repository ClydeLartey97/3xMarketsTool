"""How much of one market to sell against another, and whether it helped.

For each pair, the ratio is the one that would have left the smallest daily
price swings over the last 90 days. It is then scored on the following day,
which it has not seen, every day for a year. A hedge is offered only if it
passes that test. Prices are daily averages, compared in euros.
"""
from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd

from app.measured.stats import TEST_DAYS, WINDOW_DAYS, range_90, rolling_slope, week_of

MARKETS = ("EPEX_DE", "EPEX_FR", "GB_POWER", "NORDPOOL_SE3", "NYISO_ZONE_J")
MIN_TESTED_DAYS = 180
# A hedge must cut swings by this much, clearly (the 90% range stays above
# zero), and in most months. Our own rule; the page states it.
MIN_CUT = 0.05
MIN_MONTHS_SHARE = 2 / 3


def _in_euros(frame: pd.DataFrame, market: str) -> pd.Series:
    price = frame[f"price:{market}"]
    rate = {"GB_POWER": "eur:GBP", "NYISO_ZONE_J": "eur:USD"}.get(market)
    return price / frame[rate] if rate else price


def _spread(totals: np.ndarray) -> np.ndarray:
    """Standard deviation from columns of count, sum and sum of squares."""
    count, total, squares = totals[:, 0], totals[:, 1], totals[:, 2]
    return np.sqrt(np.maximum(squares / count - (total / count) ** 2, 0))


def measure_pair(held: pd.Series, other: pd.Series) -> dict[str, Any] | None:
    """`held` and `other` are daily price changes on a full run of days."""
    ratio = rolling_slope(held, other)
    tested = pd.DataFrame({"ratio": ratio.shift(1), "held": held, "other": other}).dropna().iloc[-TEST_DAYS:]
    current = ratio.dropna()
    if len(tested) < MIN_TESTED_DAYS or current.empty:
        return None
    left = tested["held"] - tested["ratio"] * tested["other"]
    cut = 1 - left.std(ddof=0) / tested["held"].std(ddof=0)
    ones = np.ones(len(tested))
    columns = np.column_stack([ones, left, left**2, ones, tested["held"], tested["held"] ** 2])
    low, high = range_90(week_of(tested.index), columns, lambda t: 1 - _spread(t[:, :3]) / _spread(t[:, 3:]))

    months = [day.strftime("%Y-%m") for day in tested.index]
    by_month = pd.DataFrame({"left": left, "held": tested["held"]}).groupby(months)
    enough = by_month.size() >= 10
    helped = (by_month["left"].std() < by_month["held"].std())[enough]
    return {
        "ratio": round(float(current.iloc[-1]), 2),
        "ratio_low": round(float(tested["ratio"].min()), 2),
        "ratio_high": round(float(tested["ratio"].max()), 2),
        "cut": round(float(cut), 3),
        "cut_low": round(low, 3),
        "cut_high": round(high, 3),
        "months_helped": int(helped.sum()),
        "months": int(enough.sum()),
        "days": len(tested),
        "tested_from": tested.index[0].isoformat(),
        "tested_to": tested.index[-1].isoformat(),
        "useful": bool(cut >= MIN_CUT and low > 0 and helped.mean() >= MIN_MONTHS_SHARE and current.iloc[-1] > 0),
    }


def measure_hedges(frame: pd.DataFrame) -> dict[str, Any]:
    # A missing day stays missing, so a change never spans two days.
    days = pd.Index([day.date() for day in pd.date_range(frame.index[0], frame.index[-1])])
    full = frame.reindex(days)
    changes = {market: _in_euros(full, market).diff() for market in MARKETS}
    out: dict[str, Any] = {}
    for market in MARKETS:
        partners = []
        for other in MARKETS:
            result = measure_pair(changes[market], changes[other]) if other != market else None
            if result:
                partners.append({"market_code": other, **result})
        out[market] = sorted(partners, key=lambda item: -item["cut"])
    return {"window_days": WINDOW_DAYS, "min_cut": MIN_CUT, "markets": out}
