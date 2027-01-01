"""Published price, wind, solar, demand and weather series, by hour in UTC.

Every function returns what the source published, averaged to the hour, or an
empty series if it could not be read. Nothing here fills a gap.
"""
from __future__ import annotations

import io
import logging
import re
import zipfile
from collections.abc import Callable, Iterator
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import pandas as pd

logger = logging.getLogger(__name__)

ELEXON_BASE = "https://data.elexon.co.uk/bmrs/api/v1"
PVLIVE_BASE = "https://api.pvlive.uk/pvlive/api/v4"
SMARD_BASE = "https://www.smard.de/app/chart_data"
RTE_BASE = "https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets"
ELPRISET_BASE = "https://www.elprisetjustnu.se/api/v1/prices"
ESETT_BASE = "https://api.opendata.esett.com"
NYISO_BASE = "https://mis.nyiso.com/public/csv"
OPENMETEO_BASE = "https://api.open-meteo.com/v1"
OPENMETEO_ARCHIVE_BASE = "https://archive-api.open-meteo.com/v1"

# SMARD series numbers.
SMARD_PRICE = {"DE": 4169, "FR": 254}
SMARD_WIND_ONSHORE = 4067
SMARD_WIND_OFFSHORE = 1225
SMARD_SOLAR = 4068
SMARD_LOAD = 410
# Forecasts by the German grid operators, published the evening before.
SMARD_WIND_ONSHORE_FORECAST = 123
SMARD_WIND_OFFSHORE_FORECAST = 3791

SE3_AREA = "10Y1001A1001A46L"
STOCKHOLM = ZoneInfo("Europe/Stockholm")
NEW_YORK = "America/New_York"

_HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; market-data-reader)"}
_TIMEOUT = httpx.Timeout(20.0, connect=10.0)


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _iso(value: datetime) -> str:
    return _utc(value).strftime("%Y-%m-%dT%H:%M:%SZ")


def _empty() -> pd.Series:
    return pd.Series(dtype=float, index=pd.DatetimeIndex([], tz="UTC"))


def _windows(start: datetime, end: datetime, days: int) -> Iterator[tuple[datetime, datetime]]:
    cursor = _utc(start)
    limit = _utc(end)
    while cursor < limit:
        upper = min(cursor + timedelta(days=days), limit)
        yield cursor, upper
        cursor = upper


def _get(url: str, params: dict[str, Any] | None = None) -> httpx.Response:
    """GET with one retry on a timeout or server error."""
    for attempt in (1, 2):
        try:
            response = httpx.get(url, params=params, headers=_HEADERS, timeout=_TIMEOUT, follow_redirects=True)
            if response.status_code < 500 or attempt == 2:
                response.raise_for_status()
                return response
        except httpx.TransportError:
            if attempt == 2:
                raise
    raise AssertionError("unreachable")


def _collect(name: str, parts: list[Callable[[], pd.Series]]) -> pd.Series:
    """Join the parts that could be read; a failed part leaves its hours missing."""
    frames: list[pd.Series] = []
    for part in parts:
        try:
            series = part()
        except Exception as exc:  # noqa: BLE001 - one bad window must not lose the rest
            logger.warning("%s: a window could not be read: %s", name, exc)
            continue
        if not series.empty:
            frames.append(series)
    if not frames:
        return _empty()
    joined = pd.concat(frames)
    return joined[~joined.index.duplicated(keep="last")].sort_index()


