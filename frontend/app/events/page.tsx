import Link from "next/link";

import { BackendOfflineState } from "@/components/backend-offline-state";
import { EventFeed } from "@/components/event-feed";
import { PageHeader } from "@/components/page-header";
import { getEvents } from "@/lib/api";
import type { EventItem } from "@/types/domain";

export const revalidate = 0;

export const metadata = { title: "Events" };

export default async function EventsPage() {
  let events: EventItem[];
  try {
    events = await getEvents();
  } catch {
    return <BackendOfflineState title="Couldn't load events." />;
  }

  return (
    <main>
      <PageHeader
        title="Events"
        description="Outages, weather and policy changes picked out of the news. Severity and direction are our reading of the wording, not a measured effect on prices."
        meta="Updates every 3 hours"
      />
      {events.length > 0 ? (
        <EventFeed events={events} showFilter />
      ) : (
        <div className="border border-seam px-4 py-4 text-[13px] text-ink/70">
          <p className="text-ink">No events right now.</p>
          <p className="mt-1 max-w-xl">
            They appear here when an article mentions something that could move a market. Each{" "}
            <Link href="/" className="text-ink underline underline-offset-2">
              market
            </Link>{" "}
            still lists its latest news under News and events.
          </p>
        </div>
      )}
    </main>
  );
}
