import { BackendOfflineState } from "@/components/backend-offline-state";
import { GridTopologyView } from "@/components/grid-topology-view";
import { PageHeader } from "@/components/page-header";
import { getGridFlows, type GridFlowsResponse } from "@/lib/api";

export const revalidate = 0;

export const metadata = { title: "Grid" };

export default async function GridPage() {
  let flows: GridFlowsResponse;
  try {
    flows = await getGridFlows();
  } catch {
    return <BackendOfflineState title="Couldn't load the grid model." />;
  }

  return (
    <main>
      <PageHeader
        title="Grid"
        description="A simplified model of how power flows between markets at the lowest total cost. A full line splits prices on either side of it."
        meta={`${flows.buses.length} nodes, ${flows.edges.length} lines`}
      />
      <GridTopologyView flows={flows} />
    </main>
  );
}
