"use client";
/**
 * Market page. The price chart and the evidence tabs sit on the left; the
 * position ticket stays in view on the right (and comes first on phones).
 *
 * The ticket, scenarios, simulated paths, chart lines and model inputs all
 * read one assessment from `useRiskAssessment`, so they can't disagree.
 */
import dynamic from "next/dynamic";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CalibrationPanel } from "@/components/calibration-panel";
import { ClientErrorBoundary } from "@/components/client-error-boundary";
import { EventFeed } from "@/components/event-feed";
import { HedgePanel } from "@/components/hedge-panel";
import { NewsBriefs } from "@/components/news-briefs";
import { PanelMessage } from "@/components/panel-message";
import { PositionTicket } from "@/components/position-ticket";
import { PositionsView } from "@/components/positions-view";
import { RiskDecompositionPanel } from "@/components/risk-decomposition-panel";
import { RiskPathFan } from "@/components/risk-path-fan";
import { RiskSensitivityLadder } from "@/components/risk-sensitivity-ladder";
import { RiskStickyBar } from "@/components/risk-sticky-bar";
import { ScenarioCards } from "@/components/scenario-cards";
import { Tabs, type TabItem } from "@/components/tabs";
import { hasWindEffect, WindEffectPanel } from "@/components/wind-effect-panel";
import {
  createDecision,
  getPowerBIEmbedConfig,
  type DashboardSummary,
} from "@/lib/api";
import { formatPrice, formatSigned, formatUtc, priceStatus, toneClass } from "@/lib/format";
import { priceForPnl } from "@/lib/risk-levels";
import { useLiveData } from "@/lib/use-live-data";
import { useMarketStream } from "@/lib/use-market-stream";
import { useNow } from "@/lib/use-now";
import { useRiskAssessment } from "@/lib/use-risk-assessment";
import { useTradeInputs } from "@/lib/use-trade-inputs";
import type { DashboardData, Market, PowerBIEmbedConfig } from "@/types/domain";

const PowerBIReport = dynamic(
  () => import("@/components/power-bi-report").then((m) => m.PowerBIReport),
  { ssr: false, loading: () => <PanelMessage>Loading the report…</PanelMessage> },
);

const chartPlaceholder = (
  <div className="flex h-[360px] items-center justify-center border border-seam text-[13px] text-ink/65 sm:h-[460px]">
    Loading chart…
  </div>
);
const KlinePriceChart = dynamic(
  () => import("@/components/kline-price-chart").then((m) => m.KlinePriceChart),
  { ssr: false, loading: () => chartPlaceholder },
);

