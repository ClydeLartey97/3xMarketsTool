"""
Risk-assessment engine.

Produces three numbers for a position in a given market:

  - risk        : capital at risk (£), defined as 95% CVaR over the horizon
  - likely      : expected P&L (£), forecast distribution mean × position
  - upside      : 95th-percentile P&L (£), the realistic upside tail

The numbers are conditioned on:
  - quant features: realised volatility, forecast distribution,
                    intra-horizon variance scaling, regime classification
  - LLM features: catalyst severity, directional asymmetry, tail multiplier
                  (see services/llm_scorer.py)

This is the part that's the product's edge: the combination of the
forecast distribution + LLM-conditioned tail modelling means two markets
with the same point forecast can have very different risk reads when one
has loaded news flow and the other doesn't.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

import numpy as np


logger = logging.getLogger(__name__)
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Event, Forecast, Market, NewsArticle, PricePoint
from app.services.forecast_service import run_forecast_for_market
from app.services.fx import fx_to_gbp
from app.services.reference_price import reference_price
from app.services.llm_scorer import ScoredArticle, score_news_context
from app.services.risk_simulator import (
    SimConfig,
    empirical_max_drawdown,
    empirical_risk_metrics,
    pnl_from_paths,
    simulate_price_paths,
)


# Standard normal inverse for one-sided 95% (z ≈ 1.6449)
_Z95 = 1.6449
# CVaR multiplier under normality at 95% (φ(z)/(1-α) ≈ 2.0627)
_CVAR95_NORMAL = 2.0627
# CVaR multiplier under Student-t with 5 dof at α=0.95
# E[T | T > t_{0.95}] / σ ≈ 2.73 for t(5)
_CVAR95_T5 = 2.73

# Largest lookback used inside the risk calculation:
#   - `_realised_sigma_price` uses up to `prices[-336:]` (two weeks, so every
#     hour of the day has enough samples to estimate the daily shape)
#   - `_recent_returns` fallback uses up to `prices[-168:]`
#   - congestion tightness uses `prices[-24:]`
#   - currency lookup uses `prices[-1]`
_REALISED_VOL_WINDOW = 336
_RISK_PRICE_HISTORY_LIMIT = 400

# Upper bound on the horizon σ fed to the simulator, as a fraction of the
# reference price.
# A guard, not a model: beyond this a log-normal path model stops meaning
# anything for a notional position.
_MAX_HORIZON_SIGMA = 1.0


def _cvar95_multiplier(tail_multiplier: float) -> float:
    """Blend Gaussian and t(5) CVaR multipliers based on the LLM tail read.

    When the LLM signals a tail-heavy regime (tail_multiplier > 1.2) the
    Gaussian closed-form understates CVaR. We linearly interpolate toward a
    t(5) approximation as the multiplier grows, fully transitioning by 2.0.
    """
    if tail_multiplier <= 1.2:
        return _CVAR95_NORMAL
    weight = min(1.0, (tail_multiplier - 1.2) / 0.8)
    return (1.0 - weight) * _CVAR95_NORMAL + weight * _CVAR95_T5


@dataclass
class ScenarioSpec:
    name: str
    sigma_multiplier: float = 1.0
    drift_shift: float = 0.0
    spot_shock_pct: float = 0.0


@dataclass
class RiskInputs:
    market_code: str
    position_gbp: float
    horizon_hours: int
    target_timestamp: datetime | None  # if set, narrow assessment to that hour
    direction: str  # "long" or "short"
    position_unit: str = "GBP"          # "GBP" (notional) or "MWh"
    position_mwh: float | None = None
    hedge_ratio: float = 1.0
    n_paths: int = 5000
    scenarios: list[ScenarioSpec] | None = None
    random_seed: int | None = None
    coefficient_overrides: dict[str, float] | None = None
    path_sample_size: int | None = None
    # E.3 — cross-zone basis trade. When set, the engine runs paired
    # paths for both markets using the correlation matrix and reports
    # P&L on the price spread.
    basis_against_market_code: str | None = None
    basis_direction: str = "long"


# Canonical scenarios — keyed by name. Each one specifies a multiplicative
# σ shift, an additive log-return drift per hour, and an instantaneous spot
# shock (% of spot at t=0). The risk engine maps these to the simulator.
PRESET_SCENARIOS: dict[str, ScenarioSpec] = {
    "wind_drop_30pct":  ScenarioSpec("wind_drop_30pct",  sigma_multiplier=1.25, drift_shift=+0.0040, spot_shock_pct=+0.04),
    "outage_2gw":       ScenarioSpec("outage_2gw",       sigma_multiplier=1.40, drift_shift=+0.0080, spot_shock_pct=+0.08),
    "heatwave_+5C":     ScenarioSpec("heatwave_+5C",     sigma_multiplier=1.30, drift_shift=+0.0060, spot_shock_pct=+0.05),
    "gas_spike_+50pct": ScenarioSpec("gas_spike_+50pct", sigma_multiplier=1.20, drift_shift=+0.0100, spot_shock_pct=+0.10),
}


def _resolve_scenario(spec: ScenarioSpec) -> ScenarioSpec:
    """If `spec.name` matches a preset, use the preset; else use spec verbatim."""
    return PRESET_SCENARIOS.get(spec.name, spec)


def _recent_returns(prices: list[PricePoint], window: int = 168) -> np.ndarray:
    if len(prices) < 4:
        return np.array([])
    values = np.array([p.price_value for p in prices[-window:]], dtype=float)
    if (values <= 0).any():
        # power prices can technically go negative; fall back to absolute returns
        diffs = np.diff(values)
        ref = np.maximum(np.abs(values[:-1]), 1.0)
        return diffs / ref
    return np.diff(np.log(values))


def _realised_sigma_price(
    prices: list[PricePoint],
    horizon_hours: int,
    window: int = _REALISED_VOL_WINDOW,
) -> tuple[float | None, int]:
    """Realised σ of h-hour price changes, in price units.

    Power prices have a strong daily shape (cheap overnight, dear at the
    evening peak). Scaling hourly log returns by √h treats that predictable
    shape as random-walk risk and explodes for low-priced markets, so instead:

      1. subtract each hour-of-day's median price (the daily shape — the
         forecast already carries the expected shape move),
      2. take h-hour changes of what's left,
      3. robust σ: max(MAD × 1.4826, ½ std) so spikes count without
         dominating; fatter tails come from the tail multiplier.

    Returns (σ, sample count), or (None, n) when there isn't enough history.
    """
    h = max(1, int(horizon_hours))
    pts = prices[-window:]
    if len(pts) < h + 24:
        return None, 0
    values = np.array([float(p.price_value) for p in pts], dtype=float)
    hours = np.array([_as_utc(p.timestamp).hour for p in pts], dtype=int)
    overall = float(np.median(values))
    profile = np.array(
        [float(np.median(values[hours == hr])) if (hours == hr).any() else overall for hr in range(24)]
    )
    residual = values - profile[hours]
    changes = residual[h:] - residual[:-h]
    if changes.size < 12:
        return None, int(changes.size)
    mad_sigma = 1.4826 * float(np.median(np.abs(changes - np.median(changes))))
    sigma = max(mad_sigma, 0.5 * float(np.std(changes, ddof=0)))
    return float(sigma), int(changes.size)


def _horizon_sigma_price(
    prices: list[PricePoint], horizon_hours: int, spot: float
) -> tuple[float, int]:
    """Realised h-hour σ in price units, falling back to the hourly-return
    estimate (capped) when history is too short for the shape-aware one."""
    sigma, n_obs = _realised_sigma_price(prices, horizon_hours)
    if sigma is not None:
        return sigma, n_obs
    returns = _recent_returns(prices)
    fallback = min(_hourly_vol(returns) * np.sqrt(max(1.0, horizon_hours)), _MAX_HORIZON_SIGMA)
    return float(fallback * abs(spot)), int(returns.size)


def _convexity_drift(sigma_hourly: float, tail_multiplier: float) -> float:
    """−½σ² per hour, with σ as the simulator applies it (× tail multiplier).

    The simulator draws log returns, so without this the *median* path hits
    the target and the *mean* lands exp(½σ²h) above it — which inflated
    "Likely" whenever σ was large."""
    sigma_eff = float(sigma_hourly) * float(tail_multiplier)
    return -0.5 * sigma_eff * sigma_eff


def _hourly_vol(returns: np.ndarray) -> float:
    if returns.size < 6:
        return 0.06  # fallback, ~6% hourly std typical for power
    # Robust std via MAD-style scaling
    centered = returns - np.median(returns)
    mad = np.median(np.abs(centered))
    sigma = max(float(mad * 1.4826), float(np.std(returns, ddof=0)))
    return max(0.005, min(0.6, sigma))


def _select_forecast(forecasts: list[Forecast], target: datetime | None, horizon_hours: int) -> Forecast | None:
    if not forecasts:
        return None
    if target is None:
        # default to the last point inside the horizon
        bound = min(horizon_hours, len(forecasts)) - 1
        return forecasts[max(0, bound)]
    # find nearest forecast timestamp
    target_utc = target.astimezone(timezone.utc) if target.tzinfo else target.replace(tzinfo=timezone.utc)
    return min(
        forecasts[: max(1, horizon_hours)],
        key=lambda f: abs((_as_utc(f.forecast_for_timestamp) - target_utc).total_seconds()),
    )


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _build_scored_articles(news: list[NewsArticle]) -> list[ScoredArticle]:
    out: list[ScoredArticle] = []
    for article in news[:20]:
        raw = article.raw_json or {}
        published = _as_utc(article.published_at)
        out.append(
            ScoredArticle(
                title=str(raw.get("translated_title") or article.title),
                summary=str(raw.get("translated_summary") or raw.get("summary") or article.body[:280] or ""),
                source=article.source_name,
                published_at=published,
                credibility=float(raw.get("credibility_rating") or 70.0),
            )
        )
    return out


def _recent_market_articles(db: Session, market: Market, limit: int = 20) -> list[NewsArticle]:
    articles = list(
        db.scalars(
            select(NewsArticle)
            .order_by(NewsArticle.published_at.desc())
            .limit(limit * 4)
        ).all()
    )
    if not articles:
        return []

    article_ids = [article.id for article in articles]
    events_by_article = {
        event.article_id: event
        for event in db.scalars(select(Event).where(Event.article_id.in_(article_ids)))
        if event.article_id is not None
    }

    selected: list[NewsArticle] = []
    for article in articles:
        raw = article.raw_json or {}
        event = events_by_article.get(article.id)
        raw_market_code = raw.get("market_code")
        if event and event.market_id == market.id:
            selected.append(article)
        elif event and event.market_id is None and not raw_market_code:
            selected.append(article)
        elif raw_market_code == market.code:
            selected.append(article)
        elif not event and not raw_market_code:
            selected.append(article)
        if len(selected) >= limit:
            break
    return selected


def _events_summary(events: list[Event]) -> list[dict[str, Any]]:
    return [
        {
            "event_type": e.event_type,
            "severity": e.severity,
            "affected_region": e.affected_region,
            "title": e.title,
        }
        for e in events[:10]
    ]


def _build_decision_gate(
    *,
    data_status: str,
    calibration: dict[str, Any] | None,
    edge: float,
    confidence: float,
    likely_gbp: float,
    risk_gbp: float,
    position_gbp: float,
    prob_loss: float,
    tail_multiplier: float,
    price_unusually_low: bool = False,
) -> dict[str, Any]:
    """Model-governance gate for the risk read.

    The gate is deliberately conservative: it does not invent a trading
    recommendation. It checks whether the model output is clean enough to
    take into an investment-committee style decision.
    """
    risk_fraction = risk_gbp / max(float(position_gbp), 1.0)
    edge_component = float(np.clip((edge + 0.10) / 0.70, 0.0, 1.0))
    confidence_component = float(np.clip(confidence, 0.0, 1.0))
    tail_component = 1.0 - float(np.clip((tail_multiplier - 1.0) / 1.25, 0.0, 0.45))
    loss_component = 1.0 - float(np.clip((prob_loss - 0.45) / 0.50, 0.0, 0.35))
    risk_component = 1.0 - float(np.clip((risk_fraction - 0.05) / 0.45, 0.0, 0.40))

    score = 100.0 * (
        0.36 * edge_component
        + 0.24 * confidence_component
        + 0.16 * tail_component
        + 0.14 * loss_component
        + 0.10 * risk_component
    )

    reasons: list[str] = []
    checks: list[dict[str, Any]] = []

    def add_check(label: str, status: str, value: str) -> None:
        checks.append({"label": label, "status": status, "value": value})

    if data_status == "degraded":
        score = min(score, 20.0)
        reasons.append("Market data is degraded, so the model read is blocked.")
        add_check("Data quality", "fail", "degraded")
    else:
        add_check("Data quality", "pass", data_status)

    calibration_status = "collecting"
    calibration_sample = 0
    if calibration:
        calibration_status = str(calibration.get("calibration_status", "collecting"))
        calibration_sample = int(calibration.get("sample_count", 0) or 0)
        if calibration_sample < 20:
            score *= 0.90
            reasons.append("Calibration sample is still warming up.")
            add_check("Calibration", "warn", f"{calibration_sample} reads")
        elif calibration_status == "understating":
            score *= 0.62
            reasons.append("Recent realized breaches indicate understated risk.")
            add_check("Calibration", "fail", calibration_status)
        elif calibration_status == "overstating":
            score *= 0.92
            reasons.append("Risk appears conservative versus realized breaches.")
            add_check("Calibration", "warn", calibration_status)
        else:
            add_check("Calibration", "pass", calibration_status)
    else:
        score *= 0.88
        reasons.append("No calibration record is available yet.")
        add_check("Calibration", "warn", "none")

    if price_unusually_low:
        reasons.append("The price is far below its usual level, so these figures are less certain.")
        add_check("Price level", "warn", "unusually low")
    else:
        add_check("Price level", "pass", "usual range")

    if likely_gbp <= 0 or edge <= 0:
        reasons.append("The likely result is a loss.")
        add_check("Edge", "fail", f"{edge:.2f}")
    elif edge < 0.25:
        reasons.append("Positive edge exists, but the reward/risk ratio is thin.")
        add_check("Edge", "warn", f"{edge:.2f}")
    else:
        add_check("Edge", "pass", f"{edge:.2f}")

    if prob_loss > 0.60:
        reasons.append("Loss probability is elevated for the selected direction.")
        add_check("Loss probability", "fail", f"{prob_loss * 100:.1f}%")
    elif prob_loss > 0.50:
        reasons.append("Loss probability is close to a coin flip.")
        add_check("Loss probability", "warn", f"{prob_loss * 100:.1f}%")
    else:
        add_check("Loss probability", "pass", f"{prob_loss * 100:.1f}%")

    if tail_multiplier >= 1.60:
        reasons.append("News/event tails are stressed.")
        add_check("Tail stress", "fail", f"{tail_multiplier:.2f}x")
    elif tail_multiplier >= 1.25:
        reasons.append("News/event tails are above normal.")
        add_check("Tail stress", "warn", f"{tail_multiplier:.2f}x")
    else:
        add_check("Tail stress", "pass", f"{tail_multiplier:.2f}x")

    if risk_fraction > 0.50:
        reasons.append("Risk is more than half the position size.")
        add_check("Capital at risk", "fail", f"{risk_fraction * 100:.1f}%")
    elif risk_fraction > 0.25:
        reasons.append("Risk is more than a quarter of the position size.")
        add_check("Capital at risk", "warn", f"{risk_fraction * 100:.1f}%")
    else:
        add_check("Capital at risk", "pass", f"{risk_fraction * 100:.1f}%")

    hard_block = (
        data_status == "degraded"
        or (calibration_status == "understating" and calibration_sample >= 20)
        or risk_fraction > 0.50
    )
    if hard_block or (likely_gbp <= 0 and edge <= 0):
        score = min(score, 49.0)
        action = "block"
        label = "Blocked by model governance"
    elif (
        score >= 72.0
        and likely_gbp > 0
        and edge >= 0.25
        and prob_loss <= 0.55
        and not price_unusually_low
    ):
        action = "clear"
        label = "Clears model-governance gate"
    else:
        action = "watch"
        label = "Watchlist - needs stronger confirmation"

    if not reasons:
        reasons.append("Edge, calibration, data quality, and tail stress are aligned.")

    return {
        "action": action,
        "score": round(float(np.clip(score, 0.0, 100.0)), 1),
        "label": label,
        "reasons": reasons[:4],
        "checks": checks,
    }


def assess_risk(db: Session, inputs: RiskInputs) -> dict[str, Any]:
    market = db.scalar(select(Market).where(Market.code == inputs.market_code))
    if not market:
        raise ValueError(f"unknown market {inputs.market_code}")

    # 1) Forecast distribution
    forecasts, model_metrics = run_forecast_for_market(
        db, market, horizon_hours=max(inputs.horizon_hours, 24), use_cache=True
    )
    chosen = _select_forecast(forecasts, inputs.target_timestamp, inputs.horizon_hours)
    if not chosen:
        raise ValueError("no forecast available for this market")

    # 2) Realised vol from price history.
    # Behavior-preserving optimisation: only the most recent rows are used
    # downstream (`spot = prices[-1]`, `_recent_returns(prices)` capped at
    # 168 rows, congestion tightness at 24 rows). We fetch the latest
    # bounded window in descending order and reverse so existing helpers
    # see the same ascending list.
    recent_desc = list(
        db.scalars(
            select(PricePoint)
            .where(PricePoint.market_id == market.id)
            .order_by(PricePoint.timestamp.desc())
            .limit(_RISK_PRICE_HISTORY_LIMIT)
        ).all()
    )
    prices = list(reversed(recent_desc))
    spot = prices[-1].price_value if prices else chosen.point_estimate

    # 3) LLM-conditioned context
    news = _recent_market_articles(db, market)
    events = list(
        db.scalars(
            select(Event)
            .where(Event.market_id == market.id)
            .order_by(Event.created_at.desc())
            .limit(10)
        ).all()
    )
    context = dict(score_news_context(
        market_code=market.code,
        market_name=market.name,
        region=market.region,
        articles=_build_scored_articles(news),
        events_summary=_events_summary(events),
    ))
    overrides = inputs.coefficient_overrides or {}
    for key in ("tail_multiplier", "asymmetry", "catalyst_severity"):
        if key in overrides:
            context[key] = float(overrides[key])

    # 4) Build the price-distribution σ for the horizon
    # Source 1 — model-implied σ from the forecast snapshot.
    point = float(chosen.point_estimate)
    fcst_lower = float(chosen.lower_bound)
    fcst_upper = float(chosen.upper_bound)
    snapshot = chosen.feature_snapshot_json or {}
    snapshot_sigma = snapshot.get("sigma_price")
    if snapshot_sigma is not None:
        sigma_model = float(snapshot_sigma)
    else:
        half_band = max(point - fcst_lower, fcst_upper - point, max(spot * 0.02, 1.0))
        sigma_model = half_band / _Z95

    # The simulator draws log returns, which break down as the price nears zero.
    # Below the reference price, simulate `price + price_shift` instead, so the
    # path starts at the reference, keeps its full σ in price units and may go
    # negative. `price_shift` is 0 in the usual range.
    spot = float(spot)
    ref_price = reference_price(spot, [float(p.price_value) for p in prices])
    price_shift = ref_price - spot

    # Source 2 — realised σ of h-hour price changes, daily shape removed.
    horizon_h = max(1.0, float(inputs.horizon_hours))
    sigma_realised_price, n_obs_int = _horizon_sigma_price(prices, inputs.horizon_hours, ref_price)
    n_obs = float(n_obs_int)
    # Equivalent hourly σ, for display only.
    sigma_h = (sigma_realised_price / ref_price) / np.sqrt(horizon_h)

    # Sample-size-weighted blend, tail multiplier baked into the simulator
    # call below (not into σ here — keeps the units clean).
    w_realised = min(1.0, n_obs / 168.0)
    sigma_price_horizon = (1.0 - w_realised) * sigma_model + w_realised * sigma_realised_price

    # Convert horizon-σ in price units → hourly σ in log-return space, which
    # is what the simulator expects. Capped as a guard.
    sigma_horizon_rel = min(sigma_price_horizon / ref_price, _MAX_HORIZON_SIGMA)
    sigma_hourly = sigma_horizon_rel / np.sqrt(horizon_h)

    # Drift in log-return space. Forecast point already encodes the model
    # drift; pull (forecast - spot) into a per-hour log return, then add the
    # LLM asymmetry × catalyst nudge.
    horizon_log_return = float(np.log(max(point + price_shift, 1e-6) / ref_price))
    drift_hourly_base = horizon_log_return / max(1.0, inputs.horizon_hours)
    asym_drift = 0.05 * sigma_hourly * float(context["asymmetry"]) * float(context["catalyst_severity"])
    drift_hourly = drift_hourly_base + asym_drift
    if "sigma_hourly" in overrides:
        sigma_hourly = max(0.0, float(overrides["sigma_hourly"]))
        sigma_price_horizon = sigma_hourly * np.sqrt(max(1.0, inputs.horizon_hours)) * ref_price
        asym_drift = 0.05 * sigma_hourly * float(context["asymmetry"]) * float(context["catalyst_severity"])
        drift_hourly = drift_hourly_base + asym_drift
    if "drift_hourly" in overrides:
        drift_hourly = float(overrides["drift_hourly"])

    # ── E.4 congestion-aware σ overlay ─────────────────────────────────────
    # When the relevant export line out of this market's bus is close to
    # its thermal limit, news/event shocks have a larger effective σ.
    # The overlay multiplies σ_hourly by a per-market lookup keyed on the
    # current load level (1.0 = nameplate baseline). The multiplier curve
    # is computed offline by `app.grid.congestion` and cached.
    congestion_multiplier = 1.0
    congestion_meta: dict[str, Any] | None = None
    try:
        from app.grid.congestion import get_sensitivity

        sensitivity = get_sensitivity(market.code)
        if sensitivity is not None:
            # Approximate the current "load level" as the ratio of the
            # most-recent observed price to the mean of the recent
            # history — proxy for system tightness.
            recent_prices = [float(p.price_value) for p in prices[-24:]] if prices else []
            recent_mean = float(np.mean(recent_prices)) if recent_prices else spot
            tightness_ratio = float(np.clip(spot / max(recent_mean, 1e-6), 0.6, 1.4))
            congestion_multiplier = sensitivity.multiplier_at(tightness_ratio)
            congestion_multiplier = float(np.clip(congestion_multiplier, 1.0, 1.6))
            congestion_meta = {
                "bus": sensitivity.bus_name,
                "tightness_ratio": round(tightness_ratio, 4),
                "multiplier": round(congestion_multiplier, 4),
            }
            sigma_hourly *= congestion_multiplier
    except Exception as exc:  # noqa: BLE001 — never let topology overlay crash risk
        logger.warning("congestion overlay failed for %s: %s", market.code, exc)

    direction_sign = 1.0 if inputs.direction.lower() == "long" else -1.0

    # Position resolution + FX. Each market's prices are stored in their
    # native currency (Phase 2.1); convert to GBP at the end.
    price_currency = (getattr(prices[-1], "currency", None) if prices else None) or "USD"
    fx = fx_to_gbp(price_currency)
    if "fx_to_gbp" in overrides:
        fx = max(1e-6, float(overrides["fx_to_gbp"]))
    hedge_ratio = max(0.0, float(overrides.get("hedge_ratio", inputs.hedge_ratio)))

    if inputs.position_unit == "MWh":
        position_native = float(inputs.position_mwh or 0.0) * hedge_ratio
    else:
        # Interpret position_gbp as a GBP-denominated notional. Convert into
        # native price-currency notional for the simulator.
        position_native = (inputs.position_gbp / max(fx, 1e-6)) * hedge_ratio

    tail_multiplier = float(context["tail_multiplier"])
    convexity_hourly = _convexity_drift(sigma_hourly, tail_multiplier)
    drift_hourly_sim = drift_hourly + convexity_hourly

    base_cfg = SimConfig(
        n_paths=int(inputs.n_paths),
        horizon_hours=int(inputs.horizon_hours),
        spot=ref_price,
        sigma_hourly=float(sigma_hourly),
        drift_hourly=float(drift_hourly_sim),
        tail_multiplier=float(context["tail_multiplier"]),
        asymmetry=float(context["asymmetry"]),
        seed=inputs.random_seed,
    )

    base_result = simulate_price_paths(base_cfg)

    # ── E.3 cross-zone basis trade ─────────────────────────────────────────
    # If the caller asked for a basis position, run a correlated MC for the
    # paired market and replace the P&L vector with the spread P&L. We
    # leave `base_result` referring to the primary leg so coefficient and
    # path-fan reporting stays meaningful.
    basis_meta: dict[str, Any] | None = None
    if inputs.basis_against_market_code and inputs.basis_against_market_code != market.code:
        from app.services.correlation import get_correlation_matrix

        paired = db.scalar(select(Market).where(Market.code == inputs.basis_against_market_code))
        if paired is None:
            raise ValueError(f"unknown basis market {inputs.basis_against_market_code}")
        paired_recent_desc = list(
            db.scalars(
                select(PricePoint)
                .where(PricePoint.market_id == paired.id)
                .order_by(PricePoint.timestamp.desc())
                .limit(_RISK_PRICE_HISTORY_LIMIT)
            ).all()
        )
        paired_prices = list(reversed(paired_recent_desc))
        if not paired_prices:
            raise ValueError(f"no prices for basis market {paired.code}")
        paired_spot = float(paired_prices[-1].price_value)
        paired_ref = reference_price(paired_spot, [float(p.price_value) for p in paired_prices])
        paired_sigma_price, _ = _horizon_sigma_price(paired_prices, inputs.horizon_hours, paired_ref)
        paired_sigma_h = min(paired_sigma_price / paired_ref, _MAX_HORIZON_SIGMA) / np.sqrt(
            max(1.0, float(inputs.horizon_hours))
        )
        paired_currency = (getattr(paired_prices[-1], "currency", None)) or "USD"
        paired_fx = fx_to_gbp(paired_currency)

        # Correlated shocks: ρ from the cross-market matrix; same n_paths,
        # same horizon, independent seed offset so we don't reuse base draws.
        corr_matrix = get_correlation_matrix(db)
        rho = float(corr_matrix.get(market.code, {}).get(paired.code, 0.0))
        rho = float(np.clip(rho, -0.99, 0.99))
        paired_seed = (inputs.random_seed + 1_000_003) if inputs.random_seed is not None else None
        paired_cfg = SimConfig(
            n_paths=int(inputs.n_paths),
            horizon_hours=int(inputs.horizon_hours),
            spot=paired_ref,
            sigma_hourly=float(paired_sigma_h),
            # No forecast → mean-flat is the honest baseline.
            drift_hourly=_convexity_drift(paired_sigma_h, float(context["tail_multiplier"])),
            tail_multiplier=float(context["tail_multiplier"]),
            asymmetry=0.0,
            seed=paired_seed,
        )
        paired_result = simulate_price_paths(paired_cfg)

        # Apply the correlation: re-mix paired terminal returns with a
        # rho-weighted component of the primary's terminal returns. This
        # is a one-step correlation that preserves marginal distributions
        # well enough for portfolio CVaR purposes — full path-level
        # correlation lands when we have a multivariate driver in C.x.
        primary_term_returns = base_result.returns_terminal
        paired_term_returns = paired_result.returns_terminal
        paired_mu = float(np.mean(paired_term_returns))
        paired_sd = float(np.std(paired_term_returns, ddof=0) or 1e-9)
        primary_mu = float(np.mean(primary_term_returns))
        primary_sd = float(np.std(primary_term_returns, ddof=0) or 1e-9)
        z_primary = (primary_term_returns - primary_mu) / primary_sd
        z_paired = (paired_term_returns - paired_mu) / paired_sd
        z_correlated = rho * z_primary + np.sqrt(max(0.0, 1.0 - rho * rho)) * z_paired
        paired_term_returns_correlated = paired_mu + paired_sd * z_correlated
        paired_terminal = paired_ref * (1.0 + paired_term_returns_correlated)

        # Spread P&L: long spread = primary leg long, paired leg short.
        # `basis_direction` flips this. Position notional is the primary
        # leg's notional; the paired leg matches it in native MWh or
        # GBP-converted notional.
        if inputs.position_unit == "MWh":
            primary_pnl_native = direction_sign * position_native * (
                base_result.terminal_prices - base_result.paths[:, 0]
            )
            paired_position_native = position_native  # 1:1 MWh hedge
            paired_pnl_native = -direction_sign * paired_position_native * (
                paired_terminal - paired_ref
            )
            primary_pnl_gbp = primary_pnl_native * fx
            paired_pnl_gbp = paired_pnl_native * paired_fx
        else:
            primary_pnl_native = direction_sign * position_native * (
                base_result.terminal_prices - base_result.paths[:, 0]
            ) / np.where(base_result.paths[:, 0] == 0, 1.0, base_result.paths[:, 0])
            paired_position_native = (inputs.position_gbp / max(paired_fx, 1e-6)) * hedge_ratio
            paired_pnl_native = -direction_sign * paired_position_native * (
                paired_terminal - paired_ref
            ) / paired_ref
            primary_pnl_gbp = primary_pnl_native * fx
            paired_pnl_gbp = paired_pnl_native * paired_fx

        basis_sign = 1.0 if inputs.basis_direction == "long" else -1.0
        base_pnl_gbp = basis_sign * (primary_pnl_gbp + paired_pnl_gbp)
        base_pnl_native = base_pnl_gbp / max(fx, 1e-9)  # for symmetry; not used downstream

        basis_meta = {
            "primary_market_code": market.code,
            "basis_market_code": paired.code,
            "basis_direction": inputs.basis_direction,
            "correlation_rho": round(rho, 6),
            "primary_spot": round(float(spot), 4),
            "basis_spot": round(float(paired_spot), 4),
            "primary_fx_to_gbp": round(float(fx), 6),
            "basis_fx_to_gbp": round(float(paired_fx), 6),
        }
    else:
        base_pnl_native = pnl_from_paths(
            base_result,
            direction_sign=direction_sign,
            position_native=position_native,
            position_unit=inputs.position_unit,
        )
        base_pnl_gbp = base_pnl_native * fx
    metrics = empirical_risk_metrics(base_pnl_gbp)

    risk_pnl = metrics["cvar95_gbp"]
    likely_pnl = metrics["likely_gbp"]
    upside_pnl = metrics["upside_gbp"]
    var95_pnl = metrics["var95_gbp"]
    prob_loss = metrics["prob_loss"]

    max_dd_gbp = empirical_max_drawdown(
        base_result,
        direction_sign=direction_sign,
        position_native=position_native,
        position_unit=inputs.position_unit,
        fx_to_gbp=fx,
    )

    risk_metric = "cvar_95_t5" if float(context["tail_multiplier"]) > 1.2 else "cvar_95_normal"

    # Scenario sweeps
    scenario_outcomes: list[dict[str, Any]] = []
    for index, spec in enumerate(inputs.scenarios or []):
        scenario = _resolve_scenario(spec)
        shocked_spot = max(1e-6, ref_price * (1.0 + scenario.spot_shock_pct))
        scen_cfg = SimConfig(
            n_paths=int(inputs.n_paths),
            horizon_hours=int(inputs.horizon_hours),
            spot=shocked_spot,
            sigma_hourly=float(sigma_hourly * scenario.sigma_multiplier),
            drift_hourly=float(
                drift_hourly
                + scenario.drift_shift
                + _convexity_drift(sigma_hourly * scenario.sigma_multiplier, tail_multiplier)
            ),
            tail_multiplier=float(context["tail_multiplier"]),
            asymmetry=float(context["asymmetry"]),
            seed=(inputs.random_seed + index + 1) if inputs.random_seed is not None else None,
        )
        scen_result = simulate_price_paths(scen_cfg)
        scen_pnl_native = pnl_from_paths(
            scen_result,
            direction_sign=direction_sign,
            position_native=position_native,
            position_unit=inputs.position_unit,
        )
        scen_pnl_gbp = scen_pnl_native * fx
        scen_metrics = empirical_risk_metrics(scen_pnl_gbp)
        scenario_outcomes.append({
            "name": scenario.name,
            "risk_gbp": round(scen_metrics["cvar95_gbp"], 2),
            "likely_gbp": round(scen_metrics["likely_gbp"], 2),
            "upside_gbp": round(scen_metrics["upside_gbp"], 2),
            "prob_loss": round(scen_metrics["prob_loss"], 4),
        })

    # Edge & confidence
    edge = 0.0
    if risk_pnl > 0:
        edge = float(np.clip(likely_pnl / risk_pnl, -2.0, 2.0))
    confidence = float(context["confidence"]) * float(model_metrics.get("directional_accuracy", 0.5) or 0.5)
    confidence = max(0.05, min(0.95, confidence))

    expected_price = float(np.mean(base_result.terminal_prices)) - price_shift
    expected_return_pct = direction_sign * (expected_price - spot) / ref_price
    sigma_return_pct = sigma_hourly * np.sqrt(max(1.0, inputs.horizon_hours))
    data_status = str((market.metadata_json or {}).get("data_status", "ready"))
    try:
        from app.services.risk_calibration import risk_calibration_for_market

        calibration = risk_calibration_for_market(db, market.id)
    except Exception as exc:  # noqa: BLE001 - advisory gate must not fail risk
        logger.warning("decision gate calibration lookup failed for %s: %s", market.code, exc)
        calibration = None
    decision_gate = _build_decision_gate(
        data_status=data_status,
        calibration=calibration,
        edge=edge,
        confidence=confidence,
        likely_gbp=likely_pnl,
        risk_gbp=risk_pnl,
        position_gbp=inputs.position_gbp,
        prob_loss=prob_loss,
        tail_multiplier=float(context["tail_multiplier"]),
        price_unusually_low=price_shift > 0,
    )

    # ── Coefficient breakdown ───────────────────────────────────────────────
    # Every parameter that influenced the three headline numbers, exposed
    # for the UI / audit. Grouped so the frontend can render in sections.
    coeff_items: list[dict[str, Any]] = [
        # Forecast group
        {"key": "spot_price", "label": "Spot price (P₀)", "value": round(spot, 4),
         "unit": price_currency + "/MWh", "group": "forecast",
         "description": "Last observed market price."},
        {"key": "reference_price", "label": "Reference price", "value": round(ref_price, 4),
         "unit": price_currency + "/MWh", "group": "forecast",
         "description": "Price the position is sized at: the spot price, but never below half the two-week median."},
        {"key": "forecast_price", "label": "Forecast point (P̂_h)", "value": round(point, 4),
         "unit": price_currency + "/MWh", "group": "forecast",
         "description": "Model point estimate at the chosen horizon."},
        {"key": "horizon_log_return", "label": "Forecast-implied log return", "value": round(horizon_log_return, 6),
         "unit": "log-return", "group": "forecast",
         "description": "ln((P̂_h − P₀ + ref) / ref). Drives base drift; ref is the reference price."},
        {"key": "drift_hourly_base", "label": "Base hourly drift (μ_base)", "value": round(drift_hourly_base, 6),
         "unit": "log-return/hr", "group": "forecast",
         "description": "Log-return per hour from the forecast point alone."},
        {"key": "sigma_model_price", "label": "Model σ at horizon (price)", "value": round(sigma_model, 4),
         "unit": price_currency + "/MWh", "group": "forecast",
         "description": "Forecast-snapshot σ; widens the model's predictive band."},
        {"key": "model_directional_accuracy", "label": "Model directional accuracy", "value": round(float(model_metrics.get("directional_accuracy", 0.0) or 0.0), 4),
         "unit": "ratio", "group": "forecast",
         "description": "Fraction of test rows whose direction the model called correctly."},
        {"key": "model_mae", "label": "Model MAE", "value": round(float(model_metrics.get("mae", 0.0) or 0.0), 4),
         "unit": price_currency + "/MWh", "group": "forecast",
         "description": "Mean absolute error of the model on the held-out slice."},

        # Realised volatility group
        {"key": "sigma_hourly_realised", "label": "Realised hourly σ", "value": round(float(sigma_h), 6),
         "unit": "log-return/hr", "group": "realised_vol",
         "description": "Realised σ at horizon ÷ reference price ÷ √h. Shown for comparison only."},
        {"key": "sigma_realised_horizon_price", "label": "Realised σ at horizon (price)", "value": round(float(sigma_realised_price), 4),
         "unit": price_currency + "/MWh", "group": "realised_vol",
         "description": "Robust σ of h-hour price changes after removing the daily hour-of-day shape."},
        {"key": "n_observed_returns", "label": "# realised changes", "value": n_obs,
         "unit": "count", "group": "realised_vol",
         "description": "Number of h-hour changes used for realised σ; drives the blend weight."},
        {"key": "realised_vol_weight", "label": "Realised-vol blend weight", "value": round(float(w_realised), 4),
         "unit": "ratio", "group": "realised_vol",
         "description": "Weight on realised vs. model σ; saturates at 1.0 with ≥ 168 realised changes."},
        {"key": "sigma_price_horizon_blend", "label": "Blended σ at horizon (price)", "value": round(float(sigma_price_horizon), 4),
         "unit": price_currency + "/MWh", "group": "realised_vol",
         "description": "(1−w)·σ_model + w·σ_realised. Pre-tail-multiplier."},

        # LLM context group
        {"key": "tail_multiplier", "label": "LLM tail multiplier", "value": round(float(context["tail_multiplier"]), 4),
         "unit": "x", "group": "llm",
         "description": "News/event-driven volatility inflation. >1.2 swaps CVaR formula to t(5)."},
        {"key": "asymmetry", "label": "LLM asymmetry", "value": round(float(context["asymmetry"]), 4),
         "unit": "[-1,1]", "group": "llm",
         "description": "Directional skew of news flow. +1 = upside-loaded, −1 = downside-loaded."},
        {"key": "catalyst_severity", "label": "LLM catalyst severity", "value": round(float(context["catalyst_severity"]), 4),
         "unit": "[0,1]", "group": "llm",
         "description": "How loaded the news/event flow is with price-moving catalysts."},
        {"key": "asym_drift_per_hour", "label": "Asymmetry-driven drift", "value": round(float(asym_drift), 6),
         "unit": "log-return/hr", "group": "llm",
         "description": "0.05 · σ_h · asymmetry · catalyst_severity. Adds to base drift."},
        {"key": "drift_hourly_total", "label": "Total hourly drift (μ)", "value": round(float(drift_hourly), 6),
         "unit": "log-return/hr", "group": "llm",
         "description": "μ_base + μ_asym, before the convexity correction."},
        {"key": "convexity_drift_hourly", "label": "Convexity correction (−½σ²)", "value": round(float(convexity_hourly), 6),
         "unit": "log-return/hr", "group": "llm",
         "description": "Keeps the mean simulated price on the forecast rather than exp(½σ²h) above it."},
        {"key": "drift_hourly_simulated", "label": "Drift fed to simulator", "value": round(float(drift_hourly_sim), 6),
         "unit": "log-return/hr", "group": "llm",
         "description": "Total μ plus the convexity correction."},
        {"key": "cvar_multiplier", "label": "CVaR multiplier", "value": round(float(_cvar95_multiplier(float(context["tail_multiplier"]))), 4),
         "unit": "x", "group": "llm",
         "description": "Closed-form CVaR multiplier (Gaussian → t(5) blend) — informational; the headline CVaR is empirical."},
        {"key": "regime_score", "label": "Regime", "value": {"calm": 0.0, "trending": 0.5, "stressed": 1.0}.get(str(context["regime"]), 0.0),
         "unit": "calm=0, trending=0.5, stressed=1", "group": "llm",
         "description": "LLM read of the current regime."},
        {"key": "llm_confidence", "label": "LLM confidence", "value": round(float(context["confidence"]), 4),
         "unit": "[0,1]", "group": "llm",
         "description": "How confident the scorer is in this read."},

        # FX group
        {"key": "fx_to_gbp", "label": "FX to GBP", "value": round(float(fx), 6),
         "unit": "GBP / " + price_currency, "group": "fx",
         "description": "Conversion from market's native currency to GBP."},
        {"key": "price_currency_native", "label": "Native price currency", "value": 1.0,
         "unit": price_currency, "group": "fx",
         "description": "Currency of the underlying price feed for this market."},

        # Position group
        {"key": "position_gbp", "label": "Position (GBP notional)", "value": round(float(inputs.position_gbp), 2),
         "unit": "GBP", "group": "position",
         "description": "User-supplied GBP notional. Converted to native via FX."},
        {"key": "position_native", "label": "Position (native notional)", "value": round(float(position_native), 4),
         "unit": "MWh" if inputs.position_unit == "MWh" else price_currency,
         "group": "position",
         "description": "What the simulator actually multiplies P&L by."},
        {"key": "hedge_ratio", "label": "Hedge ratio", "value": round(float(hedge_ratio), 4),
         "unit": "ratio", "group": "position",
         "description": "Fraction of nominal position that is unhedged. 1 = fully exposed."},
        {"key": "direction_sign", "label": "Direction sign", "value": float(direction_sign),
         "unit": "+1 long / -1 short", "group": "position",
         "description": "Multiplies P&L. +1 for long, -1 for short."},
        {"key": "horizon_hours", "label": "Horizon", "value": float(inputs.horizon_hours),
         "unit": "hours", "group": "position",
         "description": "How far ahead the simulation runs."},
        {"key": "n_paths", "label": "# Monte Carlo paths", "value": float(inputs.n_paths),
         "unit": "count", "group": "position",
         "description": "Larger = lower sampling error in the three numbers."},

        # Result group — what came out
        {"key": "sigma_hourly_used", "label": "σ hourly fed to simulator", "value": round(float(sigma_hourly), 6),
         "unit": "log-return/hr", "group": "result",
         "description": "Pre-tail-multiplier σ; the simulator inflates by the tail multiplier internally."},
        {"key": "sigma_horizon_pct", "label": "σ over horizon (%)", "value": round(float(sigma_return_pct * 100), 4),
         "unit": "%", "group": "result",
         "description": "σ scaled to the full horizon, expressed as % of the reference price."},
        {"key": "expected_return_pct", "label": "Expected return (%)", "value": round(float(expected_return_pct * 100), 4),
         "unit": "%", "group": "result",
         "description": "Empirical mean return of the simulated paths."},
        {"key": "prob_loss", "label": "P(loss)", "value": round(float(prob_loss), 4),
         "unit": "[0,1]", "group": "result",
         "description": "Empirical fraction of paths with negative P&L."},
        {"key": "edge_score", "label": "Edge score", "value": round(float(edge), 4),
         "unit": "ratio", "group": "result",
         "description": "likely_gbp / risk_gbp, clamped to [-2, +2]. Reward / risk."},
        {"key": "max_drawdown_gbp", "label": "95th-pct max drawdown", "value": round(float(max_dd_gbp), 2),
         "unit": "GBP", "group": "result",
         "description": "Worst path-running loss at the 95th percentile."},
    ]

    equation = (
        f"P&L = direction × position_native × (P_T − P_0) × FX_to_GBP, "
        f"where P_t follows GBM-with-tails: dlnP = μ dt + σ·tail × dW; "
        f"μ = {drift_hourly_sim:.5f}/hr (incl. −½σ²), σ = {sigma_hourly:.5f}/hr, "
        f"tail = {context['tail_multiplier']:.2f}, n_paths = {inputs.n_paths}."
    )
    # E.4 — surface the congestion overlay alongside the LLM tail multiplier
    # in the coefficient block so the analyst can see what the topology
    # contributed to σ at audit time.
    coeff_items.append({
        "key": "congestion_multiplier",
        "label": "Congestion σ multiplier",
        "value": round(float(congestion_multiplier), 4),
        "unit": "x",
        "group": "result",
        "description": (
            "Topology overlay: σ inflation when the export line out of "
            f"{(congestion_meta or {}).get('bus', '—')} is close to its thermal "
            "limit. 1.0 = no overlay; capped at 1.6."
        ),
    })

    coefficients_block = {"items": coeff_items, "equation_summary": equation}

    sampled_paths: list[list[float]] = []
    if inputs.path_sample_size:
        sample_size = min(max(1, int(inputs.path_sample_size)), base_result.paths.shape[0])
        sample_indices = np.linspace(0, base_result.paths.shape[0] - 1, sample_size, dtype=int)
        sampled_paths = np.round(base_result.paths[sample_indices] - price_shift, 4).tolist()

    return {
        "market_code": market.code,
        "market_name": market.name,
        "as_of": datetime.now(timezone.utc),
        "position_gbp": inputs.position_gbp,
        "direction": inputs.direction,
        "horizon_hours": inputs.horizon_hours,
        "target_timestamp": chosen.forecast_for_timestamp,
        "spot_price": round(spot, 2),
        "reference_price": round(ref_price, 2),
        "forecast_price": round(point, 2),
        "expected_price": round(expected_price, 2),
        "sigma_price": round(sigma_price_horizon, 2),
        "sigma_hourly_pct": round(sigma_hourly * 100, 3),
        "expected_return_pct": round(expected_return_pct * 100, 3),
        "sigma_return_pct": round(sigma_return_pct * 100, 3),
        # The three headline numbers — empirical from MC paths
        "risk_gbp": round(risk_pnl, 2),
        "likely_gbp": round(likely_pnl, 2),
        "upside_gbp": round(upside_pnl, 2),
        "risk_metric": risk_metric,
        # Supporting numbers
        "var95_gbp": round(var95_pnl, 2),
        "prob_loss": round(prob_loss, 4),
        "max_drawdown_gbp": round(max_dd_gbp, 2),
        "fx_to_gbp": round(fx, 6),
        "price_currency": price_currency,
        "n_paths": int(inputs.n_paths),
        "edge_score": round(edge, 3),
        "confidence": round(confidence, 3),
        "regime": context["regime"],
        "catalyst_severity": context["catalyst_severity"],
        "asymmetry": context["asymmetry"],
        "tail_multiplier": context["tail_multiplier"],
        "scorer_provider": context.get("provider", "heuristic"),
        "rationale": context["rationale"],
        "scenarios": scenario_outcomes,
        "coefficients": coefficients_block,
        "decision_gate": decision_gate,
        "price_paths": sampled_paths,
        "basis": basis_meta,
        "congestion": congestion_meta,
    }
