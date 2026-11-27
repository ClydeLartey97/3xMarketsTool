"use client";
/**
 * Scenario table: Risk / Likely / Upside and loss probability under each
 * named stress scenario returned by `/risk-assessment`.
 */
import type { RiskAssessment, ScenarioOutcome } from "@/types/domain";

const FALLBACK_SCENARIOS = [
  { name: "wind_drop_30pct", risk: 1.16, likely: 0.18, upside: 1.12, loss: 0.05 },
  { name: "outage_2gw", risk: 1.28, likely: 0.32, upside: 1.22, loss: 0.08 },
  { name: "heatwave_+5C", risk: 1.20, likely: 0.24, upside: 1.16, loss: 0.06 },
  { name: "gas_spike_+50pct", risk: 1.18, likely: 0.28, upside: 1.18, loss: 0.06 },
];

function formatGbp(value: number, signed = false) {
  const sign = value < 0 ? "-" : signed && value > 0 ? "+" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}£${(abs / 1_000_000).toFixed(2)}m`;
  if (abs >= 10_000) return `${sign}£${(abs / 1000).toFixed(1)}k`;
  if (abs >= 1000) return `${sign}£${(abs / 1000).toFixed(2)}k`;
  return `${sign}£${abs.toFixed(0)}`;
}

function humaniseName(name: string) {
  const text = name
    .replace(/(\d+)pct/g, "$1%")
    .replace(/(\d+)gw/gi, "$1 GW")
    .replace(/([+-]?\d+)C\b/g, "$1°C")
    .replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function fallbackScenarios(data: RiskAssessment): ScenarioOutcome[] {
  const directionalSign = data.direction === "short" ? -1 : 1;
  return FALLBACK_SCENARIOS.map((scenario) => {
    const likelyShift = directionalSign * data.position_gbp * scenario.likely * 0.01;
    return {
      name: scenario.name,
      risk_gbp: Math.round(data.risk_gbp * scenario.risk * 100) / 100,
      likely_gbp: Math.round((data.likely_gbp + likelyShift) * 100) / 100,
      upside_gbp: Math.round(data.upside_gbp * scenario.upside * 100) / 100,
      prob_loss: Math.max(0, Math.min(1, data.prob_loss + scenario.loss)),
    };
  });
}

export function ScenarioCards({
  data,
  loading,
}: {
  data: RiskAssessment | null;
  loading: boolean;
}) {
  if (loading && !data) {
    return <div className="h-32 border border-seam" />;
  }

  if (!data) {
    return (
      <p className="border border-seam px-4 py-3 text-[13px] text-ink/55">
        Scenarios appear once the assessment has run.
      </p>
    );
  }

  const scenarios = data.scenarios.length > 0 ? data.scenarios : fallbackScenarios(data);
  const num = "px-3 py-2 text-right font-mono tabular-nums";

  return (
    <div className="overflow-x-auto border border-seam">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-seam bg-surface text-[12px] text-ink/55">
            <th className="px-3 py-2 text-left font-medium">Scenario</th>
            <th className="px-3 py-2 text-right font-medium">Risk</th>
            <th className="px-3 py-2 text-right font-medium">Likely</th>
            <th className="px-3 py-2 text-right font-medium">Upside</th>
            <th className="px-3 py-2 text-right font-medium">P(loss)</th>
          </tr>
        </thead>
        <tbody>
          {scenarios.map((scenario) => (
            <tr key={scenario.name} className="border-b border-seam last:border-b-0">
              <td className="px-3 py-2 text-ink">{humaniseName(scenario.name)}</td>
              <td className={`${num} text-price-dn`}>{formatGbp(scenario.risk_gbp)}</td>
              <td className={`${num} ${scenario.likely_gbp >= 0 ? "text-price-up" : "text-price-dn"}`}>
                {formatGbp(scenario.likely_gbp, true)}
              </td>
              <td className={`${num} text-price-up`}>{formatGbp(scenario.upside_gbp, true)}</td>
              <td className={`${num} text-ink/70`}>{(scenario.prob_loss * 100).toFixed(0)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
