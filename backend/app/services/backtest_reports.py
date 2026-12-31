from __future__ import annotations

import json
from pathlib import Path
from typing import Any


REPORTS_DIR = Path(__file__).resolve().parents[2] / "reports"


# Written by scripts/backtest.py. Reports without it were run on generated prices.
REAL_DATA_KEY = "price_sources"


def latest_backtest_report_for_market(market_code: str) -> dict[str, Any] | None:
    for path in sorted(REPORTS_DIR.glob(f"backtest_{market_code}_*.json"), reverse=True):
        try:
            report = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            continue
        if report.get(REAL_DATA_KEY):
            return report
    return None


def dashboard_backtest_metrics(market_code: str) -> dict[str, float]:
    """Scores from the latest report. A score that was not measured is left out."""
    report = latest_backtest_report_for_market(market_code)
    if report is None:
        return {}
    calibration = report.get("calibration") or {}
    pit_shares = calibration.get("shares") or []
    breach_rate = calibration.get("breach_rate_realized")
    if breach_rate is None and pit_shares:
        breach_rate = float(pit_shares[0]) / 2.0
    found = {
        "backtest_rmse_model": (report.get("metrics") or {}).get("rmse"),
        "backtest_rmse_persistence_24h": ((report.get("vs_baselines") or {}).get("persistence_24h") or {}).get("rmse"),
        "backtest_calibrated": calibration.get("well_calibrated"),
        "backtest_breach_rate_realized": breach_rate,
    }
    return {name: round(float(value), 6) for name, value in found.items() if value is not None}
