"use client";
/**
 * One-line summary pinned under the header on small screens once the ticket's
 * figures have scrolled away. Large screens keep the ticket itself in view.
 */
import type { RiskAssessment } from "@/lib/api";
import { formatGbp } from "@/lib/format";
import { useHeaderHeight } from "@/lib/use-header-height";

export function RiskStickyBar({
  visible,
  data,
  onEdit,
}: {
  visible: boolean;
  data: RiskAssessment | null;
  onEdit: () => void;
}) {
  const headerHeight = useHeaderHeight();
  if (!visible || !data) return null;

  const values = [
    { label: "Risk", value: formatGbp(data.risk_gbp), tone: "text-price-dn" },
    { label: "Likely", value: formatGbp(data.likely_gbp, true), tone: "text-ink" },
    { label: "Upside", value: formatGbp(data.upside_gbp, true), tone: "text-price-up" },
  ];

  return (
    <div
      role="region"
      aria-label="Position summary"
      className="fixed inset-x-0 z-40 border-b border-seam bg-bg lg:hidden"
      style={{ top: headerHeight }}
    >
      <div className="flex h-10 items-center gap-4 px-4 text-[13px] sm:gap-6 sm:px-6">
        {values.map((item) => (
          <span key={item.label} className="whitespace-nowrap">
            <span className="mr-1.5 text-[12px] text-ink/60">{item.label}</span>
            <span className={`tabular-nums ${item.tone}`}>{item.value}</span>
          </span>
        ))}
        <button
          type="button"
          onClick={onEdit}
          className="ml-auto h-7 rounded border border-seam px-2.5 text-[12px] text-ink/75 hover:border-seam-hi hover:text-ink"
        >
          Edit
        </button>
      </div>
    </div>
  );
}
