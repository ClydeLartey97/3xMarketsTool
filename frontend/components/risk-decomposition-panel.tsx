"use client";
/** How the three figures are produced, step by step, then every raw input. */
import { useMemo } from "react";

import type { RiskAssessment } from "@/lib/api";
import { formatGbp, formatPrice } from "@/lib/format";
import type { CoefficientItem } from "@/types/domain";

const GROUPS: Array<{ key: string; label: string }> = [
  { key: "result", label: "Result" },
  { key: "forecast", label: "Forecast" },
  { key: "realised_vol", label: "Realised volatility" },
  { key: "llm", label: "News (our own scoring rule)" },
  { key: "fx", label: "Currency" },
  { key: "position", label: "Position" },
];

function formatValue(value: number, unit: string): string {
  if (!Number.isFinite(value)) return "—";
  if (unit === "GBP") return formatGbp(value);
  if (unit === "%") return `${value.toFixed(3)}%`;
  if (unit === "count") return value.toLocaleString("en-GB");
  if (unit === "hours") return `${value.toFixed(0)}h`;
  if (unit.startsWith("log-return")) return value.toExponential(3);
  const text = Math.abs(value) >= 100 ? value.toFixed(2) : value.toFixed(4);
  return unit === "x" ? `${text}×` : text;
}

export function RiskDecompositionPanel({ data }: { data: RiskAssessment }) {
  const items = useMemo(() => data.coefficients?.items ?? [], [data]);
  const value = (key: string) => items.find((item) => item.key === key)?.value ?? null;
  const price = (amount: number) => formatPrice(amount, data.price_currency);
  const realisedWeight = value("realised_vol_weight");
  const reference = data.reference_price ?? data.spot_price;

  const steps: Array<{ label: string; rows: Array<[string, string]> }> = [
    {
      label: "Start from the price and the forecast",
      rows: [
        ["Latest price", price(data.spot_price)],
        [`Forecast in ${data.horizon_hours}h`, price(data.forecast_price)],
        ...(reference > data.spot_price
          ? ([["Position sized at, as the price is unusually low", price(reference)]] as Array<[string, string]>)
          : []),
      ],
    },
    {
      label: "Measure how much the price moves",
      rows: [
        ["Hourly volatility", `${data.sigma_hourly_pct.toFixed(2)}%`],
        [`Over ${data.horizon_hours}h`, `${data.sigma_return_pct.toFixed(1)}%, or ${price(data.sigma_price)}`],
        ...(realisedWeight !== null
          ? ([["Weight on recent prices", `${(realisedWeight * 100).toFixed(0)}%`]] as Array<[string, string]>)
          : []),
      ],
    },
    {
      label: "Widen the extremes when the news is heavy. This is our own rule, not a measurement",
      rows: [["Applied to volatility", `${data.tail_multiplier.toFixed(2)}×`]],
    },
    {
      label: `Simulate ${data.n_paths.toLocaleString("en-GB")} price paths and value the position on each`,
      rows: [
        ["Risk: average of the worst 5%", formatGbp(data.risk_gbp)],
        ["Likely: average of all paths", formatGbp(data.likely_gbp, true)],
        ["Upside: only 1 path in 20 does better", formatGbp(data.upside_gbp, true)],
      ],
    },
  ];

  return (
    <div className="border border-seam">
      <ol className="divide-y divide-seam text-[13px]">
        {steps.map((step, index) => (
          <li key={step.label} className="grid gap-x-6 gap-y-1.5 px-4 py-3 sm:grid-cols-2">
            <p>
              <span className="mr-2 text-ink/60">{index + 1}.</span>
              {step.label}
            </p>
            <dl className="space-y-1">
              {step.rows.map(([label, text]) => (
                <div key={label} className="flex justify-between gap-4">
                  <dt className="text-ink/65">{label}</dt>
                  <dd className="text-right tabular-nums">{text}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ol>
      <details className="border-t border-seam px-4 py-3">
        <summary className="cursor-pointer text-[13px] text-ink/75 hover:text-ink">
          All {items.length} inputs and the formula
        </summary>
        <p className="mt-3 text-[12px] leading-relaxed text-ink/70">{data.coefficients?.equation_summary}</p>
        <div className="mt-3 grid gap-x-8 gap-y-4 md:grid-cols-2">
          {GROUPS.map((group) => {
            const members = items.filter((item) => item.group === group.key);
            return members.length > 0 ? <InputGroup key={group.key} label={group.label} items={members} /> : null;
          })}
        </div>
      </details>
    </div>
  );
}

function InputGroup({ label, items }: { label: string; items: CoefficientItem[] }) {
  return (
    <section>
      <h4 className="border-b border-seam pb-1 text-[12px] font-semibold">{label}</h4>
      <dl className="mt-1.5 space-y-1.5 text-[12px]">
        {items.map((item) => (
          <div key={item.key} className="flex justify-between gap-4">
            <dt>
              {item.label}
              <span className="block text-ink/60">{item.description}</span>
            </dt>
            <dd className="shrink-0 text-right tabular-nums">{formatValue(item.value, item.unit)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
