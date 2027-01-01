"""Download the history behind `app/measured` from the published sources.

    cd backend && PYTHONPATH=. .venv/bin/python scripts/build_measured_data.py

Writes `data/measured/daily.json` (14 months of daily prices, wind and exchange
rates) and `data/measured/gb_outages.csv.gz` (a year of outage notices with the
GB price around each). The running app adds new days itself, so this only needs
running again to start from a newer base. Takes about two minutes.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pandas as pd

from app.ingestion import feeds
from app.measured import daily, outages


def build_daily(now: datetime) -> None:
    today = now.astimezone(daily.AUCTION_TIME).date()
    frames = []
    start = today - timedelta(days=daily.KEEP_DAYS)
    while start <= today:
        end = min(start + timedelta(days=60), today + timedelta(days=1))
        frames.append(daily.read_days(start, end))
        start = end
        if end > today:
            break
    frame = daily.add_rates(pd.concat(frames), feeds.ecb_daily_rates(whole_history=True))
    daily.BUNDLE.write_text(json.dumps(daily.to_payload(frame), separators=(",", ":")))
    print(frame.notna().sum().to_string())


def build_outages(now: datetime) -> None:
    start = now - timedelta(days=outages.STUDY_DAYS + 5)
    first: dict[str, dict] = {}
    last: dict[str, dict] = {}
    for item in outages.list_published(start, now):
        mrid, number = item["mrid"], item["revisionNumber"]
        if mrid not in first or number < first[mrid]["revisionNumber"]:
            first[mrid] = item
        if mrid not in last or number > last[mrid]["revisionNumber"]:
            last[mrid] = item
    opening = {item["id"]: item for item in outages.read_notices(item["id"] for item in first.values())}
    unplanned = [mrid for mrid, item in first.items() if outages.is_unplanned_station(opening[item["id"]])]
    closing = {item["id"]: item for item in outages.read_notices(last[mrid]["id"] for mrid in unplanned)}
    units = outages.read_units()
    price_start = start - timedelta(days=outages.USUAL_DAYS + 2)
    prices = {stamp.to_pydatetime(): round(float(value), 2) for stamp, value in feeds.gb_price(price_start, now).items()}
    rows = []
    for mrid in unplanned:
        row = outages.to_row(opening[first[mrid]["id"]], closing[last[mrid]["id"]], units)
        if row:
            rows.append({**row, **outages.price_move(row["published_at"], prices)})
    outages.write_bundle(now, rows)
    print(f"{len(rows)} unplanned outages, {sum(row['price_after'] is not None for row in rows)} with prices")


if __name__ == "__main__":
    moment = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    build_daily(moment)
    build_outages(moment)
