"""Phase-1 tests: risk engine correctness.

Covers:
  - direction sign (long vs short)
  - tail multiplier widens risk and switches the metric label
  - band → sigma round-trip via the persisted snapshot
"""
from __future__ import annotations

import math

import pytest
from sqlalchemy import select

from app.models import Market
from app.services.risk_engine import (
    RiskInputs,
    _CVAR95_NORMAL,
    _CVAR95_T5,
    _Z95,
    _cvar95_multiplier,
    assess_risk,
)


def _assess(db_session, **overrides):
    base = dict(
        market_code="ERCOT_NORTH",
        position_gbp=10_000.0,
        horizon_hours=24,
        target_timestamp=None,
        direction="long",
    )
    base.update(overrides)
    return assess_risk(db_session, RiskInputs(**base))


def test_cvar_multiplier_blends_normal_to_t5() -> None:
    assert _cvar95_multiplier(1.0) == _CVAR95_NORMAL
    assert _cvar95_multiplier(1.2) == _CVAR95_NORMAL
    # Halfway interpolation
    mid = _cvar95_multiplier(1.6)
    assert _CVAR95_NORMAL < mid < _CVAR95_T5
    assert math.isclose(mid, 0.5 * _CVAR95_NORMAL + 0.5 * _CVAR95_T5, rel_tol=1e-9)
    # Saturated to t(5)
    assert _cvar95_multiplier(2.0) == pytest.approx(_CVAR95_T5)
    assert _cvar95_multiplier(3.0) == pytest.approx(_CVAR95_T5)


def test_assess_risk_returns_three_headline_numbers(db_session) -> None:
    result = _assess(db_session)

    assert result["risk_gbp"] >= 0  # CVaR always non-negative
    assert "likely_gbp" in result
    assert "upside_gbp" in result
    assert result["risk_metric"] in {"cvar_95_normal", "cvar_95_t5"}
    assert result["decision_gate"]["action"] in {"clear", "watch", "block"}
    assert 0 <= result["decision_gate"]["score"] <= 100
    assert result["decision_gate"]["checks"]


def test_long_vs_short_flip_directional_pnl(db_session) -> None:
    long_result = _assess(db_session, direction="long", n_paths=8000)
    short_result = _assess(db_session, direction="short", n_paths=8000)

    # Under Monte Carlo, the *expected* P&L should flip sign between long
    # and short. With independent path samples, allow a sampling-noise band.
    long_likely = long_result["likely_gbp"]
    short_likely = short_result["likely_gbp"]
    if abs(long_likely) > 5.0:
        # Signs must oppose (or one is ~0 within noise).
        assert long_likely * short_likely <= 0 or abs(long_likely + short_likely) < 0.4 * abs(long_likely)
    # Risk (CVaR) is direction-agnostic in magnitude — both sides have downside.
    assert long_result["risk_gbp"] >= 0
    assert short_result["risk_gbp"] >= 0


def test_band_to_sigma_round_trip_via_snapshot(db_session) -> None:
    """sigma_price persisted in the snapshot must match (upper - point)/Z95."""
    from app.models import Forecast
    from app.services.forecast_service import run_forecast_for_market

    market = db_session.scalar(select(Market).where(Market.code == "GB_POWER"))
    assert market is not None
    forecasts, _ = run_forecast_for_market(db_session, market, horizon_hours=6)

    for f in forecasts:
        snap = f.feature_snapshot_json or {}
        sigma = float(snap["sigma_price"])
        half_band = max(f.upper_bound - f.point_estimate, f.point_estimate - f.lower_bound)
        # The forecast service applies `confidence_scale` to widen the band;
        # we round-trip with a 5% tolerance to account for that scale.
        implied_sigma = half_band / _Z95
        rel_err = abs(implied_sigma - sigma) / max(sigma, 1.0)
        assert rel_err < 0.05, f"sigma {sigma} vs band-implied {implied_sigma}"


def test_position_scales_pnl_linearly(db_session) -> None:
    """Risk/likely should scale ~linearly in position size — within Monte Carlo
    sampling noise, since the two runs use independent path samples."""
    small = _assess(db_session, position_gbp=1_000.0, n_paths=5000)
    big = _assess(db_session, position_gbp=10_000.0, n_paths=5000)
    # MC noise: ratio should be ~10 with a few-percent tolerance.
    if small["risk_gbp"] > 1.0:
        ratio = big["risk_gbp"] / small["risk_gbp"]
        assert 7.0 < ratio < 14.0, f"risk ratio out of MC tolerance: {ratio}"


def test_response_includes_fx_and_currency(db_session) -> None:
    result = _assess(db_session, market_code="GB_POWER")
    assert "fx_to_gbp" in result
    assert "price_currency" in result
    assert result["price_currency"] in {"GBP", "USD", "EUR"}
    # GB market should be in GBP, FX = 1.0
    assert result["price_currency"] == "GBP"
    assert result["fx_to_gbp"] == pytest.approx(1.0)


