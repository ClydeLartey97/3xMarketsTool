"use client";

import { useEffect, useState } from "react";

import { PowerBIReport } from "@/components/power-bi-report";
import { getMarkets } from "@/lib/api";
import type { Market } from "@/types/domain";

export function PowerBIHub() {
  const [markets, setMarkets] = useState<Market[]>([]);
  const [marketCode, setMarketCode] = useState("");
  const [isLoadingMarkets, setIsLoadingMarkets] = useState(true);
  const [marketError, setMarketError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setIsLoadingMarkets(true);
    setMarketError("");

    getMarkets()
      .then((nextMarkets) => {
        if (cancelled) {
          return;
        }
        setMarkets(nextMarkets);
        setMarketCode((current) => current || nextMarkets[0]?.code || "");
      })
      .catch(() => {
        if (!cancelled) {
          setMarketError("Markets could not be loaded.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingMarkets(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="space-y-4 pb-12">
      <section>
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="text-lg font-semibold text-ink">Reports</h1>
          </div>
          <label className="flex min-w-[240px] items-center gap-2">
            <span className="text-[12px] text-ink/55">Market</span>
            <select
              value={marketCode}
              onChange={(event) => setMarketCode(event.target.value)}
              className="h-8 rounded border border-seam bg-bg px-2 text-[13px] text-ink outline-none focus:border-seam-hi"
              disabled={isLoadingMarkets || !markets.length}
            >
              {markets.map((market) => (
                <option key={market.code} value={market.code}>
                  {market.name}
                </option>
              ))}
            </select>
            {marketError ? <span className="text-xs text-price-dn">{marketError}</span> : null}
          </label>
        </div>
      </section>

      <PowerBIReport marketCode={marketCode || undefined} />
    </main>
  );
}
