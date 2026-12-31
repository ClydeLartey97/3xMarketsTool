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

      <div className="mt-6 space-y-1.5 text-[12px] text-ink/60">
        <p className="max-w-4xl">
          Prices are as published by{" "}
          <SourceLink href="https://bmrs.elexon.co.uk/market-index-prices">Elexon</SourceLink> (Great Britain),{" "}
          <SourceLink href="https://www.smard.de/en">Bundesnetzagentur | SMARD.de</SourceLink> (Germany and France),{" "}
          <SourceLink href="https://www.elprisetjustnu.se/">elprisetjustnu.se</SourceLink> (Sweden) and{" "}
          <SourceLink href="https://www.nyiso.com/energy-market-operational-data">NYISO</SourceLink> (New York). Texas,
          PJM and New England have no live price yet, so theirs are blank.
        </p>
        <p className="max-w-4xl">
          Wind, solar and demand: Elexon, Sheffield Solar PV_Live, SMARD.de, RTE, eSett and NYISO. Weather:{" "}
          <SourceLink href="https://open-meteo.com/">Open-Meteo</SourceLink>. Exchange rates: European Central Bank.
          Forecasts, spike chances and risk figures are our own calculations from these.
        </p>
        <p>Contains BMRS data © Elexon Limited copyright and database right {new Date().getFullYear()}.</p>
        <p>
          <a
            href="https://www.linkedin.com/in/clydelartey/"
            target="_blank"
            rel="noreferrer"
            className="hover:text-ink"
          >
            Clyde Lartey
          </a>
        </p>
      </div>
    </main>
  );
}

function SourceLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
      {children}
    </a>
  );
}
