"use client";
/**
 * Radar: the ranked scan from `GET /api/radar` as two tables. Each row opens
 * the market with the scanned position already filled in.
 */
import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { PanelMessage } from "@/components/panel-message";
import { getRadar, type RadarItem, type RadarResponse } from "@/lib/api";
import { capitalise, formatGbp, formatUtc, toneClass } from "@/lib/format";
import { useMarketStream } from "@/lib/use-market-stream";
import { marketHref } from "@/lib/use-trade-inputs";

// Refresh even if the live stream is unavailable. The worker only rescans
// every ~30 min and pushes `radar_updated` over the stream, so this is a
// safety net, not the live path — keep it slow to spare quota.
const RADAR_POLL_MS = 300_000;

/** Same as RADAR_UNIT_POSITION_GBP in the backend. */
const SCAN_POSITION = 100_000;

function describeReason(item: RadarItem): string {
  // The backend's default opportunity text repeats the edge column.
  const gate = /^Reward\/risk edge .*; gate: (\w+)$/.exec(item.reason)?.[1];
  if (!gate) return item.reason;
  if (gate === "clear") return "Passes the model checks";
  if (gate === "block") return "Fails the model checks";
  return item.edge_score < 0.25 ? "Positive but thin" : "Positive, needs stronger confirmation";
}

function catalyst(item: RadarItem): string | null {
  if (item.hours_to_catalyst === null) return null;
  return item.hours_to_catalyst >= 1 ? `Event in ${Math.round(item.hours_to_catalyst)}h` : "Event under way";
}

const CALIBRATION_NOTE: Record<string, string> = {
  understating: "Past losses here were worse than predicted",
  overstating: "Past losses here were smaller than predicted",
};

export function RadarPanel() {
  const [data, setData] = useState<RadarResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await getRadar();
      if (!mounted.current) return;
      setData(result);
      setFailed(false);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, []);

  // Polls are skipped while the tab is hidden; returning to it catches up.
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const id = setInterval(() => {
      if (!document.hidden) void refresh();
    }, RADAR_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted.current = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const { lastMessage } = useMarketStream("ALL");
  useEffect(() => {
    if (lastMessage?.type === "radar_updated") void refresh();
  }, [lastMessage, refresh]);

  if (!data) {
    return failed ? (
      <PanelMessage onRetry={refresh}>Couldn&apos;t run the scan. The data service may still be starting.</PanelMessage>
    ) : (
      <PanelMessage>Scanning every market. The first scan can take a minute.</PanelMessage>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-ink/65">
        <span>
          {data.universe_count} markets scanned {formatUtc(data.generated_at)}
          {data.failed.length > 0 ? `, ${data.failed.length} skipped` : ""}
          {data.no_live_price?.length ? `. ${data.no_live_price.length} more have no live price` : ""}
        </span>
        {failed ? <span className="text-price-warn">Last refresh failed, showing the earlier scan</span> : null}
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="h-7 rounded border border-seam px-2.5 text-ink/75 hover:border-seam-hi hover:text-ink disabled:opacity-60"
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <RadarTable
        title="Opportunities"
        note="The likely outcome is a gain."
        items={data.opportunities}
        empty="No market has a positive edge right now."
        horizon={data.horizon_hours}
      />
      <RadarTable
        title="Threats"
        note="Weak or risky markets, and open positions whose risk has grown."
        items={data.threats}
        empty="Nothing to flag right now."
        horizon={data.horizon_hours}
      />
    </div>
  );
}

function RadarTable({
  title,
  note,
  items,
  empty,
  horizon,
}: {
  title: string;
  note: string;
  items: RadarItem[];
  empty: string;
  horizon: number;
}) {
  const head = "whitespace-nowrap px-3 py-2 text-right font-medium";
  const num = "whitespace-nowrap px-3 py-2.5 text-right align-top tabular-nums";
  return (
    <section>
      <h2 className="text-[14px] font-semibold">{title}</h2>
      <p className="mb-2 text-[12px] text-ink/65">{note}</p>
      {items.length === 0 ? (
        <PanelMessage>{empty}</PanelMessage>
      ) : (
        <div className="overflow-x-auto border border-seam">
          <table className="w-full border-collapse text-[13px] lg:table-fixed">
            <thead>
              <tr className="border-b border-seam bg-surface text-[12px] text-ink/65">
                <th scope="col" className="px-3 py-2 text-left font-medium lg:w-[24%]">Market</th>
                <th scope="col" className="hidden px-3 py-2 text-left font-medium sm:table-cell lg:w-[8%]">Direction</th>
                <th scope="col" className={head}>Risk</th>
                <th scope="col" className={head}>Likely</th>
                <th scope="col" className={`${head} hidden sm:table-cell`}>Upside</th>
                <th scope="col" title="Likely gain divided by risk" className={`${head} hidden sm:table-cell`}>Edge</th>
                <th scope="col" className="hidden px-3 py-2 text-left font-medium lg:table-cell lg:w-[32%]">Why</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const direction = item.direction === "short" ? "short" : "long";
                const notes = [describeReason(item), catalyst(item), CALIBRATION_NOTE[item.calibration_status]]
                  .filter(Boolean)
                  .join(". ");
                return (
                  <tr
                    key={`${item.market_code}-${direction}-${item.reason}`}
                    className="border-b border-seam last:border-b-0 hover:bg-surface"
                  >
                    <td className="px-3 py-2.5 align-top">
                      <Link
                        href={
                          marketHref(item.market_code, {
                            position: SCAN_POSITION,
                            direction,
                            horizon,
                          }) as Route
                        }
                        className="text-ink hover:underline"
                      >
                        {item.market_name}
                      </Link>
                      <span className="block text-[12px] text-ink/65 sm:hidden">{capitalise(direction)}</span>
                      <span className="mt-0.5 block text-[12px] text-ink/65 lg:hidden">{notes}</span>
                    </td>
                    <td className="hidden px-3 py-2.5 align-top sm:table-cell">{capitalise(direction)}</td>
                    <td className={`${num} text-price-dn`}>{formatGbp(item.risk_gbp)}</td>
                    <td className={`${num} ${toneClass(item.likely_gbp)}`}>{formatGbp(item.likely_gbp, true)}</td>
                    <td className={`${num} hidden ${toneClass(item.upside_gbp)} sm:table-cell`}>{formatGbp(item.upside_gbp, true)}</td>
                    <td className={`${num} hidden sm:table-cell`}>{item.edge_score.toFixed(2)}</td>
                    <td className="hidden px-3 py-2.5 align-top text-ink/75 lg:table-cell">{notes}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
