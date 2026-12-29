"use client";
/**
 * Modelled power flows: a schematic map with a detail panel, and the same
 * lines as a table. Arrows point the way power actually moves, so a negative
 * flow is drawn from `to_bus` to `from_bus`.
 */
import type { Route } from "next";
import Link from "next/link";
import { useMemo, useState, type KeyboardEvent } from "react";

import type { GridBus, GridEdge, GridFlowsResponse } from "@/lib/api";
import { formatPercent } from "@/lib/format";

type LabelSide = "above" | "below" | "left" | "right";

/** Hand-laid positions in an 1000×520 view, roughly geographical. Labels sit on the side with no line. */
const NODES: Record<string, { label: string; x: number; y: number; side: LabelSide }> = {
  ERCOT_WEST: { label: "Texas West", x: 80, y: 340, side: "below" },
  ERCOT_NORTH: { label: "Texas North", x: 190, y: 250, side: "above" },
  ERCOT_HOUSTON: { label: "Texas Houston", x: 310, y: 340, side: "right" },
  ERCOT_SOUTH: { label: "Texas South", x: 200, y: 440, side: "below" },
  PJM_AEP: { label: "PJM AEP", x: 330, y: 170, side: "above" },
  PJM_WESTERN_HUB: { label: "PJM Western Hub", x: 440, y: 230, side: "below" },
  NYISO_ZONE_G: { label: "New York Zone G", x: 505, y: 130, side: "left" },
  NYISO_ZONE_J: { label: "New York Zone J", x: 590, y: 215, side: "below" },
  ISONE_MASS_HUB: { label: "New England", x: 625, y: 70, side: "above" },
  GB_POWER: { label: "Great Britain", x: 745, y: 180, side: "above" },
  EPEX_FR: { label: "France", x: 800, y: 330, side: "below" },
  EPEX_DE: { label: "Germany", x: 910, y: 240, side: "right" },
  NORDPOOL_SE3: { label: "Sweden SE3", x: 910, y: 80, side: "above" },
};

/** Text anchor, then the name and price baselines relative to the node. */
const LABEL_LAYOUT: Record<LabelSide, { anchor: "middle" | "start" | "end"; dx: number; name: number; price: number }> = {
  above: { anchor: "middle", dx: 0, name: -31, price: -14 },
  below: { anchor: "middle", dx: 0, name: 24, price: 41 },
  left: { anchor: "end", dx: -15, name: -1, price: 16 },
  right: { anchor: "start", dx: 15, name: -1, price: 16 },
};
const NODE_RADIUS = 7;

const nodeLabel = (name: string) => NODES[name]?.label ?? name.replace(/_/g, " ");
const edgeId = (edge: GridEdge) => `${edge.from_bus}|${edge.to_bus}`;
const megawatts = (value: number) => `${Math.round(Math.abs(value)).toLocaleString("en-GB")} MW`;

function position(name: string, index: number): { x: number; y: number } {
  return NODES[name] ?? { x: 120 + (index % 6) * 150, y: 490 };
}

/** Sending end first. */
function direction(edge: GridEdge): [string, string] {
  return edge.flow_mw < 0 ? [edge.to_bus, edge.from_bus] : [edge.from_bus, edge.to_bus];
}

function load(edge: GridEdge): { label: string; text: string; stroke: string; fill: string; width: number } {
  if (edge.binding) return { label: "Full", text: "text-price-dn", stroke: "stroke-price-dn", fill: "fill-price-dn", width: 3 };
  if (edge.utilisation > 0.7) {
    return { label: "Busy", text: "text-price-warn", stroke: "stroke-price-warn", fill: "fill-price-warn", width: 2.5 };
  }
  return { label: "Spare capacity", text: "text-ink/70", stroke: "stroke-ink/40", fill: "fill-ink/60", width: 1.5 };
}

type Selection = { kind: "bus" | "edge"; id: string };

