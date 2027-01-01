"use client";

import { EventFeed } from "@/components/event-feed";
import { LivePanel } from "@/components/live-panel";
import { OutagesPanel } from "@/components/outages-panel";
import { PanelMessage } from "@/components/panel-message";
import { SourcesPanel } from "@/components/sources-panel";
import { Tabs } from "@/components/tabs";
import { WindEffectPanel } from "@/components/wind-effect-panel";
import { useLiveData } from "@/lib/use-live-data";
import type { EventItem } from "@/types/domain";

export function EventsView() {
  return (
    <Tabs
      label="Events"
      items={[
        { id: "news", label: "News", content: <NewsEvents /> },
        { id: "outages", label: "GB outages", content: <OutagesPanel /> },
        { id: "wind", label: "Wind", content: <WindEffectPanel /> },
        { id: "sources", label: "Sources", content: <SourcesPanel /> },
      ]}
    />
  );
}

function NewsEvents() {
  const live = useLiveData<EventItem[]>("/events");
  return (
    <LivePanel live={live} name="events">
      {(events) =>
        events.length > 0 ? (
          <>
            <p className="mb-3 max-w-3xl text-[12px] text-ink/65">
              Picked out of the news. Severity and direction are our reading of the wording, not a measured effect on
              prices.
            </p>
            <EventFeed events={events} showFilter />
          </>
        ) : (
          <PanelMessage>
            No events right now. They appear here when an article mentions something that could move a market.
          </PanelMessage>
        )
      }
    </LivePanel>
  );
}
