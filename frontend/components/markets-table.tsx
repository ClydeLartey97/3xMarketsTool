"use client";
/**
 * Markets table on the home page. Every column header sorts; the whole row
 * opens the market.
 */
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { Sparkline } from "@/components/sparkline";
import type { MarketOverviewItem } from "@/lib/api";
import { formatPercent, formatSigned, formatUtc, parseUtc, priceStatus, toneClass } from "@/lib/format";
import { useLiveData } from "@/lib/use-live-data";
import { useNow } from "@/lib/use-now";
import type { Market } from "@/types/domain";

type SortKey = "name" | "region" | "spot" | "change" | "average" | "next" | "spike" | "updated";
type Row = {
  market: Market;
  entry: MarketOverviewItem;
};

const HOUR_MS = 3_600_000;
const NO_ENTRIES: MarketOverviewItem[] = [];

function sortValue({ market, entry }: Row, key: SortKey): string | number | null {
  switch (key) {
    case "name":
      return market.name;
    case "region":
      return market.region;
    case "spot":
      return entry.spot ?? null;
    case "change":
      return entry.change ?? null;
    case "average":
      return entry.avg_price_24h ?? null;
    case "next":
      return entry.next_forecast?.point_estimate ?? null;
    case "spike":
      return entry.spike_probability ?? null;
    case "updated":
      return entry.last_price_at ? parseUtc(entry.last_price_at).getTime() : null;
  }
}

/** Missing values always sink to the bottom, whichever way the sort runs. */
function compareRows(a: Row, b: Row, key: SortKey, descending: boolean): number {
  const left = sortValue(a, key);
  const right = sortValue(b, key);
  if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
  const order =
    typeof left === "string" ? left.localeCompare(String(right), "en-GB") : left - Number(right);
  return descending ? -order : order;
}

const COLUMNS: Array<{ key: SortKey | "trend"; label: string; className: string; title?: string }> = [
  { key: "name", label: "Market", className: "text-left" },
  { key: "region", label: "Region", className: "hidden text-left lg:table-cell" },
  { key: "spot", label: "Spot", className: "text-right", title: "Latest hourly price published by the market's source" },
  { key: "change", label: "1h change", className: "text-right" },
  { key: "trend", label: "Last 24h", className: "hidden text-right sm:table-cell" },
  { key: "average", label: "24h average", className: "hidden text-right md:table-cell" },
  { key: "next", label: "Next hour", className: "hidden text-right sm:table-cell", title: "Our forecast for the next hour" },
  { key: "spike", label: "Spike chance", className: "hidden text-right md:table-cell", title: "Our estimate of the chance that the next hour is dearer than 95% of this market's hours in the last 30 days" },
  { key: "updated", label: "Last price", className: "hidden text-right xl:table-cell" },
];

type Props = {
  overview: MarketOverviewItem[];
  /** When the server built this copy, in epoch ms. 0 if it has no prices. */
  renderedAt: number;
};

