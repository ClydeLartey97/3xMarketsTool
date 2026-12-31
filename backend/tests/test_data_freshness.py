"""What the site says about how current its prices are."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.models import Market, PricePoint

NOW = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)


def _prices(db_session, code: str) -> tuple[Market, list[PricePoint]]:
    market = db_session.scalar(select(Market).where(Market.code == code))
    points = list(
        db_session.scalars(
            select(PricePoint).where(PricePoint.market_id == market.id).order_by(PricePoint.timestamp.desc())
        ).all()
    )
    return market, points


def test_up_to_date_prices_read_as_ready(client, db_session) -> None:
    market, _ = _prices(db_session, "GB_POWER")
    assert client.get(f"/api/markets/{market.id}").json()["data_status"] == "ready"
    metrics = client.get("/api/dashboard/GB_POWER").json()["key_metrics"]
    assert 0 <= metrics["data_freshness_minutes"] < 120


def test_old_prices_read_as_stale_and_block_the_gate(client, db_session) -> None:
    market, points = _prices(db_session, "GB_POWER")
    for point in points:
        point.timestamp = point.timestamp - timedelta(days=2)
    db_session.commit()

    assert client.get(f"/api/markets/{market.id}").json()["data_status"] == "stale"
    risk = client.post(
        "/api/risk-assessment",
        json={"market_code": "GB_POWER", "horizon_hours": 24, "direction": "long", "n_paths": 500, "preview": True},
    ).json()
    assert risk["decision_gate"]["action"] == "block"


def test_generated_prices_are_never_served(client, db_session) -> None:
    """The live database still holds rows from the old generators and loader."""
    market, points = _prices(db_session, "ERCOT_NORTH")
    for index, point in enumerate(points):
        point.source = ("computed-fundamentals", "elexon-bmrs", "eia-ERCO")[index % 3]
    db_session.commit()

    assert client.get(f"/api/markets/{market.id}").json()["data_status"] == "unavailable"
    body = client.get("/api/dashboard/ERCOT_NORTH").json()
    assert body["recent_prices"] == []
    assert body["forecasts"] == []
    assert "avg_price_24h" not in body["key_metrics"]
    risk = client.post(
        "/api/risk-assessment",
        json={"market_code": "ERCOT_NORTH", "horizon_hours": 24, "direction": "long", "n_paths": 500},
    )
    assert risk.status_code == 404
    assert "risk_gbp" not in risk.json()


def test_alerts_from_before_the_cut_off_are_not_served(client, db_session, monkeypatch) -> None:
    from app.core.config import get_settings
    from app.models import Alert
    from app.services.alert_service import list_alerts

    market = db_session.scalar(select(Market).where(Market.code == "GB_POWER"))
    now = datetime.now(timezone.utc)
    for title, age in (("Old", 2), ("New", 0)):
        db_session.add(
            Alert(market_id=market.id, alert_type="spike_risk", title=title, body="", severity="high", created_at=now - timedelta(hours=age))
        )
    db_session.commit()
    monkeypatch.setattr(get_settings(), "real_data_since", now - timedelta(hours=1))
    titles = {alert.title for alert in list_alerts(db_session, market.id)}
    assert "New" in titles
    assert "Old" not in titles
