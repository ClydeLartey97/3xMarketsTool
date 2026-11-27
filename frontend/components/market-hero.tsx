"use client";
/**
 * Position inputs, the Risk / Likely / Upside row, and the sticky summary
 * bar that takes over once the row scrolls away.
 *
 * The component owns the assessment state and pushes it back to the
 * parent via `onAssessmentChange` so downstream panels (chart overlay,
 * scenarios, path fan, etc.) can read from the same numbers.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { CalibrationBadge } from "@/components/calibration-badge";
import { RiskBubbles } from "@/components/risk-bubbles";
import { RiskStickyBar } from "@/components/risk-sticky-bar";
import { TradeInputBar, type TradeInputState } from "@/components/trade-input-bar";
import { useRiskAssessment } from "@/lib/use-risk-assessment";
import type { RiskAssessment } from "@/lib/api";

export type MarketHeroProps = {
  marketId: number;
  marketCode: string;
  marketName: string;
  dataStatus?: string;
  cursorTimestampMs?: number | null;
  onAssessmentChange?: (result: { data: RiskAssessment | null; loading: boolean; inputs: TradeInputState }) => void;
};

export function MarketHero({
  marketId,
  marketCode,
  marketName,
  dataStatus = "ready",
  cursorTimestampMs = null,
  onAssessmentChange,
}: MarketHeroProps) {
  const [inputs, setInputs] = useState<TradeInputState>({
    position: 10000,
    direction: "long",
    horizon: 24,
  });
  const [readyMarketCode, setReadyMarketCode] = useState<string | null>(null);
  const [stickyVisible, setStickyVisible] = useState(false);
  const inputAnchorRef = useRef<HTMLDivElement | null>(null);
  const bubblesRef = useRef<HTMLDivElement | null>(null);

  const isDegraded = dataStatus === "degraded";
  const { data, loading, error } = useRiskAssessment({
    marketCode,
    position: inputs.position,
    direction: inputs.direction,
    horizon: inputs.horizon,
    cursorTimestampMs,
    paused: isDegraded || readyMarketCode !== marketCode,
  });

  // Hand the assessment back up so the parent can drive the evidence zone.
  useEffect(() => {
    onAssessmentChange?.({ data, loading, inputs });
  }, [data, loading, inputs, onAssessmentChange]);

  // Show the sticky summary bar only once the stat row has scrolled
  // under the app header.
  useEffect(() => {
    const el = bubblesRef.current;
    if (!el || typeof window === "undefined") return;
    const NAV = document.querySelector("header")?.getBoundingClientRect().height ?? 44;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const gone = !entry.isIntersecting && entry.boundingClientRect.bottom <= NAV;
        setStickyVisible((prev) => (prev === gone ? prev : gone));
      },
      { rootMargin: `-${NAV}px 0px 0px 0px`, threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleEdit = useCallback(() => {
    if (typeof window === "undefined") return;
    window.scrollTo({ top: 0, behavior: "smooth" });
    // After the scroll settles, drop focus into the first input field.
    setTimeout(() => {
      const input = inputAnchorRef.current?.querySelector<HTMLInputElement>("input[type=number]");
      input?.focus();
      input?.select();
    }, 350);
  }, []);

  const handleInputChange = useCallback(
    (next: TradeInputState) => {
      setInputs(next);
      setReadyMarketCode(marketCode);
    },
    [marketCode],
  );

  return (
    <>
      <RiskStickyBar
        visible={stickyVisible}
        data={data}
        loading={loading}
        marketName={marketName}
        onEdit={handleEdit}
      />

      <section className="space-y-3">
        <div ref={inputAnchorRef}>
          <TradeInputBar
            marketId={marketId}
            marketCode={marketCode}
            marketName={marketName}
            onChange={handleInputChange}
          />
        </div>

        <div ref={bubblesRef}>
          {isDegraded ? (
            <DegradedNotice />
          ) : (
            <RiskBubbles data={data} loading={loading} error={error} />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <CalibrationBadge marketId={marketId} />
          <p className="text-[12px] text-ink/45">
            {data?.n_paths ? `${data.n_paths.toLocaleString("en-GB")} simulated price paths. ` : ""}Not financial advice.
          </p>
        </div>
      </section>
    </>
  );
}

function DegradedNotice() {
  return (
    <div className="border border-price-warn/40 px-4 py-3 text-[13px] text-ink/75">
      Not enough recent price data for this market. Risk figures are hidden until the feed
      catches up.
    </div>
  );
}
