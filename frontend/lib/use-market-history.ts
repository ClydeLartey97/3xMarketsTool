"use client";

import { useEffect, useState } from "react";

import { getMarketHistory } from "@/lib/api";
import type { PricePoint } from "@/types/domain";

export type HistoryPreset = "1D" | "1W" | "1M" | "3M" | "1Y" | "2Y";

export const HISTORY_PRESETS: HistoryPreset[] = ["1D", "1W", "1M", "3M", "1Y", "2Y"];

const PRESET_DAYS: Record<HistoryPreset, number> = {
  "1D": 1,
  "1W": 7,
  "1M": 30,
  "3M": 90,
  "1Y": 365,
  "2Y": 730,
};

/** A concrete time window, as ISO strings. */
export type HistoryWindow = { from: string; to: string };

export function windowForPreset(preset: HistoryPreset, now = new Date()): HistoryWindow {
  // Round to the next whole hour so repeat requests share a URL and can be
  // served from the CDN cache instead of waking the database.
  const to = new Date(now);
  to.setUTCMinutes(0, 0, 0);
  to.setUTCHours(to.getUTCHours() + 1);
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - PRESET_DAYS[preset]);
  return { from: from.toISOString(), to: to.toISOString() };
}

/**
 * Loads hourly price history for one market over `window`. `history` is
 * null until the first response arrives, so callers can paint from data they
 * already have in the meantime.
 */
export function useMarketHistory(marketId: number, window: HistoryWindow) {
  const [history, setHistory] = useState<PricePoint[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    getMarketHistory(marketId, window.from, window.to)
      .then((points) => {
        if (!cancelled) setHistory(points);
      })
      .catch(() => {
        if (!cancelled) setError("Couldn't load price history for this range.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [marketId, window.from, window.to]);

  // Forget the previous market's data when the market changes.
  useEffect(() => {
    setHistory(null);
  }, [marketId]);

  return { history, isLoading, error };
}
