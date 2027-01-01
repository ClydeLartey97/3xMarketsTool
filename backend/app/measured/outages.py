"""GB power station outages: what is out, what prices did, and whose estimates hold.

Plant owners must publish outages on Elexon (REMIT notices), with an estimate of
when the unit will be back, and update the notice as things change. From a year
of unplanned outages we measure two things:

- the GB price four hours after a notice, against the hour before it, less the
  usual change between those hours of the day;
- how often a unit was back by the time its owner first said.
"""
from __future__ import annotations

import csv
import gzip
import io
import logging
from collections.abc import Iterable, Mapping
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.locks import lock_market_data
from app.ingestion.feeds import ELEXON_BASE, _get
from app.ingestion.provenance import real_prices
from app.measured import store
from app.measured.stats import range_90
from app.models import Market, OutageNotice, PricePoint

logger = logging.getLogger(__name__)

BUNDLE = Path(__file__).resolve().parents[2] / "data" / "measured" / "gb_outages.csv.gz"
NAME = "gb_outages"
STUDY_DAYS = 365
USUAL_DAYS = 30
# Fewer days than this is too few to call a change usual.
MIN_USUAL_DAYS = 20
HOURS_AFTER = 4
SIZE_BANDS = ((100, 250), (250, 400), (400, 700), (700, None))
MIN_CASES = 50
MIN_RATED_OUTAGES = 20
ON_TIME = timedelta(hours=1)
LISTED = 60
# Closed stations keep a notice with a made-to-fit end date such as 2050.
CLOSED_AFTER = timedelta(days=2 * 365)

Prices = Mapping[datetime, float]


def _time(value: Any) -> datetime | None:
    try:
        stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    stamp = stamp.replace(tzinfo=timezone.utc) if stamp.tzinfo is None else stamp.astimezone(timezone.utc)
    # One notice gives its start as the year 1020.
    return stamp if 2000 < stamp.year < 2100 else None


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


# ── Reading Elexon ───────────────────────────────────────────────────────────


def _stamp(value: datetime) -> str:
    return value.strftime("%Y-%m-%dT%H:%MZ")


def list_published(start: datetime, end: datetime) -> list[dict[str, Any]]:
    """Every revision published in the window (Elexon allows a day per request)."""
    windows = []
    while start < end:
        windows.append((start, min(start + timedelta(days=1), end)))
        start = windows[-1][1]

    def one(window: tuple[datetime, datetime]) -> list[dict[str, Any]]:
        params = {"from": _stamp(window[0]), "to": _stamp(window[1]), "latestRevisionOnly": "false"}
        return _get(f"{ELEXON_BASE}/remit/list/by-publish", params).json()["data"]

    with ThreadPoolExecutor(max_workers=4) as pool:
        return [row for rows in pool.map(one, windows) for row in rows]


def list_under_way(now: datetime) -> list[dict[str, Any]]:
    params = {"from": _stamp(now), "to": _stamp(now + timedelta(minutes=30)), "latestRevisionOnly": "true"}
    return _get(f"{ELEXON_BASE}/remit/list/by-event", params).json()["data"]


def read_notices(ids: Iterable[int]) -> list[dict[str, Any]]:
    wanted = sorted(set(ids))
    groups = [wanted[i : i + 40] for i in range(0, len(wanted), 40)]

    def one(group: list[int]) -> list[dict[str, Any]]:
        query = "&".join(f"messageId={item}" for item in group)
        return _get(f"{ELEXON_BASE}/remit?{query}").json()["data"]

    with ThreadPoolExecutor(max_workers=4) as pool:
        return [row for rows in pool.map(one, groups) for row in rows]


def read_units() -> dict[str, dict[str, str]]:
    """Station and company names by unit, from Elexon's register."""
    rows = _get(f"{ELEXON_BASE}/reference/bmunits/all").json()
    units: dict[str, dict[str, str]] = {}
    for row in rows:
        names = {"station": row.get("bmUnitName") or "", "company": row.get("leadPartyName") or ""}
        for key in ("elexonBmUnit", "nationalGridBmUnit"):
            if row.get(key):
                units[row[key]] = names
    return units