export function MarketsTable({ overview, renderedAt }: Props) {
  const router = useRouter();
  const live = useLiveData<MarketOverviewItem[]>(
    "/markets/overview",
    overview.length > 0 ? { data: overview, at: renderedAt } : undefined,
  );
  const entries = live.data ?? NO_ENTRIES;
  const now = useNow();
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "name", descending: false });

  const rows = useMemo(
    () =>
      entries
        .map((entry) => ({ market: entry.market, entry }))
        .sort((a, b) => compareRows(a, b, sort.key, sort.descending)),
    [entries, sort],
  );

  const newest = entries.reduce<string | null>((latest, entry) => {
    if (!entry.last_price_at) return latest;
    return !latest || parseUtc(entry.last_price_at) > parseUtc(latest) ? entry.last_price_at : latest;
  }, null);

  const toggleSort = (key: SortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, descending: !current.descending }
        : { key, descending: key !== "name" && key !== "region" },
    );

  const cell = "px-3 py-2.5 tabular-nums";
  const placeholder = "—";

  return (
    <>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className="text-lg font-semibold">Markets</h1>
        <p className="text-[12px] text-ink/60">
          Prices per MWh.{newest ? ` Last price ${formatUtc(newest)}.` : ""} Updates every 3 hours.
          {live.state === "checking" ? " Checking for newer prices…" : ""}
        </p>
      </div>

      {live.state === "failed" ? (
        <p role="alert" className="mb-3 text-[13px] text-price-dn">
          {entries.length > 0
            ? "Couldn't load newer prices. These are the last ones received."
            : "Couldn't load prices. Reload the page to try again."}
        </p>
      ) : null}

      <div className="overflow-x-auto border border-seam">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-seam bg-surface text-[12px] text-ink/65">
              {COLUMNS.map((column) => {
                const key = column.key;
                if (key === "trend") {
                  return (
                    <th key={key} scope="col" className={`px-3 py-2 font-medium ${column.className}`}>
                      {column.label}
                    </th>
                  );
                }
                const sorted = sort.key === key;
                const arrow = sort.descending ? "↓" : "↑";
                const leftAligned = column.className.includes("text-left");
                return (
                  <th
                    key={key}
                    scope="col"
                    aria-sort={sorted ? (sort.descending ? "descending" : "ascending") : "none"}
                    className={`font-medium ${column.className}`}
                  >
                    <button
                      type="button"
                      title={column.title}
                      onClick={() => toggleSort(key)}
                      className={`w-full whitespace-nowrap px-3 py-2 font-medium hover:text-ink ${
                        leftAligned ? "text-left" : "text-right"
                      } ${sorted ? "text-ink" : ""}`}
                    >
                      {/* Arrow on the inner side, so headers stay lined up with their numbers. */}
                      {sorted && !leftAligned ? <span aria-hidden="true">{arrow} </span> : null}
                      {column.label}
                      {sorted && leftAligned ? <span aria-hidden="true"> {arrow}</span> : null}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && live.state !== "failed" ? (
              <tr>
                <td colSpan={COLUMNS.length} className="px-3 py-6 text-ink/65">
                  Loading prices. This can take about a minute if the data service has been idle.
                </td>
              </tr>
            ) : null}
            {rows.map(({ market, entry }) => {
              const href = `/markets/${market.code}` as Route;
              const spike = entry.spike_probability;
              const status = priceStatus(market.data_status, entry.last_price_at, now);
              const behind =
                newest && entry.last_price_at
                  ? parseUtc(newest).getTime() - parseUtc(entry.last_price_at).getTime() > 3 * HOUR_MS
                  : false;
              return (
                <tr
                  key={market.code}
                  onClick={(event) => {
                    // Leave modified clicks and text selection to the browser.
                    if (event.metaKey || event.ctrlKey || window.getSelection()?.toString()) return;
                    router.push(href);
                  }}
                  className="cursor-pointer border-b border-seam last:border-b-0 hover:bg-surface"
                >
                  <td className="px-3 py-2.5">
                    <Link href={href} className="text-ink hover:underline" onClick={(event) => event.stopPropagation()}>
                      {market.name}
                    </Link>
                    {status === "unavailable" ? (
                      <span className="ml-2 whitespace-nowrap text-[12px] text-ink/60">No live price</span>
                    ) : status === "stale" ? (
                      <span className="ml-2 whitespace-nowrap text-[12px] text-price-warn">Out of date</span>
                    ) : null}
                  </td>
                  <td className="hidden px-3 py-2.5 text-ink/65 lg:table-cell">{market.region}</td>
                  <td className={`${cell} whitespace-nowrap text-right`}>
                    {typeof entry.spot === "number" ? (
                      <>
                        {entry.spot.toFixed(2)}
                        {entry.currency ? (
                          <span className="ml-1.5 text-[12px] text-ink/60">{entry.currency}</span>
                        ) : null}
                      </>
                    ) : (
                      placeholder
                    )}
                  </td>
                  <td className={`${cell} text-right ${toneClass(entry.change ?? 0)}`}>
                    {typeof entry.change === "number" ? formatSigned(entry.change) : placeholder}
                  </td>
                  <td className="hidden px-3 py-1 text-right sm:table-cell">
                    <Sparkline values={entry.recent_prices ?? []} />
                  </td>
                  <td className={`${cell} hidden text-right text-ink/80 md:table-cell`}>
                    {typeof entry.avg_price_24h === "number" ? entry.avg_price_24h.toFixed(2) : placeholder}
                  </td>
                  <td className={`${cell} hidden text-right text-ink/80 sm:table-cell`}>
                    {entry.next_forecast ? entry.next_forecast.point_estimate.toFixed(2) : placeholder}
                  </td>
                  <td
                    className={`${cell} hidden text-right md:table-cell ${
                      typeof spike === "number" && spike > 0.4 ? "text-price-hot" : "text-ink/80"
                    }`}
                  >
                    {typeof spike === "number" ? formatPercent(spike) : placeholder}
                  </td>
                  <td
                    title={behind ? "This market's feed is behind the others" : undefined}
                    className={`${cell} hidden whitespace-nowrap text-right xl:table-cell ${
                      behind ? "text-price-warn" : "text-ink/65"
                    }`}
                  >
                    {entry.last_price_at ? formatUtc(entry.last_price_at) : placeholder}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
