"""Let one writer at a time change a market's data."""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

# Any fixed number: it keeps these locks apart from other advisory locks.
_MARKET_DATA = 3301


def lock_market_data(db: Session, market_id: int) -> None:
    """Hold the market until this transaction ends.

    Two servers run side by side during a deploy. Both would find an hour
    missing and both would add it. The lock has to be in the database, because
    the servers share nothing else. SQLite allows one writer anyway.
    """
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(_MARKET_DATA, market_id)))