def _names(notice: dict[str, Any], units: dict[str, dict[str, str]]) -> dict[str, str]:
    for key in ("assetId", "affectedUnit"):
        found = units.get(notice.get(key) or "")
        if found and found["company"]:
            return found
    return {"station": "", "company": notice.get("participantId") or ""}


def is_unplanned_station(notice: dict[str, Any]) -> bool:
    return (
        notice.get("eventType") == "Production unavailability"
        and notice.get("unavailabilityType") == "Unplanned"
        and bool(notice.get("unavailableCapacity"))
        and bool(notice.get("participantId"))
        and bool(notice.get("affectedUnit") or notice.get("assetId"))
    )


def to_row(first: dict[str, Any], last: dict[str, Any], units: dict[str, dict[str, str]]) -> dict[str, Any] | None:
    published, start = _time(first.get("publishTime")), _time(last.get("eventStartTime"))
    if not is_unplanned_station(first) or published is None or start is None:
        return None
    return {
        "mrid": first["mrid"][:128],
        "company_id": first["participantId"][:32],
        "company": _names(first, units)["company"][:128],
        "unit": (first.get("affectedUnit") or first["assetId"])[:64],
        "fuel": first.get("fuelType"),
        "first_mw": float(first["unavailableCapacity"]),
        "first_end": _time(first.get("eventEndTime")),
        "published_at": published,
        "from_first": first["revisionNumber"] == 1,
        "start_time": start,
        "end_time": _time(last.get("eventEndTime")),
        "status": last.get("eventStatus") or "Active",
    }


# ── What prices did ──────────────────────────────────────────────────────────


def price_move(published_at: datetime, prices: Prices) -> dict[str, float | None]:
    """Price in the last full hour before the notice, and four hours later."""
    hour = published_at.replace(minute=0, second=0, microsecond=0)
    before, after = hour - timedelta(hours=1), hour + timedelta(hours=HOURS_AFTER - 1)
    usual = []
    for day in range(1, USUAL_DAYS + 1):
        back = timedelta(days=day)
        if before - back in prices and after - back in prices:
            usual.append(prices[after - back] - prices[before - back])
    return {
        "price_before": prices.get(before),
        "price_after": prices.get(after),
        "usual_change": round(sum(usual) / len(usual), 2) if len(usual) >= MIN_USUAL_DAYS else None,
    }


def extra_change(row: Any) -> float | None:
    """How much more the price moved than it usually does at that time of day."""
    if row.price_before is None or row.price_after is None or row.usual_change is None:
        return None
    return row.price_after - row.price_before - row.usual_change


def began_when_published(row: Any) -> bool:
    """The price can only react to news, so old or far-off outages are left out."""
    wait = _utc(row.start_time) - _utc(row.published_at)
    return timedelta(hours=-2) <= wait <= timedelta(hours=1)


def measure_effects(rows: list[Any]) -> list[dict[str, Any]]:
    cases = []
    for row in rows:
        extra = extra_change(row)
        if extra is not None and row.status != "Dismissed" and began_when_published(row):
            cases.append((row.first_mw, _utc(row.published_at).date(), extra))

    def band(low: int, high: int | None) -> dict[str, Any] | None:
        chosen = [(day, extra) for mw, day, extra in cases if mw >= low and (high is None or mw < high)]
        if len(chosen) < MIN_CASES:
            return None
        extras = np.array([extra for _, extra in chosen])
        # Resample whole days: outages on one day share the same price moves.
        bottom, top = range_90([day for day, _ in chosen], np.column_stack([np.ones(len(extras)), extras]), lambda t: t[:, 1] / t[:, 0])
        return {
            "from_mw": low,
            "to_mw": high,
            "outages": len(chosen),
            "days": len({day for day, _ in chosen}),
            "average": round(float(extras.mean()), 2),
            "low": round(bottom, 2),
            "high": round(top, 2),
            "clear": bottom > 0 or top < 0,
            "rose": round(float((extras > 0).mean()), 3),
        }

    return [found for low, high in SIZE_BANDS if (found := band(low, high))]


# ── Whose estimates hold ─────────────────────────────────────────────────────


