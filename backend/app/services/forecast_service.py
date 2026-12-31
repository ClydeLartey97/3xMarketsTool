from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from threading import Lock

import numpy as np
import pandas as pd
from sqlalchemy import delete, desc, select
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.locks import lock_market_data
from app.forecasting.base import ForecastModel
from app.forecasting.feature_builder import build_feature_frame
from app.forecasting.model import FEATURE_COLUMNS, _Z95
from app.forecasting.regime import classify_regime
from app.forecasting.registry import create_forecaster
from app.ingestion.provenance import FORECAST_TAG, real_demand, real_forecasts, real_prices, real_weather
from app.ingestion.real_data import market_currency
from app.models import DemandPoint, Forecast, Market, PricePoint, WeatherPoint

# ── In-process forecast cache (15-minute TTL) ─────────────────────────────────
_forecast_cache: dict[tuple[str, str], tuple[list[Forecast], dict[str, float], datetime]] = {}
_forecast_cache_lock = Lock()
_forecast_build_locks: dict[tuple[str, str], Lock] = {}
_CACHE_TTL_MINUTES = 15
_FORECAST_TRAINING_LIMIT = 1_500
# Lags reach back 24 hours and the model holds out the last fifth for scoring.
_MIN_TRAINING_HOURS = 24 * 7
_NO_METRICS: dict[str, float] = {}


_MIN_BUILD_HOURS = 48


def _cache_get(market_code: str, forecaster_name: str, horizon_hours: int) -> tuple[list[Forecast], dict[str, float]] | None:
    with _forecast_cache_lock:
        entry = _forecast_cache.get((market_code, forecaster_name))
    if entry:
        forecasts, metrics, cached_at = entry
        if (
            datetime.now(timezone.utc) - cached_at < timedelta(minutes=_CACHE_TTL_MINUTES)
            and len(forecasts) >= horizon_hours
        ):
            return forecasts[:horizon_hours], metrics
    return None


def _cache_set(market_code: str, forecaster_name: str, forecasts: list[Forecast], metrics: dict[str, float]) -> None:
    with _forecast_cache_lock:
        _forecast_cache[(market_code, forecaster_name)] = (forecasts, metrics, datetime.now(timezone.utc))


def _reattach_forecasts(db: Session, forecasts: list[Forecast]) -> list[Forecast] | None:
    """Load cached forecasts into the caller's session.

    The cache outlives the request that built it, so its ORM objects belong to
    a closed session and are expired after that request's commit; touching
    them raised "not bound to a Session" and pushed every later risk read onto
    the fallback path. Re-query the same rows by primary key (cheap) instead.
    Returns None if any row has since been deleted, so the caller rebuilds.
    """
    if not forecasts:
        return None
    ids = [sa_inspect(f).identity[0] for f in forecasts if sa_inspect(f).identity]
    if len(ids) != len(forecasts):
        return None
    rows = {row.id: row for row in db.scalars(select(Forecast).where(Forecast.id.in_(ids))).all()}
    if len(rows) != len(ids):
        return None
    return [rows[i] for i in ids]


def invalidate_forecast_cache(market_code: str | None = None) -> None:
    with _forecast_cache_lock:
        if market_code:
            for key in list(_forecast_cache):
                if key[0] == market_code:
                    _forecast_cache.pop(key, None)
        else:
            _forecast_cache.clear()


def _build_lock_for(market_code: str, forecaster_name: str) -> Lock:
    key = (market_code, forecaster_name)
    with _forecast_cache_lock:
        lock = _forecast_build_locks.get(key)
        if lock is None:
            lock = Lock()
            _forecast_build_locks[key] = lock
        return lock


def _to_dataframe(records: list, mapping: dict[str, str] | None = None) -> pd.DataFrame:
    rows = []
    for record in records:
        data = record.__dict__.copy()
        data.pop("_sa_instance_state", None)
        rows.append(data)
    frame = pd.DataFrame(rows)
    if mapping and not frame.empty:
        frame = frame.rename(columns=mapping)
    return frame


