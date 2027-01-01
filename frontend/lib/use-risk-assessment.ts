"use client";
/**
 * Runs the risk assessment for the current position and keeps every panel on
 * one result.
 *
 * It calls `/risk-assessment/paths`, which returns the headline figures, the
 * stress scenarios and the simulated paths from the same seeded simulation,
 * so the ticket, scenario table and path chart always agree. If that fails it
 * tries `/risk-assessment` once; if that fails too, no figures are shown.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { getRiskPaths, isWaking, runRiskAssessment, WAKE_LIMIT_MS, WAKE_RETRY_MS, type RiskAssessment } from "@/lib/api";
import { RISK_SCENARIOS } from "@/lib/risk-scenarios";

export type RiskInputs = {
  marketCode: string;
  position: number;
  direction: "long" | "short";
  horizon: number;
  /** Skip the API call entirely (e.g. when the market has no live price). */
  paused?: boolean;
};

type State = {
  data: RiskAssessment | null;
  loading: boolean;
  /** Loading, and the backend is still starting. */
  waking: boolean;
  error: string | null;
};

const DEBOUNCE_MS = 200;
const CACHE_TTL_MS = 5 * 60_000;
const IDLE: State = { data: null, loading: false, waking: false, error: null };

/** P&L is linear in position size, so a resize can show instantly. */
function rescale(data: RiskAssessment, position: number): RiskAssessment {
  const ratio = position / data.position_gbp;
  const scale = (value: number) => Math.round(value * ratio * 100) / 100;
  return {
    ...data,
    position_gbp: position,
    risk_gbp: scale(data.risk_gbp),
    likely_gbp: scale(data.likely_gbp),
    upside_gbp: scale(data.upside_gbp),
    var95_gbp: scale(data.var95_gbp),
    max_drawdown_gbp: scale(data.max_drawdown_gbp),
    scenarios: data.scenarios.map((scenario) => ({
      ...scenario,
      risk_gbp: scale(scenario.risk_gbp),
      likely_gbp: scale(scenario.likely_gbp),
      upside_gbp: scale(scenario.upside_gbp),
    })),
  };
}

async function assess(inputs: RiskInputs): Promise<RiskAssessment> {
  const request = {
    market_code: inputs.marketCode,
    position_gbp: inputs.position,
    horizon_hours: inputs.horizon,
    direction: inputs.direction,
    n_paths: 500,
    scenarios: RISK_SCENARIOS.map(({ name }) => ({ name })),
  };
  try {
    const result = await getRiskPaths(request);
    return { ...result.assessment, price_paths: result.price_paths };
  } catch {
    return runRiskAssessment(request);
  }
}

export function useRiskAssessment(inputs: RiskInputs): State & { retry: () => void } {
  const { marketCode, position, direction, horizon, paused } = inputs;
  const [state, setState] = useState<State>(IDLE);
  const [attempt, setAttempt] = useState(0);
  const cacheRef = useRef(new Map<string, { at: number; data: RiskAssessment }>());

  useEffect(() => {
    if (paused || position <= 0 || horizon <= 0) return;
    const key = [marketCode, position, direction, horizon].join("|");
    const cached = cacheRef.current.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      setState({ data: cached.data, loading: false, waking: false, error: null });
      return;
    }

    let cancelled = false;
    setState((previous) => {
      const current = previous.data;
      const sameTrade =
        current !== null &&
        current.market_code === marketCode &&
        current.direction === direction &&
        current.horizon_hours === horizon;
      return { data: sameTrade ? rescale(current, position) : current, loading: true, waking: false, error: null };
    });

    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const run = () => {
      assess({ marketCode, position, direction, horizon })
        .then((data) => {
          if (cancelled) return;
          cacheRef.current.set(key, { at: Date.now(), data });
          setState({ data, loading: false, waking: false, error: null });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          if (isWaking(error) && Date.now() - started < WAKE_LIMIT_MS) {
            setState((previous) => ({ ...previous, waking: true }));
            timer = setTimeout(run, WAKE_RETRY_MS);
            return;
          }
          setState({ data: null, loading: false, waking: false, error: "Couldn't run the assessment." });
        });
    };
    timer = setTimeout(run, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [marketCode, position, direction, horizon, paused, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { ...(paused ? IDLE : state), retry };
}
