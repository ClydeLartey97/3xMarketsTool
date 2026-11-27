"use client";
/**
 * Gate result for the current assessment: action (clear / watch / block),
 * label, score and the first four checks.
 */
import type { RiskAssessment } from "@/types/domain";

export function DecisionGateStrip({
  data,
  loading,
}: {
  data: RiskAssessment | null;
  loading: boolean;
}) {
  const gate = data?.decision_gate;

  if (loading && !data) {
    return (
      <div className="h-20 border border-seam" />
    );
  }

  if (!gate) {
    return null;
  }

  const labelTone =
    gate.action === "clear"
      ? "text-price-up"
      : gate.action === "block"
        ? "text-price-dn"
        : "text-price-warn";

  return (
    <section aria-label="Assessment" className="border border-seam">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-seam px-4 py-2.5">
        <span className={`text-[13px] font-semibold capitalize ${labelTone}`}>{gate.action}</span>
        <span className="text-[13px] text-ink">{gate.label}</span>
        <span className="ml-auto font-mono text-[12px] text-ink/55">score {gate.score.toFixed(1)}</span>
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-4">
        {gate.checks.slice(0, 4).map((check, index) => (
          <div
            key={check.label}
            className={`px-4 py-2 ${index > 0 ? "sm:border-l sm:border-seam" : ""}`}
          >
            <dt className="truncate text-[12px] text-ink/55">{check.label}</dt>
            <dd
              className={`truncate font-mono text-[13px] ${
                check.status === "pass"
                  ? "text-ink"
                  : check.status === "fail"
                    ? "text-price-dn"
                    : "text-price-warn"
              }`}
            >
              {check.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
