"""Exchange rates come from the ECB or not at all."""
from __future__ import annotations

import pytest

from app.services import fx


def test_rates_are_worked_out_from_the_published_ones() -> None:
    # conftest publishes USD 1.10 and GBP 0.85 per euro.
    assert fx.fx_to_gbp("GBP") == 1.0
    assert fx.fx_to_gbp("EUR") == pytest.approx(0.85)
    assert fx.fx_to_gbp("USD") == pytest.approx(0.85 / 1.10)


def test_no_rate_means_no_pound_figure(client, monkeypatch) -> None:
    def down():
        raise RuntimeError("ECB unavailable")

    monkeypatch.setattr(fx, "ecb_rates", down)
    fx.invalidate_fx_cache()

    with pytest.raises(fx.FxUnavailable):
        fx.fx_to_gbp("EUR")
    response = client.post(
        "/api/risk-assessment",
        json={"market_code": "EPEX_DE", "horizon_hours": 24, "direction": "long", "n_paths": 500},
    )
    assert response.status_code == 503
    assert "risk_gbp" not in response.json()
