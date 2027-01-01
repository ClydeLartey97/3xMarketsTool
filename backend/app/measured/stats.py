"""The two statistics the measurements share."""
from __future__ import annotations

from collections.abc import Callable, Sequence

import numpy as np
import pandas as pd

WINDOW_DAYS = 90
MIN_DAYS = 60
TEST_DAYS = 365
_DRAWS = 1000


def rolling_slope(y: pd.Series, x: pd.Series) -> pd.Series:
    """How far `y` moved per unit of `x`, fitted on the 90 days up to each day."""
    both = y.notna() & x.notna()
    y, x = y.where(both), x.where(both)
    covariance = y.rolling(WINDOW_DAYS, min_periods=MIN_DAYS).cov(x)
    return covariance / x.rolling(WINDOW_DAYS, min_periods=MIN_DAYS).var()


def range_90(groups: Sequence, columns: np.ndarray, statistic: Callable[[np.ndarray], np.ndarray]) -> tuple[float, float]:
    """90% range of a statistic, by redrawing whole groups (days or weeks).

    Cases close together in time move together, so redrawing single cases
    would make the range look too narrow. `columns` holds one row per case of
    things to add up; `statistic` turns rows of totals into the figure.
    """
    _, codes = np.unique(np.asarray(groups), return_inverse=True)
    count = codes.max() + 1
    totals = np.zeros((count, columns.shape[1]))
    np.add.at(totals, codes, columns)
    rng = np.random.default_rng(20270101)  # same data, same answer
    draws = rng.multinomial(count, np.full(count, 1 / count), size=_DRAWS)
    # einsum, because Apple's matmul raises false overflow warnings here.
    values = statistic(np.einsum("dg,gc->dc", draws.astype(float), totals))
    low, high = np.nanquantile(values, [0.05, 0.95])
    return float(low), float(high)


def week_of(days: Sequence) -> list[int]:
    return [day.isocalendar()[0] * 100 + day.isocalendar()[1] for day in days]
