"""Exchange rates to pounds, from the European Central Bank's daily reference rates.

There is no built-in rate to fall back on. If the ECB cannot be reached, the
last rate it published is used for up to a week; after that `FxUnavailable` is
raised and the app shows no £ figure.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from threading import Lock

from app.ingestion.feeds import ecb_rates

logger = logging.getLogger(__name__)

_REFRESH_AFTER = timedelta(hours=6)
_RETRY_AFTER = timedelta(minutes=5)
# Long enough for Easter and Christmas, when the ECB does not publish.
_MAX_AGE = timedelta(days=7)

_lock = Lock()
_rates: dict[str, float] = {}
_published: date | None = None
_next_check: datetime | None = None


class FxUnavailable(RuntimeError):
    """No published exchange rate is available."""


def _refresh() -> None:
    global _rates, _published, _next_check
    now = datetime.now(timezone.utc)
    with _lock:
        if _next_check is not None and now < _next_check:
            return
        try:
            _published, _rates = ecb_rates()
            _next_check = now + _REFRESH_AFTER
        except Exception as exc:  # noqa: BLE001 - keep the last published rate
            logger.warning("ECB rates could not be read: %s", exc)
            _next_check = now + _RETRY_AFTER


def fx_to_gbp(currency: str) -> float:
    """Pounds per one unit of `currency`."""
    code = (currency or "").upper()
    if code == "GBP":
        return 1.0
    _refresh()
    if _published is None or datetime.now(timezone.utc).date() - _published > _MAX_AGE:
        raise FxUnavailable("No recent exchange rate from the European Central Bank")
    if code == "EUR":
        return _rates["GBP"]
    if code not in _rates:
        raise FxUnavailable(f"The European Central Bank publishes no rate for {code or 'an unnamed currency'}")
    return _rates["GBP"] / _rates[code]


def fx_published_on() -> date | None:
    """The date of the rate in use."""
    return _published


def invalidate_fx_cache() -> None:
    global _rates, _published, _next_check
    with _lock:
        _rates, _published, _next_check = {}, None, None