def list_recent_prices(db: Session, market_id: int, limit: int = 168) -> list[PricePoint]:
    stmt = (
        select(PricePoint)
        .where(PricePoint.market_id == market_id, real_prices())
        .order_by(desc(PricePoint.timestamp))
        .limit(limit)
    )
    return list(reversed(list(db.scalars(stmt).all())))


def list_price_history(
    db: Session,
    market_id: int,
    start: datetime | None = None,
    end: datetime | None = None,
) -> list[PricePoint]:
    stmt = select(PricePoint).where(PricePoint.market_id == market_id, real_prices())
    if start is not None:
        stmt = stmt.where(PricePoint.timestamp >= start)
    if end is not None:
        stmt = stmt.where(PricePoint.timestamp <= end)
    stmt = stmt.order_by(PricePoint.timestamp.asc())
    return list(db.scalars(stmt).all())


def _latest_price_at(db: Session, market_id: int) -> datetime | None:
    return db.scalar(
        select(PricePoint.timestamp)
        .where(PricePoint.market_id == market_id, real_prices())
        .order_by(desc(PricePoint.timestamp))
        .limit(1)
    )


def list_forecasts(db: Session, market_id: int, limit: int = 48) -> list[Forecast]:
    """Forecast hours after the newest real price. No price, no forecast."""
    latest = _latest_price_at(db, market_id)
    if latest is None:
        return []
    stmt = (
        select(Forecast)
        .where(
            Forecast.market_id == market_id,
            real_forecasts(),
            Forecast.forecast_for_timestamp > latest,
        )
        .order_by(Forecast.forecast_for_timestamp.asc())
        .limit(limit)
    )
    return list(db.scalars(stmt).all())


def forecast_metrics(forecasts: list[Forecast]) -> dict[str, float]:
    """Held-out scores saved with the forecast. A score we do not have is left out."""
    snapshot = (forecasts[0].feature_snapshot_json if forecasts else None) or {}
    metrics: dict[str, float] = {}
    for name in ("mae", "rmse", "directional_accuracy", "spike_precision"):
        value = snapshot.get(f"model_{name}")
        if isinstance(value, (int, float)) and np.isfinite(value):
            metrics[name] = float(value)
    return metrics


def _stored_forecasts(
    db: Session,
    market: Market,
    horizon_hours: int,
) -> tuple[list[Forecast], dict[str, float]] | None:
    """The saved curve, if it reaches the hour asked for. A shorter one would
    pass off an earlier hour's price as the later one's."""
    forecasts = list_forecasts(db, market.id, horizon_hours)
    if len(forecasts) < horizon_hours:
        return None
    return forecasts, forecast_metrics(forecasts)


def _hourly_anchor(frame: pd.DataFrame, column: str, hour: int, fallback: float) -> float:
    same_hour = frame.loc[frame["hour"] == hour, column].dropna().tail(5)
    if same_hour.empty:
        return float(fallback)
    return float(same_hour.mean())


def _hourly_regime_anchor(frame: pd.DataFrame, column: str, hour: int, day_of_week: int, fallback: float) -> float:
    same_hour = frame.loc[frame["hour"] == hour, column].dropna().tail(12)
    same_slot = frame.loc[(frame["hour"] == hour) & (frame["day_of_week"] == day_of_week), column].dropna().tail(4)
    weighted_values: list[tuple[float, float]] = []
    if not same_hour.empty:
        weighted_values.append((0.65, float(same_hour.mean())))
    if not same_slot.empty:
        weighted_values.append((0.35, float(same_slot.mean())))
    if not weighted_values:
        return float(fallback)
    weight_sum = sum(weight for weight, _ in weighted_values)
    return sum(weight * value for weight, value in weighted_values) / weight_sum


