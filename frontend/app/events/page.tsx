import { BackendOfflineState } from "@/components/backend-offline-state";
import { EventFeed } from "@/components/event-feed";
import { PageHeader } from "@/components/page-header";
import { getEvents } from "@/lib/api";

export const revalidate = 0;

export default async function EventsPage() {
  try {
    const events = await getEvents();

    return (
      <main>
        <PageHeader
          title="Events"
          description="Market events extracted from news and operator notices, with type, region, severity and estimated price impact."
          meta={`${events.length} events · refreshed every 3 hours`}
        />
        <EventFeed events={events} title="All events" />
      </main>
    );
  } catch {
    return <BackendOfflineState title="Couldn't load events." />;
  }
}
