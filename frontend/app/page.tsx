import { BackendOfflineState } from "@/components/backend-offline-state";
import { MarketCardLive } from "@/components/market-card-live";
import {
  getMarkets,
  getMarketsOverview,
  type MarketOverviewItem,
} from "@/lib/api";

// ISR: the page is served from the CDN and re-rendered at most every
// 5 minutes. Source data only refreshes every ~3 hours in production, so visitors get the
// same content either way — but each visit no longer invokes a server
// function or wakes the free-tier backend/database. (Avoid `force-dynamic`:
// it triggers a Next 16 Turbopack bug in `staticPathsWorker.loadStaticPaths`
// that crashes hydration.)
export const revalidate = 300;

const OVERVIEW_CACHE = { revalidate: 300 } as const;

/**
 * Home page renders the market grid the moment the markets list resolves.
 *
 * Per performance preservation plan §4 the page now fetches a single
 * `/markets/overview` payload server-side, which contains the per-card
 * spot/forecast/24h-avg stats. Each card receives its stats via the
 * `preloaded` prop. If the overview endpoint fails (e.g. older backend),
 * the cards fall back to their legacy per-card /prices + /forecast
 * fetches so the page still works.
 */
export default async function HomePage() {
  try {
    const [markets, overview] = await Promise.all([
      getMarkets(OVERVIEW_CACHE),
      getMarketsOverview(OVERVIEW_CACHE).catch(() => [] as MarketOverviewItem[]),
    ]);
    const overviewByCode = new Map(overview.map((entry) => [entry.market.code, entry]));

    const th = "px-3 py-2 text-right font-medium";
    return (
      <main>
        <div className="mb-4 flex items-baseline justify-between gap-4">
          <h1 className="text-lg font-semibold">Markets</h1>
          <p className="text-[12px] text-ink/50">
            Prices per MWh · refreshed every 3 hours
          </p>
        </div>

        <div className="overflow-x-auto border border-seam">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-seam bg-surface text-[12px] text-ink/55">
                <th className="px-3 py-2 text-left font-medium">Code</th>
                <th className="px-3 py-2 text-left font-medium">Market</th>
                <th className="hidden px-3 py-2 text-left font-medium lg:table-cell">Region</th>
                <th className="px-3 py-2 text-left font-medium">Ccy</th>
                <th className={th}>Spot</th>
                <th className={th}>Chg 1h</th>
                <th className={th}>Next hour</th>
                <th className={`${th} hidden sm:table-cell`}>24h avg</th>
                <th className={th}>Spike prob.</th>
              </tr>
            </thead>
            <tbody>
              {markets.map((market) => (
                <MarketCardLive
                  key={market.code}
                  market={market}
                  preloaded={overviewByCode.get(market.code) ?? null}
                />
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-6 flex flex-wrap justify-between gap-x-6 gap-y-1 text-[12px] text-ink/45">
          <span>
            Sources: ELEXON BMRS (GB), EIA demand, Open-Meteo weather, CME NG=F gas. Other markets
            are modelled from fundamentals.
          </span>
          <span>
            <a
              href="https://www.linkedin.com/in/clydelartey/"
              target="_blank"
              rel="noreferrer"
              className="hover:text-ink"
            >
              Clyde Lartey
            </a>
          </span>
        </div>
      </main>
    );
  } catch {
    return <BackendOfflineState title="Couldn't load markets." />;
  }
}
