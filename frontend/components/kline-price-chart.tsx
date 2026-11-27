"use client";

import { useEffect, useMemo, useState } from "react";

import {
  PriceChart,
  type ChartBucket,
  type ChartForecastPoint,
  type ChartHistoryPoint,
  type RiskOverlay,
} from "@/components/price-chart";
import {
  HISTORY_PRESETS,
  useMarketHistory,
  windowForPreset,
  type HistoryPreset,
  type HistoryWindow,
} from "@/lib/use-market-history";
import {
  getMarketTimeseries,
  type MarketTimeseriesPoint,
} from "@/lib/api";
import type { EventItem } from "@/types/domain";

type CrosshairPayload = {
  timestampMs: number;
  price: number;
  isForecast: boolean;
};

export type KlinePriceChartProps = {
  marketId: number;
  history: ChartHistoryPoint[];
  forecast: ChartForecastPoint[];
  livePriceTick?: ChartHistoryPoint | null;
  events?: EventItem[];
  timezoneLabel?: string;
  onCrosshair?: (payload: CrosshairPayload | null) => void;
  riskOverlay?: RiskOverlay | null;
};

const SEVERITY_CLASS: Record<string, string> = {
  high: "border-price-dn bg-price-dn text-bg",
  medium: "border-price-warn bg-price-warn text-bg",
  low: "border-price-up bg-price-up text-bg",
};

const DAY_MS = 86_400_000;

/** Hourly bars up to ~5 weeks, 4-hour bars up to ~4 months, daily beyond. */
function bucketForWindow(window: HistoryWindow): ChartBucket {
  const days = (new Date(window.to).getTime() - new Date(window.from).getTime()) / DAY_MS;
  if (days <= 35) return "1h";
  if (days <= 120) return "4h";
  return "1d";
}

const BUCKET_LABEL: Record<ChartBucket, string> = {
  "1h": "Hourly bars",
  "4h": "4-hour bars",
  "1d": "Daily bars",
};

