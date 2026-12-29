import { PageHeader } from "@/components/page-header";
import { RadarPanel } from "@/components/radar-panel";

export const revalidate = 0;

export const metadata = { title: "Radar" };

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
