import { PageHeader } from "@/components/page-header";
import { PositionsView } from "@/components/positions-view";

export const metadata = { title: "Positions" };

export default function PositionsPage() {
  return (
    <main>
      <PageHeader title="Positions" description="Everything you've saved, and the risk of holding it all at once." />
      <PositionsView />
    </main>
  );
}
