import { GridTopologyView } from "@/components/grid-topology-view";
import { PageHeader } from "@/components/page-header";
import { getGridFlows, type GridFlowsResponse } from "@/lib/api";

export const revalidate = 0;

export const metadata = { title: "Grid" };

export default async function GridPage() {
  let flows: GridFlowsResponse | null = null;
  try {
    flows = await getGridFlows();
  } catch {
    // The API refuses until the plant and line figures come from a named source.
  }

  return (
    <main>
      <PageHeader
        title="Grid"
        description="A simplified model of how power flows between markets at the lowest total cost."
        meta={flows ? `${flows.buses.length} nodes, ${flows.edges.length} lines` : undefined}
      />
      {flows ? (
        <GridTopologyView flows={flows} />
      ) : (
        <div className="max-w-2xl border border-seam px-4 py-4 text-[13px] text-ink/70">
          <p className="text-ink">This page is switched off.</p>
          <p className="mt-1">
            Its power station and line figures were typed in as rough guesses. It will return once they come from
            published data.
          </p>
        </div>
      )}
    </main>
  );
}
