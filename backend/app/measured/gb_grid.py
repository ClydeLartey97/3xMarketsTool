"""How full the GB transmission grid is, and what its cables abroad are carrying.

NESO, the grid operator, publishes the expected flow and the limit at key
boundaries for every half hour of today and, from the evening, tomorrow. Elexon
publishes the metered flow on each cable to another country.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from threading import Lock
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd
from sqlalchemy.orm import Session

from app.ingestion.feeds import ELEXON_BASE, _get
from app.measured import store

logger = logging.getLogger(__name__)

NAME = "gb_grid"
NESO_SQL = "https://api.neso.energy/api/3/action/datastore_search_sql"
NESO_FLOWS = "38a18ec1-9e40-465d-93fb-301e80fd1352"
LONDON = ZoneInfo("Europe/London")
FRESH_FOR = timedelta(minutes=30)
RETRY_AFTER = timedelta(minutes=5)

# Where each boundary is and which way counts as positive, read from NESO's
# network diagrams (October 2026). Boundaries not listed are shown by code only.
AREAS: dict[str, str] = {
    "SSEN_S": "Northern Scotland, flowing south",
    "SSE_SP2": "Northern to central Scotland",
    "SSE_GRMO": "Central Scotland, flowing south",
    "NKILGRMO": "Central Scotland, flowing south",
    "SCOTEX": "Scotland to England",
    "HARSPNBLY": "Northern England, flowing south",
    "SSHARN3": "Northern England to the Midlands",
    "GM_SNOW5A": "North Wales and the North West, flowing out",
    "DRESHEX1": "Humber area, flowing out",
    "FLOWSTH": "Midlands to the south",
    "SEIMPPR23": "Into London and the South East",
    "ESTEX": "Thames Estuary, towards London",
    "ESTEX3": "Thames Estuary, towards London",
    "ESTEX4": "Thames Estuary, towards London",
    "BOLSELEX1": "Kent and Sussex coast, flowing out",
    "CANDUNEX": "Kent and Sussex coast, flowing out",
    "CANSELEX": "Kent and Sussex coast, flowing out",
    "DUNSELEX": "Kent and Sussex coast, flowing out",
    "NINSELEX": "Kent and Sussex coast, flowing out",
}

# Capacities in MW are the ones printed on the same NESO diagram. Moyle is not
# on it, so it has none.
LINKS: dict[str, tuple[str, str, int | None]] = {
    "France(IFA)": ("IFA", "France", 2000),
    "IFA2 (INTIFA2)": ("IFA2", "France", 1000),
    "Eleclink (INTELEC)": ("ElecLink", "France", 1000),
    "Netherlands(BritNed)": ("BritNed", "Netherlands", 1200),
    "Belgium (Nemolink)": ("Nemo Link", "Belgium", 1000),
    "North Sea Link (INTNSL)": ("North Sea Link", "Norway", 1400),
    "Denmark (Viking link)": ("Viking Link", "Denmark", 1400),
    "Ireland(East-West)": ("East-West", "Ireland", 500),
    "Ireland (Greenlink)": ("Greenlink", "Ireland", 500),
    "Northern Ireland(Moyle)": ("Moyle", "Northern Ireland", None),
}


def read_boundaries(today: date) -> list[dict[str, Any]]:
    columns = '"Constraint Group", "Date_ Time GMT_BST", "Limit_MW", "Flow_MW"'
    sql = f"""SELECT {columns} FROM "{NESO_FLOWS}" WHERE "Date_ Time GMT_BST" >= '{today.isoformat()}'"""
    body = _get(NESO_SQL, {"sql": sql}).json()
    if not body.get("success"):
        raise ValueError("NESO returned an error")
    return body["result"]["records"]


def read_links(now: datetime) -> list[dict[str, Any]]:
    params = {"settlementDateFrom": (now - timedelta(days=1)).date().isoformat(), "settlementDateTo": now.date().isoformat(), "format": "json"}
    return _get(f"{ELEXON_BASE}/generation/outturn/interconnectors", params).json()["data"]


def _number(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def shape_boundaries(records: list[dict[str, Any]]) -> tuple[list[str], list[dict[str, Any]]]:
    """The half hours in UTC, and each boundary's flow and limit in each."""
    readings: dict[str, dict[str, tuple[float, float]]] = {}
    for record in records:
        flow, limit = _number(record["Flow_MW"]), _number(record["Limit_MW"])
        if flow is None or limit is None or limit <= 0:
            continue
        # Published in British clock time.
        stamp = pd.Timestamp(record["Date_ Time GMT_BST"]).tz_localize(LONDON, ambiguous=True, nonexistent="NaT")
        if pd.isna(stamp):
            continue
        key = stamp.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")
        readings.setdefault(record["Constraint Group"], {})[key] = (flow, limit)
    times = sorted({key for values in readings.values() for key in values})
    boundaries = [
        {
            "code": code,
            "area": AREAS.get(code),
            "flow_mw": [values[key][0] if key in values else None for key in times],
            "limit_mw": [values[key][1] if key in values else None for key in times],
        }
        for code, values in sorted(readings.items())
    ]
    return times, boundaries


def shape_links(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The newest metered half hour on each cable. Positive is into Britain."""
    newest: dict[str, dict[str, Any]] = {}
    for record in records:
        if record.get("generation") is None:
            continue
        name = record["interconnectorName"]
        if name not in newest or record["startTime"] > newest[name]["startTime"]:
            newest[name] = record
    links = []
    for name, record in newest.items():
        label, country, capacity = LINKS.get(name, (name, None, None))
        links.append({
            "name": label,
            "country": country,
            "flow_mw": record["generation"],
            "capacity_mw": capacity,
            "at": record["startTime"],
        })
    return sorted(links, key=lambda item: -abs(item["flow_mw"]))


_lock = Lock()
_retry_at: datetime | None = None


def read_grid(now: datetime) -> dict[str, Any]:
    times, boundaries = shape_boundaries(read_boundaries(now.astimezone(LONDON).date()))
    return {"times": times, "boundaries": boundaries, "links": shape_links(read_links(now))}


def refresh_grid(db: Session, now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    payload = read_grid(now)
    store.write(db, NAME, payload, now)
    return payload


def current_grid(db: Session) -> tuple[dict[str, Any], datetime] | None:
    """The stored grid, read again first if it is more than half an hour old."""
    global _retry_at
    stored = store.read(db, NAME)
    now = datetime.now(timezone.utc)
    if stored and now - stored[1] < FRESH_FOR:
        return stored
    with _lock:
        if _retry_at is not None and now < _retry_at:
            return store.read(db, NAME)
        try:
            return refresh_grid(db, now), now
        except Exception as exc:  # noqa: BLE001 - keep the last one, with its time
            db.rollback()
            logger.warning("The GB grid could not be read: %s", exc)
            _retry_at = now + RETRY_AFTER
            return stored
