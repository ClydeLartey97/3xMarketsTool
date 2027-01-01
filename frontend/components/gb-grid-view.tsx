"use client";
/** GB grid: how full each boundary is this half hour, and the cables abroad. */
import type { ReactNode } from "react";

import { cellClass, DataTable, numberClass } from "@/components/data-table";
import { LivePanel } from "@/components/live-panel";
import { PanelMessage } from "@/components/panel-message";
import type { GbGrid } from "@/lib/api";
import { formatNumber, formatPercent, formatUtc } from "@/lib/format";
import { useLiveData } from "@/lib/use-live-data";
import { useNow } from "@/lib/use-now";

const HALF_HOUR_MS = 30 * 60_000;
/** Our own threshold for drawing attention to a boundary. */
const NEARLY_FULL = 0.9;

export function GbGridView() {
  const live = useLiveData<GbGrid>("/grid/gb");
  const now = useNow() ?? 0;
  return (
    <LivePanel live={live} name="the grid">
      {(data) => (
        <div className="space-y-6">
          <Boundaries data={data} now={now} />
          <Cables data={data} />
          <p className="max-w-3xl text-[12px] text-ink/60">
            Supported by National Energy SO Open Data (
            <SourceLink href="https://www.neso.energy/data-portal/day-ahead-constraint-flows-and-limits">boundaries</SourceLink>
            ). Contains BMRS data © Elexon Limited copyright and database right {new Date().getUTCFullYear()} (
            <SourceLink href="https://bmrs.elexon.co.uk/interconnectors">cables</SourceLink>
            ). The place names and percentages are ours. Places and cable capacities were read from NESO&apos;s network
            diagrams of October 2026.
          </p>
        </div>
      )}
    </LivePanel>
  );
}

function Boundaries({ data, now }: { data: GbGrid; now: number }) {
  const slot = data.times.findIndex((time) => {
    const start = new Date(time).getTime();
    return start <= now && now < start + HALF_HOUR_MS;
  });
  const rows = data.boundaries
    .flatMap((item) => {
      const flow = item.flow_mw[slot];
      const limit = item.limit_mw[slot];
      if (flow == null || limit == null) return [];
      return [{ code: item.code, area: item.area, flow, limit, used: flow / limit }];
    })
    .sort((a, b) => b.used - a.used);

  return (
    <section>
      <h2 className="text-[14px] font-semibold">Busiest points</h2>
      <p className="mb-2 max-w-3xl text-[12px] text-ink/65">
        The expected flow past each point the grid operator watches, against the most it can carry.
        {slot >= 0 ? ` Half hour from ${formatUtc(data.times[slot])}.` : ""}
      </p>
      {rows.length === 0 ? (
        <PanelMessage>No figures have been published for this half hour. Last read {formatUtc(data.read_at)}.</PanelMessage>
      ) : (
        <DataTable
          columns={[
            { label: "Where" },
            { label: "Flow, MW", align: "right" },
            { label: "Limit, MW", align: "right", className: "hidden sm:table-cell" },
            { label: "Full", align: "right" },
          ]}
        >
          {rows.map((row) => (
            <tr key={row.code}>
              <td className={cellClass}>
                {row.area ?? row.code}
                {row.area ? <span className="block text-[12px] text-ink/60">{row.code}</span> : null}
              </td>
              <td className={numberClass}>{formatNumber(row.flow)}</td>
              <td className={`${numberClass} hidden sm:table-cell`}>{formatNumber(row.limit)}</td>
              <td className={numberClass}>
                {row.flow < 0 ? <span className="text-ink/60">Flowing back</span> : <Usage used={row.used} />}
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      <p className="mt-2 max-w-3xl text-[12px] text-ink/60">
        When a point is full, cheaper power behind it cannot get through, and the grid operator pays stations to change
        their output.
      </p>
    </section>
  );
}

function Usage({ used }: { used: number }) {
  const high = used >= NEARLY_FULL;
  return (
    <span className="inline-flex items-center justify-end gap-3">
      <span aria-hidden="true" className="hidden h-1.5 w-28 bg-ink/10 sm:block">
        <span className={`block h-full ${high ? "bg-price-warn" : "bg-ink/50"}`} style={{ width: `${Math.min(100, used * 100)}%` }} />
      </span>
      <span className={`w-10 ${high ? "text-price-warn" : ""}`}>{formatPercent(used)}</span>
    </span>
  );
}

function Cables({ data }: { data: GbGrid }) {
  if (data.links.length === 0) return <PanelMessage>No cable flows have been published.</PanelMessage>;
  const newest = data.links.reduce((latest, link) => (link.at > latest ? link.at : latest), data.links[0].at);
  // A cable whose reading is missing would make the total wrong.
  const complete = data.links.every((link) => link.at === newest);
  const net = data.links.reduce((sum, link) => sum + link.flow_mw, 0);
  return (
    <section>
      <h2 className="text-[14px] font-semibold">Cables to other countries</h2>
      <p className="mb-2 max-w-3xl text-[12px] text-ink/65">
        Metered flow in the half hour from {formatUtc(newest)}.
        {complete ? ` Overall, Britain was ${net >= 0 ? "importing" : "exporting"} ${formatNumber(Math.abs(net))} MW.` : ""}
      </p>
      <DataTable
        columns={[
          { label: "Cable" },
          { label: "Direction" },
          { label: "MW", align: "right" },
          { label: "Capacity, MW", align: "right", className: "hidden sm:table-cell" },
        ]}
      >
        {data.links.map((link) => {
          const abroad = link.country ?? "abroad";
          return (
            <tr key={link.name}>
              <td className={cellClass}>
                {link.name}
                {link.at !== newest ? <span className="block text-[12px] text-price-warn">{formatUtc(link.at)}</span> : null}
              </td>
              <td className={`${cellClass} text-ink/75`}>
                {link.flow_mw === 0 ? `No flow, ${abroad}` : link.flow_mw > 0 ? `From ${abroad}` : `To ${abroad}`}
              </td>
              <td className={numberClass}>{formatNumber(Math.abs(link.flow_mw))}</td>
              <td className={`${numberClass} hidden sm:table-cell`}>
                {link.capacity_mw !== null ? formatNumber(link.capacity_mw) : "—"}
              </td>
            </tr>
          );
        })}
      </DataTable>
    </section>
  );
}

function SourceLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
      {children}
    </a>
  );
}
