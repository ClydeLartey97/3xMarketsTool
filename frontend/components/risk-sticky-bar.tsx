"use client";
/**
 * Summary bar pinned under the app header once the Risk / Likely / Upside
 * row has scrolled away. "Edit" scrolls back up and focuses the inputs.
 * On phones it collapses to a single line that expands on tap.
 */
import { useState } from "react";

import { useHeaderHeight } from "@/lib/use-header-height";

import type { RiskAssessment } from "@/lib/api";


export type RiskStickyBarProps = {
  visible: boolean;
  data: RiskAssessment | null;
  loading: boolean;
  marketName: string;
  onEdit: () => void;
};

function formatGbp(value: number, signed = false): string {
  const sign = value < 0 ? "-" : signed && value > 0 ? "+" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}£${(abs / 1_000_000).toFixed(2)}m`;
  if (abs >= 10_000) return `${sign}£${(abs / 1000).toFixed(1)}k`;
  if (abs >= 1000) return `${sign}£${(abs / 1000).toFixed(2)}k`;
  return `${sign}£${abs.toFixed(0)}`;
}

export function RiskStickyBar({
  visible,
  data,
  loading,
  marketName,
  onEdit,
}: RiskStickyBarProps) {
  const [mobileExpandRequested, setMobileExpandRequested] = useState(false);
  const headerHeight = useHeaderHeight();
  const mobileExpanded = visible && mobileExpandRequested;

  const risk = data ? formatGbp(data.risk_gbp) : loading ? "…" : "—";
  const likely = data ? formatGbp(data.likely_gbp, true) : loading ? "…" : "—";
  const upside = data ? formatGbp(data.upside_gbp, true) : loading ? "…" : "—";
  const likelyTone: "up" | "dn" = data && data.likely_gbp < 0 ? "dn" : "up";

  return (
    <>
      <div
        aria-hidden={!visible}
        aria-label="Position summary"
        className={`fixed inset-x-0 z-40 hidden border-b border-seam bg-bg sm:block ${
          visible ? "" : "pointer-events-none invisible"
        }`}
        style={{ top: headerHeight }}
      >
        <div className="mx-auto flex h-9 max-w-[1440px] items-center gap-6 px-6 text-[13px]">
          <span className="truncate text-ink/70">{marketName}</span>
          <SummaryValue label="Risk" value={risk} tone="text-price-dn" />
          <SummaryValue
            label="Likely"
            value={likely}
            tone={likelyTone === "up" ? "text-price-up" : "text-price-dn"}
          />
          <SummaryValue label="Upside" value={upside} tone="text-price-up" />
          <button
            type="button"
            onClick={onEdit}
            title="Edit position"
            className="ml-auto h-6 rounded border border-seam px-2 text-[12px] text-ink/70 hover:border-seam-hi hover:text-ink"
          >
            Edit
          </button>
        </div>
      </div>

      {/* Mobile (< sm): slim top bar that can expand to a sheet */}
      <div
        aria-hidden={!visible}
        className={`fixed inset-x-0 z-40 border-b border-seam bg-bg sm:hidden ${visible ? "" : "pointer-events-none invisible"}`}
        style={{ top: headerHeight }}
      >
        <button
          type="button"
          onClick={() => setMobileExpandRequested((v) => !v)}
          className="flex w-full items-center gap-3 px-4 py-2 text-left"
        >
          <span className="max-w-[9rem] truncate text-[12px] text-ink/60">{marketName}</span>
          <span className="inline-flex items-baseline gap-1.5">
            <span className="text-xs font-medium text-ink/40">Risk</span>
            <span className="text-sm font-semibold tabular-nums text-price-dn">{risk}</span>
          </span>
          <span className="ml-auto text-xs text-ink/40">{mobileExpanded ? "−" : "···"}</span>
        </button>
        {mobileExpanded ? (
          <div className="border-t border-seam bg-surface px-4 pb-3 pt-2">
            <div className="grid grid-cols-3 gap-2">
              <CompactCell label="Risk" value={risk} tone="dn" />
              <CompactCell label="Likely" value={likely} tone={likelyTone} />
              <CompactCell label="Upside" value={upside} tone="up" />
            </div>
            <button
              type="button"
              onClick={onEdit}
              className="mt-2 w-full rounded border border-seam px-3 py-1.5 text-[12px] text-ink/70"
            >
              Edit inputs
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}

function SummaryValue({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className="text-[12px] text-ink/50">{label}</span>
      <span className={`font-mono tabular-nums ${tone}`}>{value}</span>
    </span>
  );
}

function CompactCell({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "up" | "dn";
}) {
  const toneClass = tone === "up" ? "text-price-up" : "text-price-dn";
  return (
    <div className="px-1 py-1 text-center">
      <p className="text-[11px] font-medium text-ink/45">{label}</p>
      <p className={`mt-0.5 text-sm font-semibold tabular-nums ${toneClass}`}>{value}</p>
    </div>
  );
}
