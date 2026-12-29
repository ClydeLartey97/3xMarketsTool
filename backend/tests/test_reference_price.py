"""Very low and negative prices must not blow up £ figures."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import numpy as np
import pytest
from sqlalchemy import delete, select

from app.api.routes import _fallback_risk_assessment
from app.models import Market, PricePoint, RiskAssessmentLog
from app.schemas.domain import RiskAssessmentRequest
from app.services import risk_engine
from app.services.reference_price import reference_price
from app.services.risk_calibration import fill_matured_risk_assessment_logs
from app.services.risk_engine import RiskInputs, _build_decision_gate, assess_risk

CODE = "NORDPOOL_SE3"
POSITION = 100_000.0


def _set_prices(db, last: float, usual: float = 16.0) -> Market:
    """Two weeks around `usual` with a mild daily shape, ending on `last`."""
    market = db.scalar(select(Market).where(Market.code == CODE))
    template = db.scalar(select(PricePoint).where(PricePoint.market_id == market.id).limit(1))
    columns = {
        column.name: getattr(template, column.name)
        for column in PricePoint.__table__.columns
        if column.name not in {"id", "timestamp", "price_value"}
    }
    db.execute(delete(PricePoint).where(PricePoint.market_id == market.id))
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0, tzinfo=None)
    noise = np.random.default_rng(3).normal(0, 3, 400)
    for back in range(400):
        stamp = end - timedelta(hours=back)
        value = last if back == 0 else usual + 2 * np.sin(stamp.hour / 24 * 2 * np.pi) + noise[back]
        db.add(PricePoint(**columns, timestamp=stamp, price_value=float(value)))
    db.commit()
    return market


@pytest.fixture
def forecast_at(monkeypatch):
    def install(point: float) -> None:
        row = SimpleNamespace(
            point_estimate=point,
            lower_bound=point - 8,
            upper_bound=point + 8,
            feature_snapshot_json={},
            forecast_for_timestamp=datetime.now(timezone.utc) + timedelta(hours=24),
        )
        monkeypatch.setattr(risk_engine, "run_forecast_for_market", lambda *a, **k: ([row], {}))

    return install


def _assess(db, direction: str = "long", **overrides):
    inputs = dict(
        market_code=CODE,
        position_gbp=POSITION,
        horizon_hours=24,
        target_timestamp=None,
        direction=direction,
        random_seed=7,
        path_sample_size=200,
    )
    return assess_risk(db, RiskInputs(**{**inputs, **overrides}))


def test_reference_is_spot_in_the_usual_range_and_floored_below_it() -> None:
    usual = [40.0] * 336
    assert reference_price(35.0, usual) == 35.0
    assert reference_price(20.0, usual) == 20.0  # no jump at the threshold
    assert reference_price(19.9, usual) == 20.0
    assert reference_price(-30.0, usual) == 20.0
    # Older prices than two weeks don't count, and nothing divides by zero.
    assert reference_price(1.0, [500.0] * 100 + usual) == 20.0
    assert reference_price(0.0, []) == 1.0
    assert reference_price(-5.0, [-10.0] * 336) == 1.0


def test_near_zero_price_no_longer_reads_as_a_fortune(db_session, forecast_at) -> None:
    """The live case: 1.32/MWh against a forecast of 20.88 read as +£1.21m."""
    _set_prices(db_session, last=1.32)
    forecast_at(20.88)
    result = _assess(db_session)

    assert result["spot_price"] == 1.32
    assert result["reference_price"] == pytest.approx(8.0, rel=0.05)
    move_to_forecast = POSITION * (20.88 - 1.32) / result["reference_price"]
    assert result["likely_gbp"] == pytest.approx(move_to_forecast, rel=0.35)
    # The £ figure and the price it implies must agree.
    implied = result["spot_price"] + result["reference_price"] * result["likely_gbp"] / POSITION
    assert implied == pytest.approx(result["expected_price"], abs=0.05)
    assert result["decision_gate"]["action"] != "clear"
    assert any("far below its usual level" in reason for reason in result["decision_gate"]["reasons"])


def test_figures_are_continuous_through_zero(db_session, forecast_at) -> None:
    forecast_at(15.0)
    likely = []
    for spot in (0.5, 0.0, -0.5):
        _set_prices(db_session, last=spot)
        result = _assess(db_session)
        assert result["spot_price"] == spot  # shown as it is, not replaced
        assert min(map(min, result["price_paths"])) < 0  # power prices can go negative
        likely.append(result["likely_gbp"])
    assert max(likely) < min(likely) * 1.2


def test_mwh_positions_use_the_real_price_move(db_session, forecast_at) -> None:
    """An MWh position never divides by a price, so the reference must not leak in."""
    _set_prices(db_session, last=1.32)
    forecast_at(20.88)
    result = _assess(db_session, position_unit="MWh", position_mwh=100.0)
    move = result["expected_price"] - result["spot_price"]
    assert result["likely_gbp"] == pytest.approx(100.0 * move * result["fx_to_gbp"], rel=0.01)


def test_usual_prices_are_untouched(db_session, forecast_at) -> None:
    _set_prices(db_session, last=15.0)
    forecast_at(16.0)
    result = _assess(db_session)
    assert result["reference_price"] == result["spot_price"] == 15.0
    level = next(check for check in result["decision_gate"]["checks"] if check["label"] == "Price level")
    assert level["status"] == "pass"


def test_unusually_low_price_never_clears_the_gate() -> None:
    strong = dict(
        data_status="ready",
        calibration={"calibration_status": "honest", "sample_count": 50},
        edge=1.5,
        confidence=0.9,
        likely_gbp=15_000.0,
        risk_gbp=10_000.0,
        position_gbp=POSITION,
        prob_loss=0.2,
        tail_multiplier=1.0,
    )
    assert _build_decision_gate(**strong)["action"] == "clear"
    assert _build_decision_gate(**strong, price_unusually_low=True)["action"] == "watch"


def test_realised_pnl_uses_the_same_reference(db_session) -> None:
    market = _set_prices(db_session, last=20.0)
    points = list(
        db_session.scalars(
            select(PricePoint).where(PricePoint.market_id == market.id).order_by(PricePoint.timestamp.desc()).limit(25)
        )
    )
    points[24].price_value = 0.0  # a zero start used to be skipped for ever
    row = RiskAssessmentLog(
        timestamp=points[24].timestamp,
        market_id=market.id,
        position_gbp=POSITION,
        direction="long",
        horizon_hours=24,
        risk_gbp=1.0,
        likely_gbp=1.0,
        upside_gbp=1.0,
        kind="auto",
    )
    db_session.add(row)
    db_session.commit()

    fill_matured_risk_assessment_logs(db_session, market_id=market.id)
    db_session.refresh(row)
    assert row.realized_pnl_gbp == pytest.approx(POSITION * 20.0 / 8.0, rel=0.1)


def test_fallback_read_uses_the_same_reference(db_session) -> None:
    _set_prices(db_session, last=-2.0)
    payload = RiskAssessmentRequest(
        market_code=CODE, position_gbp=POSITION, horizon_hours=24, direction="long"
    )
    result = _fallback_risk_assessment(db_session, payload, reason="test")
    assert result.spot_price == -2.0
    assert result.reference_price == pytest.approx(8.0, rel=0.1)
    move = (result.forecast_price - result.spot_price) / result.reference_price
    assert result.likely_gbp == pytest.approx(POSITION * move, rel=0.01)
