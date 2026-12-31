"use client";
/** The current position if a past price move happened again, next to the base case. */
import { PanelMessage } from "@/components/panel-message";
import type { RiskAssessment } from "@/lib/api";
import { formatGbp, formatPercent, formatPrice, formatUtc, toneClass } from "@/lib/format";
import { scenarioLabel } from "@/lib/risk-scenarios";
import type { ScenarioOutcome } from "@/types/domain";

/** "Price up 41.20 EUR in 24h, as on 12 Dec, 17:00 UTC." */
function describeMove(scenario: ScenarioOutcome, horizon: number, currency: string): string | null {
  if (typeof scenario.price_move !== "number" || !scenario.happened_at) return null;
  const way = scenario.price_move < 0 ? "down" : "up";
  return `Price ${way} ${formatPrice(Math.abs(scenario.price_move), currency)} in ${horizon}h, as it was by ${formatUtc(scenario.happened_at)}.`;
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
    return <PanelMessage onRetry={onRetry}>There isn&apos;t enough price history here to measure past moves.</PanelMessage>;
  }

  const rows = [
    {
      name: "base",
      label: "Base case",
      detail: "The model's forecast.",
      risk: data.risk_gbp,
      likely: data.likely_gbp,
      upside: data.upside_gbp,
      loss: data.prob_loss,
    },
    ...data.scenarios.map((scenario) => ({
      name: scenario.name,
      label: scenarioLabel(scenario.name),
      detail: describeMove(scenario, data.horizon_hours, data.price_currency),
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
        The same position if a move this market has really made in the last 30 days happened again. Moves are on top of
        the usual daily pattern.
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
                  {row.detail ? <span className="mt-0.5 block text-[12px] text-ink/60">{row.detail}</span> : null}
                </th>
                <td className={`${num} text-price-dn`}>{formatGbp(row.risk)}</td>
                <td className={`${num} ${toneClass(row.likely)}`}>{formatGbp(row.likely, true)}</td>
                <td className={`${num} ${toneClass(row.upside)}`}>{formatGbp(row.upside, true)}</td>
                <td className={`${num} text-ink/80`}>{formatPercent(row.loss)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
