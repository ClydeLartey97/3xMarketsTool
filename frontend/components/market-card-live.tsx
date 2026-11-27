"use client";
/**
 * One row of the markets table on the home page.
 *
 * Per performance preservation plan §4.2, the home page now batches all
 * card stats via /markets/overview and passes them down through the
 * `preloaded` prop. If `preloaded` is omitted (or set to `undefined`),
 * the card falls back to its legacy per-card fetch so any caller still
 * using the original prop shape keeps working.
 *
 * Owns its full UI (not a render prop) because render props can't be
 * passed from server components to client components — functions don't
 * cross the RSC boundary.
 */
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { getForecast, getPrices, type MarketOverviewItem } from "@/lib/api";
import type { ForecastPoint, Market, PricePoint } from "@/types/domain";

type Stats = {
  spot: number | null;
  change: number | null;
  forecast: ForecastPoint | null;
  avgPrice: number | null;
};

const EMPTY: Stats = { spot: null, change: null, forecast: null, avgPrice: null };

function statsFromOverview(entry: MarketOverviewItem): Stats {
  const f = entry.next_forecast;
  return {
    spot: entry.spot,
    change: entry.change,
    forecast: f
      ? ({
          forecast_for_timestamp: f.forecast_for_timestamp,
          point_estimate: f.point_estimate,
          lower_bound: f.lower_bound,
          upper_bound: f.upper_bound,
          currency: f.currency,
          spike_probability: f.spike_probability,
        } as unknown as ForecastPoint)
      : null,
    avgPrice: entry.avg_price_24h,
  };
}

export function MarketCardLive({
  market,
  preloaded,
}: {
  market: Market;
  preloaded?: MarketOverviewItem | null;
}) {
  const [stats, setStats] = useState<Stats>(() =>
    preloaded ? statsFromOverview(preloaded) : EMPTY,
  );
  const [loading, setLoading] = useState(() => preloaded == null);
  const router = useRouter();

  useEffect(() => {
    if (preloaded) {
      setStats(statsFromOverview(preloaded));
      setLoading(false);
      return;
    }
    // Fallback: legacy per-card fetch path (kept per plan §4.3).
    let cancelled = false;
    setLoading(true);
    Promise.all([getPrices(market.id), getForecast(market.id)])
      .then(([prices, forecasts]: [PricePoint[], ForecastPoint[]]) => {
        if (cancelled) return;
        const latest = prices[prices.length - 1];
        const prev = prices[prices.length - 2];
        const change = latest && prev ? latest.price_value - prev.price_value : null;
        const lastDay = prices.slice(-24);
        const avgPrice = lastDay.length
          ? lastDay.reduce((sum, p) => sum + p.price_value, 0) / lastDay.length
          : null;
        setStats({
          spot: latest?.price_value ?? null,
          change,
          forecast: forecasts[0] ?? null,
          avgPrice,
        });
      })
      .catch(() => {
        if (!cancelled) setStats(EMPTY);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [market.id, preloaded]);

  const { spot, change, forecast, avgPrice } = stats;
  const href = `/markets/${market.code}` as Route;
  const changeTone =
    typeof change !== "number" || change === 0
      ? "text-ink/50"
      : change > 0
        ? "text-price-up"
        : "text-price-dn";
  const spike = forecast ? Math.round(forecast.spike_probability * 100) : null;
  const cell = "px-3 py-2.5 text-right font-mono tabular-nums";

  return (
    <tr
      onClick={() => router.push(href)}
      className="cursor-pointer border-b border-seam last:border-b-0 hover:bg-surface"
    >
      <td className="max-w-[11rem] truncate px-3 py-2.5 sm:max-w-none">
        <Link href={href} className="text-ink hover:underline" onClick={(e) => e.stopPropagation()}>
          {market.name}
        </Link>
      </td>
      <td className="hidden px-3 py-2.5 text-ink/55 lg:table-cell">{market.region}</td>
      <td className="hidden px-3 py-2.5 font-mono text-[12px] text-ink/55 sm:table-cell">{forecast?.currency ?? ""}</td>
      <td className={`${cell} text-ink`}>
        {typeof spot === "number" ? spot.toFixed(2) : loading ? <span className="skeleton inline-block h-3.5 w-12 align-middle" /> : "—"}
      </td>
      <td className={`${cell} ${changeTone}`}>
        {typeof change === "number" ? `${change > 0 ? "+" : ""}${change.toFixed(2)}` : "—"}
      </td>
      <td className={`${cell} hidden text-ink/80 sm:table-cell`}>{forecast ? forecast.point_estimate.toFixed(2) : "—"}</td>
      <td className={`${cell} hidden text-ink/60 md:table-cell`}>
        {typeof avgPrice === "number" ? avgPrice.toFixed(2) : "—"}
      </td>
      <td className={`${cell} hidden sm:table-cell ${spike !== null && spike > 40 ? "text-price-hot" : "text-ink/60"}`}>
        {spike !== null ? `${spike}%` : "—"}
      </td>
    </tr>
  );
}
