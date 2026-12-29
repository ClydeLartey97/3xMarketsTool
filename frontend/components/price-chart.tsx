"use client";

import { useTheme } from "next-themes";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  init,
  dispose,
  registerIndicator,
  registerOverlay,
  CandleTooltipRectPosition,
  CandleType,
  PolygonType,
  TooltipShowRule,
  TooltipShowType,
  type Chart,
  type KLineData,
} from "klinecharts";

import { formatPrice, parseUtc } from "@/lib/format";

export type ChartHistoryPoint = { timestamp: string; value: number };
export type ChartForecastPoint = {
  timestamp: string;
  point: number;
  lower: number;
  upper: number;
};

type ChartType = CandleType.Area | CandleType.CandleSolid | CandleType.Ohlc;

const CHART_TYPES: Array<{ value: ChartType; label: string }> = [
  { value: CandleType.Area, label: "Line" },
  { value: CandleType.CandleSolid, label: "Candle" },
  { value: CandleType.Ohlc, label: "OHLC" },
];

const DRAW_TOOLS: Array<{ label: string; value: string; tip: string }> = [
  { label: "Trend", value: "segment", tip: "Line between two points" },
  { label: "Ray", value: "rayLine", tip: "Line that continues past the second point" },
  { label: "Horizontal", value: "horizontalStraightLine", tip: "Fixed price level" },
  { label: "Channel", value: "parallelStraightLine", tip: "Two parallel lines" },
  { label: "Fibonacci", value: "fibonacciLine", tip: "Retracement levels" },
];

const USER_DRAWINGS = "user-drawings";
const FORECAST_RANGE = "forecastRange";
const RISK_LEVELS = "riskLevels";
const CANDLE_PANE = "candle_pane";

/** Bar width. Longer ranges use wider bars so the whole window fits on screen. */
export type ChartBucket = "1h" | "4h" | "1d";

const BUCKET_MS: Record<ChartBucket, number> = {
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 24 * 3_600_000,
};

type ForecastBar = KLineData & { forecast_lower?: number; forecast_upper?: number };
type RangeValue = { lower?: number; upper?: number };
type RiskLevel = { label: string; price: number; color: string };

let registered = false;

/** Custom chart pieces. Registration is global to the library, so do it once. */
function registerChartParts() {
  if (registered) return;
  registered = true;

  // An indicator rather than an overlay, so the price axis makes room for it.
  registerIndicator<RangeValue>({
    name: FORECAST_RANGE,
    figures: [{ key: "lower" }, { key: "upper" }],
    calc: (bars) =>
      bars.map((bar) => {
        const { forecast_lower: lower, forecast_upper: upper } = bar as ForecastBar;
        return lower === undefined || upper === undefined ? {} : { lower, upper };
      }),
    draw: ({ ctx, indicator, visibleRange, xAxis, yAxis }) => {
      const top: Array<[number, number]> = [];
      const bottom: Array<[number, number]> = [];
      for (let index = visibleRange.from; index < visibleRange.to; index += 1) {
        const value = indicator.result[index];
        if (value?.lower === undefined || value.upper === undefined) continue;
        const x = xAxis.convertToPixel(index);
        top.push([x, yAxis.convertToPixel(value.upper)]);
        bottom.unshift([x, yAxis.convertToPixel(value.lower)]);
      }
      if (top.length < 2) return true;
      ctx.save();
      ctx.fillStyle = String(indicator.extendData ?? "rgba(79, 134, 198, 0.16)");
      ctx.beginPath();
      [...top, ...bottom].forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return true;
    },
  });

  // Labelled horizontal lines. A level outside the view is named at the edge
  // instead of being silently missing.
  registerOverlay({
    name: RISK_LEVELS,
    totalStep: 2,
    lock: true,
    createPointFigures: ({ overlay, coordinates, bounding }) => {
      const { levels, family } = overlay.extendData as { levels: RiskLevel[]; family: string };
      const placed = levels
        .map((level, index) => ({ level, y: coordinates[index]?.y ?? Number.NaN }))
        .filter((item) => Number.isFinite(item.y))
        .sort((a, b) => a.y - b.y);
      let previous = 0;
      return placed.flatMap(({ level, y }) => {
        const above = y < 0;
        const below = y > bounding.height;
        const text = `${level.label} ${level.price.toFixed(2)}${above ? " ↑" : below ? " ↓" : ""}`;
        const textY = Math.min(bounding.height - 4, Math.max(previous + 15, 16, y - 4));
        previous = textY;
        const label = {
          type: "text",
          attrs: { x: 8, y: textY, text, align: "left", baseline: "bottom" },
          styles: {
            style: PolygonType.Fill,
            color: level.color,
            size: 12,
            family,
            backgroundColor: "transparent",
            borderSize: 0,
            paddingLeft: 0,
            paddingRight: 0,
            paddingTop: 0,
            paddingBottom: 0,
          },
          ignoreEvent: true,
        };
        if (above || below) return [label];
        return [
          {
            type: "line",
            attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] },
            styles: { style: "dashed", dashedValue: [6, 4], color: level.color, size: 1 },
            ignoreEvent: true,
          },
          label,
        ];
      });
    },
  });
}