export function MarketWorkbench({ markets, market }: { markets: Market[]; market: Market }) {
  const router = useRouter();

  const { inputs, ready, fromOpenPosition, update } = useTradeInputs(market.code, market.id);
  const { prices, dashboard, checking, failed, reload } = useMarketData(market.code);
  const lastPrice = prices?.recent_prices[prices.recent_prices.length - 1];
  const now = useNow();
  const status = priceStatus(prices?.market.data_status ?? market.data_status, lastPrice?.timestamp, now);
  const noPrice = status === "unavailable";
  const { data: risk, loading, waking, error, retry } = useRiskAssessment({
    marketCode: market.code,
    ...inputs,
    paused: noPrice || !ready,
  });

  const history = useMemo(
    () => (prices?.recent_prices ?? []).map((p) => ({ timestamp: p.timestamp, value: p.price_value })),
    [prices],
  );
  const forecast = useMemo(
    () =>
      (prices?.forecasts ?? []).map((f) => ({
        timestamp: f.forecast_for_timestamp,
        point: f.point_estimate,
        lower: f.lower_bound,
        upper: f.upper_bound,
      })),
    [prices],
  );

  const { priceTick } = useMarketStream(market.code);
  const livePriceTick = useMemo(
    () => (priceTick ? { timestamp: priceTick.timestamp, value: priceTick.price_value } : null),
    [priceTick],
  );

  const riskOverlay = useMemo(
    () =>
      risk
        ? {
            riskPrice: priceForPnl(risk, -risk.risk_gbp),
            likelyPrice: priceForPnl(risk, risk.likely_gbp),
            upsidePrice: priceForPnl(risk, risk.upside_gbp),
          }
        : null,
    [risk],
  );

  const saving = useSavePosition(risk, inputs);
  const powerBi = usePowerBiConfig(market.code);

  const sizeInputRef = useRef<HTMLInputElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const resultsScrolledPast = useScrolledPast(resultsRef);
  const editPosition = useCallback(() => {
    const input = sizeInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
    window.scrollTo({ top: Math.max(0, input.getBoundingClientRect().top + window.scrollY - 180) });
  }, []);

  const noPriceMessage = <PanelMessage>There is no live price for this market.</PanelMessage>;
  const tabs: TabItem[] = [
    { id: "scenarios", label: "Scenarios", content: noPrice ? noPriceMessage : <ScenarioCards data={risk} loading={loading} onRetry={retry} /> },
    { id: "paths", label: "Simulated paths", content: noPrice ? noPriceMessage : <RiskPathFan data={risk} loading={loading} onRetry={retry} /> },
    { id: "hedge", label: "Hedge", content: noPrice ? noPriceMessage : <HedgePanel marketCode={market.code} risk={risk} /> },
    {
      id: "model",
      label: "Model inputs",
      content: risk ? (
        <div className="space-y-6">
          <section>
            <h3 className="mb-2 text-[13px] font-semibold">How the figures are worked out</h3>
            <RiskDecompositionPanel data={risk} />
          </section>
          <section>
            <h3 className="mb-0.5 text-[13px] font-semibold">What moves Risk most</h3>
            <p className="mb-2 text-[13px] text-ink/65">Risk for this position with one input changed at a time.</p>
            <RiskSensitivityLadder data={risk} />
          </section>
        </div>
      ) : (
        <PanelMessage>{loading ? "Running the assessment…" : noPrice ? "There is no live price for this market." : "Inputs appear once the assessment has run."}</PanelMessage>
      ),
    },
    {
      id: "news",
      label: "News and events",
      content: dashboard ? (
        <div className="space-y-6">
          {hasWindEffect(market.code) ? (
            <section>
              <h3 className="mb-2 text-[13px] font-semibold">Wind</h3>
              <WindEffectPanel marketCode={market.code} />
              {market.code === "GB_POWER" ? (
                <p className="mt-2 text-[13px] text-ink/75">
                  Power station outages are on the{" "}
                  <Link href={"/events#outages" as Route} className="text-ink underline underline-offset-2">
                    Events page
                  </Link>
                  .
                </p>
              ) : null}
            </section>
          ) : null}
          {dashboard.recent_events.length > 0 ? (
            <section>
              <h3 className="mb-2 text-[13px] font-semibold">Events</h3>
              <EventFeed events={dashboard.recent_events.slice(0, 10)} />
            </section>
          ) : null}
          <section>
            <h3 className="mb-2 text-[13px] font-semibold">News</h3>
            <NewsBriefs items={dashboard.recent_news.slice(0, 10)} />
          </section>
        </div>
      ) : (
        <PanelMessage onRetry={failed ? reload : undefined}>
          {failed ? "Couldn't load the news." : "Loading news…"}
        </PanelMessage>
      ),
    },
    {
      id: "positions",
      label: "Positions",
      content: <PositionsView market={market} refreshKey={saving.count} />,
    },
    { id: "record", label: "Track record", content: <CalibrationPanel marketId={market.id} /> },
    ...(powerBi
      ? [
          {
            id: "report",
            label: "Power BI",
            content: <PowerBIReport marketCode={market.code} compact initialConfig={powerBi} />,
          },
        ]
      : []),
  ];

  return (
    <>
      <RiskStickyBar visible={resultsScrolledPast} data={risk} onEdit={editPosition} />
      <main className="pb-16">
        <MarketHeading
          market={market}
          markets={markets}
          price={lastPrice}
          status={status}
          checking={checking}
          nextHour={prices?.forecasts[0]?.point_estimate ?? prices?.latest_forecast?.point_estimate}
          onChangeMarket={(code) => router.push(`/markets/${code}${window.location.hash}` as Route)}
        />

        <div className="mt-5 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_304px] xl:grid-cols-[minmax(0,1fr)_336px]">
          <div className="lg:sticky lg:top-[60px] lg:order-2 lg:max-h-[calc(100vh-76px)] lg:overflow-y-auto">
            <PositionTicket
              inputs={inputs}
              onChange={update}
              fromOpenPosition={fromOpenPosition}
              data={risk}
              loading={loading}
              waking={waking}
              error={error}
              onRetry={retry}
              noPrice={noPrice}
              saving={saving.busy}
              saved={saving.saved}
              saveError={saving.error}
              onSave={saving.save}
              sizeInputRef={sizeInputRef}
              resultsRef={resultsRef}
            />
          </div>

          <div className="min-w-0 space-y-6">
            <section aria-label="Price and forecast">
              <ClientErrorBoundary fallbackTitle="Chart failed to load" fallbackBody="Reload the page to try again.">
                {noPrice ? (
                  <PanelMessage>There is no price chart because we have no real prices for this market.</PanelMessage>
                ) : prices ? (
                  <KlinePriceChart
                    marketId={market.id}
                    history={history}
                    forecast={forecast}
                    livePriceTick={livePriceTick}
                    events={dashboard?.recent_events}
                    currency={lastPrice?.currency}
                    timezone={market.timezone}
                    riskOverlay={riskOverlay}
                  />
                ) : failed ? (
                  <PanelMessage onRetry={reload}>Couldn&apos;t load prices for this market.</PanelMessage>
                ) : (
                  chartPlaceholder
                )}
              </ClientErrorBoundary>
            </section>

            <Tabs items={tabs} label="Details" />
          </div>
        </div>
      </main>
    </>
  );
}

