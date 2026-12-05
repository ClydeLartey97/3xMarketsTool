"use client";

import { useEffect, useState } from "react";

const POLL_MS = 5_000;
const GIVE_UP_MS = 3 * 60_000;

/**
 * Polls the backend health check and reloads the page once it answers.
 * Used on the "starting up" screen while Render's free instance wakes.
 */
export function WakeWatcher({ onReady }: { onReady?: () => void }) {
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const check = async () => {
      try {
        const response = await fetch("/api/backend/health", { cache: "no-store" });
        if (!cancelled && response.ok) {
          if (onReady) onReady();
          else window.location.reload();
          return;
        }
      } catch {
        /* still asleep */
      }
      if (cancelled) return;
      if (Date.now() - started > GIVE_UP_MS) {
        setGaveUp(true);
        return;
      }
      timer = setTimeout(check, POLL_MS);
    };

    timer = setTimeout(check, POLL_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [onReady]);

  return (
    <p className="mt-2 text-[12px] text-ink/50">
      {gaveUp
        ? "Still not responding. Try reloading in a few minutes."
        : "This page will reload on its own when it's ready."}
    </p>
  );
}
