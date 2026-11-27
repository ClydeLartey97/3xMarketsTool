import { PageHeader } from "@/components/page-header";
import { RadarPanel } from "@/components/radar-panel";

export const revalidate = 0;

export default function RadarPage() {
  return (
    <main>
      <PageHeader
        title="Radar"
        description="All markets ranked by forecast edge, upcoming catalysts and calibration, plus risks to open positions."
      />
      <RadarPanel />
    </main>
  );
}
