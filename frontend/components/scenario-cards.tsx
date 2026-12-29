"use client";
/** The current position under each stress scenario, next to the base case. */
import { PanelMessage } from "@/components/panel-message";
import type { RiskAssessment } from "@/lib/api";
import { formatGbp, formatPercent, toneClass } from "@/lib/format";
import { RISK_SCENARIOS, scenarioLabel } from "@/lib/risk-scenarios";

/** "Price +4% now, then +0.4% an hour. Volatility ×1.25." */
function describeShock(name: string): string | null {
  const shock = RISK_SCENARIOS.find((scenario) => scenario.name === name);
  if (!shock) return null;
  const now = (shock.spot_shock_pct * 100).toFixed(0);
  const hourly = (shock.drift_shift * 100).toFixed(1);
  return `Price +${now}% at once, then drifting +${hourly}% an hour. Volatility ×${shock.sigma_multiplier}.`;
}

export function ScenarioCards({
  data,
  loading,
  onRetry,
}: {
  data: RiskAssessment | null;
  loading: boolean;
  onRetry: () => void;
}) {
  if (!data) {
    return <PanelMessage>{loading ? "Running scenarios…" : "Scenarios appear once the assessment has run."}</PanelMessage>;
  }
  if (data.scenarios.length === 0) {
    return <PanelMessage onRetry={onRetry}>Scenario results aren&apos;t available right now.</PanelMessage>;
  }

  const rows = [
    {
      name: "base",
      label: "Base case",
      detail: "The model's forecast with no shock.",
      risk: data.risk_gbp,
      likely: data.likely_gbp,
      upside: data.upside_gbp,
      loss: data.prob_loss,
    },
    ...data.scenarios.map((scenario) => ({
      name: scenario.name,
      label: scenarioLabel(scenario.name),
      detail: describeShock(scenario.name),
      risk: scenario.risk_gbp,
      likely: scenario.likely_gbp,
      upside: scenario.upside_gbp,
      loss: scenario.prob_loss,
    })),
  ];
  const num = "whitespace-nowrap px-3 py-2.5 text-right align-top tabular-nums";
  const head = "whitespace-nowrap px-3 py-2 text-right font-medium";

  return (
    <>
      <p className="mb-3 max-w-2xl text-[13px] text-ink/65">
        The same position if one of these happened now. All four push prices up, so they help a long
        position and hurt a short one.
      </p>
      <div className="overflow-x-auto border border-seam">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-seam bg-surface text-[12px] text-ink/65">
              <th scope="col" className="px-3 py-2 text-left font-medium">Scenario</th>
              <th scope="col" className={head}>Risk</th>
              <th scope="col" className={head}>Likely</th>
              <th scope="col" className={head}>Upside</th>
              <th scope="col" className={head}>Chance of loss</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name} className={`border-b border-seam last:border-b-0 ${row.name === "base" ? "bg-surface/60" : ""}`}>
                <th scope="row" className="min-w-[9rem] px-3 py-2.5 text-left font-normal text-ink">
                  {row.label}
                  {row.detail ? <span className="mt-0.5 hidden text-[12px] text-ink/60 sm:block">{row.detail}</span> : null}
                </th>
                <td className={`${num} text-price-dn`}>{formatGbp(row.risk)}</td>
                <td className={`${num} ${toneClass(row.likely)}`}>{formatGbp(row.likely, true)}</td>
                <td className={`${num} text-price-up`}>{formatGbp(row.upside, true)}</td>
                <td className={`${num} text-ink/80`}>{formatPercent(row.loss)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