def run_forecast_for_market(
    db: Session,
    market: Market,
    horizon_hours: int = 24,
    use_cache: bool = True,
) -> tuple[list[Forecast], dict[str, float]]:
    active_forecaster = get_settings().active_forecaster.strip().lower()
    # Return cached result if still fresh
    if use_cache:
        cached = _cache_get(market.code, active_forecaster, horizon_hours)
        if cached:
            forecasts, metrics = cached
            reattached = _reattach_forecasts(db, forecasts)
            if reattached:
                return reattached, metrics
        stored = _stored_forecasts(db, market, horizon_hours)
        if stored:
            forecasts, metrics = stored
            _cache_set(market.code, active_forecaster, forecasts, metrics)
            return forecasts, metrics

    build_lock = _build_lock_for(market.code, active_forecaster)
    with build_lock:
        if use_cache:
            cached = _cache_get(market.code, active_forecaster, horizon_hours)
            if cached:
                forecasts, metrics = cached
                reattached = _reattach_forecasts(db, forecasts)
                if reattached:
                    return reattached, metrics
            stored = _stored_forecasts(db, market, horizon_hours)
            if stored:
                forecasts, metrics = stored
                _cache_set(market.code, active_forecaster, forecasts, metrics)
                return forecasts, metrics
        # Building replaces the saved curve, so always cover the longest horizon
        # the site offers.
        forecasts, metrics = _build_forecast_for_market(
            db, market, max(horizon_hours, _MIN_BUILD_HOURS), active_forecaster
        )
        return forecasts[:horizon_hours], metrics


def _build_forecast_for_market(
    db: Session,
    market: Market,
    horizon_hours: int,
    active_forecaster: str,
) -> tuple[list[Forecast], dict[str, float]]:
    prices = list(
        db.scalars(
            select(PricePoint)
            .where(PricePoint.market_id == market.id, real_prices())
            .order_by(PricePoint.timestamp.desc())
            .limit(_FORECAST_TRAINING_LIMIT)
        ).all()
    )
    prices = list(reversed(prices))
    weather = list(
        db.scalars(
            select(WeatherPoint)
            .where(WeatherPoint.market_id == market.id, real_weather())
            .order_by(WeatherPoint.timestamp.desc())
            .limit(_FORECAST_TRAINING_LIMIT)
        ).all()
    )
    weather = list(reversed(weather))
    demand = list(
        db.scalars(
            select(DemandPoint)
            .where(DemandPoint.market_id == market.id, real_demand())
            .order_by(DemandPoint.timestamp.desc())
            .limit(_FORECAST_TRAINING_LIMIT)
        ).all()
    )
    demand = list(reversed(demand))
    price_df = _to_dataframe(prices)
    weather_df = _to_dataframe(weather)
    demand_df = _to_dataframe(demand)
    if price_df.empty:
        return [], _NO_METRICS

    # Events are not an input: a headline carries no measured price effect.
    feature_frame = build_feature_frame(price_df, weather_df, demand_df)
    if len(feature_frame) < _MIN_TRAINING_HOURS:
        return [], _NO_METRICS
    model = create_forecaster(active_forecaster)
    metrics = model.train(feature_frame)
    projected = project_prices(feature_frame, model, horizon_hours)

    lock_market_data(db, market.id)
    db.execute(delete(Forecast).where(Forecast.market_id == market.id))
    db.flush()

    forecasts: list[Forecast] = []
    for item in projected:
        row = item.row
        snapshot = {
            key: round(float(row[key]), 4)
            for key in FEATURE_COLUMNS
            if key in row and np.isfinite(float(row[key]))
        }
        snapshot["sigma_price"] = round(item.sigma, 4)
        snapshot["regime"] = item.regime
        for name, value in metrics.items():
            snapshot[f"model_{name}"] = round(float(value), 4)
        forecast = Forecast(
            market_id=market.id,
            forecast_for_timestamp=pd.Timestamp(row["timestamp"]).to_pydatetime(),
            point_estimate=round(item.point, 2),
            lower_bound=round(item.point - _Z95 * item.sigma, 2),
            upper_bound=round(item.point + _Z95 * item.sigma, 2),
            currency=market_currency(market.code),
            spike_probability=round(item.spike_probability, 3),
            model_version=f"{model.model_name}{FORECAST_TAG}",
            rationale_summary=model.explain(row),
            feature_snapshot_json=snapshot,
        )
        db.add(forecast)
        forecasts.append(forecast)

    db.commit()
    for forecast in forecasts:
        db.refresh(forecast)
    _cache_set(market.code, active_forecaster, forecasts, metrics)
    return forecasts, metrics