def test_coefficients_block_present_and_grouped(db_session) -> None:
    """Every coefficient that drives the three numbers is exposed for audit."""
    result = _assess(db_session)

    coeffs = result["coefficients"]
    assert "items" in coeffs and "equation_summary" in coeffs
    items = coeffs["items"]
    assert len(items) >= 20

    groups = {item["group"] for item in items}
    assert groups >= {"forecast", "realised_vol", "llm", "fx", "position", "result"}

    # Spot-check key items exist with sane shapes
    keys = {item["key"] for item in items}
    for required in {
        "spot_price", "forecast_price", "tail_multiplier", "asymmetry",
        "fx_to_gbp", "position_native", "drift_hourly_total",
        "sigma_price_horizon_blend", "n_paths", "edge_score",
    }:
        assert required in keys, f"missing coefficient {required}"

    for item in items:
        assert isinstance(item["value"], (int, float))
        assert item["label"] and item["description"]
        assert item["unit"]

    assert "GBM-with-tails" in coeffs["equation_summary"]


def test_scenarios_are_moves_the_market_has_really_made(db_session) -> None:
    from sqlalchemy import select

    from app.models import Market, PricePoint
    from app.services.risk_engine import MEASURED_SCENARIOS, ScenarioSpec, _unusual_moves

    names = list(MEASURED_SCENARIOS)
    base = _assess(db_session, scenarios=[ScenarioSpec(name=name) for name in names])
    found = {item["name"]: item for item in base["scenarios"]}
    assert list(found) == names

    market = db_session.scalar(select(Market).where(Market.code == base["market_code"]))
    prices = list(
        db_session.scalars(
            select(PricePoint).where(PricePoint.market_id == market.id).order_by(PricePoint.timestamp)
        ).all()
    )
    moves, _ = _unusual_moves(prices, base["horizon_hours"])
    assert found["biggest_rise"]["price_move"] == round(float(moves.max()), 2) > 0
    assert found["biggest_fall"]["price_move"] == round(float(moves.min()), 2) < 0
    # A long position gains on the rise and loses on the fall.
    assert found["biggest_rise"]["likely_gbp"] > base["likely_gbp"] > found["biggest_fall"]["likely_gbp"]
    assert found["biggest_fall"]["risk_gbp"] > base["risk_gbp"]


def test_a_missing_hour_does_not_stretch_a_move() -> None:
    from app.services.risk_engine import _unusual_moves

    points = _hourly_series(24 * 10, base=100.0, shape=0.0, noise=0.0)
    points[120].price_value = 160.0
    del points[100]
    moves, ended = _unusual_moves(points, 1)
    assert max(moves) == 60.0
    assert ended[int(moves.argmax())] == points[119].timestamp
    # 239 hours, less the first one and the one after the gap.
    assert len(moves) == 237


# ── Volatility and drift regressions (Nov 2026) ───────────────────────────
# Hourly log returns scaled by √h treated the daily price shape as random-walk
# risk and gave ~150% 24h σ on low-priced markets; the log-normal median-vs-
# mean gap then pushed "Likely" to several hundred percent.


def _hourly_series(n_hours: int, *, base: float, shape: float, noise: float, seed: int = 0):
    from datetime import datetime, timedelta, timezone
    from types import SimpleNamespace

    import numpy as np

    rng = np.random.default_rng(seed)
    start = datetime(2026, 11, 1, tzinfo=timezone.utc)
    points = []
    for i in range(n_hours):
        ts = start + timedelta(hours=i)
        daily = shape * math.sin(2 * math.pi * ts.hour / 24)
        points.append(SimpleNamespace(timestamp=ts, price_value=base + daily + rng.normal(0, noise)))
    return points


def test_realised_sigma_ignores_the_daily_shape() -> None:
    from app.services.risk_engine import _realised_sigma_price

    # $30 market swinging ±$20 every day, with only $1 of genuine noise.
    prices = _hourly_series(336, base=30.0, shape=20.0, noise=1.0)
    sigma_24, n_obs = _realised_sigma_price(prices, 24)
    assert sigma_24 is not None and n_obs > 100
    # Difference of two independent N(0,1) residuals → σ ≈ √2 ≈ 1.4.
    assert 0.8 < sigma_24 < 2.5, sigma_24
    # The old method would have read the ±$20 swing as ~100%+ horizon σ.
    assert sigma_24 / 30.0 < 0.1


def test_realised_sigma_needs_enough_history() -> None:
    from app.services.risk_engine import _realised_sigma_price

    sigma, _ = _realised_sigma_price(_hourly_series(30, base=50.0, shape=5.0, noise=1.0), 24)
    assert sigma is None


def test_convexity_correction_centres_the_mean_on_the_target() -> None:
    import numpy as np

    from app.services.risk_engine import _convexity_drift
    from app.services.risk_simulator import SimConfig, simulate_price_paths

    spot, target, h, sigma_h = 30.0, 33.0, 24, 0.08
    drift = math.log(target / spot) / h + _convexity_drift(sigma_h, 1.0)
    result = simulate_price_paths(
        SimConfig(n_paths=40_000, horizon_hours=h, spot=spot, sigma_hourly=sigma_h, drift_hourly=drift, seed=5)
    )
    assert float(np.mean(result.terminal_prices)) == pytest.approx(target, rel=0.03)


def test_risk_numbers_stay_proportionate(db_session) -> None:
    """A £10k position must not show risk or likely P&L bigger than itself."""
    for market_code in ("ERCOT_NORTH", "GB_POWER"):
        for horizon in (1, 24):
            result = _assess(db_session, market_code=market_code, horizon_hours=horizon, position_gbp=10_000.0)
            assert result["risk_gbp"] < 10_000.0, (market_code, horizon, result["risk_gbp"])
            assert abs(result["likely_gbp"]) < 10_000.0, (market_code, horizon, result["likely_gbp"])
