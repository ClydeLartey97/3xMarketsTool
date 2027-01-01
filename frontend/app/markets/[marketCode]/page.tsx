import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";

import { BackendOfflineState } from "@/components/backend-offline-state";
import { MarketWorkbench } from "@/components/market-workbench";
import { getMarkets } from "@/lib/api";

// Built once per market and then served from the CDN, like the home page, so
// it opens while the backend sleeps. Nothing here may use `cache: "no-store"`.
// (Avoid `force-dynamic`: it triggers a Next 16 Turbopack bug in
// `staticPathsWorker.loadStaticPaths`.)
export const revalidate = 300;

type PageProps = { params: Promise<{ marketCode: string }> };

const building = process.env.NEXT_PHASE === "phase-production-build";

/**
 * Shared by the title and the page. At runtime a failure throws, so the last
 * good copy keeps being served. During the build it returns null instead,
 * because a throw would fail the deploy.
 */
const loadMarkets = cache(() =>
  getMarkets({ revalidate }).catch((error: unknown) => {
    if (building) return null;
    throw error;
  }),
);

/** Empty if the backend is down during the build; pages are then made on the first visit. */
export async function generateStaticParams() {
  const markets = await loadMarkets();
  return (markets ?? []).map((market) => ({ marketCode: market.code }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { marketCode } = await params;
  const markets = await loadMarkets();
  return { title: markets?.find((item) => item.code === marketCode)?.name ?? "Market" };
}

/**
 * Only the markets list is fetched here, to identify the market. Prices,
 * forecasts and risk load in the browser so the page can appear immediately.
 */
export default async function MarketDetailPage({ params }: PageProps) {
  const { marketCode } = await params;
  const markets = await loadMarkets();
  if (!markets) return <BackendOfflineState title="Couldn't load this market." />;

  const market = markets.find((item) => item.code === marketCode);
  if (!market) notFound();

  // Keyed so switching market starts clean instead of flashing old figures.
  return <MarketWorkbench key={market.code} markets={markets} market={market} />;
}
