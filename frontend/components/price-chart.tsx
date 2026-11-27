"use client";

import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  init,
  dispose,
  ActionType,
  CandleType,
  LineType,
  TooltipShowRule,
  TooltipShowType,
  type Chart,
  type KLineData,
} from "klinecharts";

export type ChartHistoryPoint = { timestamp: string; value: number };
export type ChartForecastPoint = {
  timestamp: string;
  point: number;
  lower: number;
  upper: number;
};

type CrosshairPayload = {
  timestampMs: number;
  price: number;
  isForecast: boolean;
};

type ChartType = CandleType.Area | CandleType.CandleSolid | CandleType.Ohlc;

const DRAW_TOOLS: Array<{ label: string; value: string; tip: string }> = [
  { label: "Cursor", value: "", tip: "Pan + crosshair" },
  { label: "Trend", value: "segment", tip: "Trendline between two points" },
  { label: "Ray", value: "rayLine", tip: "Ray from a point" },
  { label: "Horizontal", value: "horizontalStraightLine", tip: "Horizontal price level" },
  { label: "Channel", value: "parallelStraightLine", tip: "Parallel channel" },
  { label: "Fib", value: "fibonacciLine", tip: "Fibonacci retracement" },
  { label: "Rect", value: "rectangle", tip: "Rectangle / range box" },
  { label: "Note", value: "simpleAnnotation", tip: "Annotation marker" },
];

/** Bar width. Longer ranges use wider bars so the whole window fits on screen. */
export type ChartBucket = "1h" | "4h" | "1d";

const BUCKET_MS: Record<ChartBucket, number> = {
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 24 * 3_600_000,
};

function buildHourlyKline(
  history: ChartHistoryPoint[],
  forecast: ChartForecastPoint[],
): { kline: KLineData[]; forecastStartMs: number | null } {
  const kline: KLineData[] = [];
  let prevClose: number | null = null;

  for (const h of history) {
    const ts = new Date(h.timestamp).getTime();
    const close = h.value;
    const open = prevClose ?? close;
    const wick = Math.max(Math.abs(close - open) * 0.5, Math.abs(close) * 0.004, 0.5);
    const high = Math.max(open, close) + wick;
    const low = Math.min(open, close) - wick;
    kline.push({ timestamp: ts, open, high, low, close });
    prevClose = close;
  }

  const forecastStartMs = forecast.length ? new Date(forecast[0].timestamp).getTime() : null;

  for (const f of forecast) {
    const ts = new Date(f.timestamp).getTime();
    const close = f.point;
    const open = prevClose ?? close;
    kline.push({
      timestamp: ts,
      open,
      high: f.upper,
      low: f.lower,
      close,
      // custom fields used by overlays
      forecast: 1,
      forecast_lower: f.lower,
      forecast_upper: f.upper,
    } as KLineData);
    prevClose = close;
  }

  kline.sort((a, b) => a.timestamp - b.timestamp);
  return { kline, forecastStartMs };
}

/**
 * Aggregate hourly prints into real OHLC bars of `bucket` width (UTC-aligned).
 * Forecast hours are aggregated the same way, starting with the first bucket
 * after the last observed one, so timestamps stay unique and ascending.
 */
function buildBucketedKline(
  history: ChartHistoryPoint[],
  forecast: ChartForecastPoint[],
  bucket: ChartBucket,
): { kline: KLineData[]; forecastStartMs: number | null } {
  const size = BUCKET_MS[bucket];
  const kline: KLineData[] = [];
  let current: KLineData | null = null;

  const sorted = history
    .map((h) => ({ ts: new Date(h.timestamp).getTime(), value: h.value }))
    .filter((h) => Number.isFinite(h.ts) && Number.isFinite(h.value))
    .sort((a, b) => a.ts - b.ts);

  for (const h of sorted) {
    const start = Math.floor(h.ts / size) * size;
    if (!current || current.timestamp !== start) {
      if (current) kline.push(current);
      current = { timestamp: start, open: h.value, high: h.value, low: h.value, close: h.value };
    } else {
      current.high = Math.max(current.high, h.value);
      current.low = Math.min(current.low, h.value);
      current.close = h.value;
    }
  }
  if (current) kline.push(current);

  const lastObserved = kline.length ? kline[kline.length - 1].timestamp : -Infinity;
  let prevClose = kline.length ? kline[kline.length - 1].close : null;
  let forecastStartMs: number | null = null;
  let pending: KLineData | null = null;

  for (const f of forecast) {
    const ts = new Date(f.timestamp).getTime();
    const start = Math.floor(ts / size) * size;
    if (!Number.isFinite(start) || start <= lastObserved) continue;
    if (!pending || pending.timestamp !== start) {
      if (pending) {
        kline.push(pending);
        prevClose = pending.close;
      }
      pending = {
        timestamp: start,
        open: prevClose ?? f.point,
        high: f.upper,
        low: f.lower,
        close: f.point,
        forecast: 1,
        forecast_lower: f.lower,
        forecast_upper: f.upper,
      } as KLineData;
      forecastStartMs ??= start;
    } else {
      pending.high = Math.max(pending.high, f.upper);
      pending.low = Math.min(pending.low, f.lower);
      pending.close = f.point;
    }
  }
  if (pending) kline.push(pending);

  return { kline, forecastStartMs };
}

