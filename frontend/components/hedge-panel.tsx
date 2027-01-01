"use client";
/** Which other markets would have steadied a position in this one. */
import { cellClass, DataTable, numberClass } from "@/components/data-table";
import { LivePanel } from "@/components/live-panel";
import { PanelMessage } from "@/components/panel-message";
import type { HedgePartner, Hedges, RiskAssessment } from "@/lib/api";
import { formatDay, formatNumber, formatPercent, formatSize } from "@/lib/format";
import { useLiveData } from "@/lib/use-live-data";

export function HedgePanel({ marketCode, risk }: { marketCode: string; risk: RiskAssessment | null }) {
  const live = useLiveData<Hedges>("/measured/hedges");
  return (
    <LivePanel live={live} name="the hedge figures">
      {(data) => <HedgeTable partners={data.markets[marketCode] ?? []} windowDays={data.window_days} minCut={data.min_cut} risk={risk} />}
    </LivePanel>
  );
}

function HedgeTable({
  partners,
  windowDays,
  minCut,
  risk,
}: {
  partners: HedgePartner[];
  windowDays: number;
  minCut: number;
  risk: RiskAssessment | null;
}) {
  if (partners.length === 0) {
    return <PanelMessage>There is not enough price history for this market to work out a hedge.</PanelMessage>;
  }
  const useful = partners.filter((partner) => partner.useful);
  const rejected = partners.filter((partner) => !partner.useful);
  const held = risk ? positionMwh(risk) : null;
  const action = risk?.direction === "short" ? "Buy" : "Sell";

  return (
    <div className="space-y-3">
      {useful.length > 0 ? (
        <>
          <p className="max-w-3xl text-[13px] text-ink/75">
            Trading the opposite way in one of these markets would have made the value of a position here steadier.
            {risk && held !== null
              ? ` Your ${risk.direction} position of ${formatSize(risk.position_gbp)} is about ${formatNumber(held)} MWh.`
              : ""}
          </p>
          <DataTable
            columns={[
              { label: `${action} in` },
              { label: "MWh for each 1 held", align: "right" },
              ...(held !== null ? [{ label: "For your position", align: "right" as const }] : []),
              { label: "Daily swings cut by", align: "right", title: "With the 90% range" },
              { label: "Months it helped", align: "right", className: "hidden sm:table-cell" },
            ]}
          >
            {useful.map((partner) => (
              <tr key={partner.market_code}>
                <td className={cellClass}>{partner.market_name}</td>
                <td className={numberClass}>{partner.ratio.toFixed(2)}</td>
                {held !== null ? <td className={numberClass}>{formatNumber(held * partner.ratio)} MWh</td> : null}
                <td className={numberClass}>
                  {formatPercent(partner.cut)}
                  <span className="block text-[12px] text-ink/60">
                    {formatPercent(partner.cut_low)} to {formatPercent(partner.cut_high)}
                  </span>
                </td>
                <td className={`${numberClass} hidden sm:table-cell`}>
                  {partner.months_helped} of {partner.months}
                </td>
              </tr>
            ))}
          </DataTable>
        </>
      ) : (
        <PanelMessage>
          No useful hedge. None of the other {partners.length} markets moved closely enough with this one over the past year.
        </PanelMessage>
      )}
      {useful.length > 0 && rejected.length > 0 ? (
        <p className="text-[13px] text-ink/75">
          Not useful here:{" "}
          {rejected.map((partner) => `${partner.market_name} (${formatPercent(partner.cut, 1)})`).join(", ")}.
        </p>
      ) : null}
      <div className="max-w-3xl space-y-1 text-[12px] text-ink/60">
        <p>
          Our own calculation from published prices, redone every day. The ratio is the one that would have worked best
          over the last {windowDays} days. Each day&apos;s ratio was then tested on the next day, for{" "}
          {partners[0].days} days from {formatDay(partners[0].tested_from)} to {formatDay(partners[0].tested_to)}.
        </p>
        <p>
          A market is listed only if it cut the swings by at least {formatPercent(minCut)}, the whole range is above
          zero, and it helped in two months out of three. Uses daily average prices in euros: day-ahead for Germany,
          France and Sweden, within-day for Great Britain and real-time for New York.
        </p>
        <p>
          This shows how prices moved together in the past. It is not advice to trade, and it leaves out trading costs.
        </p>
      </div>
    </div>
  );
}

/** The same conversion the risk figures use: £ to MWh at the reference price. */
function positionMwh(risk: RiskAssessment): number | null {
  const price = risk.reference_price ?? risk.spot_price;
  return price > 0 && risk.fx_to_gbp > 0 ? risk.position_gbp / risk.fx_to_gbp / price : null;
}
