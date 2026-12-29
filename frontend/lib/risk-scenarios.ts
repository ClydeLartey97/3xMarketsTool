/**
 * Stress scenarios sent with every assessment. Same shocks as
 * PRESET_SCENARIOS in backend/app/services/risk_engine.py; keep them in step.
 */
export const RISK_SCENARIOS = [
  { name: "wind_drop_30pct", label: "Wind drop 30%", sigma_multiplier: 1.25, drift_shift: 0.004, spot_shock_pct: 0.04 },
  { name: "outage_2gw", label: "Outage 2 GW", sigma_multiplier: 1.4, drift_shift: 0.008, spot_shock_pct: 0.08 },
  { name: "heatwave_+5C", label: "Heatwave +5°C", sigma_multiplier: 1.3, drift_shift: 0.006, spot_shock_pct: 0.05 },
  { name: "gas_spike_+50pct", label: "Gas spike +50%", sigma_multiplier: 1.2, drift_shift: 0.01, spot_shock_pct: 0.1 },
] as const;

export function scenarioLabel(name: string): string {
  return RISK_SCENARIOS.find((scenario) => scenario.name === name)?.label ?? name.replace(/_/g, " ");
}