function buildKlineData(
  history: ChartHistoryPoint[],
  forecast: ChartForecastPoint[],
  bucket: ChartBucket,
): { kline: KLineData[]; forecastStartMs: number | null } {
  return bucket === "1h"
    ? buildHourlyKline(history, forecast)
    : buildBucketedKline(history, forecast, bucket);
}

/**
 * Three price levels derived from the active risk assessment, drawn as
 * locked horizontal lines on the chart so the user can see where each
 * bubble's P&L lands relative to the live market.
 */
export type RiskOverlay = {
  riskPrice: number;
  likelyPrice: number;
  upsidePrice: number;
};

export type PriceChartProps = {
  history: ChartHistoryPoint[];
  forecast: ChartForecastPoint[];
  livePriceTick?: ChartHistoryPoint | null;
  timezoneLabel?: string;
  onCrosshair?: (payload: CrosshairPayload | null) => void;
  riskOverlay?: RiskOverlay | null;
  /** Bar width; defaults to hourly. */
  bucket?: ChartBucket;
  /** Controls rendered at the left of the chart toolbar (e.g. date range). */
  toolbarStart?: ReactNode;
};

function klineFromTick(point: ChartHistoryPoint, previousClose: number | null): KLineData | null {
  const timestamp = new Date(point.timestamp).getTime();
  if (!Number.isFinite(timestamp) || !Number.isFinite(point.value)) return null;
  const close = point.value;
  const open = previousClose ?? close;
  const wick = Math.max(Math.abs(close - open) * 0.5, Math.abs(close) * 0.004, 0.5);
  return {
    timestamp,
    open,
    high: Math.max(open, close) + wick,
    low: Math.min(open, close) - wick,
    close,
  };
}

