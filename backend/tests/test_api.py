from sqlalchemy import func, select

from app.models import Forecast, Market, RiskAssessmentLog


def test_health(client) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_dashboard_endpoint(client) -> None:
    response = client.get("/api/dashboard/ERCOT_NORTH")
    assert response.status_code == 200
    body = response.json()
    assert body["market"]["code"] == "ERCOT_NORTH"
    assert len(body["recent_prices"]) > 0
    assert len(body["recent_news"]) > 0
    assert len(body["tracked_sources"]) >= 20
    assert "avg_price_24h" in body["key_metrics"]
    assert "backtest_rmse_model" in body["key_metrics"]


def test_dashboard_summary_sanitizes_non_finite_forecasts(client, db_session) -> None:
    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    assert market is not None
    forecast = db_session.scalar(
        select(Forecast)
        .where(Forecast.market_id == market.id)
        .order_by(Forecast.forecast_for_timestamp.asc())
        .limit(1)
    )
    assert forecast is not None
    forecast.feature_snapshot_json = {
        **(forecast.feature_snapshot_json or {}),
        "model_mae": float("nan"),
    }
    db_session.commit()

    response = client.get("/api/dashboard/ERCOT_NORTH/summary")

    assert response.status_code == 200
    body = response.json()
    assert body["forecasts"][0]["feature_snapshot_json"]["model_mae"] == 0.0
    assert body["key_metrics"]["model_mae"] == 0.0


def test_latest_backtest_endpoint_returns_seeded_report_fixture(client, db_session, tmp_path, monkeypatch) -> None:
    from app.services import backtest_reports

    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    assert market is not None
    report_path = tmp_path / "backtest_ERCOT_NORTH_20260510_0100.json"
    report_path.write_text(
        """
        {
          "market_code": "ERCOT_NORTH",
          "metrics": {"rmse": 12.3},
          "vs_baselines": {"persistence_24h": {"rmse": 20.0}},
          "calibration": {"well_calibrated": true, "shares": [0.1]}
        }
        """
    )
    monkeypatch.setattr(backtest_reports, "REPORTS_DIR", tmp_path)

    response = client.get(f"/api/markets/{market.id}/backtest/latest")

    assert response.status_code == 200
    body = response.json()
    assert body["market_code"] == "ERCOT_NORTH"
    assert body["metrics"]["rmse"] == 12.3


