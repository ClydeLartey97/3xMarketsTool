"use client";
/** Market events, filterable by severity when there is more than one kind. */
import { useMemo, useState } from "react";

import { capitalise, formatSigned, formatUtc, toneClass } from "@/lib/format";
import { prettyEventType } from "@/lib/typography";
import type { EventItem } from "@/types/domain";

const SEVERITIES = ["high", "medium", "low"] as const;
const SEVERITY_TONE: Record<string, string> = {
  high: "text-price-dn",
  medium: "text-price-warn",
  low: "text-ink/65",
};

export function EventFeed({ events, showFilter = false }: { events: EventItem[]; showFilter?: boolean }) {
  const [severity, setSeverity] = useState<string>("all");
  const counts = useMemo(() => {
    const out: Record<string, number> = { all: events.length };
    for (const event of events) out[event.severity] = (out[event.severity] ?? 0) + 1;
    return out;
  }, [events]);
  const options = ["all", ...SEVERITIES.filter((level) => counts[level])];
  const shown = severity === "all" ? events : events.filter((event) => event.severity === severity);

  return (
    <div>
      {showFilter && options.length > 2 ? (
        <div role="group" aria-label="Severity" className="mb-3 inline-flex h-8 divide-x divide-seam overflow-hidden rounded border border-seam">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={severity === option}
              onClick={() => setSeverity(option)}
              className={`px-3 text-[12px] ${severity === option ? "bg-ink text-bg" : "text-ink/70 hover:text-ink"}`}
            >
              {capitalise(option)} ({counts[option]})
            </button>
          ))}
        </div>
      ) : null}
      <ul className="divide-y divide-seam border-y border-seam">
        {shown.map((event) => (
          <EventRow key={event.id} event={event} />
        ))}
      </ul>
    </div>
  );
}

function EventRow({ event }: { event: EventItem }) {
  const impact = event.estimated_price_impact_pct;
  return (
    <li className="grid gap-x-6 gap-y-1.5 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div>
        <h3 className="text-[14px] font-medium leading-snug">
          {event.source_url ? (
            <a href={event.source_url} target="_blank" rel="noreferrer" className="hover:underline">
              {event.title}
            </a>
          ) : (
            event.title
          )}
        </h3>
        <p className="mt-1 line-clamp-3 max-w-3xl text-[13px] text-ink/70">{event.description}</p>
        <p className="mt-1.5 flex flex-wrap gap-x-3 text-[12px] text-ink/60">
          <span className={SEVERITY_TONE[event.severity] ?? SEVERITY_TONE.low}>{capitalise(event.severity)} severity</span>
          <span>{prettyEventType(event.event_type)}</span>
          <span>{event.affected_region}</span>
          <span>{formatUtc(event.start_time ?? event.created_at)}</span>
        </p>
      </div>
      <dl className="flex gap-6 text-[12px] sm:text-right">
        <div>
          <dt className="text-ink/60">Price impact</dt>
          <dd className={`text-[14px] tabular-nums ${typeof impact === "number" ? toneClass(impact) : "text-ink/60"}`}>
            {typeof impact === "number" ? `${formatSigned(impact, 1)}%` : "Not scored"}
          </dd>
        </div>
        <div>
          <dt className="text-ink/60">Confidence</dt>
          <dd className="text-[14px] tabular-nums">{Math.round(event.confidence * 100)}%</dd>
        </div>
      </dl>
    </li>
  );
}
