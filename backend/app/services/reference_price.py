"""The price a £ position is sized at.

A £ notional becomes MWh by dividing by a price. Power often trades near or
below zero for a few hours, and dividing by the spot price then turns £100k
into an absurd volume: at 1.32/MWh a routine move back to 20 reads as a gain of
fourteen times the position.

So the divisor never drops below half the market's usual price. Above that it
is simply the spot price, and nothing changes. Everything that turns a price
move into £ (risk engine, realised P&L) must use this, or
predicted and realised results stop being comparable.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ingestion.provenance import real_prices
from app.models import PricePoint

# Two weeks of hourly prices: long enough to see through a windy weekend.
REFERENCE_WINDOW_HOURS = 336
_USUAL_PRICE_FRACTION = 0.5
_MIN_REFERENCE_PRICE = 1.0


def reference_price(spot: float, recent_prices: Sequence[float]) -> float:
    """`spot`, floored at half the median of the last two weeks (and at 1.0)."""
    window = [float(value) for value in recent_prices[-REFERENCE_WINDOW_HOURS:]]
    usual = float(np.median(window)) if window else 0.0
    return max(float(spot), _USUAL_PRICE_FRACTION * usual, _MIN_REFERENCE_PRICE)


def reference_price_at(db: Session, market_id: int, spot: float, at: datetime) -> float:
    """`reference_price` as it stood at a past moment."""
    recent_desc = list(
        db.scalars(
            select(PricePoint.price_value)
            .where(PricePoint.market_id == market_id, real_prices(), PricePoint.timestamp <= at)
            .order_by(PricePoint.timestamp.desc())
            .limit(REFERENCE_WINDOW_HOURS)
        ).all()
    )
    return reference_price(spot, recent_desc)
