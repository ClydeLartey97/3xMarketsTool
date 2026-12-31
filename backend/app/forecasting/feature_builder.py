from __future__ import annotations

import pandas as pd

WEATHER_COLUMNS = [
    "temperature_c",
    "wind_speed",
    "precipitation",
    "wind_generation_estimate",
    "solar_generation_estimate",
]


def build_feature_frame(
    prices: pd.DataFrame,
    weather: pd.DataFrame,
    demand: pd.DataFrame,
    events: pd.DataFrame | None = None,
) -> pd.DataFrame:
    """One row per priced hour. A reading nobody published stays NaN."""
    if weather.empty:
        weather = pd.DataFrame({"timestamp": prices["timestamp"], **{c: float("nan") for c in WEATHER_COLUMNS}})
    if demand.empty:
        demand = pd.DataFrame({"timestamp": prices["timestamp"], "demand_mw": float("nan")})
    frame = prices.merge(weather, on="timestamp", how="left").merge(demand, on="timestamp", how="left")
    if events is not None and not events.empty:
        event_features = (
            events.groupby("timestamp")
            .agg(
                event_count=("severity_score", "sum"),
                event_severity=("severity_score", "max"),
                event_impact=("impact_pct", "sum"),
            )
            .reset_index()
        )
        frame = frame.merge(event_features, on="timestamp", how="left")
    else:
        frame["event_count"] = 0.0
        frame["event_severity"] = 0.0
        frame["event_impact"] = 0.0

    for column in [*WEATHER_COLUMNS, "demand_mw"]:
        frame[column] = pd.to_numeric(frame[column], errors="coerce")

    frame = frame.sort_values("timestamp").drop_duplicates(subset="timestamp", keep="last").reset_index(drop=True)
    frame["hour"] = frame["timestamp"].dt.hour
    frame["day_of_week"] = frame["timestamp"].dt.dayofweek

    # Lags and changes go by the clock, not by row, so a missing hour is not
    # bridged with a neighbour from another time.
    by_time = frame.set_index("timestamp")

    def earlier(column: str, hours: int) -> pd.Series:
        return by_time[column].reindex(by_time.index - pd.Timedelta(hours=hours)).reset_index(drop=True)

    frame["price_lag_1"] = earlier("price_value", 1)
    frame["price_lag_24"] = earlier("price_value", 24)
    frame["rolling_mean_24"] = frame["price_value"].rolling(24, min_periods=1).mean()
    frame["rolling_std_24"] = frame["price_value"].rolling(24, min_periods=1).std().fillna(0.0)
    frame["demand_change"] = frame["demand_mw"] - earlier("demand_mw", 1)
    demand_mw = frame["demand_mw"].where(frame["demand_mw"] > 0)
    # Where a market publishes no solar total at all, net load is demand less wind.
    solar_mw = frame["solar_generation_estimate"]
    if solar_mw.isna().all():
        solar_mw = pd.Series(0.0, index=frame.index)
    renewables = frame["wind_generation_estimate"] + solar_mw
    frame["wind_to_demand_ratio"] = frame["wind_generation_estimate"] / demand_mw
    frame["solar_to_demand_ratio"] = frame["solar_generation_estimate"] / demand_mw
    frame["net_load_mw"] = frame["demand_mw"] - renewables
    frame["net_load_change"] = frame["net_load_mw"].diff()
    frame["renewable_share"] = renewables / demand_mw
    frame["scarcity_index"] = (frame["net_load_mw"] / demand_mw).clip(lower=0.0)
    frame["forecast_step"] = 0

    for column in ("event_count", "event_severity", "event_impact"):
        frame[column] = frame[column].fillna(0.0)

    return frame.dropna(subset=["price_value", "price_lag_1", "price_lag_24"]).reset_index(drop=True)