/** yyyy-mm-dd for <input type="date">, in UTC. */
function toDateInput(iso: string): string {
  return iso.slice(0, 10);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function eventTimeMs(event: EventItem) {
  return new Date(event.start_time ?? event.created_at).getTime();
}

export function KlinePriceChart({
  marketId,
  history,
  forecast,
  livePriceTick,
  events = [],
  timezoneLabel,
  onCrosshair,
  riskOverlay,
}: KlinePriceChartProps) {
  const [fundamentals, setFundamentals] = useState<MarketTimeseriesPoint[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<EventItem | null>(null);
  const [preset, setPreset] = useState<HistoryPreset | null>("1W");
  const [window, setWindow] = useState<HistoryWindow>(() => windowForPreset("1W"));
  const [draftFrom, setDraftFrom] = useState(() => toDateInput(windowForPreset("1W").from));
  const [draftTo, setDraftTo] = useState(() => toDateInput(windowForPreset("1W").to));

  const { history: loaded, isLoading, error } = useMarketHistory(marketId, window);
  const bucket = bucketForWindow(window);
  // Until the first range loads, paint from the page's recent prices.
  const chartHistory: ChartHistoryPoint[] = useMemo(
    () => (loaded ? loaded.map((p) => ({ timestamp: p.timestamp, value: p.price_value })) : history),
    [loaded, history],
  );

  const choosePreset = (next: HistoryPreset) => {
    const nextWindow = windowForPreset(next);
    setPreset(next);
    setWindow(nextWindow);
    setDraftFrom(toDateInput(nextWindow.from));
    setDraftTo(toDateInput(nextWindow.to));
  };

  const applyCustomRange = (from: string, to: string) => {
    if (!from || !to || from > to) return;
    setPreset(null);
    setWindow({
      from: new Date(`${from}T00:00:00Z`).toISOString(),
      to: new Date(`${to}T23:59:59Z`).toISOString(),
    });
  };

  const today = toDateInput(new Date().toISOString());
  const dateInput =
    "h-7 rounded border border-seam bg-bg px-1.5 font-mono text-[12px] text-ink outline-none focus:border-seam-hi";
  const rangeControls = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex h-7 divide-x divide-seam rounded border border-seam" role="group" aria-label="Date range">
        {HISTORY_PRESETS.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => choosePreset(item)}
            aria-pressed={preset === item}
            className={`px-2 font-mono text-[12px] ${preset === item ? "bg-ink text-bg" : "text-ink/60 hover:text-ink"}`}
          >
            {item}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-1 text-[12px] text-ink/55">
        From
        <input
          type="date"
          value={draftFrom}
          max={draftTo || today}
          onChange={(event) => {
            setDraftFrom(event.target.value);
            applyCustomRange(event.target.value, draftTo);
          }}
          className={dateInput}
        />
      </label>
      <label className="flex items-center gap-1 text-[12px] text-ink/55">
        To
        <input
          type="date"
          value={draftTo}
          min={draftFrom}
          max={today}
          onChange={(event) => {
            setDraftTo(event.target.value);
            applyCustomRange(draftFrom, event.target.value);
          }}
          className={dateInput}
        />
      </label>
      <span className="text-[12px] text-ink/45">
        {isLoading ? "Loading…" : error ? <span className="text-price-dn">{error}</span> : BUCKET_LABEL[bucket]}
      </span>
    </div>
  );

  useEffect(() => {
    let cancelled = false;
    getMarketTimeseries(marketId)
      .then((result) => {
        if (!cancelled) setFundamentals(result);
      })
      .catch(() => {
        if (!cancelled) setFundamentals([]);
      });
    return () => {
      cancelled = true;
    };
  }, [marketId]);

  const timeBounds = useMemo(() => {
    const timestamps = [...chartHistory.map((p) => p.timestamp), ...forecast.map((p) => p.timestamp)]
      .map((timestamp) => new Date(timestamp).getTime())
      .filter(Number.isFinite);
    return {
      min: Math.min(...timestamps),
      max: Math.max(...timestamps),
    };
  }, [chartHistory, forecast]);

  const eventMarkers = useMemo(() => {
    const span = Math.max(1, timeBounds.max - timeBounds.min);
    return events
      .map((event) => ({
        event,
        leftPct: clamp(((eventTimeMs(event) - timeBounds.min) / span) * 100, 0, 100),
      }))
      .filter((item) => Number.isFinite(item.leftPct));
  }, [events, timeBounds]);

  const fundamentalSlice = fundamentals.slice(-96);

  return (
    <div className="space-y-2">
      <PriceChart
        history={chartHistory}
        forecast={forecast}
        livePriceTick={livePriceTick}
        timezoneLabel={timezoneLabel}
        onCrosshair={onCrosshair}
        riskOverlay={riskOverlay}
        bucket={bucket}
        toolbarStart={rangeControls}
      />

      <div className="rounded-xl border border-seam p-3">
        <div className="mb-2 flex items-center justify-between eyebrow text-[10px] text-ink/40">
          <span>Wind / solar share</span>
          <span>{fundamentalSlice.length}h</span>
        </div>
        <div className="flex h-10 items-end gap-px overflow-hidden rounded-md bg-bg p-1">
          {fundamentalSlice.map((point) => {
            const wind = clamp(point.wind_share ?? 0, 0, 1);
            const solar = clamp(point.solar_share ?? 0, 0, 1);
            return (
              <div key={point.timestamp} className="flex min-w-[3px] flex-1 flex-col justify-end gap-px">
                <span className="block rounded-sm bg-price-info/60" style={{ height: `${Math.max(2, wind * 34)}px` }} />
                <span className="block rounded-sm bg-amber-300/75" style={{ height: `${Math.max(2, solar * 34)}px` }} />
              </div>
            );
          })}
        </div>
      </div>

      <div className="relative rounded-xl border border-seam p-3">
        <div className="mb-2 flex items-center justify-between eyebrow text-[10px] text-ink/40">
          <span>Event markers</span>
          <span>{eventMarkers.length}</span>
        </div>
        <div className="relative h-10 rounded-md bg-bg">
          {eventMarkers.map(({ event, leftPct }) => (
            <button
              key={event.id}
              type="button"
              title={event.title}
              onClick={() => setSelectedEvent(event)}
              className={`absolute top-3 h-0 w-0 -translate-x-1/2 border-x-[7px] border-b-[13px] border-x-transparent ${
                SEVERITY_CLASS[event.severity] ?? SEVERITY_CLASS.low
              }`}
              style={{ left: `${leftPct}%` }}
            />
          ))}
        </div>
        {selectedEvent ? (
          <div className="mt-3 rounded-lg border border-seam bg-bg p-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-ink">{selectedEvent.title}</p>
                <p className="mt-1 text-[11px] leading-relaxed text-ink/60">{selectedEvent.description}</p>
                {selectedEvent.source_url ? (
                  <a
                    href={selectedEvent.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-block eyebrow text-[10px] text-ink/38 hover:text-ink/70"
                  >
                    Open article →
                  </a>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setSelectedEvent(null)}
                className="rounded px-2 py-1 text-sm text-ink/45 hover:bg-surface hover:text-ink"
              >
                ×
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
