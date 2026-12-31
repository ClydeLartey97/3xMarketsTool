"use client";
/**
 * Saved positions: totals across everything open, the open positions with
 * Close and Delete, and closed ones below. Pass `market` to show one market
 * only (without the totals).
 */
import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { PanelMessage } from "@/components/panel-message";
import {
  deleteDecision,
  getDecisions,
  runPortfolioRisk,
  updateDecision,
  type DecisionItem,
  type PortfolioRiskResponse,
} from "@/lib/api";
import { capitalise, formatGbp, formatPercent, formatSize, formatUtc, parseUtc, toneClass } from "@/lib/format";
import { marketHref } from "@/lib/use-trade-inputs";

const directionOf = (item: DecisionItem): "long" | "short" => (item.direction === "short" ? "short" : "long");

export function PositionsView({
  market,
  refreshKey = 0,
}: {
  market?: { id: number; code: string };
  refreshKey?: number;
}) {
  const marketId = market?.id;
  const [items, setItems] = useState<DecisionItem[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    getDecisions(marketId)
      .then((result) => {
        if (cancelled) return;
        setItems([...result].sort((a, b) => parseUtc(b.timestamp).getTime() - parseUtc(a.timestamp).getTime()));
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [marketId, refreshKey, reload]);

  const refresh = useCallback(() => setReload((value) => value + 1), []);

  const run = async (id: number, action: () => Promise<unknown>, failure: string) => {
    setBusyId(id);
    setActionError(null);
    try {
      await action();
      refresh();
    } catch {
      setActionError(failure);
    } finally {
      setBusyId(null);
    }
  };

  const open = useMemo(() => (items ?? []).filter((item) => item.is_open), [items]);
  const closed = useMemo(() => (items ?? []).filter((item) => !item.is_open), [items]);
  const portfolio = usePortfolioRisk(market ? NO_POSITIONS : open);

  if (loadError && !items) {
    return <PanelMessage onRetry={refresh}>Couldn&apos;t load positions.</PanelMessage>;
  }
  if (!items) return <PanelMessage>Loading positions…</PanelMessage>;

  if (items.length === 0) {
    return (
      <PanelMessage>
        {market ? (
          "No positions saved in this market. Set one up in the ticket and choose Save position."
        ) : (
          <>
            No positions yet. Open a{" "}
            <Link href="/" className="text-ink underline underline-offset-2">
              market
            </Link>
            , set a size and direction, then choose Save position.
          </>
        )}
      </PanelMessage>
    );
  }

  const rowActions = {
    busyId,
    onClose: (id: number) => run(id, () => updateDecision(id, { is_open: false }), "Couldn't close that position."),
    onReopen: (id: number) => run(id, () => updateDecision(id, { is_open: true }), "Couldn't reopen that position."),
    onDelete: (id: number) => run(id, () => deleteDecision(id), "Couldn't delete that position."),
  };

  return (
    <div className="space-y-6">
      {actionError ? (
        <p role="alert" className="text-[13px] text-price-dn">
          {actionError}
        </p>
      ) : null}

      {!market && open.length > 0 ? <Totals {...portfolio} count={open.length} /> : null}

      <section>
        <div className="mb-2 flex items-baseline justify-between gap-4">
          <h2 className="text-[13px] font-semibold">Open ({open.length})</h2>
          {market ? (
            <Link href={"/positions" as Route} className="text-[12px] text-ink/70 underline underline-offset-2 hover:text-ink">
              Positions in every market
            </Link>
          ) : null}
        </div>
        {open.length > 0 ? (
          <PositionsTable
            items={open}
            contributions={market ? null : (portfolio.result?.contributions ?? null)}
            {...rowActions}
          />
        ) : (
          <PanelMessage>Nothing open.</PanelMessage>
        )}
      </section>

      {closed.length > 0 ? (
        <section>
          <h2 className="mb-2 text-[13px] font-semibold">Closed ({closed.length})</h2>
          <PositionsTable items={closed} contributions={null} {...rowActions} />
        </section>
      ) : null}

      <p className="text-[12px] text-ink/60">
        Risk, Likely and Upside are the figures from when each position was saved. The result appears once its horizon
        has passed.
      </p>
    </div>
  );
}

const NO_POSITIONS: DecisionItem[] = [];

type PortfolioState = { result: PortfolioRiskResponse | null; failed: boolean };

function usePortfolioRisk(open: DecisionItem[]): PortfolioState {
  const [state, setState] = useState<PortfolioState>({ result: null, failed: false });
  useEffect(() => {
    if (open.length === 0) {
      setState({ result: null, failed: false });
      return;
    }
    let cancelled = false;
    runPortfolioRisk({
      horizon_hours: Math.min(168, Math.max(...open.map((item) => item.horizon_hours), 1)),
      n_paths: 500,
      positions: open.map((item) => ({
        market_code: item.market_code,
        position_gbp: item.position_gbp,
        direction: directionOf(item),
      })),
    })
      .then((result) => {
        if (!cancelled) setState({ result, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ result: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [open]);
  return state;
}

function Totals({ result, failed, count }: PortfolioState & { count: number }) {
  if (failed) {
    return <PanelMessage>Couldn&apos;t work out the combined risk. The positions below are unaffected.</PanelMessage>;
  }
  const cells = [
    { label: "Combined risk", value: result ? formatGbp(result.portfolio_risk_gbp) : "—", tone: "text-price-dn" },
    { label: "Likely", value: result ? formatGbp(result.portfolio_likely_gbp, true) : "—", tone: "text-ink" },
    { label: "Upside", value: result ? formatGbp(result.portfolio_upside_gbp, true) : "—", tone: toneClass(result?.portfolio_upside_gbp ?? 0) },
    { label: "Chance of loss", value: result ? formatPercent(result.prob_loss) : "—", tone: "text-ink" },
  ];
  const saving = result ? result.sum_standalone_risk_gbp - result.portfolio_risk_gbp : 0;
  return (
    <section aria-label="Combined figures">
      <dl className="grid grid-cols-2 gap-px border border-seam bg-seam sm:grid-cols-4">
        {cells.map((cell) => (
          <div key={cell.label} className="bg-bg px-4 py-3">
            <dt className="text-[12px] text-ink/65">{cell.label}</dt>
            <dd className={`mt-0.5 text-[20px] font-medium tabular-nums ${result ? cell.tone : "text-ink/50"}`}>
              {cell.value}
            </dd>
          </div>
        ))}
      </dl>
      {result ? (
        <p className="mt-2 text-[12px] text-ink/65">
          Recalculated now over {result.horizon_hours}h.
          {count > 1 && saving > 0
            ? ` Holding these together carries ${formatGbp(saving)} less risk than adding each one up (${formatGbp(result.sum_standalone_risk_gbp)}).`
            : ""}
        </p>
      ) : null}
    </section>
  );
}

function PositionsTable({
  items,
  contributions,
  busyId,
  onClose,
  onReopen,
  onDelete,
}: {
  items: DecisionItem[];
  contributions: PortfolioRiskResponse["contributions"] | null;
  busyId: number | null;
  onClose: (id: number) => void;
  onReopen: (id: number) => void;
  onDelete: (id: number) => void;
}) {
  const [confirming, setConfirming] = useState<number | null>(null);
  const head = "whitespace-nowrap px-3 py-2 text-right font-medium";
  const num = "whitespace-nowrap px-3 py-2.5 text-right align-top tabular-nums";
  const button =
    "h-7 rounded border border-seam px-2 text-[12px] text-ink/75 hover:border-seam-hi hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="overflow-x-auto border border-seam">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-seam bg-surface text-[12px] text-ink/65">
            <th scope="col" className="px-3 py-2 text-left font-medium">Market</th>
            <th scope="col" className="hidden px-3 py-2 text-left font-medium md:table-cell">Direction</th>
            <th scope="col" className={`${head} hidden md:table-cell`}>Size</th>
            <th scope="col" className={`${head} hidden md:table-cell`}>Horizon</th>
            <th scope="col" className={head}>Risk</th>
            <th scope="col" className={`${head} hidden lg:table-cell`}>Likely</th>
            <th scope="col" className={`${head} hidden lg:table-cell`}>Upside</th>
            {contributions ? <th scope="col" className={`${head} hidden xl:table-cell`}>Adds to risk</th> : null}
            <th scope="col" className={`${head} hidden sm:table-cell`}>Result</th>
            <th scope="col" className={head}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const contribution = contributions?.[index];
            const busy = busyId === item.id;
            return (
              <tr key={item.id} className="border-b border-seam last:border-b-0">
                <td className="px-3 py-2.5 align-top">
                  <Link
                    href={
                      marketHref(item.market_code, {
                        position: item.position_gbp,
                        direction: directionOf(item),
                        horizon: item.horizon_hours,
                      }) as Route
                    }
                    className="text-ink hover:underline"
                  >
                    {item.market_name}
                  </Link>
                  <span className="block text-[12px] text-ink/65 md:hidden">
                    {capitalise(directionOf(item))} {formatSize(item.position_gbp)}, {item.horizon_hours}h
                  </span>
                  <span className="block text-[12px] text-ink/60">Saved {formatUtc(item.timestamp)}</span>
                  {item.uses_real_prices === false ? (
                    <span className="block text-[12px] text-price-warn">Saved on modelled prices, not real ones</span>
                  ) : null}
                </td>
                <td className="hidden px-3 py-2.5 align-top md:table-cell">{capitalise(directionOf(item))}</td>
                <td className={`${num} hidden md:table-cell`}>{formatSize(item.position_gbp)}</td>
                <td className={`${num} hidden md:table-cell`}>{item.horizon_hours}h</td>
                <td className={`${num} text-price-dn`}>{formatGbp(item.risk_gbp)}</td>
                <td className={`${num} hidden lg:table-cell ${toneClass(item.likely_gbp)}`}>
                  {formatGbp(item.likely_gbp, true)}
                </td>
                <td className={`${num} hidden lg:table-cell ${toneClass(item.upside_gbp)}`}>{formatGbp(item.upside_gbp, true)}</td>
                {contributions ? (
                  <td className={`${num} hidden xl:table-cell`}>
                    {contribution && contribution.market_code === item.market_code
                      ? formatGbp(contribution.risk_contribution_gbp, true)
                      : "—"}
                  </td>
                ) : null}
                <td className={`${num} hidden sm:table-cell`}>
                  {item.realized_pnl_gbp === null ? (
                    <span className="text-ink/60">{item.uses_real_prices === false ? "Not scored" : "Pending"}</span>
                  ) : (
                    <span className={toneClass(item.realized_pnl_gbp)}>{formatGbp(item.realized_pnl_gbp, true)}</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right align-top">
                  {confirming === item.id ? (
                    <span className="flex flex-wrap items-center justify-end gap-1.5">
                      <span className="text-[12px] text-ink/75">Delete for good?</span>
                      <button
                        type="button"
                        autoFocus
                        disabled={busy}
                        onClick={() => {
                          setConfirming(null);
                          onDelete(item.id);
                        }}
                        className={`${button} text-price-dn hover:text-price-dn`}
                      >
                        Delete
                      </button>
                      <button type="button" onClick={() => setConfirming(null)} className={button}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <span className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => (item.is_open ? onClose(item.id) : onReopen(item.id))}
                        aria-label={`${item.is_open ? "Close" : "Reopen"} ${item.market_name} position`}
                        className={button}
                      >
                        {item.is_open ? "Close" : "Reopen"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirming(item.id)}
                        aria-label={`Delete ${item.market_name} position`}
                        className={button}
                      >
                        Delete
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