@dataclass
class ProjectedHour:
    row: pd.Series
    point: float
    sigma: float
    spike_probability: float
    regime: str


def _known(value: float, otherwise: float = 0.0) -> float:
    """`value`, or `otherwise` where the reading is missing."""
    return float(value) if np.isfinite(value) else otherwise


_LAST_DAY = 24
_LAST_WEEK = 24 * 7
_SPIKE_WINDOW = 24 * 30
_SPIKE_QUANTILE = 0.95


def usual_shape_path(prices: np.ndarray, horizon_hours: int) -> np.ndarray:
    """The last week's average daily shape, placed on the current price level.

    The level drifts from the last day's mean towards the last week's, and the
    gap between the newest price and the shape fades over about half a day.
    `prices` are hourly, newest last, at least a week of them.
    """
    week = prices[-_LAST_WEEK:].reshape(7, _LAST_DAY)
    shape = (week - week.mean(axis=1, keepdims=True)).mean(axis=0)
    steps = np.arange(1, horizon_hours + 1)
    ahead = shape[(steps - 1) % _LAST_DAY]
    last_day, last_week = prices[-_LAST_DAY:].mean(), prices[-_LAST_WEEK:].mean()
    gap = prices[-1] - (last_day + shape[-1])
    return last_day + (last_week - last_day) * (1 - np.exp(-steps / 120)) + ahead + gap * np.exp(-steps / 12)


def past_misses(prices: np.ndarray, horizon_hours: int) -> np.ndarray | None:
    """Actual minus forecast, had `usual_shape_path` been run every 7 hours.

    One row per start, one column per hour ahead; None with too little history.
    """
    starts = range(_LAST_WEEK, len(prices) - 1, 7)
    if len(starts) < 24:
        return None
    misses = np.full((len(starts), horizon_hours), np.nan)
    for i, start in enumerate(starts):
        actual = prices[start : start + horizon_hours]
        misses[i, : len(actual)] = actual - usual_shape_path(prices[:start], horizon_hours)[: len(actual)]
    measured = np.isfinite(misses).sum(axis=0) >= 12
    return misses[:, measured] if measured.any() else None


def _typical_miss(misses: np.ndarray, horizon_hours: int) -> np.ndarray:
    typical = np.sqrt(np.nanmean(misses**2, axis=0))
    # Neighbouring hours share most of their error; a short average removes
    # the noise of a few dozen starts. Beyond the measured range, hold the last.
    smooth = pd.Series(typical).rolling(7, center=True, min_periods=1).mean().to_numpy()
    return np.concatenate([smooth, np.repeat(smooth[-1], horizon_hours - len(smooth))])