function MarketHeading({
  market,
  markets,
  price,
  status,
  checking,
  nextHour,
  onChangeMarket,
}: {
  market: Market;
  markets: Market[];
  price?: { price_value: number; currency: string; timestamp: string };
  status: string;
  /** The prices are a stored copy and newer ones are being fetched. */
  checking: boolean;
  nextHour?: number;
  onChangeMarket: (code: string) => void;
}) {
  const move = price && nextHour !== undefined ? nextHour - price.price_value : null;
  const source = market.metadata.curve_source as { label: string; url: string; price_type: string } | null | undefined;
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
      <div>
        <nav aria-label="Breadcrumb" className="text-[12px] text-ink/65">
          <Link href="/" className="hover:text-ink hover:underline">
            Markets
          </Link>
          <span aria-hidden="true" className="mx-1.5">/</span>
          {market.region}
        </nav>
        <h1 className="mt-0.5 text-xl font-semibold text-ink">{market.name}</h1>
        <p className="mt-0.5 text-[12px] text-ink/65">
          {status === "unavailable" || !source ? (
            "No live price: we don't have access to this market's published prices yet."
          ) : (
            <>
              {source.price_type} price from{" "}
              <a href={source.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
                {source.label}
              </a>
              . Forecasts are our own.
              {checking ? (
                <span className="ml-1.5">Checking for newer prices…</span>
              ) : status === "stale" ? (
                <span className="ml-1.5 text-price-warn">The latest price is out of date.</span>
              ) : null}
            </>
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-x-7 gap-y-3">
        <dl className="flex gap-x-6 sm:gap-x-7">
          <Stat label="Spot" value={price ? formatPrice(price.price_value, price.currency) : "—"} />
          <Stat label="Next hour" value={price && nextHour !== undefined ? formatPrice(nextHour, price.currency) : "—"}>
            {move !== null ? (
              <span className={`ml-1.5 text-[13px] ${toneClass(move)}`}>{formatSigned(move)}</span>
            ) : null}
          </Stat>
          <Stat label="Last price" value={price ? formatUtc(price.timestamp) : "—"} />
        </dl>
        <select
          value={market.code}
          onChange={(event) => onChangeMarket(event.target.value)}
          aria-label="Switch market"
          className="hidden h-8 rounded border border-seam bg-bg px-2 text-[13px] text-ink sm:block"
        >
          {markets.map((m) => (
            <option key={m.code} value={m.code}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
    </header>
  );
}

function Stat({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[12px] text-ink/65">{label}</dt>
      <dd className="whitespace-nowrap text-[15px] tabular-nums">
        {value}
        {children}
      </dd>
    </div>
  );
}

/**
 * Prices and forecasts arrive first from the light `summary` call; the full
 * dashboard (news, events) follows. Either may start as a stored copy, so the
 * prices shown come from whichever the backend gave last.
 */
function useMarketData(marketCode: string) {
  const summary = useLiveData<DashboardSummary>(`/dashboard/${marketCode}/summary`);
  const settled = summary.data !== null || summary.state === "failed";
  const dashboard = useLiveData<DashboardData>(settled ? `/dashboard/${marketCode}` : null);
  const reloadSummary = summary.reload;
  const reloadDashboard = dashboard.reload;
  const reload = useCallback(() => {
    reloadSummary();
    reloadDashboard();
  }, [reloadSummary, reloadDashboard]);
  return {
    prices: dashboard.data && dashboard.at >= summary.at ? dashboard.data : (summary.data ?? dashboard.data),
    dashboard: dashboard.data,
    checking: summary.state === "checking",
    failed: dashboard.state === "failed",
    reload,
  };
}

function useSavePosition(
  risk: ReturnType<typeof useRiskAssessment>["data"],
  inputs: ReturnType<typeof useTradeInputs>["inputs"],
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [count, setCount] = useState(0);

  // A different trade is a new position to save.
  useEffect(() => {
    setSaved(false);
    setError(null);
  }, [inputs]);

  const save = useCallback(async () => {
    if (!risk || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createDecision({
        market_code: risk.market_code,
        position_gbp: risk.position_gbp,
        direction: risk.direction === "short" ? "short" : "long",
        horizon_hours: risk.horizon_hours,
        risk_gbp: risk.risk_gbp,
        likely_gbp: risk.likely_gbp,
        upside_gbp: risk.upside_gbp,
        thesis_text: `${risk.decision_gate?.label ?? "Saved read"}: ${risk.rationale}`.slice(0, 4000),
        is_open: true,
      });
      setSaved(true);
      setCount((value) => value + 1);
    } catch {
      setError("Couldn't save the position. Try again.");
    } finally {
      setBusy(false);
    }
  }, [risk, busy]);

  return { busy, error, saved, count, save };
}

/** Null unless a Power BI report is set up for this market. */
function usePowerBiConfig(marketCode: string): PowerBIEmbedConfig | null {
  const [config, setConfig] = useState<PowerBIEmbedConfig | null>(null);
  useEffect(() => {
    let cancelled = false;
    getPowerBIEmbedConfig(marketCode)
      .then((result) => {
        if (!cancelled) setConfig(result.configured ? result : null);
      })
      .catch(() => {
        /* Optional integration. */
      });
    return () => {
      cancelled = true;
    };
  }, [marketCode]);
  return config;
}

/** True once the element has scrolled up behind the app header. */
function useScrolledPast(ref: React.RefObject<HTMLElement | null>): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const header = document.querySelector("header")?.getBoundingClientRect().height ?? 44;
    const observer = new IntersectionObserver(
      ([entry]) => setPast(!entry.isIntersecting && entry.boundingClientRect.bottom <= header),
      { rootMargin: `-${Math.round(header)}px 0px 0px 0px` },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return past;
}