def _hourly(series: pd.Series, step_minutes: int) -> pd.Series:
    """Average to the hour, keeping only hours with every reading present."""
    series = series.dropna().sort_index()
    if series.empty:
        return _empty()
    series = series[~series.index.duplicated(keep="last")]
    grouped = series.groupby(series.index.floor("h"))
    means = grouped.mean()
    return means[grouped.count() >= 60 // step_minutes]


# ── Great Britain: Elexon, Sheffield Solar ───────────────────────────────────


def parse_market_index(records: list[dict[str, Any]]) -> pd.Series:
    """Volume-weighted market index price per hour, GBP/MWh.

    Two exchanges report. One often reports price 0 with volume 0, which means
    "no trades", so periods without volume are left out and not read as zero.
    """
    frame = pd.DataFrame(records)
    if frame.empty:
        return _empty()
    frame["timestamp"] = pd.to_datetime(frame["startTime"], utc=True)
    frame["price"] = pd.to_numeric(frame["price"], errors="coerce")
    frame["volume"] = pd.to_numeric(frame["volume"], errors="coerce")
    frame = frame[(frame["volume"] > 0) & frame["price"].notna()]
    if frame.empty:
        return _empty()
    frame["value"] = frame["price"] * frame["volume"]
    totals = frame.groupby("timestamp")[["value", "volume"]].sum()
    return _hourly(totals["value"] / totals["volume"], 30)


def gb_price(start: datetime, end: datetime) -> pd.Series:
    def window(lower: datetime, upper: datetime) -> pd.Series:
        data = _get(f"{ELEXON_BASE}/datasets/MID", {"from": _iso(lower), "to": _iso(upper), "format": "json"})
        return parse_market_index(data.json().get("data", []))

    return _collect("Elexon price", [lambda w=w: window(*w) for w in _windows(start, end, 7)])


def gb_wind(start: datetime, end: datetime) -> pd.Series:
    def window(lower: datetime, upper: datetime) -> pd.Series:
        params = {
            "settlementDateFrom": lower.date().isoformat(),
            "settlementDateTo": upper.date().isoformat(),
            "fuelType": "WIND",
            "format": "json",
        }
        rows = _get(f"{ELEXON_BASE}/datasets/FUELHH", params).json().get("data", [])
        # A national total of exactly 0 is a fault in the feed (3 Dec 2026 read
        # 4,480, 0, 4,057 MW), so it is left out as missing.
        rows = [row for row in rows if row["generation"]]
        index = pd.to_datetime([row["startTime"] for row in rows], utc=True)
        return _hourly(pd.Series([float(row["generation"]) for row in rows], index=index), 30)

    return _collect("Elexon wind", [lambda w=w: window(*w) for w in _windows(start, end, 6)])


def parse_wind_forecast(rows: list[dict[str, Any]]) -> pd.Series:
    rows = [row for row in rows if row.get("generation") is not None]
    if not rows:
        return _empty()
    index = pd.to_datetime([row["startTime"] for row in rows], utc=True)
    series = pd.Series([float(row["generation"]) for row in rows], index=index)
    return series[~series.index.duplicated(keep="last")].sort_index()


def gb_wind_forecast(published_by: datetime) -> pd.Series:
    """Hourly wind forecast for Great Britain as it stood at `published_by`."""
    params = {"publishTime": _iso(published_by), "format": "json"}
    return parse_wind_forecast(_get(f"{ELEXON_BASE}/forecast/generation/wind/history", params).json().get("data", []))


def gb_demand(start: datetime, end: datetime) -> pd.Series:
    def window(lower: datetime, upper: datetime) -> pd.Series:
        params = {
            "settlementDateFrom": lower.date().isoformat(),
            "settlementDateTo": upper.date().isoformat(),
            "format": "json",
        }
        rows = _get(f"{ELEXON_BASE}/demand/outturn", params).json().get("data", [])
        rows = [row for row in rows if row.get("initialDemandOutturn") is not None]
        index = pd.to_datetime([row["startTime"] for row in rows], utc=True)
        return _hourly(pd.Series([float(row["initialDemandOutturn"]) for row in rows], index=index), 30)

    return _collect("Elexon demand", [lambda w=w: window(*w) for w in _windows(start, end, 27)])


def gb_solar(start: datetime, end: datetime) -> pd.Series:
    def window() -> pd.Series:
        params = {"start": _iso(start)[:-1], "end": _iso(end)[:-1]}
        rows = _get(f"{PVLIVE_BASE}/gsp/0", params).json().get("data", [])
        rows = [row for row in rows if row[2] is not None]
        # PV_Live stamps the end of each half hour.
        index = pd.to_datetime([row[1] for row in rows], utc=True) - pd.Timedelta(minutes=30)
        return _hourly(pd.Series([float(row[2]) for row in rows], index=index), 30)

    return _collect("PV_Live solar", [window])


# ── Germany and France: SMARD, RTE ───────────────────────────────────────────


def smard(series_id: int, start: datetime, end: datetime) -> pd.Series:
    base = f"{SMARD_BASE}/{series_id}/DE"
    try:
        stamps = _get(f"{base}/index_hour.json").json()["timestamps"]
    except Exception as exc:  # noqa: BLE001
        logger.warning("SMARD %s: index could not be read: %s", series_id, exc)
        return _empty()
    lower_ms = _utc(start).timestamp() * 1000
    upper_ms = _utc(end).timestamp() * 1000
    # One file per week; the first wanted file starts up to a week before `start`.
    week_ms = 7 * 24 * 3600 * 1000 + 3600 * 1000
    wanted = [stamp for stamp in stamps if stamp + week_ms > lower_ms and stamp <= upper_ms]

    def week(stamp: int) -> pd.Series:
        rows = _get(f"{base}/{series_id}_DE_hour_{stamp}.json").json()["series"]
        rows = [row for row in rows if row[1] is not None]
        index = pd.to_datetime([row[0] for row in rows], unit="ms", utc=True)
        return pd.Series([float(row[1]) for row in rows], index=index, dtype=float)

    return _collect(f"SMARD {series_id}", [lambda s=s: week(s) for s in wanted])


def de_price(start: datetime, end: datetime) -> pd.Series:
    return smard(SMARD_PRICE["DE"], start, end)


def fr_price(start: datetime, end: datetime) -> pd.Series:
    return smard(SMARD_PRICE["FR"], start, end)


def de_wind(start: datetime, end: datetime) -> pd.Series:
    onshore = smard(SMARD_WIND_ONSHORE, start, end)
    offshore = smard(SMARD_WIND_OFFSHORE, start, end)
    # An hour needs both parts; adding only one would understate wind.
    return (onshore + offshore).dropna()


def de_wind_forecast(start: datetime, end: datetime) -> pd.Series:
    onshore = smard(SMARD_WIND_ONSHORE_FORECAST, start, end)
    offshore = smard(SMARD_WIND_OFFSHORE_FORECAST, start, end)
    return (onshore + offshore).dropna()


def de_solar(start: datetime, end: datetime) -> pd.Series:
    return smard(SMARD_SOLAR, start, end)


def de_demand(start: datetime, end: datetime) -> pd.Series:
    return smard(SMARD_LOAD, start, end)


def fr_grid(start: datetime, end: datetime) -> pd.DataFrame:
    """French demand, wind and solar from RTE's éCO2mix, one request."""
    params = {
        "where": f'date_heure>="{_iso(start)}" and date_heure<"{_iso(end)}" and consommation is not null',
        "select": "date_heure,consommation,eolien,solaire",
    }
    try:
        rows = _get(f"{RTE_BASE}/eco2mix-national-tr/exports/json", params).json()
    except Exception as exc:  # noqa: BLE001
        logger.warning("RTE eco2mix could not be read: %s", exc)
        rows = []
    if not rows:
        return pd.DataFrame({"demand": _empty(), "wind": _empty(), "solar": _empty()})
    index = pd.to_datetime([row["date_heure"] for row in rows], utc=True)
    columns = {"demand": "consommation", "wind": "eolien", "solar": "solaire"}
    return pd.DataFrame({
        name: _hourly(pd.to_numeric(pd.Series([row[key] for row in rows], index=index)), 15)
        for name, key in columns.items()
    })


# ── Sweden SE3: Elpriset just nu, eSett ──────────────────────────────────────


def se3_price(start: datetime, end: datetime) -> pd.Series:
    def day(value: date) -> pd.Series:
        rows = _get(f"{ELPRISET_BASE}/{value:%Y/%m-%d}_SE3.json").json()
        index = pd.to_datetime([row["time_start"] for row in rows], utc=True)
        prices = pd.Series([float(row["EUR_per_kWh"]) * 1000.0 for row in rows], index=index)
        first = rows[0]
        length = pd.Timestamp(first["time_end"]) - pd.Timestamp(first["time_start"])
        return _hourly(prices, int(length.total_seconds() // 60))

    first_day = _utc(start).astimezone(STOCKHOLM).date()
    last_day = _utc(end).astimezone(STOCKHOLM).date()
    days = [first_day + timedelta(days=i) for i in range((last_day - first_day).days + 1)]
    return _collect("SE3 price", [lambda d=d: day(d) for d in days])


def _esett(path: str, start: datetime, end: datetime, value: Callable[[dict[str, Any]], float]) -> pd.Series:
    def window(lower: datetime, upper: datetime) -> pd.Series:
        params = {
            "start": lower.strftime("%Y-%m-%dT%H:00:00.000Z"),
            "end": upper.strftime("%Y-%m-%dT%H:00:00.000Z"),
            "mba": SE3_AREA,
            "resolution": "hour",
        }
        rows = _get(f"{ESETT_BASE}/{path}/Aggregate", params).json()
        index = pd.to_datetime([row["timestampUTC"] for row in rows], utc=True)
        return pd.Series([value(row) for row in rows], index=index, dtype=float)

    return _collect(f"eSett {path}", [lambda w=w: window(*w) for w in _windows(start, end, 31)])


def se3_wind(start: datetime, end: datetime) -> pd.Series:
    return _esett("EXP16", start, end, lambda row: float(row["wind"]) + float(row.get("windOffshore") or 0.0))


def se3_solar(start: datetime, end: datetime) -> pd.Series:
    return _esett("EXP16", start, end, lambda row: float(row["solar"]))


def se3_demand(start: datetime, end: datetime) -> pd.Series:
    # eSett books consumption as a negative number.
    return _esett("EXP15", start, end, lambda row: abs(float(row["total"])))


# ── New York: NYISO ──────────────────────────────────────────────────────────


def _nyiso(folder: str, name: str, start: datetime, end: datetime, parse: Callable[[pd.DataFrame], pd.Series]) -> pd.Series:
    """Read whole months from the archive zips and recent days from daily files."""
    first = pd.Timestamp(_utc(start)).tz_convert(NEW_YORK).date()
    last = pd.Timestamp(_utc(end)).tz_convert(NEW_YORK).date()

    def month(stamp: date) -> pd.Series:
        payload = _get(f"{NYISO_BASE}/{folder}/{stamp:%Y%m%d}{name}_csv.zip").content
        frames = []
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            for entry in archive.namelist():
                if first <= datetime.strptime(entry[:8], "%Y%m%d").date() <= last:
                    frames.append(parse(pd.read_csv(archive.open(entry))))
        return pd.concat(frames) if frames else _empty()

    def day(stamp: date) -> pd.Series:
        text = _get(f"{NYISO_BASE}/{folder}/{stamp:%Y%m%d}{name}.csv").text
        return parse(pd.read_csv(io.StringIO(text)))

    days = [first + timedelta(days=i) for i in range((last - first).days + 1)]
    recent = days[-9:]
    months = sorted({d.replace(day=1) for d in days[:-9]})
    return _collect(
        f"NYISO {folder}",
        [lambda m=m: month(m) for m in months] + [lambda d=d: day(d) for d in recent],
    )


def _new_york_time(values: pd.Series) -> pd.DatetimeIndex:
    # In the autumn hour that happens twice, rows are in order, so the first
    # is summer time. The hour spring skips does not exist.
    stamps = pd.DatetimeIndex(pd.to_datetime(values))
    try:
        local = stamps.tz_localize(NEW_YORK, ambiguous="infer", nonexistent="NaT")
    except ValueError:
        local = stamps.tz_localize(NEW_YORK, ambiguous="NaT", nonexistent="NaT")
    return local.tz_convert("UTC")


def _dated(values: pd.Series, index: pd.DatetimeIndex) -> pd.Series:
    series = pd.Series(pd.to_numeric(values).to_numpy(dtype=float), index=index)
    return series[series.index.notna()]


def ny_price(start: datetime, end: datetime) -> pd.Series:
    def parse(frame: pd.DataFrame) -> pd.Series:
        zone = frame[frame["Name"] == "N.Y.C."]
        return _dated(zone["LBMP ($/MWHr)"], _new_york_time(zone["Time Stamp"]))

    return _nyiso("rtlbmp", "rtlbmp_zone", start, end, parse)


def ny_demand(start: datetime, end: datetime) -> pd.Series:
    """Load for the whole state, to match wind, which is published statewide."""

    def parse(frame: pd.DataFrame) -> pd.Series:
        zones = frame["Name"].nunique()
        grouped = frame.groupby(["Time Stamp", "Time Zone"], sort=False)["Integrated Load"]
        totals = grouped.sum()[grouped.count() == zones].reset_index()
        offset = totals["Time Zone"].map({"EST": 5, "EDT": 4})
        index = pd.DatetimeIndex(pd.to_datetime(totals["Time Stamp"]) + pd.to_timedelta(offset, unit="h")).tz_localize("UTC")
        return _dated(totals["Integrated Load"], index)

    return _nyiso("palIntegrated", "palIntegrated", start, end, parse)


def ny_wind(start: datetime, end: datetime) -> pd.Series:
    def parse(frame: pd.DataFrame) -> pd.Series:
        wind = frame[frame["Fuel Category"] == "Wind"]
        offset = wind["Time Zone"].map({"EST": 5, "EDT": 4})
        # Readings are stamped at the end of each five minutes, with odd extras.
        stamps = pd.to_datetime(wind["Time Stamp"]) + pd.to_timedelta(offset, unit="h") - pd.Timedelta(minutes=5)
        series = _dated(wind["Gen MW"], pd.DatetimeIndex(stamps).tz_localize("UTC"))
        grouped = series.groupby(series.index.floor("h"))
        return grouped.mean()[grouped.count() >= 10]

    return _nyiso("rtfuelmix", "rtfuelmix", start, end, parse)


# ── Weather: Open-Meteo ──────────────────────────────────────────────────────


def weather(latitude: float, longitude: float, start: datetime, end: datetime) -> pd.DataFrame:
    """Hourly temperature, wind speed and rain at one point in the market."""
    params: dict[str, Any] = {
        "latitude": latitude,
        "longitude": longitude,
        "hourly": "temperature_2m,wind_speed_10m,precipitation",
        "wind_speed_unit": "ms",
        "timezone": "UTC",
        "start_date": _utc(start).date().isoformat(),
        "end_date": _utc(end).date().isoformat(),
    }
    old = _utc(start) < datetime.now(timezone.utc) - timedelta(days=90)
    url = f"{OPENMETEO_ARCHIVE_BASE}/archive" if old else f"{OPENMETEO_BASE}/forecast"
    try:
        hourly = _get(url, params).json()["hourly"]
    except Exception as exc:  # noqa: BLE001
        logger.warning("Open-Meteo could not be read: %s", exc)
        return pd.DataFrame(columns=["temperature_c", "wind_speed", "precipitation"], dtype=float)
    frame = pd.DataFrame(
        {
            "temperature_c": hourly["temperature_2m"],
            "wind_speed": hourly["wind_speed_10m"],
            "precipitation": hourly["precipitation"],
        },
        index=pd.to_datetime(hourly["time"], utc=True),
    )
    return frame.astype(float).replace([np.inf, -np.inf], np.nan).dropna()


# ── Currency: European Central Bank ──────────────────────────────────────────


def ecb_rates() -> tuple[date, dict[str, float]]:
    """Units of each currency per euro, with the date they were published."""
    text = _get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml").text
    published = re.search(r"time='([\d-]+)'", text)
    rates = {code: float(rate) for code, rate in re.findall(r"currency='([A-Z]{3})' rate='([\d.]+)'", text)}
    if published is None or not {"GBP", "USD"} <= rates.keys():
        raise ValueError("the ECB file did not contain the expected rates")
    return date.fromisoformat(published.group(1)), rates


def ecb_daily_rates(whole_history: bool = False) -> pd.DataFrame:
    """Pounds and dollars per euro by date. The short file covers 90 days."""
    base = "https://www.ecb.europa.eu/stats/eurofxref"
    if whole_history:
        with zipfile.ZipFile(io.BytesIO(_get(f"{base}/eurofxref-hist.zip").content)) as archive:
            frame = pd.read_csv(archive.open(archive.namelist()[0]), index_col="Date")
        frame.index = pd.to_datetime(frame.index).date
        return frame[["GBP", "USD"]].apply(pd.to_numeric, errors="coerce").dropna().sort_index()
    text = _get(f"{base}/eurofxref-hist-90d.xml").text
    days: dict[date, dict[str, float]] = {}
    for stamp, body in re.findall(r'<Cube time="([\d-]+)">(.*?)</Cube>', text, flags=re.S):
        rates = dict(re.findall(r'currency="([A-Z]{3})" rate="([\d.]+)"', body))
        if {"GBP", "USD"} <= rates.keys():
            days[date.fromisoformat(stamp)] = {"GBP": float(rates["GBP"]), "USD": float(rates["USD"])}
    return pd.DataFrame.from_dict(days, orient="index", columns=["GBP", "USD"]).sort_index()
