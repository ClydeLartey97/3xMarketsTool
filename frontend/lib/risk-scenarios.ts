/**
 * Scenarios sent with every assessment. The backend measures each one from
 * this market's own published prices (MEASURED_SCENARIOS in risk_engine.py).
 */
export const RISK_SCENARIOS = [
  { name: "biggest_rise", label: "Biggest rise" },
  { name: "rise_1_in_20", label: "1 in 20 rise" },
  { name: "fall_1_in_20", label: "1 in 20 fall" },
  { name: "biggest_fall", label: "Biggest fall" },
] as const;

export function scenarioLabel(name: string): string {
  return RISK_SCENARIOS.find((scenario) => scenario.name === name)?.label ?? name.replace(/_/g, " ");
}