def project_prices(feature_frame: pd.DataFrame, model: ForecastModel, horizon_hours: int) -> list[ProjectedHour]:
    """Forecast hour by hour from the newest real price.

    Each hour is the average of two calculations: the trained model rolled
    forward, and the market's usual daily shape. For the model, demand, wind,
    solar and weather ahead are the market's own averages for that hour of day,
    with today's difference from them fading out.
    """
    latest = feature_frame.iloc[-1]
    latest_timestamp = pd.Timestamp(latest["timestamp"])
    history = feature_frame["price_value"].to_numpy(dtype=float)
    usual = usual_shape_path(history, horizon_hours)
    misses = past_misses(history, horizon_hours)
    errors = None if misses is None else _typical_miss(misses, horizon_hours)
    spike_level = float(np.quantile(history[-_SPIKE_WINDOW:], _SPIKE_QUANTILE))
    has_solar = bool(feature_frame["solar_generation_estimate"].notna().any())

    def usual_at(column: str, when: pd.Timestamp) -> float:
        return _hourly_regime_anchor(feature_frame, column, when.hour, int(when.day_of_week), float(latest[column]))

    drivers = ("demand_mw", "wind_generation_estimate", "solar_generation_estimate", "temperature_c")
    today = {name: _known(float(latest[name]) - usual_at(name, latest_timestamp)) for name in drivers}

    path = history[-_LAST_DAY:].tolist()
    projected: list[ProjectedHour] = []
    previous = latest
    for step in range(1, horizon_hours + 1):
        when = latest_timestamp + pd.Timedelta(hours=step)
        fade = max(0.0, 1.0 - step / 30.0)
        recent = path[-_LAST_DAY:]

        row = latest.copy()
        row["timestamp"] = when
        row["hour"] = when.hour
        row["day_of_week"] = when.day_of_week
        row["forecast_step"] = step
        for name in drivers:
            row[name] = usual_at(name, when) + today[name] * fade
        for name in ("wind_generation_estimate", "solar_generation_estimate"):
            row[name] = float(np.maximum(0.0, row[name]))
        for name in ("wind_speed", "precipitation"):
            row[name] = _hourly_anchor(feature_frame, name, when.hour, float(latest[name]))
        row["demand_change"] = row["demand_mw"] - float(previous["demand_mw"])
        row["price_lag_1"] = path[-1]
        row["price_lag_24"] = path[-_LAST_DAY]
        row["rolling_mean_24"] = float(np.mean(recent))
        row["rolling_std_24"] = float(np.std(recent))
        row["wind_to_demand_ratio"] = row["wind_generation_estimate"] / row["demand_mw"]
        row["solar_to_demand_ratio"] = row["solar_generation_estimate"] / row["demand_mw"]
        # As in training: with no solar feed, net load is demand less wind.
        renewables = row["wind_generation_estimate"] + (row["solar_generation_estimate"] if has_solar else 0.0)
        row["net_load_mw"] = row["demand_mw"] - renewables
        row["net_load_change"] = row["net_load_mw"] - float(previous["net_load_mw"])
        row["renewable_share"] = renewables / row["demand_mw"]
        row["scarcity_index"] = float(np.maximum(row["net_load_mw"] / row["demand_mw"], 0.0))

        modelled = model.predict_distribution(pd.DataFrame([row])).iloc[0]
        path.append(float(modelled["point_estimate"]))
        previous = row

        point = (float(modelled["point_estimate"]) + float(usual[step - 1])) / 2.0
        sigma = float(errors[step - 1]) if errors is not None else float(modelled["sigma_price"])
        projected.append(
            ProjectedHour(
                row=row,
                point=point,
                sigma=sigma,
                spike_probability=_chance_above(spike_level - point, step, misses, sigma),
                regime=str(modelled.get("regime", classify_regime(row))),
            )
        )
    return projected


def _chance_above(margin: float, step: int, misses: np.ndarray | None, sigma: float) -> float:
    """How often the price has come in at least `margin` above the forecast,
    counted from past misses within three hours of this many hours ahead."""
    if misses is not None:
        column = min(step - 1, misses.shape[1] - 1)
        nearby = misses[:, max(0, column - 3) : column + 4]
        return float(np.mean(nearby[np.isfinite(nearby)] > margin))
    if sigma <= 0:
        return float(margin < 0)
    return 0.5 * math.erfc(margin / (sigma * math.sqrt(2.0)))