export function PriceChart({
  history,
  forecast,
  livePriceTick,
  timezoneLabel,
  onCrosshair,
  riskOverlay,
  bucket = "1h",
  toolbarStart,
}: PriceChartProps) {
  const containerId = useId().replace(/[:]/g, "_");
  const chartRef = useRef<Chart | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastCloseRef = useRef<number | null>(null);
  const lastLiveTickRef = useRef<string | null>(null);
  const lastCrosshairKeyRef = useRef<string | null>(null);
  const [chartType, setChartType] = useState<ChartType>(CandleType.Area);
  const [activeTool, setActiveTool] = useState<string>("");
  const [overlayIds, setOverlayIds] = useState<string[]>([]);

  const { kline, forecastStartMs } = useMemo(
    () => buildKlineData(history, forecast, bucket),
    [history, forecast, bucket],
  );

  // Init chart
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const chart = init(container, {
      timezone: timezoneLabel,
      styles: {
        grid: {
          horizontal: { color: "rgba(128,128,128,0.10)" },
          vertical: { color: "rgba(128,128,128,0.06)" },
        },
        candle: {
          tooltip: { showRule: TooltipShowRule.FollowCross, showType: TooltipShowType.Rect },
          priceMark: {
            high: { color: "#8a8f98" },
            low: { color: "#8a8f98" },
            last: {
              upColor: "rgba(34, 197, 94, 0.85)",
              downColor: "rgba(239, 68, 68, 0.85)",
              noChangeColor: "rgba(150, 165, 185, 0.85)",
            },
          },
          bar: {
            upColor: "#3fa66b",
            downColor: "#d25555",
            noChangeColor: "#8a8f98",
            upBorderColor: "#3fa66b",
            downBorderColor: "#d25555",
            noChangeBorderColor: "#8a8f98",
            upWickColor: "#3fa66b",
            downWickColor: "#d25555",
            noChangeWickColor: "#8a8f98",
          },
          area: {
            lineColor: "#4f86c6",
            lineSize: 1.5,
            value: "close",
            backgroundColor: [
              { offset: 0, color: "rgba(79, 134, 198, 0)" },
              { offset: 1, color: "rgba(79, 134, 198, 0)" },
            ],
          },
        },
        crosshair: {
          horizontal: {
            line: { color: "rgba(128,128,128,0.6)", dashedValue: [4, 6] },
            text: { backgroundColor: "#2a2d32", color: "#e2e8f0", borderColor: "#3a3e44" },
          },
          vertical: {
            line: { color: "rgba(128,128,128,0.6)", dashedValue: [4, 6] },
            text: { backgroundColor: "#2a2d32", color: "#e2e8f0", borderColor: "#3a3e44" },
          },
        },
        xAxis: {
          axisLine: { color: "rgba(128,128,128,0.35)" },
          tickText: { color: "#8a8f98" },
          tickLine: { color: "rgba(128,128,128,0.35)" },
        },
        yAxis: {
          axisLine: { color: "rgba(128,128,128,0.35)" },
          tickText: { color: "#8a8f98" },
          tickLine: { color: "rgba(128,128,128,0.35)" },
        },
      },
    });
    if (!chart) return;
    chart.setStyles({ candle: { type: chartType } });
    // Canvas text can't read CSS variables; resolve the self-hosted Plex Sans
    // family name next/font generated and hand it to the chart.
    const chartFamily = getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim();
    if (chartFamily) {
      chart.setStyles({
        xAxis: { tickText: { family: chartFamily } },
        yAxis: { tickText: { family: chartFamily } },
        crosshair: {
          horizontal: { text: { family: chartFamily } },
          vertical: { text: { family: chartFamily } },
        },
        candle: {
          tooltip: { text: { family: chartFamily } },
          priceMark: { last: { text: { family: chartFamily } } },
        },
      });
    }
    chartRef.current = chart;

    return () => {
      dispose(container);
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push data
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.applyNewData(kline);
    lastCloseRef.current = kline.length ? kline[kline.length - 1].close : null;
    // Fit the whole selected range on screen (klinecharts allows 1-50px bars).
    const width = (containerRef.current?.clientWidth ?? 0) - 70;
    if (width > 0 && kline.length > 0) {
      chart.setBarSpace(Math.min(50, Math.max(1, width / kline.length)));
      chart.scrollToRealTime();
    }
  }, [kline]);

  // Live stream tick -> imperative KLineCharts incremental update
  useEffect(() => {
    const chart = chartRef.current;
    // Live ticks are hourly prints; they only make sense on hourly bars.
    if (!chart || !livePriceTick || bucket !== "1h") return;
    const key = `${livePriceTick.timestamp}:${livePriceTick.value}`;
    if (lastLiveTickRef.current === key) return;
    const next = klineFromTick(livePriceTick, lastCloseRef.current);
    if (!next) return;
    chart.updateData(next);
    lastCloseRef.current = next.close;
    lastLiveTickRef.current = key;
  }, [livePriceTick, bucket]);

  // Forecast band overlay (rectangle from forecast start to chart end)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !forecastStartMs || forecast.length === 0) return;
    const last = forecast[forecast.length - 1];
    const lastMs = new Date(last.timestamp).getTime();
    const allUpper = forecast.map((f) => f.upper);
    const allLower = forecast.map((f) => f.lower);
    const top = Math.max(...allUpper);
    const bottom = Math.min(...allLower);
    const id = chart.createOverlay({
      name: "rectangle",
      lock: true,
      points: [
        { timestamp: forecastStartMs, value: top },
        { timestamp: lastMs, value: bottom },
      ],
      styles: {
        rectangle: {
          color: "rgba(128, 128, 128, 0.06)",
          borderColor: "rgba(128, 128, 128, 0.4)",
          borderSize: 1,
          borderStyle: "dashed",
        },
      },
    }) as string | null;
    return () => {
      if (id) chart.removeOverlay(id);
    };
  }, [forecastStartMs, forecast]);

  // Risk overlay — three locked horizontal lines for risk / likely / upside.
  // The lines redraw whenever the assessment refreshes (e.g., when the user
  // edits position size in the hero) and clean up when the prop clears.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !riskOverlay) return;
    const lines: Array<{ value: number; color: string; label: string }> = [
      { value: riskOverlay.upsidePrice, color: "#059669", label: "Upside" },
      { value: riskOverlay.likelyPrice, color: "rgba(8, 17, 26, 0.55)", label: "Likely" },
      { value: riskOverlay.riskPrice, color: "#dc2626", label: "Risk" },
    ];
    const ids: string[] = [];
    for (const line of lines) {
      if (!Number.isFinite(line.value)) continue;
      const id = chart.createOverlay({
        name: "horizontalStraightLine",
        lock: true,
        points: [{ value: line.value }],
        styles: {
          line: { color: line.color, size: 1, style: LineType.Dashed, dashedValue: [6, 4] },
        },
        extendData: line.label,
      }) as string | null;
      if (id) ids.push(id);
    }
    return () => {
      for (const id of ids) chart.removeOverlay(id);
    };
  }, [riskOverlay]);

  // Chart type toggle
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setStyles({ candle: { type: chartType } });
  }, [chartType]);

  // Crosshair → callback
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !onCrosshair) return;
    const handler = (data: unknown) => {
      const d = data as { kLineData?: KLineData } | null;
      if (!d || !d.kLineData) {
        if (lastCrosshairKeyRef.current === null) return;
        lastCrosshairKeyRef.current = null;
        onCrosshair(null);
        return;
      }
      const ts = d.kLineData.timestamp;
      const isForecast = forecastStartMs !== null && ts >= forecastStartMs;
      // Dedupe per plan: skip duplicate emissions for the same logical
      // point (timestamp + close + forecast flag). Moving within the same
      // candle no longer cascades into parent state updates.
      const key = `${ts}:${d.kLineData.close}:${isForecast ? 1 : 0}`;
      if (lastCrosshairKeyRef.current === key) return;
      lastCrosshairKeyRef.current = key;
      onCrosshair({
        timestampMs: ts,
        price: d.kLineData.close,
        isForecast,
      });
    };
    chart.subscribeAction(ActionType.OnCrosshairChange, handler);
    return () => chart.unsubscribeAction(ActionType.OnCrosshairChange, handler);
  }, [onCrosshair, forecastStartMs]);

  // Drawing tool activation
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !activeTool) return;
    const id = chart.createOverlay({ name: activeTool }) as string | null;
    if (id) {
      setOverlayIds((current) => [...current, id]);
    }
    setActiveTool("");
  }, [activeTool]);

  const handleClear = () => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.removeOverlay();
    setOverlayIds([]);
  };

  const handleUndo = () => {
    const chart = chartRef.current;
    if (!chart || !overlayIds.length) return;
    const last = overlayIds[overlayIds.length - 1];
    chart.removeOverlay(last);
    setOverlayIds((current) => current.slice(0, -1));
  };

  const toolButton =
    "h-7 rounded border border-seam px-2 text-[12px] text-ink/65 hover:border-seam-hi hover:text-ink";

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        {toolbarStart}
        <div className="flex h-7 divide-x divide-seam rounded border border-seam">
          {([CandleType.Area, CandleType.CandleSolid, CandleType.Ohlc] as ChartType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setChartType(t)}
              className={`px-2 text-[12px] ${chartType === t ? "bg-ink text-bg" : "text-ink/60 hover:text-ink"}`}
            >
              {t === CandleType.Area ? "Line" : t === CandleType.CandleSolid ? "Candle" : "OHLC"}
            </button>
          ))}
        </div>
        <div className="hidden flex-wrap gap-1 sm:flex">
          {DRAW_TOOLS.filter((t) => t.value).map((t) => (
            <button
              key={t.value}
              type="button"
              title={t.tip}
              onClick={() => setActiveTool(t.value)}
              className={toolButton}
            >
              {t.label}
            </button>
          ))}
          <button type="button" onClick={handleUndo} className={toolButton}>
            Undo
          </button>
          <button type="button" onClick={handleClear} className={toolButton}>
            Clear
          </button>
        </div>
      </div>
      <div
        ref={containerRef}
        id={containerId}
        className="h-[520px] w-full overflow-hidden border border-seam bg-bg"
      />
      <p className="mt-1 text-[12px] text-ink/45">
        Scroll to zoom, drag to pan. Shaded band is the forecast.
      </p>
    </div>
  );
}
