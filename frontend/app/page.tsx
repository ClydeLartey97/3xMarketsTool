import { MarketsTable } from "@/components/markets-table";
import { getMarketsOverview, type MarketOverviewItem } from "@/lib/api";

// ISR: the page is served from the CDN and re-rendered at most every
// 5 minutes, so it opens instantly even when the free-tier backend is asleep.
// This only holds while nothing in the render uses `cache: "no-store"`; the
// build output must list `/` as static (○), not dynamic (ƒ). (Avoid
// `force-dynamic`: it triggers a Next 16 Turbopack bug in
// `staticPathsWorker.loadStaticPaths` that crashes hydration.)
export const revalidate = 300;

export const metadata = { title: { absolute: "Markets · 3xMarkets" } };

type Snapshot = { overview: MarketOverviewItem[]; renderedAt: number };

async function loadSnapshot(): Promise<Snapshot> {
  try {
    const overview = await getMarketsOverview({ revalidate });
    return { overview, renderedAt: Date.now() };
  } catch (error) {
    // At runtime, throw: ISR then keeps serving the last good copy. During the
    // build there is no earlier copy and a throw would fail the deploy, so
    // build an empty table and let the browser fill it.
    if (process.env.NEXT_PHASE === "phase-production-build") return { overview: [], renderedAt: 0 };
    throw error;
  }
}

export default async function HomePage() {
  const { overview, renderedAt } = await loadSnapshot();

  return (
    <main>
      <MarketsTable overview={overview} renderedAt={renderedAt} />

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