def measure_companies(rows: list[Any], now: datetime) -> dict[str, Any]:
    """Finished outages whose first estimate was given while the unit was out."""
    delays: dict[str, list[float]] = {}
    for row in rows:
        if row.status == "Dismissed" or not row.from_first or row.first_end is None or row.end_time is None:
            continue
        first_end, end = _utc(row.first_end), _utc(row.end_time)
        if end > now or _utc(row.published_at) >= first_end:
            continue
        # By name, because one company can hold several Elexon codes.
        delays.setdefault(row.company, []).append((end - first_end).total_seconds() / 3600)
    rated = []
    for company, hours in delays.items():
        if len(hours) < MIN_RATED_OUTAGES:
            continue
        late = [value for value in hours if value > ON_TIME.total_seconds() / 3600]
        rated.append({
            "company": company,
            "outages": len(hours),
            "on_time": round(1 - len(late) / len(hours), 3),
            "typical_delay_hours": round(float(np.median(late)), 1) if late else None,
        })
    rated.sort(key=lambda item: (-item["on_time"], -item["outages"]))
    everyone = [value for hours in delays.values() for value in hours]
    return {
        "min_outages": MIN_RATED_OUTAGES,
        "companies": rated,
        "companies_seen": len(delays),
        "outages": len(everyone),
        "on_time": round(float(np.mean([value <= 1 for value in everyone])), 3) if everyone else None,
    }


# ── Keeping it up to date ────────────────────────────────────────────────────

_TIMES = ("first_end", "published_at", "start_time", "end_time")
_NUMBERS = ("first_mw", "price_before", "price_after", "usual_change")


def read_bundle(path: Path = BUNDLE) -> tuple[datetime, list[dict[str, Any]]]:
    """A year of notices downloaded from Elexon, and the time it runs up to."""
    with gzip.open(path, "rt", newline="") as handle:
        read_to = datetime.fromisoformat(handle.readline().strip())
        rows = []
        for raw in csv.DictReader(handle):
            row: dict[str, Any] = {key: value or None for key, value in raw.items()}
            row.update({key: datetime.fromisoformat(row[key]) if row[key] else None for key in _TIMES})
            row.update({key: float(row[key]) if row[key] else None for key in _NUMBERS})
            row["from_first"] = row["from_first"] == "1"
            rows.append(row)
    return read_to, rows


