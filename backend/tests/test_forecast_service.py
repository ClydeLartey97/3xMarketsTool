from datetime import timedelta

import pytest
from sqlalchemy import select

from app.models import Forecast, Market, PricePoint
from app.services import forecast_service
from app.services.forecast_service import invalidate_forecast_cache, run_forecast_for_market


def test_run_forecast_for_market(db_session) -> None:
    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    assert market is not None

    forecasts, metrics = run_forecast_for_market(db_session, market, horizon_hours=12)

    assert len(forecasts) == 12
    assert all(f.lower_bound <= f.point_estimate <= f.upper_bound for f in forecasts)
    assert metrics["mae"] >= 0
    assert metrics["rmse"] >= 0


def test_forecasts_differ_across_markets(db_session) -> None:
    ercot = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    gb = db_session.scalar(select(Market).where(Market.code == "GB_POWER"))
    assert ercot is not None
    assert gb is not None

    ercot_forecasts, _ = run_forecast_for_market(db_session, ercot, horizon_hours=24)
    gb_forecasts, _ = run_forecast_for_market(db_session, gb, horizon_hours=24)

    ercot_curve = [round(item.point_estimate, 2) for item in ercot_forecasts]
    gb_curve = [round(item.point_estimate, 2) for item in gb_forecasts]
    assert ercot_curve != gb_curve


def test_forecast_cache_respects_requested_horizon(db_session) -> None:
    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    assert market is not None

    short_forecasts, _ = run_forecast_for_market(db_session, market, horizon_hours=12)
    longer_forecasts, _ = run_forecast_for_market(db_session, market, horizon_hours=24)
    repeated_short, _ = run_forecast_for_market(db_session, market, horizon_hours=12)

    assert len(short_forecasts) == 12
    assert len(longer_forecasts) == 24
    assert len(repeated_short) == 12


def test_saved_curve_is_used_only_if_it_reaches_the_horizon(db_session, monkeypatch: pytest.MonkeyPatch) -> None:
    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    run_forecast_for_market(db_session, market, horizon_hours=12)
    invalidate_forecast_cache(market.code)

    def fail_rebuild(*args, **kwargs):
        raise RuntimeError("forecast rebuild unavailable")

    monkeypatch.setattr(forecast_service, "_build_forecast_for_market", fail_rebuild)

    saved, _ = run_forecast_for_market(db_session, market, horizon_hours=48)
    assert len(saved) == 48
    with pytest.raises(RuntimeError):
        run_forecast_for_market(db_session, market, horizon_hours=72)


def test_unmeasured_scores_are_left_out(db_session) -> None:
    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    forecasts, _ = run_forecast_for_market(db_session, market, horizon_hours=12)
    forecasts[0].feature_snapshot_json = {
        **forecasts[0].feature_snapshot_json,
        "model_mae": float("nan"),
        "model_rmse": 4.5,
        "model_directional_accuracy": None,
        "model_spike_precision": float("-inf"),
    }
    db_session.commit()
    invalidate_forecast_cache(market.code)

    _, metrics = run_forecast_for_market(db_session, market, horizon_hours=12)

    assert metrics == {"rmse": 4.5}


def test_no_forecast_without_published_prices(db_session) -> None:
    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    for point in db_session.scalars(select(PricePoint).where(PricePoint.market_id == market.id)).all():
        point.source = "computed-fundamentals"
    db_session.commit()

    forecasts, metrics = run_forecast_for_market(db_session, market, horizon_hours=24)

    assert forecasts == []
    assert metrics == {}


def test_cached_forecasts_survive_a_closed_session(db_session) -> None:
    """The process-wide forecast cache outlives the request that filled it.

    Its ORM objects used to stay bound to that request's session, so the next
    request touching them raised "not bound to a Session" and the risk
    endpoint failed.
    """
    from sqlalchemy import select

    from app.models import Market
    from app.services.forecast_service import run_forecast_for_market

    market = db_session.scalar(select(Market).where(Market.code == "GB_POWER"))
    first, _ = run_forecast_for_market(db_session, market, horizon_hours=24)
    assert first
    db_session.commit()
    db_session.expunge_all()  # what closing the request's session does

    market = db_session.scalar(select(Market).where(Market.code == "GB_POWER"))
    second, _ = run_forecast_for_market(db_session, market, horizon_hours=24)
    assert second
    # Attribute access must work on the returned objects.
    assert all(f.point_estimate is not None and f.forecast_for_timestamp for f in second)
