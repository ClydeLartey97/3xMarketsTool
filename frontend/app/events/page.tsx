import { EventsView } from "@/components/events-view";
import { PageHeader } from "@/components/page-header";

export const metadata = { title: "Events" };

// Static: the browser loads the figures, so the page opens while the backend sleeps.
export default function EventsPage() {
  return (
    <main>
      <PageHeader
        title="Events"
        description="What could move power prices, and what similar events did before."
        meta="Updates every 3 hours"
      />
      <EventsView />
    </main>
  );
}