def test_ingest_article(client) -> None:
    response = client.post(
        "/api/articles/ingest",
        json={
            "title": "Transmission outage creates local constraint in Houston",
            "body": "A transmission outage is expected to constrain imports and lift local power prices.",
            "source_name": "Ops Note",
            "source_url": "https://example.com/outage",
            "published_at": "2026-03-16T10:00:00Z",
            "market_code": "ERCOT_HOUSTON",
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["event_type"] == "transmission_outage"
    assert body["source_name"] == "Ops Note"
    assert body["source_url"] == "https://example.com/outage"


def test_risk_assessment_endpoint(client, db_session) -> None:
    response = client.post(
        "/api/risk-assessment",
        json={
            "market_code": "ERCOT_NORTH",
            "position_gbp": 10000,
            "horizon_hours": 24,
            "direction": "long",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["market_code"] == "ERCOT_NORTH"
    assert body["risk_gbp"] >= 0
    assert body["scorer_provider"] in {"heuristic", "gemini"}
    logged = db_session.scalar(select(RiskAssessmentLog).order_by(RiskAssessmentLog.id.desc()))
    assert logged is not None
    assert logged.market_id is not None
    assert logged.risk_gbp == body["risk_gbp"]


def test_preview_risk_assessment_endpoint_does_not_log(client, db_session) -> None:
    before = db_session.scalar(select(func.count()).select_from(RiskAssessmentLog))
    response = client.post(
        "/api/risk-assessment",
        json={
            "market_code": "ERCOT_NORTH",
            "position_gbp": 10000,
            "horizon_hours": 24,
            "direction": "long",
            "n_paths": 500,
            "preview": True,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["market_code"] == "ERCOT_NORTH"
    assert body["n_paths"] == 500
    after = db_session.scalar(select(func.count()).select_from(RiskAssessmentLog))
    assert after == before


def test_risk_assessment_endpoint_degrades_when_engine_fails(client, monkeypatch) -> None:
    from app.services import risk_engine

    def fail_assessment(*args, **kwargs):
        raise RuntimeError("simulator unavailable")

    monkeypatch.setattr(risk_engine, "assess_risk", fail_assessment)

    response = client.post(
        "/api/risk-assessment",
        json={
            "market_code": "ERCOT_NORTH",
            "position_gbp": 10000,
            "horizon_hours": 24,
            "direction": "long",
            "n_paths": 500,
            "preview": True,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["market_code"] == "ERCOT_NORTH"
    assert body["risk_metric"] == "fast_stored_forecast"
    assert body["risk_gbp"] >= 0


def test_risk_assessment_solve_endpoint(client) -> None:
    response = client.post(
        "/api/risk-assessment/solve",
        json={
            "market_code": "ERCOT_NORTH",
            "max_risk_gbp": 500,
            "horizon_hours": 24,
            "direction": "long",
            "position_unit": "GBP",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["converged"] is True
    assert body["risk_error_pct"] <= body["tolerance_pct"]
    assert body["resolved_request"]["position_gbp"] > 0
    assert body["assessment"]["risk_gbp"] >= 490
    assert body["assessment"]["risk_gbp"] <= 510


def test_risk_assessment_sensitivity_endpoint(client) -> None:
    response = client.post(
        "/api/risk-assessment/sensitivity",
        json={
            "market_code": "ERCOT_NORTH",
            "position_gbp": 10000,
            "horizon_hours": 24,
            "direction": "long",
            "n_paths": 500,
            "coefficients_to_perturb": ["tail_multiplier"],
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["rows"][0]["coefficient"] == "tail_multiplier"
    risks = [cell["risk_gbp"] for cell in body["rows"][0]["cells"]]
    assert risks == sorted(risks)


def test_risk_assessment_paths_endpoint_caps_payload(client) -> None:
    response = client.post(
        "/api/risk-assessment/paths",
        json={
            "market_code": "ERCOT_NORTH",
            "position_gbp": 10000,
            "horizon_hours": 12,
            "direction": "long",
            "n_paths": 500,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert len(body["price_paths"]) == 200
    assert len(body["price_paths"][0]) == 13
    assert body["assessment"]["market_code"] == "ERCOT_NORTH"


def test_optimal_hedge_endpoint(client) -> None:
    response = client.post(
        "/api/risk-assessment/optimal-hedge",
        json={
            "market_code": "ERCOT_NORTH",
            "position_gbp": 10000,
            "horizon_hours": 6,
            "direction": "long",
            "n_paths": 500,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert 0.0 <= body["hedge_ratio"] <= 1.0
    assert body["risk_after_gbp"] <= body["risk_before_gbp"]


def test_portfolio_risk_endpoint(client) -> None:
    response = client.post(
        "/api/portfolio-risk",
        json={
            "horizon_hours": 6,
            "n_paths": 500,
            "positions": [
                {"market_code": "ERCOT_NORTH", "position_gbp": 10000, "direction": "long"},
                {"market_code": "GB_POWER", "position_gbp": 8000, "direction": "short"},
            ],
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["portfolio_risk_gbp"] >= 0
    assert body["sum_standalone_risk_gbp"] >= 0
    assert len(body["contributions"]) == 2


def test_portfolio_risk_is_repeatable(client) -> None:
    payload = {
        "horizon_hours": 6,
        "n_paths": 500,
        "positions": [{"market_code": "GB_POWER", "position_gbp": 8000, "direction": "long"}],
    }
    first = client.post("/api/portfolio-risk", json=payload).json()
    second = client.post("/api/portfolio-risk", json=payload).json()

    assert first["portfolio_risk_gbp"] == second["portfolio_risk_gbp"]
    assert first["portfolio_likely_gbp"] == second["portfolio_likely_gbp"]


def test_market_timeseries_endpoint_returns_aligned_fundamentals(client, db_session) -> None:
    from app.models import Market

    market = db_session.scalar(select(Market).where(Market.code == "ERCOT_NORTH"))
    assert market is not None
    response = client.get(f"/api/markets/{market.id}/timeseries?series=demand,wind,solar&limit=24")

    assert response.status_code == 200
    body = response.json()
    assert len(body) > 0
    assert {"timestamp", "demand_mw", "wind_mw", "solar_mw", "wind_share", "solar_share"} <= set(body[0])
