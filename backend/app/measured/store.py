"""Keep the latest result of each measurement in the database."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.models import Measurement


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def read(db: Session, name: str) -> tuple[dict[str, Any], datetime] | None:
    row = db.get(Measurement, name)
    return (row.payload, _utc(row.computed_at)) if row else None


def write(db: Session, name: str, payload: dict[str, Any], computed_at: datetime | None = None) -> None:
    # `merge` loads and updates the row, or adds it.
    db.merge(Measurement(name=name, payload=payload, computed_at=computed_at or datetime.now(timezone.utc)))
    db.commit()
