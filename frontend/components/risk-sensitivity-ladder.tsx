"use client";
/**
 * How much Risk moves when one model input is 25% lower or higher.
 *
 * Runs on the backend, which allows only a few runs a minute across all
 * visitors, so results are cached per market, direction and horizon. P&L is
 * linear in position size, so the size never needs its own run.
 */
import { useEffect, useState } from "react";

import { PanelMessage } from "@/components/panel-message";
import {
  runRiskSensitivity,
  type RiskAssessment,
  type RiskSensitivityResponse,
  type SensitivityCoefficient,
} from "@/lib/api";
import { formatGbp } from "@/lib/format";

const INPUTS: Array<{ key: SensitivityCoefficient; label: string; note: string }> = [
  { key: "sigma_hourly", label: "Volatility", note: "How much the price moves each hour" },
  { key: "tail_multiplier", label: "Tail multiplier", note: "Extra weight on extreme moves" },
  { key: "drift_hourly", label: "Drift", note: "Expected direction of the price" },
];

const REFERENCE_POSITION = 10_000;
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; result: RiskSensitivityResponse }>();

export function RiskSensitivityLadder({ data }: { data: RiskAssessment }) {
  const { market_code: marketCode, direction, horizon_hours: horizon } = data;
  const key = `${marketCode}|${direction}|${horizon}`;
  const [state, setState] = useState<{ key: string; result: RiskSensitivityResponse | null; error: string | null }>({
    key: "",
    result: null,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) {
      setState({ key, result: cached.result, error: null });
      return;
    }
    let cancelled = false;
    setState({ key, result: null, error: null });
    // Wait for the inputs to settle: runs are limited.
    const timer = setTimeout(() => {
      runRiskSensitivity({
        market_code: marketCode,
        position_gbp: REFERENCE_POSITION,
        horizon_hours: horizon,
        direction: direction === "short" ? "short" : "long",
        n_paths: 500,
        coefficients_to_perturb: INPUTS.map((input) => input.key),
      })
        .then((result) => {
          cache.set(key, { at: Date.now(), result });
          if (!cancelled) setState({ key, result, error: null });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const limited = error instanceof Error && error.message.includes("429");
          setState({
            key,
            result: null,
            error: limited
              ? "Too many sensitivity runs in the last minute. Wait a moment."
              : "Couldn't run the sensitivity test.",
          });
        });
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, marketCode, direction, horizon, attempt]);

  if (state.error) {
    return <PanelMessage onRetry={() => setAttempt((value) => value + 1)}>{state.error}</PanelMessage>;
  }
  const result = state.key === key ? state.result : null;
  if (!result) return <PanelMessage>Running the sensitivity test…</PanelMessage>;

  return (
    <div className="overflow-x-auto border border-seam">
      <table className="w-full border-collapse text-[13px] tabular-nums">
        <thead>
          <tr className="border-b border-seam bg-surface text-right text-[12px] text-ink/65">
            <th scope="col" className="px-3 py-2 text-left font-medium">Input</th>
            {result.perturbations_pct.map((change) => (
              <th key={change} scope="col" className="px-3 py-2 font-medium">
                {change === 0 ? "Now" : `${change > 0 ? "+" : ""}${change}%`}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row) => {
            const input = INPUTS.find((item) => item.key === row.coefficient);
            const base = row.cells.find((cell) => cell.perturbation_pct === 0)?.risk_gbp ?? 0;
            return (
              <tr key={row.coefficient} className="border-b border-seam last:border-b-0">
                <th scope="row" className="px-3 py-2.5 text-left font-normal">
                  {input?.label ?? row.coefficient}
                  <span className="mt-0.5 hidden text-[12px] text-ink/60 sm:block">{input?.note}</span>
                </th>
                {row.cells.map((cell) => {
                  const ratio = base > 0 ? cell.risk_gbp / base : 1;
                  const change = Math.round((ratio - 1) * 100);
                  return (
                    <td key={cell.perturbation_pct} className="px-3 py-2.5 text-right align-top">
                      {formatGbp(data.risk_gbp * ratio)}
                      {cell.perturbation_pct !== 0 ? (
                        <span
                          className={`block text-[12px] ${
                            change > 0 ? "text-price-dn" : change < 0 ? "text-price-up" : "text-ink/60"
                          }`}
                        >
                          {change === 0 ? "no change" : `${change > 0 ? "+" : ""}${change}%`}
                        </span>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
