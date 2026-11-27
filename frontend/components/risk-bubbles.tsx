"use client";
/**
 * Risk / Likely / Upside for the current position, as a three-column stat
 * row. Values are in GBP; colour sits only on the numerals.
 */
import type { RiskAssessment } from "@/lib/api";

export type RiskBubblesProps = {
  data: RiskAssessment | null;
  loading: boolean;
  error?: string | null;
  /** Smaller layout for tight screens / embedded contexts. */
  size?: "lg" | "md";
};

type Tone = "risk" | "likely" | "upside";

const TONE_TEXT: Record<Tone, string> = {
  risk: "text-price-dn",
  likely: "text-ink",
  upside: "text-price-up",
};

function formatGbp(value: number, signed = false): string {
  const sign = value < 0 ? "-" : signed && value > 0 ? "+" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}£${(abs / 1_000_000).toFixed(2)}m`;
  if (abs >= 10_000) return `${sign}£${(abs / 1000).toFixed(1)}k`;
  if (abs >= 1000) return `${sign}£${(abs / 1000).toFixed(2)}k`;
  return `${sign}£${abs.toFixed(0)}`;
}

export function RiskBubbles({ data, loading, error, size = "lg" }: RiskBubblesProps) {
  const pending = loading && !data;
  const valueSize = size === "lg" ? "text-[26px]" : "text-lg";

  const stats: Array<{ tone: Tone; label: string; note: string; value: number; signed: boolean }> = [
    { tone: "risk", label: "Risk", note: "Mean loss, worst 5% of paths", value: data?.risk_gbp ?? 0, signed: false },
    { tone: "likely", label: "Likely", note: "Mean outcome, all paths", value: data?.likely_gbp ?? 0, signed: true },
    { tone: "upside", label: "Upside", note: "Mean gain, best 5% of paths", value: data?.upside_gbp ?? 0, signed: true },
  ];

  return (
    <div>
      <div className="grid grid-cols-1 border border-seam sm:grid-cols-3">
        {stats.map((stat, index) => (
          <div
            key={stat.tone}
            className={`px-4 py-3 ${index > 0 ? "border-t border-seam sm:border-l sm:border-t-0" : ""}`}
          >
            <p className="text-[12px] text-ink/55">{stat.label}</p>
            <p className={`mt-1 font-mono font-medium tabular-nums ${valueSize} ${TONE_TEXT[stat.tone]}`}>
              {pending ? "—" : formatGbp(stat.value, stat.signed)}
            </p>
            <p className="mt-0.5 text-[12px] text-ink/45">{stat.note}</p>
          </div>
        ))}
      </div>
      {error ? <p className="mt-2 text-[12px] text-price-dn">{error}</p> : null}
    </div>
  );
}
