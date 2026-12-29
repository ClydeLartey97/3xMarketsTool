"use client";
/**
 * Position size, direction and horizon for one market.
 *
 * Starting values, first match wins:
 *   1. ?position=&direction=&horizon= in the URL (links from Radar and Positions)
 *   2. the newest open position in this market
 *   3. the last values used here (localStorage)
 *   4. £10,000 long for 24 hours
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { getDecisions } from "@/lib/api";
import { parseUtc } from "@/lib/format";

export type TradeInputs = {
  position: number;
  direction: "long" | "short";
  horizon: number;
};

export const MIN_POSITION = 100;
export const HORIZON_OPTIONS = [1, 4, 12, 24, 48];

const STORAGE_PREFIX = "threex.tradeInput.v1";
const DEFAULTS: TradeInputs = { position: 10_000, direction: "long", horizon: 24 };

function parseInputs(position: unknown, direction: unknown, horizon: unknown): TradeInputs | null {
  const size = Number(position);
  const hours = Number(horizon);
  if (!Number.isFinite(size) || size < MIN_POSITION) return null;
  if (direction !== "long" && direction !== "short") return null;
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) return null;
  return { position: size, direction, horizon: hours };
}

function readStored(marketCode: string): TradeInputs | null {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}.${marketCode}`);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Partial<TradeInputs>;
    return parseInputs(stored.position, stored.direction, stored.horizon);
  } catch {
    return null;
  }
}

function writeStored(marketCode: string, inputs: TradeInputs) {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}.${marketCode}`, JSON.stringify(inputs));
  } catch {
    /* quota or private mode */
  }
}

/** Reads trade inputs from the URL and removes them, so a reload keeps later edits. */
function takeFromUrl(): TradeInputs | null {
  const url = new URL(window.location.href);
  const { searchParams } = url;
  const inputs = parseInputs(
    searchParams.get("position"),
    searchParams.get("direction"),
    searchParams.get("horizon"),
  );
  if (!inputs) return null;
  for (const key of ["position", "direction", "horizon"]) searchParams.delete(key);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  return inputs;
}

/** Link that opens a market with these inputs already filled in. */
export function marketHref(marketCode: string, inputs: TradeInputs): string {
  const params = new URLSearchParams({
    position: String(inputs.position),
    direction: inputs.direction,
    horizon: String(inputs.horizon),
  });
  return `/markets/${marketCode}?${params.toString()}`;
}

export function useTradeInputs(marketCode: string, marketId: number) {
  const [inputs, setInputs] = useState<TradeInputs>(DEFAULTS);
  const [ready, setReady] = useState(false);
  const [fromOpenPosition, setFromOpenPosition] = useState(false);
  // Set once the user (or a link) has chosen values we must not replace.
  const chosenRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const linked = takeFromUrl();
    if (linked) {
      chosenRef.current = true;
      writeStored(marketCode, linked);
    }
    const initial = linked ?? readStored(marketCode);
    if (initial) setInputs(initial);
    setReady(true);

    if (!chosenRef.current) {
      getDecisions(marketId)
        .then((decisions) => {
          if (cancelled || chosenRef.current) return;
          const latest = decisions
            .filter((item) => item.is_open && item.market_code === marketCode)
            .sort((a, b) => parseUtc(b.timestamp).getTime() - parseUtc(a.timestamp).getTime())[0];
          if (!latest) return;
          const saved = parseInputs(latest.position_gbp, latest.direction, latest.horizon_hours);
          if (!saved) return;
          setInputs(saved);
          setFromOpenPosition(true);
        })
        .catch(() => {
          /* Only a starting hint; keep the current values. */
        });
    }
    return () => {
      cancelled = true;
    };
  }, [marketCode, marketId]);

  const update = useCallback(
    (patch: Partial<TradeInputs>) => {
      chosenRef.current = true;
      setFromOpenPosition(false);
      setInputs((current) => {
        const next = { ...current, ...patch };
        writeStored(marketCode, next);
        return next;
      });
    },
    [marketCode],
  );

  return { inputs, ready, fromOpenPosition, update };
}
