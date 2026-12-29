import { MarketsTable } from "@/components/markets-table";
import { getMarkets, getMarketsOverview, type MarketOverviewItem } from "@/lib/api";

// ISR: the page is served from the CDN and re-rendered at most every
// 5 minutes. Source data only refreshes every ~3 hours in production, so visitors get the
// same content either way — but each visit no longer invokes a server
// function or wakes the free-tier backend/database. (Avoid `force-dynamic`:
// it triggers a Next 16 Turbopack bug in `staticPathsWorker.loadStaticPaths`
// that crashes hydration.)
export const revalidate = 300;

const OVERVIEW_CACHE = { revalidate: 300 } as const;

export const metadata = { title: { absolute: "Markets · 3xMarkets" } };

/**
 * One `/markets/overview` payload fills the whole table. If only that call
 * fails, the table retries it from the browser.
 *
 * No try/catch on purpose: if the backend is asleep the render throws, and
 * ISR keeps serving the last good copy instead of caching an error page.
 * With nothing cached yet, app/error.tsx shows the "starting up" screen.
 */
export default async function HomePage() {
  const [markets, overview] = await Promise.all([
    getMarkets(OVERVIEW_CACHE),
    getMarketsOverview(OVERVIEW_CACHE).catch(() => [] as MarketOverviewItem[]),
  ]);

  return (
    <main>
      <MarketsTable markets={markets} overview={overview} />

      <div className="mt-6 flex flex-wrap justify-between gap-x-6 gap-y-1 text-[12px] text-ink/60">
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
}
