"use client";

import { useRouter } from "next/navigation";
import { startTransition, useCallback } from "react";

import { WakeWatcher } from "@/components/wake-watcher";

/**
 * Shown when a page fails to render, which in practice means the backend is
 * waking from sleep. Retries the render once the backend answers.
 */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const retry = useCallback(() => {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }, [router, reset]);

  return (
    <main className="py-16">
      <div className="max-w-xl border border-seam px-5 py-4">
        <h1 className="text-[15px] font-semibold text-ink">Starting up</h1>
        <p className="mt-1 text-[13px] text-ink/65">
          The data service sleeps when nobody has used it for a while and takes about a minute to start.
        </p>
        <WakeWatcher onReady={retry} />
      </div>
    </main>
  );
}
