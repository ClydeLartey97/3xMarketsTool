"use client";
/**
 * Loads one read-only endpoint so that something shows at once.
 *
 * The first answer is usually the CDN's stored copy, which comes even while
 * the free backend sleeps. If that copy is old it stays on screen while newer
 * figures are fetched, which takes about a minute if the backend has to wake.
 * After that it looks again every 15 minutes while the tab is visible. Prices
 * change every 3 hours, so looking more often would only keep Render awake.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { fetchAged, isWaking, WAKE_LIMIT_MS, WAKE_RETRY_MS } from "@/lib/api";

const FRESH_FOR_MS = 10 * 60_000;
const LOOK_AGAIN_MS = 15 * 60_000;

export type LiveData<T> = {
  data: T | null;
  /** When the backend gave `data`, in epoch ms. */
  at: number;
  /** `checking`: `data` is old and newer figures are on the way. */
  state: "loading" | "checking" | "ready" | "failed";
  reload: () => void;
};

type Start<T> = { data: T | null; at: number };

/** A null `path` waits. `start` is a copy the page was built with. */
export function useLiveData<T>(path: string | null, start?: Start<T>): LiveData<T> {
  const [held, setHeld] = useState<Start<T> & { path: string | null }>({
    data: start?.data ?? null,
    at: start?.at ?? 0,
    path,
  });
  const [state, setState] = useState<LiveData<T>["state"]>(start?.data ? "ready" : "loading");
  const [attempt, setAttempt] = useState(0);
  const startRef = useRef(start);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let began = Date.now();
    let newest = attempt === 0 ? (startRef.current?.data ? startRef.current.at : 0) : 0;
    let hasData = newest > 0;

    const lookAgain = () => {
      timer = setTimeout(() => {
        // Picked up by `onVisible` when the tab is shown again.
        if (!document.hidden) void load(true, true);
      }, LOOK_AGAIN_MS);
    };

    const load = async (fresh: boolean, quiet = false) => {
      clearTimeout(timer);
      try {
        const result = await fetchAged<T>(path, fresh);
        if (cancelled) return;
        // The CDN's copy can be older than the one the page was built with.
        if (fresh || result.at >= newest) {
          newest = result.at;
          hasData = true;
          setHeld({ data: result.data, at: result.at, path });
        }
        // A fresh answer is never asked for twice, even if this clock is wrong.
        if (fresh || Date.now() - newest < FRESH_FOR_MS) {
          setState("ready");
          lookAgain();
        } else {
          setState("checking");
          void load(true);
        }
      } catch (error) {
        if (cancelled) return;
        if (quiet) {
          lookAgain();
        } else if (!isWaking(error) || Date.now() - began > WAKE_LIMIT_MS) {
          setState("failed");
        } else {
          setState(hasData ? "checking" : "loading");
          timer = setTimeout(() => void load(fresh), WAKE_RETRY_MS);
        }
      }
    };

    const onVisible = () => {
      if (document.hidden || newest === 0 || Date.now() - newest < LOOK_AGAIN_MS) return;
      began = Date.now();
      void load(true, true);
    };

    if (newest > 0 && Date.now() - newest < FRESH_FOR_MS) {
      setState("ready");
      lookAgain();
    } else {
      setState(hasData ? "checking" : "loading");
      void load(hasData || attempt > 0);
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [path, attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  const current = held.path === path;
  return { data: current ? held.data : null, at: current ? held.at : 0, state, reload };
}
