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
import { formatPercent, formatUtc, parseUtc } from "@/lib/format";
import type { EventItem } from "@/types/domain";

export type KlinePriceChartProps = {
  marketId: number;
  history: ChartHistoryPoint[];
  forecast: ChartForecastPoint[];
  livePriceTick?: ChartHistoryPoint | null;
  events?: EventItem[];
  currency?: string | null;
  timezone?: string;
  riskOverlay?: RiskOverlay | null;
};

const SEVERITY_CLASS: Record<string, string> = {
  high: "bg-price-dn",
  medium: "bg-price-warn",
  low: "bg-ink/60",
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
  return parseUtc(event.created_at).getTime();
}

export function KlinePriceChart({
  marketId,
  history,
  forecast,
  livePriceTick,
  events = [],
  currency,
  timezone,
  riskOverlay,
}: KlinePriceChartProps) {
  const [fundamentals, setFundamentals] = useState<MarketTimeseriesPoint[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<EventItem | null>(null);
  const [preset, setPreset] = useState<HistoryPreset | null>("1W");
  const [window, setWindow] = useState<HistoryWindow>(() => windowForPreset("1W"));
  const [customOpen, setCustomOpen] = useState(false);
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
    "h-8 rounded border border-seam bg-bg px-1.5 text-[12px] tabular-nums text-ink focus:border-seam-hi";
  const segment = (active: boolean) =>
    `px-2 text-[12px] tabular-nums sm:px-2.5 ${active ? "bg-ink text-bg" : "text-ink/70 hover:text-ink"}`;
  const rangeControls = (
    <>
      <div className="flex h-8 divide-x divide-seam overflow-hidden rounded border border-seam" role="group" aria-label="Date range">
        {HISTORY_PRESETS.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => {
              choosePreset(item);
              setCustomOpen(false);
            }}
            aria-pressed={preset === item}
            className={segment(preset === item)}
          >
            {item}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={customOpen}
          onClick={() => setCustomOpen((value) => !value)}
          className={segment(preset === null)}
        >
          Dates
        </button>
      </div>
      {customOpen ? (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink/65">
          <label className="flex items-center gap-1">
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
          <label className="flex items-center gap-1">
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
        </div>
      ) : null}
      <span role="status" className="text-[12px] text-ink/65">
        {isLoading ? "Loading…" : error ? <span className="text-price-dn">{error}</span> : BUCKET_LABEL[bucket]}
      </span>
    </>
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
      .map((timestamp) => parseUtc(timestamp).getTime())
      .filter(Number.isFinite);
    return timestamps.reduce(
      (bounds, time) => ({ min: Math.min(bounds.min, time), max: Math.max(bounds.max, time) }),
      { min: Infinity, max: -Infinity },
    );
  }, [chartHistory, forecast]);

  const eventMarkers = useMemo(() => {
    const span = Math.max(1, timeBounds.max - timeBounds.min);
    return events
      .map((event) => ({ event, leftPct: ((eventTimeMs(event) - timeBounds.min) / span) * 100 }))
      .filter((item) => item.leftPct >= 0 && item.leftPct <= 100);
  }, [events, timeBounds]);

  return (
    <div className="space-y-4">
      <PriceChart
        history={chartHistory}
        forecast={forecast}
        livePriceTick={livePriceTick}
        currency={currency}
        timezone={timezone}
        riskOverlay={riskOverlay}
        bucket={bucket}
        toolbarStart={rangeControls}
      />

      <RenewableShare points={fundamentals.slice(-96)} />

      {eventMarkers.length > 0 ? (
        <section>
          <h3 className="mb-1.5 text-[12px] font-medium text-ink/70">Events in this range</h3>
          <div className="relative h-7 border-y border-seam">
            {eventMarkers.map(({ event, leftPct }) => (
              <button
                key={event.id}
                type="button"
                title={event.title}
                aria-label={event.title}
                aria-pressed={selectedEvent?.id === event.id}
                onClick={() => setSelectedEvent((current) => (current?.id === event.id ? null : event))}
                className="absolute top-0 flex h-full w-5 -translate-x-1/2 items-center justify-center"
                style={{ left: `${leftPct}%` }}
              >
                <span className={`h-2.5 w-2.5 rounded-full ${SEVERITY_CLASS[event.severity] ?? SEVERITY_CLASS.low}`} />
              </button>
            ))}
          </div>
          {selectedEvent ? (
            <div className="mt-2 text-[13px]">
              <p className="font-medium">{selectedEvent.title}</p>
              <p className="mt-0.5 text-[12px] text-ink/65">
                {formatUtc(selectedEvent.created_at)}
              </p>
              <p className="mt-1 max-w-3xl text-ink/75">{selectedEvent.description}</p>
              {selectedEvent.source_url ? (
                <a href={selectedEvent.source_url} target="_blank" rel="noreferrer" className="mt-1 inline-block underline underline-offset-2">
                  Open article
                </a>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** Wind and solar as a share of demand, stacked per hour. Hidden without data. */
function RenewableShare({ points }: { points: MarketTimeseriesPoint[] }) {
  const known = points.filter((point) => point.wind_share !== null || point.solar_share !== null);
  if (known.length < 2) return null;
  const share = (value: number | null) => clamp(value ?? 0, 0, 1);
  // Latest hour with a reading for each: sources publish them at different speeds,
  // and some publish no solar figure at all.
  const latest = (key: "wind_share" | "solar_share") => {
    const value = known.findLast((point) => point[key] !== null)?.[key] ?? null;
    return value === null ? "not published" : formatPercent(share(value));
  };
  const label = (value: number | null) => (value === null ? "not published" : formatPercent(share(value)));
  // Scale to the busiest hour, so low shares are still readable.
  const peak = Math.max(0.05, ...known.map((point) => share(point.wind_share) + share(point.solar_share)));

  return (
    <section>
      <div className="mb-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12px] text-ink/70">
        <h3 className="font-medium">Wind and solar, share of demand</h3>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 bg-price-info" /> Wind {latest("wind_share")}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 bg-price-warn" /> Solar {latest("solar_share")}
        </span>
        <span className="text-ink/60">
          Last {known.length} hours, tallest bar {formatPercent(peak)}
        </span>
      </div>
      <div className="flex h-12 items-end gap-px border-b border-seam">
        {known.map((point) => (
          <div
            key={point.timestamp}
            title={`${formatUtc(point.timestamp)}: wind ${label(point.wind_share)}, solar ${label(point.solar_share)}`}
            className="flex h-full min-w-0 flex-1 flex-col justify-end"
          >
            <span className="block bg-price-warn" style={{ height: `${(share(point.solar_share) / peak) * 100}%` }} />
            <span className="block bg-price-info" style={{ height: `${(share(point.wind_share) / peak) * 100}%` }} />
          </div>
        ))}
      </div>
    </section>
  );
}