/** Canvas can't read CSS variables, so resolve the theme tokens here. */
function themeColour(token: string, alpha = 1): string {
  const channels = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  return `rgba(${channels.split(/\s+/).join(", ")}, ${alpha})`;
}

function buildHourlyKline(
  history: ChartHistoryPoint[],
  forecast: ChartForecastPoint[],
): KLineData[] {
  const kline: KLineData[] = [];
  let prevClose: number | null = null;

  for (const h of history) {
    const ts = parseUtc(h.timestamp).getTime();
    const close = h.value;
    const open = prevClose ?? close;
    // One print an hour, so there is no intra-hour high or low to show.
    kline.push({ timestamp: ts, open, high: Math.max(open, close), low: Math.min(open, close), close });
    prevClose = close;
  }

  for (const f of forecast) {
    const ts = parseUtc(f.timestamp).getTime();
    const close = f.point;
    const open = prevClose ?? close;
    kline.push({
      timestamp: ts,
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
      forecast_lower: f.lower,
      forecast_upper: f.upper,
    } as KLineData);
    prevClose = close;
  }

  kline.sort((a, b) => a.timestamp - b.timestamp);
  return kline;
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
): KLineData[] {
  const size = BUCKET_MS[bucket];
  const kline: KLineData[] = [];
  let current: KLineData | null = null;

  const sorted = history
    .map((h) => ({ ts: parseUtc(h.timestamp).getTime(), value: h.value }))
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
  let pending: (KLineData & { forecast_lower: number; forecast_upper: number }) | null = null;

  for (const f of forecast) {
    const ts = parseUtc(f.timestamp).getTime();
    const start = Math.floor(ts / size) * size;
    if (!Number.isFinite(start) || start <= lastObserved) continue;
    if (!pending || pending.timestamp !== start) {
      if (pending) {
        kline.push(pending);
        prevClose = pending.close;
      }
      const open: number = prevClose ?? f.point;
      pending = {
        timestamp: start,
        open,
        high: Math.max(open, f.point),
        low: Math.min(open, f.point),
        close: f.point,
        forecast_lower: f.lower,
        forecast_upper: f.upper,
      };
    } else {
      pending.high = Math.max(pending.high, f.point);
      pending.low = Math.min(pending.low, f.point);
      pending.close = f.point;
      pending.forecast_upper = Math.max(pending.forecast_upper, f.upper);
      pending.forecast_lower = Math.min(pending.forecast_lower, f.lower);
    }
  }
  if (pending) kline.push(pending);

  return kline;
}

function buildKlineData(
  history: ChartHistoryPoint[],
  forecast: ChartForecastPoint[],
  bucket: ChartBucket,
): KLineData[] {
  return bucket === "1h"
    ? buildHourlyKline(history, forecast)
    : buildBucketedKline(history, forecast, bucket);
}

/** Prices at which the position would make its Risk, Likely and Upside figures. */
export type RiskOverlay = {
  riskPrice: number;
  likelyPrice: number;
  upsidePrice: number;
};

export type PriceChartProps = {
  history: ChartHistoryPoint[];
  forecast: ChartForecastPoint[];
  livePriceTick?: ChartHistoryPoint | null;
  currency?: string | null;
  timezone?: string;
  riskOverlay?: RiskOverlay | null;
  /** Bar width; defaults to hourly. */
  bucket?: ChartBucket;
  /** Controls rendered at the left of the chart toolbar (e.g. date range). */
  toolbarStart?: ReactNode;
};

function klineFromTick(point: ChartHistoryPoint, previousClose: number | null): KLineData | null {
  const timestamp = parseUtc(point.timestamp).getTime();
  if (!Number.isFinite(timestamp) || !Number.isFinite(point.value)) return null;
  const close = point.value;
  const open = previousClose ?? close;
  return { timestamp, open, high: Math.max(open, close), low: Math.min(open, close), close };
}

