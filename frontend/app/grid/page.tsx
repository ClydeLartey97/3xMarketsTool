import { GbGridView } from "@/components/gb-grid-view";
import { PageHeader } from "@/components/page-header";

export const metadata = { title: "Grid" };

// Static: the browser loads the figures, so the page opens while the backend sleeps.
export default function GridPage() {
  return (
    <main>
      <PageHeader
        title="Grid"
        description="How full the British transmission grid is right now, and which way power is flowing to other countries."
      />
      <GbGridView />
    </main>
  );
}
