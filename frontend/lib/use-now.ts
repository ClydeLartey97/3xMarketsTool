"use client";

import { useEffect, useState } from "react";

/**
 * The current time in epoch ms, updated every minute. Null on the first
 * render, so a page built earlier matches what the browser draws first.
 */
export function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
