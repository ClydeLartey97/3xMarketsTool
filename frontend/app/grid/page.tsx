import { BackendOfflineState } from "@/components/backend-offline-state";
import { GridTopologyView } from "@/components/grid-topology-view";
import { PageHeader } from "@/components/page-header";
import { getGridFlows } from "@/lib/api";

export const revalidate = 0;

export default async function GridPage() {
  try {
    const flows = await getGridFlows();
    return (
      <main>
        <PageHeader
          title="Grid"
          description="DC optimal power flow on a 13-bus, 13-line network. Line colour is utilisation, red lines are binding, bus colour is LMP."
          meta={`${flows.buses.length} buses · ${flows.edges.length} lines · OPF cost £${flows.objective_cost.toLocaleString()}`}
        />
        <GridTopologyView flows={flows} />
      </main>
    );
  } catch {
    return (
      <BackendOfflineState
        title="Couldn't load the grid model."
        detail="The topology endpoint didn't respond."
      />
    );
  }
}