def write_bundle(read_to: datetime, rows: list[dict[str, Any]], path: Path = BUNDLE) -> None:
    names = [column.name for column in OutageNotice.__table__.columns]
    with open(path, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as packed:
        with io.TextIOWrapper(packed, newline="") as handle:
            handle.write(read_to.isoformat() + "\n")
            writer = csv.DictWriter(handle, names)
            writer.writeheader()
            for row in sorted(rows, key=lambda item: (item["published_at"], item["mrid"])):
                writer.writerow({
                    **row,
                    **{key: row[key].isoformat(timespec="minutes") if row[key] else "" for key in _TIMES},
                    "from_first": int(row["from_first"]),
                })


def _gb_prices(db: Session, market_id: int, since: datetime) -> dict[datetime, float]:
    rows = db.execute(
        select(PricePoint.timestamp, PricePoint.price_value).where(
            PricePoint.market_id == market_id, PricePoint.timestamp >= since, real_prices()
        )
    )
    return {_utc(stamp): value for stamp, value in rows}


def _update_notices(db: Session, read_to: datetime, now: datetime, units: dict[str, dict[str, str]]) -> None:
    listed = list_published(read_to, now)
    revisions: dict[str, list[dict[str, Any]]] = {}
    for item in listed:
        revisions.setdefault(item["mrid"][:128], []).append(item)
    for items in revisions.values():
        items.sort(key=lambda item: item["revisionNumber"])
    known = {row.mrid: row for row in db.scalars(select(OutageNotice).where(OutageNotice.mrid.in_(revisions)))}
    wanted = [item["id"] for mrid, items in revisions.items() for item in (items[-1:] if mrid in known else (items[0], items[-1]))]
    notices = {item["id"]: item for item in read_notices(wanted)}
    for mrid, items in revisions.items():
        last = notices.get(items[-1]["id"])
        if last is None:
            continue
        row = known.get(mrid)
        if row is not None:
            row.start_time = _time(last.get("eventStartTime")) or row.start_time
            row.end_time = _time(last.get("eventEndTime"))
            row.status = last.get("eventStatus") or row.status
            continue
        first = notices.get(items[0]["id"])
        values = to_row(first, last, units) if first else None
        if values:
            db.add(OutageNotice(**values))
    db.flush()


def _fill_prices(db: Session, market_id: int, now: datetime) -> None:
    """Add the price four hours on, once it has been published."""
    since = now - timedelta(days=10)
    waiting = list(
        db.scalars(
            select(OutageNotice).where(
                OutageNotice.price_after.is_(None),
                OutageNotice.published_at >= since,
                OutageNotice.published_at <= now - timedelta(hours=HOURS_AFTER),
            )
        )
    )
    if not waiting:
        return
    prices = _gb_prices(db, market_id, since - timedelta(days=USUAL_DAYS + 1))
    for row in waiting:
        for key, value in price_move(_utc(row.published_at), prices).items():
            setattr(row, key, value)


def _under_way(db: Session, now: datetime, units: dict[str, dict[str, str]]) -> list[dict[str, Any]]:
    notices = [
        item
        for item in read_notices(item["id"] for item in list_under_way(now))
        if item.get("eventType") == "Production unavailability"
        and item.get("eventStatus") == "Active"
        and float(item.get("unavailableCapacity") or 0) >= 1
    ]
    # A unit can have several notices at once; the largest loss covers the rest.
    notices.sort(key=lambda item: -float(item["unavailableCapacity"]))
    seen: set[str] = set()
    out = []
    for item in notices:
        unit = item.get("affectedUnit") or item.get("assetId") or item["mrid"]
        start = _time(item.get("eventStartTime"))
        end = _time(item.get("eventEndTime"))
        # The same unit appears both with and without the "T_" prefix.
        key = unit.removeprefix("T_")
        if key in seen or start is None or start > now or (end is not None and end <= now):
            continue
        seen.add(key)
        if end is not None and end - now > CLOSED_AFTER:
            continue
        names = _names(item, units)
        row = db.get(OutageNotice, item["mrid"][:128])
        extra = extra_change(row) if row is not None and began_when_published(row) else None
        out.append({
            "mrid": item["mrid"],
            "unit": unit,
            "station": "" if names["station"].startswith(("T_", "E_")) else names["station"],
            "company": names["company"],
            "fuel": item.get("fuelType"),
            "planned": item.get("unavailabilityType") == "Planned",
            "mw": float(item["unavailableCapacity"]),
            "normal_mw": item.get("normalCapacity"),
            "start": start.isoformat(),
            "end": end.isoformat() if end else None,
            "price_change": round(row.price_after - row.price_before, 2) if extra is not None else None,
            "usual_change": row.usual_change if extra is not None else None,
        })
    return out


def refresh_outages(db: Session, now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    market_id = db.scalar(select(Market.id).where(Market.code == "GB_POWER"))
    lock_market_data(db, market_id)
    stored = store.read(db, NAME)
    if stored:
        read_to = datetime.fromisoformat(stored[0]["read_to"])
    else:
        read_to, rows = read_bundle()
        if rows and not db.scalar(select(func.count()).select_from(OutageNotice)):
            db.execute(OutageNotice.__table__.insert(), rows)
    units = read_units()
    _update_notices(db, read_to - timedelta(minutes=10), now, units)
    _fill_prices(db, market_id, now)
    since = now - timedelta(days=STUDY_DAYS)
    rows = list(db.scalars(select(OutageNotice).where(OutageNotice.published_at >= since)))
    under_way = _under_way(db, now, units)
    payload = {
        "read_to": now.isoformat(),
        "from": min((_utc(row.published_at) for row in rows), default=now).date().isoformat(),
        "to": now.date().isoformat(),
        "hours_after": HOURS_AFTER,
        "under_way": under_way[:LISTED],
        "under_way_count": len(under_way),
        "under_way_mw": round(sum(item["mw"] for item in under_way)),
        "effects": measure_effects(rows),
        "record": measure_companies(rows, now),
    }
    store.write(db, NAME, payload, now)
    return payload
