import { PageHeader } from "@/components/page-header";
import { RadarPanel } from "@/components/radar-panel";

export const metadata = { title: "Radar" };

// Static: the browser loads the figures, so the page opens while the backend sleeps.
export default function RadarPage() {
  return (
    <main>
      <PageHeader
        title="Radar"
        description="Every market tested with the same £100,000 position over 24 hours, ranked by how well the likely gain covers the risk."
      />
      <RadarPanel />
    </main>
  );
}
