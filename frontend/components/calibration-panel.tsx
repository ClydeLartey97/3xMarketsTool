"use client";
/** Has the Risk figure held up against what actually happened? */
import { useEffect, useState } from "react";

import { PanelMessage } from "@/components/panel-message";
import { getRiskCalibration, type RiskCalibration } from "@/lib/api";
import { formatPercent } from "@/lib/format";

/** Below this, the breach rate says more about luck than about the model. */
const MIN_SAMPLES = 10;

const VERDICT: Record<RiskCalibration["calibration_status"], { text: string; tone: string }> = {
  collecting: { text: "Not enough results yet to judge.", tone: "text-ink/70" },
  honest: { text: "Risk figures here have matched outcomes.", tone: "text-price-up" },
  understating: { text: "Losses have been worse than the Risk figure suggested.", tone: "text-price-dn" },
  overstating: { text: "Losses have been smaller than the Risk figure suggested.", tone: "text-price-warn" },
};

export function CalibrationPanel({ marketId }: { marketId: number }) {
  const [calibration, setCalibration] = useState<RiskCalibration | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    getRiskCalibration(marketId)
      .then((result) => {
        if (!cancelled) setCalibration(result);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [marketId, attempt]);

  if (failed) {
    return (
      <PanelMessage onRetry={() => setAttempt((value) => value + 1)}>Couldn&apos;t load the track record.</PanelMessage>
    );
  }
  if (!calibration) return <PanelMessage>Loading the track record…</PanelMessage>;

  const count = calibration.sample_count;
  const target = formatPercent(calibration.claimed_breach_rate);
  const intro = `Losses should pass the model's worst-case line about ${target} of the time. This compares that with past assessments of this market.`;

  if (count < MIN_SAMPLES) {
    return (
      <div className="max-w-2xl text-[13px]">
        <p className="text-ink/70">{intro}</p>
        <p className="mt-2">
          {count === 0 ? "No assessments have" : `Only ${count} assessment${count === 1 ? " has" : "s have"}`} reached the
          end of {count === 1 ? "its" : "their"} horizon yet. It takes at least {MIN_SAMPLES} to say anything useful.
        </p>
      </div>
    );
  }

  const verdict = VERDICT[calibration.calibration_status];
  return (
    <div className="max-w-2xl text-[13px]">
      <p className="text-ink/70">{intro}</p>
      <p className={`mt-2 font-medium ${verdict.tone}`}>{verdict.text}</p>
      <dl className="mt-3 divide-y divide-seam border-y border-seam">
        {[
          ["Losses past the line", formatPercent(calibration.actual_breach_rate, 1)],
          ["Expected", formatPercent(calibration.claimed_breach_rate, 1)],
          ["Assessments checked", count.toLocaleString("en-GB")],
          ["Kupiec test p-value", calibration.kupiec_p_value.toFixed(3)],
        ].map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-2">
            <dt className="text-ink/70">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
