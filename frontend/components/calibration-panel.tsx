"use client";

import { useEffect, useState } from "react";

import { getRiskCalibration, type RiskCalibration } from "@/lib/api";

function formatPct(value: number) {
  return `${(value * 100).toFixed(1)}%`;
}

export function CalibrationPanel({ marketId }: { marketId: number }) {
  const [calibration, setCalibration] = useState<RiskCalibration | null>(null);

  useEffect(() => {
    let cancelled = false;
    getRiskCalibration(marketId)
      .then((result) => {
        if (!cancelled) setCalibration(result);
      })
      .catch(() => {
        if (!cancelled) setCalibration(null);
      });
    return () => {
      cancelled = true;
    };
  }, [marketId]);

  const status = calibration?.calibration_status ?? "collecting";
  const tone =
    status === "honest"
      ? "text-price-up"
      : status === "understating"
        ? "text-price-dn"
        : "text-price-warn";

  return (
    <section className="border border-seam px-4 pb-1 pt-4">
      <h3 className="text-[13px] font-semibold text-ink">Calibration</h3>
      <h3 className={`mt-1 text-[13px] font-medium ${tone}`}>
        {status.charAt(0).toUpperCase() + status.slice(1)}
      </h3>
      <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
        <div className="">
          <p className="eyebrow text-[9px] text-ink/35">Actual breach</p>
          <p className="mt-1 font-mono text-lg tabular-nums text-ink">
            {calibration ? formatPct(calibration.actual_breach_rate) : "—"}
          </p>
        </div>
        <div className="">
          <p className="eyebrow text-[9px] text-ink/35">Target</p>
          <p className="mt-1 font-mono text-lg tabular-nums text-ink">
            {calibration ? formatPct(calibration.claimed_breach_rate) : "5.0%"}
          </p>
        </div>
      </div>
      <p className="mt-3 text-[11px] tabular-nums text-ink/45">
        {calibration ? `${calibration.sample_count} reads · Kupiec p ${calibration.kupiec_p_value.toFixed(3)}` : "0 reads"}
      </p>
    </section>
  );
}
