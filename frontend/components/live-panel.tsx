"use client";

import type { ReactNode } from "react";

import { PanelMessage } from "@/components/panel-message";
import type { LiveData } from "@/lib/use-live-data";

/** Loading and failed states for `useLiveData`, then the content. */
export function LivePanel<T>({
  live,
  name,
  children,
}: {
  live: LiveData<T>;
  /** What is being loaded, as in "Loading the outages…". */
  name: string;
  children: (data: T) => ReactNode;
}) {
  if (live.data !== null) {
    return (
      <>
        <CheckingNote state={live.state} />
        {children(live.data)}
      </>
    );
  }
  if (live.state === "failed") return <PanelMessage onRetry={live.reload}>Couldn&apos;t load {name}.</PanelMessage>;
  return <PanelMessage>Loading {name}. This can take about a minute if the data service has been idle.</PanelMessage>;
}

export function CheckingNote({ state }: { state: LiveData<unknown>["state"] }) {
  if (state !== "checking" && state !== "failed") return null;
  return (
    <p role="status" className="mb-2 text-[12px] text-ink/60">
      {state === "checking"
        ? "These are the last figures we stored. Checking for newer ones…"
        : "Couldn't load newer figures. These are the last ones we stored."}
    </p>
  );
}
