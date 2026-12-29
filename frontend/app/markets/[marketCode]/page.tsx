import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";

import { BackendOfflineState } from "@/components/backend-offline-state";
import { MarketWorkbench } from "@/components/market-workbench";
import { getMarkets } from "@/lib/api";

// `revalidate = 0` keeps the page dynamic without triggering the Next 16
// Turbopack bug in `staticPathsWorker.loadStaticPaths`.
export const revalidate = 0;

type PageProps = { params: Promise<{ marketCode: string }> };

/** Shared by the title and the page. Null means the backend didn't answer. */
const loadMarkets = cache(() => getMarkets().catch(() => null));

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
