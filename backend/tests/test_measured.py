"""The measurements, checked on made-up series whose answer is known."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest
from sqlalchemy import select

from app.measured import daily, gb_grid, hedges, outages, refresh, store, wind
from app.models import Market, OutageNotice, PricePoint

UTC = timezone.utc
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)


def _days(count: int) -> pd.Index:
    return pd.Index([date(2025, 9, 1) + timedelta(days=i) for i in range(count)])


def _walk(rng: np.random.Generator, count: int, size: float) -> np.ndarray:
    return 100 + np.cumsum(rng.normal(0, size, count))


# ── Days ─────────────────────────────────────────────────────────────────────


def test_a_day_with_an_hour_missing_is_left_out() -> None:
    hours = pd.date_range("2026-06-01T22:00Z", periods=72, freq="h")  # three days in Berlin
    series = pd.Series(10.0, index=hours).drop(hours[30])
    assert list(daily.whole_days(series).index) == [date(2026, 6, 2), date(2026, 6, 4)]


def test_days_when_the_clocks_change_have_23_or_25_hours() -> None:
    assert daily.hours_in(date(2026, 3, 29)) == 23
    assert daily.hours_in(date(2026, 10, 25)) == 25
    hours = pd.date_range("2026-10-24T22:00Z", periods=25, freq="h")
    assert list(daily.whole_days(pd.Series(1.0, index=hours)).index) == [date(2026, 10, 25)]


def test_new_readings_win_but_a_gap_does_not_erase() -> None:
    old = pd.DataFrame({"price:A": [1.0, 2.0]}, index=_days(2))
    new = pd.DataFrame({"price:A": [np.nan, 5.0, 6.0]}, index=_days(3))
    assert daily.combine(old, new)["price:A"].tolist() == [1.0, 5.0, 6.0]


def test_daily_history_survives_saving() -> None:
    frame = pd.DataFrame({"price:A": [1.25, np.nan], "eur:GBP": [0.86123, 0.86]}, index=_days(2))
    pd.testing.assert_frame_equal(daily.from_payload(daily.to_payload(frame)), frame, check_names=False)


# ── Hedges ───────────────────────────────────────────────────────────────────


def _price_frame(count: int = 460) -> pd.DataFrame:
    """France moves 0.5 for each 1.0 in Germany, plus noise. Nothing else is linked."""
    rng = np.random.default_rng(1)
    german = _walk(rng, count, 10)
    frame = pd.DataFrame(index=_days(count))
    frame["price:EPEX_DE"] = german
    frame["price:EPEX_FR"] = 50 + 0.5 * german + rng.normal(0, 1, count)
    for code in ("GB_POWER", "NORDPOOL_SE3", "NYISO_ZONE_J"):
        frame[f"price:{code}"] = _walk(rng, count, 10)
    frame["eur:GBP"], frame["eur:USD"] = 0.85, 1.1
    return frame


def test_a_linked_market_is_a_useful_hedge_and_an_unlinked_one_is_not() -> None:
    result = hedges.measure_hedges(_price_frame())["markets"]
    french = {item["market_code"]: item for item in result["EPEX_FR"]}
    assert french["EPEX_DE"]["ratio"] == pytest.approx(0.5, abs=0.03)
    assert french["EPEX_DE"]["cut"] > 0.6
    assert french["EPEX_DE"]["useful"] is True
    assert french["EPEX_DE"]["cut_low"] < french["EPEX_DE"]["cut"] < french["EPEX_DE"]["cut_high"]
    assert not any(item["useful"] for item in result["NYISO_ZONE_J"])


def test_hedge_ratio_is_judged_only_on_days_it_has_not_seen() -> None:
    frame = _price_frame()
    before = {i["market_code"]: i for i in hedges.measure_hedges(frame.iloc[:-1])["markets"]["EPEX_FR"]}["EPEX_DE"]
    # A last day that breaks the link must count against the hedge in full.
    frame.iloc[-1, frame.columns.get_loc("price:EPEX_FR")] += 500
    after = {i["market_code"]: i for i in hedges.measure_hedges(frame)["markets"]["EPEX_FR"]}["EPEX_DE"]
    assert after["cut"] < before["cut"] / 4


def test_hedges_compare_prices_in_euros() -> None:
    frame = _price_frame()
    frame["price:GB_POWER"] = frame["price:EPEX_DE"] * 0.85  # the same price in pounds
    partner = hedges.measure_hedges(frame)["markets"]["GB_POWER"][0]
    assert partner["market_code"] == "EPEX_DE"
    assert partner["ratio"] == pytest.approx(1.0, abs=0.01)


def test_too_few_days_gives_no_hedge() -> None:
    assert hedges.measure_hedges(_price_frame(200))["markets"]["EPEX_DE"] == []


# ── Wind ─────────────────────────────────────────────────────────────────────


def _wind_frame() -> pd.DataFrame:
    rng = np.random.default_rng(2)
    megawatts = 20_000 + rng.normal(0, 5_000, 460)
    frame = pd.DataFrame(index=_days(460))
    for code in wind.MARKETS:
        frame[f"wind:{code}"] = megawatts
        frame[f"price:{code}"] = 200 - 4 * megawatts / 1000 + rng.normal(0, 2, 460)
    return frame


def _forecast(days: dict[date, float]) -> pd.Series:
    parts = [
        pd.Series(level, index=pd.date_range(daily.midnight(day), periods=daily.hours_in(day), freq="h"))
        for day, level in days.items()
    ]
    return pd.concat(parts) if parts else pd.Series(dtype=float, index=pd.DatetimeIndex([], tz="UTC"))


def test_wind_effect_and_what_the_forecast_implies() -> None:
    today = NOW.date()
    upcoming = _forecast({today: 20_000, today + timedelta(days=1): 26_000})
    result = wind.measure_wind(_wind_frame(), NOW, lambda market, now: upcoming)["markets"]["GB_POWER"]
    assert result["per_gw"] == pytest.approx(-4, abs=0.2)
    assert result["error_cut"] > 0.6
    assert result["big_days_right"] > 0.95
    assert result["next"]["day"] == "2026-12-21"
    assert result["next"]["change_gw"] == 6.0
    assert result["next"]["expected_price_change"] == pytest.approx(6 * result["per_gw"], abs=0.01)
    assert result["next"]["published_price_change"] is None


def test_no_wind_forecast_leaves_a_gap() -> None:
    def down(market: str, now: datetime) -> pd.Series:
        raise RuntimeError("no answer")

    for forecast in (down, lambda market, now: _forecast({})):
        result = wind.measure_wind(_wind_frame(), NOW, forecast)["markets"]["EPEX_DE"]
        assert result["next"] is None
        assert result["per_gw"] is not None


# ── Outages ──────────────────────────────────────────────────────────────────


def _case(**values) -> SimpleNamespace:
    published = values.pop("published_at", datetime(2026, 6, 1, 9, 30, tzinfo=UTC))
    return SimpleNamespace(**{
        "company_id": "A", "company": "Alpha Power", "unit": "A-1", "fuel": "Fossil Gas", "first_mw": 500.0,
        "published_at": published, "start_time": published, "first_end": published + timedelta(hours=10),
        "end_time": published + timedelta(hours=10), "from_first": True, "status": "Inactive",
        "price_before": 50.0, "price_after": 60.0, "usual_change": 4.0, **values,
    })


def test_price_move_uses_whole_hours_and_the_usual_change_at_that_time() -> None:
    published = datetime(2026, 6, 1, 9, 30, tzinfo=UTC)
    start = datetime(2026, 4, 20, tzinfo=UTC)
    # Prices rise by 3 every hour of the day, so 12 over four hours is usual.
    prices = {start + timedelta(hours=i): 3.0 * ((start + timedelta(hours=i)).hour) for i in range(24 * 60)}
    prices[datetime(2026, 6, 1, 12, tzinfo=UTC)] = 100.0
    move = outages.price_move(published, prices)
    assert move == {"price_before": 24.0, "price_after": 100.0, "usual_change": 12.0}


def test_price_move_is_blank_without_prices_or_enough_past_days() -> None:
    move = outages.price_move(datetime(2026, 6, 1, 9, 30, tzinfo=UTC), {datetime(2026, 6, 1, 8, tzinfo=UTC): 5.0})
    assert move == {"price_before": 5.0, "price_after": None, "usual_change": None}


def test_price_effect_needs_enough_cases_and_says_when_it_is_clear() -> None:
    rng = np.random.default_rng(3)
    start = datetime(2026, 1, 1, 9, tzinfo=UTC)
    rows = [
        _case(published_at=start + timedelta(days=i), price_after=54.0 + extra)
        for i, extra in enumerate(10 + rng.normal(0, 5, 80))
    ]
    rows += [_case(first_mw=150.0, published_at=start + timedelta(days=i)) for i in range(49)]
    (band,) = outages.measure_effects(rows)
    assert (band["from_mw"], band["to_mw"], band["outages"]) == (400, 700, 80)
    assert band["average"] == pytest.approx(10, abs=1.5)
    assert band["low"] < band["average"] < band["high"]
    assert band["clear"] is True


def test_dismissed_and_long_announced_outages_are_not_counted() -> None:
    rows = [_case(status="Dismissed"), _case(start_time=datetime(2026, 7, 1, tzinfo=UTC))] * 60
    assert outages.measure_effects(rows) == []


def test_company_record_counts_late_returns() -> None:
    published = datetime(2026, 6, 1, 9, tzinfo=UTC)
    on_time = [_case(published_at=published, end_time=published + timedelta(hours=h)) for h in [5] * 10 + [11] * 5]
    late = [_case(published_at=published, end_time=published + timedelta(hours=h)) for h in [13, 15, 17, 19, 21]]
    small = [_case(company="Beta Power") for _ in range(19)]
    unfinished = [_case(end_time=NOW + timedelta(days=1)) for _ in range(30)]
    later_only = [_case(from_first=False) for _ in range(30)]
    record = outages.measure_companies(on_time + late + small + unfinished + later_only, NOW)
    assert record["companies"] == [
        {"company": "Alpha Power", "outages": 20, "on_time": 0.75, "typical_delay_hours": 7.0}
    ]
    assert record["companies_seen"] == 2
    assert record["outages"] == 39


def _notice(**values) -> dict:
    return {
        "id": 1, "mrid": "N-1", "revisionNumber": 1, "publishTime": "2026-12-20T02:10:00Z",
        "eventType": "Production unavailability", "unavailabilityType": "Unplanned", "eventStatus": "Active",
        "participantId": "ALPHA", "assetId": "T_ALPH-1", "affectedUnit": "ALPH-1", "fuelType": "Fossil Gas",
        "normalCapacity": 400, "unavailableCapacity": 400, "eventStartTime": "2026-12-20T02:00:00Z",
        "eventEndTime": "2026-12-20T20:00:00Z", **values,
    }


def test_outages_are_read_stored_and_updated(db_session, monkeypatch: pytest.MonkeyPatch) -> None:
    notices = [
        _notice(),
        _notice(id=2, revisionNumber=2, eventEndTime="2026-12-21T20:00:00Z"),
        # A closed station, a planned outage and one on the demand side.
        _notice(id=3, mrid="N-3", assetId="OLD", affectedUnit="OLD-1", eventEndTime="2050-12-31T00:00:00Z"),
        _notice(id=4, mrid="N-4", affectedUnit="PLAN-1", unavailabilityType="Planned"),
        _notice(id=5, mrid="N-5", affectedUnit="LOAD-1", eventType="Consumption unavailability"),
        _notice(id=8, mrid="N-8", affectedUnit="TINY-1", unavailableCapacity=0.4),
        {"id": 6, "mrid": "N-6", "revisionNumber": 1, "eventType": "Other"},
    ]
    monkeypatch.setattr(outages, "list_published", lambda start, end: notices)
    monkeypatch.setattr(outages, "list_under_way", lambda now: notices[1:])

    def read_notices(ids) -> list[dict]:
        wanted = set(ids)
        return [notice for notice in notices if notice["id"] in wanted]

    monkeypatch.setattr(outages, "read_notices", read_notices)
    monkeypatch.setattr(outages, "read_units", lambda: {"T_ALPH-1": {"station": "Alpha", "company": "Alpha Power"}})
    monkeypatch.setattr(outages, "read_bundle", lambda: (NOW - timedelta(hours=20), []))

    payload = outages.refresh_outages(db_session, NOW)
    row = db_session.get(OutageNotice, "N-1")
    assert row.company == "Alpha Power"
    assert row.first_end.replace(tzinfo=UTC) == datetime(2026, 12, 20, 20, tzinfo=UTC)
    assert row.end_time.replace(tzinfo=UTC) == datetime(2026, 12, 21, 20, tzinfo=UTC)
    assert {item["unit"] for item in payload["under_way"]} == {"ALPH-1", "PLAN-1"}
    assert payload["under_way_count"] == 2
    assert payload["under_way_mw"] == 800
    assert payload["effects"] == []

    notices.append(_notice(id=7, revisionNumber=3, eventStatus="Dismissed"))
    outages.refresh_outages(db_session, NOW + timedelta(hours=3))
    db_session.expire_all()
    assert db_session.get(OutageNotice, "N-1").status == "Dismissed"


def test_outage_prices_come_only_from_published_rows(db_session) -> None:
    market_id = db_session.scalar(select(Market.id).where(Market.code == "GB_POWER"))
    stamp = datetime(2020, 1, 1, tzinfo=UTC)
    db_session.add(PricePoint(market_id=market_id, timestamp=stamp, price_value=1.0, currency="GBP", source="generated"))
    db_session.commit()
    assert stamp not in outages._gb_prices(db_session, market_id, stamp)


def test_the_outage_download_can_be_read_back(tmp_path) -> None:
    row = {**vars(_case(first_end=None, price_after=None)), "mrid": "N-1"}
    path = tmp_path / "outages.csv.gz"
    outages.write_bundle(NOW, [row], path)
    assert outages.read_bundle(path) == (NOW, [row])


# ── GB grid ──────────────────────────────────────────────────────────────────


def test_boundary_times_are_turned_into_utc_and_gaps_stay_gaps() -> None:
    def record(code: str, stamp: str, flow: object, limit: object = 100) -> dict:
        return {"Constraint Group": code, "Date_ Time GMT_BST": stamp, "Flow_MW": flow, "Limit_MW": limit}

    times, boundaries = gb_grid.shape_boundaries([
        record("SCOTEX", "2026-07-01T00:00:00", "50"),
        record("SCOTEX", "2026-07-01T00:30:00", "60"),
        record("NEW_ONE", "2026-07-01T00:30:00", 5),
        record("NEW_ONE", "2026-07-01T00:00:00", "NULL"),
        record("NO_LIMIT", "2026-07-01T00:00:00", 5, 0),
    ])
    assert times == ["2026-06-30T23:00:00Z", "2026-06-30T23:30:00Z"]
    assert boundaries == [
        {"code": "NEW_ONE", "area": None, "flow_mw": [None, 5.0], "limit_mw": [None, 100.0]},
        {"code": "SCOTEX", "area": "Scotland to England", "flow_mw": [50.0, 60.0], "limit_mw": [100.0, 100.0]},
    ]


def test_cables_use_the_newest_reading_and_printed_capacity() -> None:
    def record(name: str, at: str, flow: float | None) -> dict:
        return {"interconnectorName": name, "startTime": at, "generation": flow}

    links = gb_grid.shape_links([
        record("France(IFA)", "2026-12-20T10:00:00Z", 100),
        record("France(IFA)", "2026-12-20T10:30:00Z", -1500),
        record("France(IFA)", "2026-12-20T11:00:00Z", None),
        record("A new cable", "2026-12-20T10:30:00Z", 20),
    ])
    assert [(link["name"], link["country"], link["flow_mw"], link["capacity_mw"]) for link in links] == [
        ("IFA", "France", -1500, 2000),
        ("A new cable", None, 20, None),
    ]


@pytest.fixture
def grid_reader(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(gb_grid, "_retry_at", None)
    calls = []

    def read(now: datetime) -> dict:
        calls.append(now)
        if len(calls) > 1:
            raise RuntimeError("no answer")
        return {"times": [], "boundaries": [], "links": []}

    monkeypatch.setattr(gb_grid, "read_grid", read)
    return calls


def test_grid_keeps_the_last_copy_and_its_time_when_the_source_is_down(db_session, grid_reader) -> None:
    payload, first_read = gb_grid.current_grid(db_session)
    assert gb_grid.current_grid(db_session)[1] == first_read
    assert len(grid_reader) == 1  # still fresh
    old = datetime.now(UTC) - timedelta(hours=2)
    store.write(db_session, gb_grid.NAME, payload, old)
    assert gb_grid.current_grid(db_session) == (payload, old)
    assert gb_grid.current_grid(db_session) == (payload, old)
    assert len(grid_reader) == 2  # waits before trying again


# ── Refresh and endpoints ────────────────────────────────────────────────────


def test_one_failing_part_does_not_stop_the_others(db_session, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(db, now):
        raise RuntimeError("no answer")

    monkeypatch.setattr(refresh, "_from_daily_history", fail)
    monkeypatch.setattr(refresh.outages, "refresh_outages", fail)
    monkeypatch.setattr(refresh.gb_grid, "refresh_grid", lambda db, now: store.write(db, "gb_grid", {"links": []}, now))
    assert refresh.refresh_measurements(db_session, NOW) == ["hedges and wind", "outages"]
    assert store.read(db_session, "gb_grid") == ({"links": []}, NOW)


@pytest.mark.parametrize("path", ["hedges", "wind", "outages"])
def test_measurements_say_when_they_are_not_ready(client, path: str) -> None:
    response = client.get(f"/api/measured/{path}")
    assert response.status_code == 404
    assert "Not worked out yet" in response.json()["detail"]


def test_measurement_endpoints(client, db_session) -> None:
    partner = {"market_code": "EPEX_FR", "ratio": 0.8}
    store.write(db_session, "hedges", {"window_days": 90, "markets": {"EPEX_DE": [partner]}}, NOW)
    store.write(db_session, "gb_grid", {"links": []})
    body = client.get("/api/measured/hedges").json()
    assert body["markets"]["EPEX_DE"] == [{**partner, "market_name": "EPEX France Day-Ahead"}]
    assert body["computed_at"].startswith("2026-12-20T12:00:00")
    assert client.get("/api/grid/gb").json()["links"] == []


def test_measurements_need_a_login(anon_client) -> None:
    for path in ("measured/hedges", "measured/wind", "measured/outages", "grid/gb", "news/feeds"):
        assert anon_client.get(f"/api/{path}").status_code == 401


def test_news_feeds_are_labelled_not_scored(client) -> None:
    feeds = client.get("/api/news/feeds").json()
    assert {feed["kind"] for feed in feeds} == {"Government agency", "National laboratory", "Trade press"}
    assert all(set(feed) == {"name", "url", "kind", "articles", "newest"} for feed in feeds)