export function GridTopologyView({ flows }: { flows: GridFlowsResponse }) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [preview, setPreview] = useState<Selection | null>(null);

  const positions = useMemo(
    () => new Map(flows.buses.map((bus, index) => [bus.name, position(bus.name, index)])),
    [flows.buses],
  );
  const edges = useMemo(() => [...flows.edges].sort((a, b) => b.utilisation - a.utilisation), [flows.edges]);

  const shown = preview ?? selection;
  const bus = shown?.kind === "bus" ? flows.buses.find((item) => item.name === shown.id) : undefined;
  const edge = shown?.kind === "edge" ? flows.edges.find((item) => edgeId(item) === shown.id) : undefined;

  const interactive = (target: Selection, label: string) => ({
    role: "button",
    tabIndex: 0,
    "aria-label": label,
    "aria-pressed": selection?.kind === target.kind && selection.id === target.id,
    className: "cursor-pointer",
    onClick: () => setSelection(target),
    onFocus: () => setPreview(target),
    onBlur: () => setPreview(null),
    onMouseEnter: () => setPreview(target),
    onMouseLeave: () => setPreview(null),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      setSelection(target);
    },
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          <div className="overflow-x-auto border border-seam">
            <svg viewBox="0 0 1000 520" className="block w-full min-w-[760px]" role="group" aria-label="Map of modelled power flows">
              {flows.edges.map((item) => {
                const [from, to] = direction(item);
                const a = positions.get(from);
                const b = positions.get(to);
                if (!a || !b) return null;
                const style = load(item);
                const active = shown?.kind === "edge" && shown.id === edgeId(item);
                // Rounded: server and browser can differ in the last decimal place.
                const angle = Math.round((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI);
                return (
                  <g
                    key={edgeId(item)}
                    {...interactive(
                      { kind: "edge", id: edgeId(item) },
                      `${nodeLabel(from)} to ${nodeLabel(to)}, ${megawatts(item.flow_mw)}, ${formatPercent(item.utilisation)} used`,
                    )}
                  >
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth="18" />
                    <line
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      className={style.stroke}
                      strokeWidth={active ? style.width + 1.5 : style.width}
                    />
                    <path
                      d="M-5,-5 L6,0 L-5,5 Z"
                      className={style.fill}
                      transform={`translate(${(a.x + b.x) / 2},${(a.y + b.y) / 2}) rotate(${angle})`}
                    />
                  </g>
                );
              })}
              {flows.buses.map((item) => {
                const point = positions.get(item.name);
                if (!point) return null;
                const active = shown?.kind === "bus" && shown.id === item.name;
                const label = LABEL_LAYOUT[NODES[item.name]?.side ?? "below"];
                return (
                  <g
                    key={item.name}
                    {...interactive(
                      { kind: "bus", id: item.name },
                      `${nodeLabel(item.name)}, modelled price ${item.lmp.toFixed(1)} per MWh`,
                    )}
                  >
                    <circle cx={point.x} cy={point.y} r="20" fill="transparent" />
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r={active ? NODE_RADIUS + 2 : NODE_RADIUS}
                      className="fill-ink stroke-bg"
                      strokeWidth="2"
                    />
                    <text
                      x={point.x + label.dx}
                      y={point.y + label.name}
                      textAnchor={label.anchor}
                      className="fill-ink stroke-bg text-[14px]"
                      strokeWidth="4"
                      paintOrder="stroke"
                    >
                      {nodeLabel(item.name)}
                    </text>
                    <text
                      x={point.x + label.dx}
                      y={point.y + label.price}
                      textAnchor={label.anchor}
                      className="fill-ink/70 stroke-bg text-[13px] tabular-nums"
                      strokeWidth="4"
                      paintOrder="stroke"
                    >
                      {item.lmp.toFixed(1)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink/70">
            <span className="flex items-center gap-1.5">
              <span className="h-[3px] w-5 bg-price-dn" /> Full
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-[3px] w-5 bg-price-warn" /> Over 70% used
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-[2px] w-5 bg-ink/40" /> Spare capacity
            </span>
            <span>Numbers are modelled prices per MWh. Not live market prices.</span>
          </div>
        </div>

        <aside aria-live="polite" className="self-start border border-seam px-4 py-3 text-[13px]">
          {bus ? (
            <BusDetail bus={bus} />
          ) : edge ? (
            <EdgeDetail edge={edge} buses={flows.buses} />
          ) : (
            <p className="text-ink/65">Choose a place or a line to see its figures.</p>
          )}
        </aside>
      </div>

      <section>
        <h2 className="mb-2 text-[13px] font-semibold">Lines, fullest first</h2>
        <div className="overflow-x-auto border border-seam">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-seam bg-surface text-[12px] text-ink/65">
                <th scope="col" className="px-3 py-2 text-left font-medium">From</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">To</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Flow</th>
                <th scope="col" className="hidden px-3 py-2 text-right font-medium sm:table-cell">Limit</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Used</th>
              </tr>
            </thead>
            <tbody>
              {edges.map((item) => {
                const [from, to] = direction(item);
                return (
                  <tr key={edgeId(item)} className="border-b border-seam last:border-b-0">
                    <td className="px-3 py-2">{nodeLabel(from)}</td>
                    <td className="px-3 py-2">{nodeLabel(to)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{megawatts(item.flow_mw)}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink/70 sm:table-cell">
                      {megawatts(item.limit_mw)}
                    </td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${load(item).text}`}>
                      {formatPercent(item.utilisation)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Rows({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="mt-2 space-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-3">
          <dt className="text-ink/65">{label}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function BusDetail({ bus }: { bus: GridBus }) {
  const net = bus.gen_mw - bus.load_mw;
  return (
    <>
      <p className="font-semibold">{nodeLabel(bus.name)}</p>
      <Rows
        rows={[
          ["Modelled price", `${bus.lmp.toFixed(1)} per MWh`],
          ["Demand", megawatts(bus.load_mw)],
          ["Generation", megawatts(bus.gen_mw)],
          [net >= 0 ? "Exports" : "Imports", megawatts(net)],
        ]}
      />
      {bus.market_code ? (
        <Link href={`/markets/${bus.market_code}` as Route} className="mt-3 inline-block underline underline-offset-2">
          Open market
        </Link>
      ) : null}
    </>
  );
}

function EdgeDetail({ edge, buses }: { edge: GridEdge; buses: GridBus[] }) {
  const [from, to] = direction(edge);
  const price = (name: string) => buses.find((item) => item.name === name)?.lmp;
  const fromPrice = price(from);
  const toPrice = price(to);
  const style = load(edge);
  return (
    <>
      <p className="font-semibold">
        {nodeLabel(from)} to {nodeLabel(to)}
      </p>
      <p className={`text-[12px] ${style.text}`}>{style.label}</p>
      <Rows
        rows={[
          ["Flow", megawatts(edge.flow_mw)],
          ["Limit", megawatts(edge.limit_mw)],
          ["Used", formatPercent(edge.utilisation)],
          ...(fromPrice !== undefined && toPrice !== undefined
            ? ([["Price gap", (toPrice - fromPrice).toFixed(1)]] as Array<[string, string]>)
            : []),
        ]}
      />
    </>
  );
}
