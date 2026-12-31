from __future__ import annotations

import math

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor, HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error

from app.forecasting.base import ForecastModel
from app.forecasting.regime import REGIMES, classify_regime


# Standard normal one-sided 95% quantile.
_Z95 = 1.6449


FEATURE_COLUMNS = [
    "hour",
    "day_of_week",
    "temperature_c",
    "wind_speed",
    "wind_generation_estimate",
    "solar_generation_estimate",
    "precipitation",
    "demand_mw",
    "demand_change",
    "price_lag_1",
    "price_lag_24",
    "rolling_mean_24",
    "rolling_std_24",
    "event_count",
    "event_severity",
    "event_impact",
    "wind_to_demand_ratio",
    "solar_to_demand_ratio",
    "net_load_mw",
    "net_load_change",
    "renewable_share",
    "scarcity_index",
    "forecast_step",
]


class GradientBoostingForecastModel(ForecastModel):
    def __init__(self) -> None:
        self.model = GradientBoostingRegressor(random_state=42)
        self.residual_std = 12.0
        self.residual_std_by_regime: dict[str, float] = {regime: self.residual_std for regime in REGIMES}
        self.metrics: dict[str, float] = {}
        self.features = list(FEATURE_COLUMNS)
        self.model_name = "shape-and-model-v4"

    def _fit(self, frame: pd.DataFrame, has_gaps: bool) -> None:
        """Train on the inputs this market has. Hours with a missing reading are
        given to a model that accepts gaps, never filled in."""
        self.features = [column for column in FEATURE_COLUMNS if frame[column].notna().any()]
        if has_gaps:
            self.model = HistGradientBoostingRegressor(random_state=42)
        else:
            self.model = GradientBoostingRegressor(random_state=42)
        self.model.fit(frame[self.features], frame["price_value"])

    def _blend(self, frame: pd.DataFrame, model_pred: np.ndarray | pd.Series) -> np.ndarray:
        """The trained model, steadied by yesterday's price and the daily mean.

        This used to add hand-typed amounts for demand, wind and events. Scored
        on real prices they pushed every market too high, so they are gone.
        """
        return (
            0.48 * np.asarray(model_pred)
            + 0.24 * frame["price_lag_24"].to_numpy()
            + 0.18 * frame["rolling_mean_24"].to_numpy()
            + 0.10 * frame["price_lag_1"].to_numpy()
        )

    def train(self, frame: pd.DataFrame) -> dict[str, float]:
        split_idx = max(int(len(frame) * 0.8), 48)
        train_frame = frame.iloc[:split_idx]
        test_frame = frame.iloc[split_idx:]

        # Judged on every hour: a feed that stops late leaves gaps only at the end.
        used = [column for column in FEATURE_COLUMNS if train_frame[column].notna().any()]
        self._fit(train_frame, has_gaps=bool(frame[used].isna().any().any()))
        if not test_frame.empty:
            model_preds = self.model.predict(test_frame[self.features])
            preds = self._blend(test_frame, model_preds)
            residuals = test_frame["price_value"] - preds
            self.residual_std = float(max(residuals.std(ddof=0), 4.0))
            self.residual_std_by_regime = self._fit_regime_sigmas(test_frame, residuals)
            direction = ((preds - test_frame["price_lag_1"]) > 0) == ((test_frame["price_value"] - test_frame["price_lag_1"]) > 0)
            actual_spike = test_frame["price_value"] > (
                test_frame["rolling_mean_24"] + (1.4 * test_frame["rolling_std_24"].clip(lower=8.0))
            )
            predicted_spike = preds > (
                test_frame["rolling_mean_24"] + (1.25 * test_frame["rolling_std_24"].clip(lower=8.0))
            )
            true_positive = float((actual_spike & predicted_spike).sum())
            predicted_positive = float(predicted_spike.sum())
            self.metrics = {
                "mae": round(float(mean_absolute_error(test_frame["price_value"], preds)), 2),
                "rmse": round(float(math.sqrt(mean_squared_error(test_frame["price_value"], preds))), 2),
                "directional_accuracy": round(float(direction.mean()), 3),
                "spike_precision": round(true_positive / predicted_positive, 3) if predicted_positive else 0.0,
            }
        else:
            self.residual_std_by_regime = {regime: self.residual_std for regime in REGIMES}
            self.metrics = {}
        return self.metrics

    def _fit_regime_sigmas(self, frame: pd.DataFrame, residuals: pd.Series) -> dict[str, float]:
        regimes = frame.apply(classify_regime, axis=1)
        counts = regimes.value_counts()
        if any(int(counts.get(regime, 0)) < 24 for regime in REGIMES):
            return {regime: self.residual_std for regime in REGIMES}

        residuals_by_regime: dict[str, float] = {}
        for regime in REGIMES:
            regime_residuals = residuals.loc[regimes == regime]
            residuals_by_regime[regime] = float(max(regime_residuals.std(ddof=0), 4.0))
        return residuals_by_regime

    def predict(self, frame: pd.DataFrame) -> pd.Series:
        model_pred = self.model.predict(frame[self.features])
        return pd.Series(self._blend(frame, model_pred), index=frame.index)

    def predict_distribution(self, frame: pd.DataFrame) -> pd.DataFrame:
        preds = self.predict(frame)
        regimes = frame.apply(classify_regime, axis=1)
        base_sigma = np.array(
            [self.residual_std_by_regime.get(str(regime), self.residual_std) for regime in regimes],
            dtype=float,
        )
        horizon_scale = 1.0 + frame["forecast_step"].fillna(0.0).clip(lower=0.0).to_numpy() / 18.0
        sigma = base_sigma * horizon_scale
        band_width = _Z95 * sigma
        return pd.DataFrame(
            {
                "point_estimate": preds,
                "lower_bound": preds - band_width,
                "upper_bound": preds + band_width,
                "sigma_price": sigma,
                "regime": regimes.to_numpy(),
            },
            index=frame.index,
        )

    def explain(self, row: pd.Series) -> str:
        inputs = ["past prices"]
        if np.isfinite(float(row["demand_mw"])):
            inputs.append("demand")
        if np.isfinite(float(row["wind_generation_estimate"])):
            inputs.append("wind")
        if np.isfinite(float(row["solar_generation_estimate"])):
            inputs.append("solar")
        if np.isfinite(float(row["temperature_c"])):
            inputs.append("temperature")
        listed = inputs[0] if len(inputs) == 1 else ", ".join(inputs[:-1]) + " and " + inputs[-1]
        return (
            f"Average of a model trained on {listed}, and this market's usual price for the hour "
            "over the last week."
        )
