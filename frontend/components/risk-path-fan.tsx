"use client";
/**
 * Simulated price paths as percentile bands: middle 90%, middle 50% and the
 * median, with the price each P&L figure corresponds to marked on the right.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { PanelMessage } from "@/components/panel-message";
import type { RiskAssessment } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import { priceForPnl } from "@/lib/risk-levels";

const HEIGHT = 320;
const MARGIN = { top: 12, right: 118, bottom: 28, left: 56 };

type Band = { hour: number; p5: number; p25: number; p50: number; p75: number; p95: number };

function quantile(sorted: number[], q: number): number {
  const position = q * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/** Step of 1, 2 or 5 × 10ⁿ giving about `count` ticks. */
function niceStep(span: number, count: number): number {
  const rough = span / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

/** Pushes labels apart so none overlap, keeping their order. */
function spreadLabels(targets: number[], gap: number, min: number, max: number): number[] {
  const order = targets.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
  order.forEach((item, i) => {
    item.y = Math.max(item.y, i === 0 ? min : order[i - 1].y + gap);
  });
  for (let i = order.length - 1; i >= 0; i -= 1) {
    order[i].y = Math.min(order[i].y, i === order.length - 1 ? max : order[i + 1].y - gap);
  }
  const out: number[] = [];
  for (const item of order) out[item.index] = item.y;
  return out;
}

export function RiskPathFan({
  data,
  loading,
  onRetry,
}: {
  data: RiskAssessment | null;
  loading: boolean;
  onRetry: () => void;
}) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(800);
  const [hovered, setHovered] = useState<number | null>(null);
  const hasPaths = (data?.price_paths?.length ?? 0) > 0;

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, entry.contentRect.width)));
    observer.observe(frame);
    return () => observer.disconnect();
  }, [hasPaths]);

  const bands = useMemo<Band[]>(() => {
    const paths = data?.price_paths ?? [];
    if (paths.length === 0) return [];
    return paths[0].map((_, hour) => {
      const sorted = paths.map((path) => path[hour]).sort((a, b) => a - b);
      return {
        hour,
        p5: quantile(sorted, 0.05),
        p25: quantile(sorted, 0.25),
        p50: quantile(sorted, 0.5),
        p75: quantile(sorted, 0.75),
        p95: quantile(sorted, 0.95),
      };
    });
  }, [data]);

  if (!data) {
    return <PanelMessage>{loading ? "Simulating…" : "Paths appear once the assessment has run."}</PanelMessage>;
  }
  if (bands.length < 2) {
    return <PanelMessage onRetry={onRetry}>The simulated paths aren&apos;t available right now.</PanelMessage>;
  }

  const levels = [
    { label: "Upside", price: priceForPnl(data, data.upside_gbp), line: "stroke-price-up" },
    { label: "Likely", price: priceForPnl(data, data.likely_gbp), line: "stroke-ink/60" },
    { label: "Risk", price: priceForPnl(data, -data.risk_gbp), line: "stroke-price-dn" },
  ];
  const lastHour = bands[bands.length - 1].hour;
  const low = Math.min(...bands.map((band) => band.p5), ...levels.map((level) => level.price));
  const high = Math.max(...bands.map((band) => band.p95), ...levels.map((level) => level.price));
  const pad = (high - low || 1) * 0.05;
  const right = width - MARGIN.right;
  const bottom = HEIGHT - MARGIN.bottom;
  const x = (hour: number) => MARGIN.left + (hour / lastHour) * (right - MARGIN.left);
  const y = (price: number) => bottom - ((price - (low - pad)) / (high - low + pad * 2)) * (bottom - MARGIN.top);

  const step = niceStep(high - low || 1, 5);
  const priceTicks: number[] = [];
  for (let tick = Math.ceil((low - pad) / step) * step; tick <= high + pad; tick += step) priceTicks.push(tick);
  const hourStep = [1, 2, 4, 6, 12, 24, 48].find((size) => lastHour / size <= (width < 520 ? 4 : 8)) ?? 48;
  const hourTicks = Array.from({ length: Math.floor(lastHour / hourStep) + 1 }, (_, index) => index * hourStep);

  const area = (lower: "p5" | "p25", upper: "p95" | "p75") =>
    [
      ...bands.map((band) => `${x(band.hour)},${y(band[upper])}`),
      ...[...bands].reverse().map((band) => `${x(band.hour)},${y(band[lower])}`),
    ].join(" ");

  const labelY = spreadLabels(levels.map((level) => y(level.price)), 16, MARGIN.top + 6, bottom - 4);
  const active = hovered === null ? null : (bands[Math.min(hovered, bands.length - 1)] ?? null);
  const money = (value: number) => formatPrice(value, data.price_currency);

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const position = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const ratio = (position - MARGIN.left) / (right - MARGIN.left);
    setHovered(Math.round(Math.min(1, Math.max(0, ratio)) * lastHour));
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const move = event.key === "ArrowRight" ? 1 : -1;
    setHovered((current) => Math.min(lastHour, Math.max(0, (current ?? 0) + move)));
  };

  const tableStep = Math.max(1, Math.round(lastHour / 6));
  const tableRows = bands.filter((band) => band.hour % tableStep === 0 || band.hour === lastHour);

  return (
    <section aria-label="Simulated paths">
      <div className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-ink/70">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-price-info" /> Median
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-4 bg-price-info/40" /> Middle 50% of paths
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-4 bg-price-info/15" /> Middle 90%
        </span>
        <span className="text-ink/60">{data.price_paths?.length} paths sampled, {data.price_currency} per MWh</span>
      </div>

      <div ref={frameRef} className="relative">
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          tabIndex={0}
          aria-label={`Median price goes from ${money(bands[0].p50)} to ${money(bands[bands.length - 1].p50)} over ${lastHour} hours. Left and right arrow keys read each hour.`}
          className="block touch-pan-y"
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHovered(null)}
          onBlur={() => setHovered(null)}
          onKeyDown={onKeyDown}
        >
          {priceTicks.map((tick) => (
            <g key={tick}>
              <line x1={MARGIN.left} x2={right} y1={y(tick)} y2={y(tick)} className="stroke-seam" />
              <text x={MARGIN.left - 8} y={y(tick) + 4} textAnchor="end" className="fill-ink/65 text-[12px] tabular-nums">
                {tick.toFixed(step < 1 ? 1 : 0)}
              </text>
            </g>
          ))}
          {hourTicks.map((hour) => (
            <text key={hour} x={x(hour)} y={HEIGHT - 8} textAnchor="middle" className="fill-ink/65 text-[12px] tabular-nums">
              {hour === 0 ? "Now" : `+${hour}h`}
            </text>
          ))}

          <polygon points={area("p5", "p95")} className="fill-price-info/15" />
          <polygon points={area("p25", "p75")} className="fill-price-info/25" />
          <polyline
            points={bands.map((band) => `${x(band.hour)},${y(band.p50)}`).join(" ")}
            fill="none"
            strokeWidth="2"
            strokeLinejoin="round"
            className="stroke-price-info"
          />

          {levels.map((level, index) => (
            <g key={level.label}>
              <line
                x1={MARGIN.left}
                x2={right}
                y1={y(level.price)}
                y2={y(level.price)}
                strokeDasharray="5 4"
                className={level.line}
              />
              <line x1={right} x2={right + 8} y1={y(level.price)} y2={labelY[index]} className={level.line} />
              <text x={right + 12} y={labelY[index] + 4} className="fill-ink text-[12px] tabular-nums">
                {level.label} {money(level.price)}
              </text>
            </g>
          ))}

          {active ? (
            <g>
              <line x1={x(active.hour)} x2={x(active.hour)} y1={MARGIN.top} y2={bottom} className="stroke-ink/40" />
              <circle cx={x(active.hour)} cy={y(active.p50)} r="4" className="fill-price-info stroke-bg" strokeWidth="2" />
            </g>
          ) : null}
        </svg>

        {active ? (
          <dl
            className="pointer-events-none absolute top-3 grid grid-cols-[auto_auto] gap-x-3 rounded border border-seam-hi bg-bg px-2.5 py-1.5 text-[12px] tabular-nums"
            style={
              x(active.hour) > width / 2
                ? { right: width - x(active.hour) + 12 }
                : { left: x(active.hour) + 12 }
            }
          >
            <dt className="col-span-2 font-medium">{active.hour === 0 ? "Now" : `In ${active.hour}h`}</dt>
            <dt className="text-ink/65">Median</dt>
            <dd className="text-right">{money(active.p50)}</dd>
            <dt className="text-ink/65">Middle 50%</dt>
            <dd className="text-right">{money(active.p25)} to {money(active.p75)}</dd>
            <dt className="text-ink/65">Middle 90%</dt>
            <dd className="text-right">{money(active.p5)} to {money(active.p95)}</dd>
          </dl>
        ) : null}
      </div>

      <p className="mt-1 max-w-2xl text-[12px] text-ink/60">
        Dashed lines are the closing prices that would give you the Risk, Likely and Upside figures.
      </p>

      <details className="mt-3">
        <summary className="cursor-pointer text-[12px] text-ink/70 hover:text-ink">Show as a table</summary>
        <div className="mt-2 overflow-x-auto border border-seam">
          <table className="w-full border-collapse text-[13px] tabular-nums">
            <thead>
              <tr className="border-b border-seam bg-surface text-right text-[12px] text-ink/65">
                <th scope="col" className="px-3 py-2 text-left font-medium">Time</th>
                {["5th", "25th", "Median", "75th", "95th"].map((label) => (
                  <th key={label} scope="col" className="px-3 py-2 font-medium">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((band) => (
                <tr key={band.hour} className="border-b border-seam text-right last:border-b-0">
                  <th scope="row" className="px-3 py-2 text-left font-normal">{band.hour === 0 ? "Now" : `+${band.hour}h`}</th>
                  {[band.p5, band.p25, band.p50, band.p75, band.p95].map((value, index) => (
                    <td key={index} className="px-3 py-2">{value.toFixed(2)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