export function PriceChart({
  history,
  forecast,
  livePriceTick,
  currency,
  timezone,
  riskOverlay,
  bucket = "1h",
  toolbarStart,
}: PriceChartProps) {
  const { resolvedTheme } = useTheme();
  const chartRef = useRef<Chart | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastCloseRef = useRef<number | null>(null);
  const lastLiveTickRef = useRef<string | null>(null);
  const barCountRef = useRef(0);
  const [chartType, setChartType] = useState<ChartType>(CandleType.Area);
  const [drawing, setDrawing] = useState(false);

  const kline = useMemo(() => buildKlineData(history, forecast, bucket), [history, forecast, bucket]);

  /** Shows the whole selected range (klinecharts allows 1-50px bars). */
  const fit = useCallback(() => {
    const chart = chartRef.current;
    const width = (containerRef.current?.clientWidth ?? 0) - 70;
    if (!chart || width <= 0 || barCountRef.current === 0) return;
    chart.setBarSpace(Math.min(50, Math.max(1, width / barCountRef.current)));
    chart.scrollToRealTime();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    registerChartParts();
    const chart = init(container);
    if (!chart) return;
    chart.setOffsetRightDistance(4);
    chartRef.current = chart;

    let lastWidth = container.clientWidth;
    const observer = new ResizeObserver(() => {
      chart.resize();
      if (container.clientWidth !== lastWidth) {
        lastWidth = container.clientWidth;
        fit();
      }
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      dispose(container);
      chartRef.current = null;
    };
  }, [fit]);

  // The library swallows every wheel and touch over the chart, which traps
  // the page. Hand vertical movement back to the page; keep Ctrl/Cmd + scroll,
  // pinch, and sideways movement for the chart.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        return;
      }
      if (Math.abs(event.deltaY) >= Math.abs(event.deltaX)) event.stopPropagation();
    };
    let start: { x: number; y: number } | null = null;
    let sideways = false;
    const onTouchStart = (event: TouchEvent) => {
      start = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
      sideways = false;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!start || sideways) return;
      const dx = Math.abs(event.touches[0].clientX - start.x);
      const dy = Math.abs(event.touches[0].clientY - start.y);
      if (dx > dy && dx > 4) sideways = true;
      else event.stopPropagation();
    };
    const capture = { capture: true, passive: false } as const;
    container.addEventListener("wheel", onWheel, capture);
    container.addEventListener("touchstart", onTouchStart, capture);
    container.addEventListener("touchmove", onTouchMove, capture);
    return () => {
      container.removeEventListener("wheel", onWheel, capture);
      container.removeEventListener("touchstart", onTouchStart, capture);
      container.removeEventListener("touchmove", onTouchMove, capture);
    };
  }, []);

  // Colours, fonts and tooltip. Re-applied when the theme changes.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const family = getComputedStyle(document.body).fontFamily;
    const ink = themeColour("ink");
    const muted = themeColour("ink", 0.7);
    const seam = themeColour("seam");
    const background = themeColour("bg");
    const up = themeColour("price-up");
    const down = themeColour("price-dn");
    const line = themeColour("price-info");
    const axis = { axisLine: { color: seam }, tickLine: { color: seam }, tickText: { color: muted, size: 12, family } };
    const crosshair = {
      line: { color: themeColour("ink", 0.4) },
      text: { color: background, backgroundColor: ink, borderColor: ink, size: 12, family },
    };
    chart.setStyles({
      grid: { horizontal: { color: seam }, vertical: { show: false } },
      candle: {
        type: chartType,
        bar: {
          upColor: up, downColor: down, noChangeColor: muted,
          upBorderColor: up, downBorderColor: down, noChangeBorderColor: muted,
          upWickColor: up, downWickColor: down, noChangeWickColor: muted,
        },
        area: {
          lineColor: line,
          lineSize: 1.5,
          value: "close",
          backgroundColor: "transparent",
        },
        priceMark: {
          high: { color: muted, textFamily: family },
          low: { color: muted, textFamily: family },
          // The last bar is a forecast, so a "last price" tag would mislead.
          last: { show: false },
        },
        tooltip: {
          showRule: TooltipShowRule.FollowCross,
          showType: TooltipShowType.Rect,
          text: { color: ink, size: 12, family },
          rect: {
            position: CandleTooltipRectPosition.Pointer,
            color: background,
            borderColor: themeColour("seam-hi"),
            borderRadius: 3,
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 4,
            paddingBottom: 4,
          },
          custom: ({ current }: { current: KLineData }) => {
            const { forecast_lower: lower, forecast_upper: upper } = current as ForecastBar;
            const price = (value: number) => formatPrice(value, currency);
            const time = { title: "", value: "{time}" };
            if (lower !== undefined && upper !== undefined) {
              return [
                time,
                { title: "Forecast ", value: price(current.close) },
                { title: "Range ", value: `${price(lower)} to ${price(upper)}` },
              ];
            }
            if (chartType === CandleType.Area || bucket === "1h") {
              return [time, { title: "Price ", value: price(current.close) }];
            }
            return [
              time,
              { title: "Open ", value: price(current.open) },
              { title: "High ", value: price(current.high) },
              { title: "Low ", value: price(current.low) },
              { title: "Close ", value: price(current.close) },
            ];
          },
        },
      },
      indicator: { tooltip: { showRule: TooltipShowRule.None } },
      crosshair: { horizontal: crosshair, vertical: crosshair },
      xAxis: axis,
      yAxis: axis,
      separator: { color: seam },
    });
    if (timezone) chart.setTimezone(timezone);
    chart.removeIndicator(CANDLE_PANE, FORECAST_RANGE);
    chart.createIndicator({ name: FORECAST_RANGE, extendData: themeColour("price-info", 0.16) }, true, {
      id: CANDLE_PANE,
    });
  }, [resolvedTheme, chartType, bucket, currency, timezone]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.applyNewData(kline);
    barCountRef.current = kline.length;
    lastCloseRef.current = kline.length ? kline[kline.length - 1].close : null;
    fit();
  }, [kline, fit]);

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

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !riskOverlay || kline.length === 0) return;
    const levels: RiskLevel[] = [
      { label: "Upside", price: riskOverlay.upsidePrice, color: themeColour("price-up") },
      { label: "Likely", price: riskOverlay.likelyPrice, color: themeColour("ink", 0.75) },
      { label: "Risk", price: riskOverlay.riskPrice, color: themeColour("price-dn") },
    ];
    const id = chart.createOverlay({
      name: RISK_LEVELS,
      lock: true,
      points: levels.map((level) => ({ value: level.price })),
      extendData: { levels, family: getComputedStyle(document.body).fontFamily },
    });
    return () => {
      if (typeof id === "string") chartRef.current?.removeOverlay(id);
    };
  }, [riskOverlay, resolvedTheme, kline.length]);

  const zoom = (scale: number) => chartRef.current?.zoomAtCoordinate(scale);
  const button =
    "h-8 rounded border border-seam px-2.5 text-[12px] text-ink/75 hover:border-seam-hi hover:text-ink";

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {toolbarStart}
        <div role="group" aria-label="Chart type" className="flex h-8 divide-x divide-seam overflow-hidden rounded border border-seam">
          {CHART_TYPES.map((type) => (
            <button
              key={type.value}
              type="button"
              aria-pressed={chartType === type.value}
              onClick={() => setChartType(type.value)}
              className={`px-2.5 text-[12px] ${chartType === type.value ? "bg-ink text-bg" : "text-ink/70 hover:text-ink"}`}
            >
              {type.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            aria-expanded={drawing}
            onClick={() => setDrawing((value) => !value)}
            className={`${button} hidden sm:block ${drawing ? "border-ink/60 text-ink" : ""}`}
          >
            Draw
          </button>
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(0.8)} className={`${button} w-8 px-0`}>
            −
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(1.25)} className={`${button} w-8 px-0`}>
            +
          </button>
          <button type="button" title="Show the whole range" onClick={fit} className={button}>
            Fit
          </button>
        </div>
      </div>

      {drawing ? (
        <div role="group" aria-label="Drawing tools" className="mb-2 hidden flex-wrap items-center gap-1.5 sm:flex">
          {DRAW_TOOLS.map((tool) => (
            <button
              key={tool.value}
              type="button"
              title={tool.tip}
              onClick={() => chartRef.current?.createOverlay({ name: tool.value, groupId: USER_DRAWINGS })}
              className={button}
            >
              {tool.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => chartRef.current?.removeOverlay({ groupId: USER_DRAWINGS })}
            className={button}
          >
            Clear drawings
          </button>
          <span className="text-[12px] text-ink/60">Pick a tool, then click on the chart.</span>
        </div>
      ) : null}

      <div
        ref={containerRef}
        role="img"
        aria-label="Price history with the forecast and its range"
        className="h-[320px] w-full touch-pan-y overflow-hidden border border-seam bg-bg sm:h-[420px]"
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink/65">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-price-info" /> Price, then forecast
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-4 bg-price-info/20" /> Forecast range
        </span>
        {timezone ? <span>Times in {timezone.replace(/^.*\//, "").replace(/_/g, " ")} time</span> : null}
        <span className="hidden sm:inline">Drag to pan. Ctrl or ⌘ and scroll to zoom.</span>
      </div>
    </div>
  );
}
