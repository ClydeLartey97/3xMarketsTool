"use client";
/** GB power station outages: what is out now, and what past ones did to the price. */
import { useState } from "react";

import { cellClass, DataTable, numberClass } from "@/components/data-table";
import { LivePanel } from "@/components/live-panel";
import { PanelMessage } from "@/components/panel-message";
import type { Outage, OutageEffect, Outages } from "@/lib/api";
import { formatDay, formatNumber, formatPercent, formatPrice, formatUtc } from "@/lib/format";
import { useLiveData } from "@/lib/use-live-data";

const KINDS = [
  { id: "all", label: "All" },
  { id: "unplanned", label: "Unplanned" },
  { id: "planned", label: "Planned" },
] as const;

const signedPrice = (value: number) => `${value > 0 ? "+" : ""}${formatPrice(value, "GBP")}`;

export function OutagesPanel() {
  const live = useLiveData<Outages>("/measured/outages");
  return (
    <LivePanel live={live} name="the outages">
      {(data) => (
        <div className="space-y-6">
          <UnderWay data={data} />
          <PastEffects data={data} />
        </div>
      )}
    </LivePanel>
  );
}

function UnderWay({ data }: { data: Outages }) {
  const [kind, setKind] = useState<(typeof KINDS)[number]["id"]>("all");
  const shown = data.under_way.filter((item) => kind === "all" || item.planned === (kind === "planned"));
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <h2 className="text-[14px] font-semibold">Out now</h2>
          <p className="text-[12px] text-ink/65">
            {data.under_way_count} units, {formatNumber(data.under_way_mw)} MW, as published on{" "}
            <ElexonLink /> at {formatUtc(data.computed_at)}.
            {data.under_way_count > data.under_way.length ? ` The largest ${data.under_way.length} are listed.` : ""}
          </p>
        </div>
        <div role="group" aria-label="Kind" className="inline-flex h-8 divide-x divide-seam overflow-hidden rounded border border-seam">
          {KINDS.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={kind === option.id}
              onClick={() => setKind(option.id)}
              className={`px-3 text-[12px] ${kind === option.id ? "bg-ink text-bg" : "text-ink/70 hover:text-ink"}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <PanelMessage>None right now.</PanelMessage>
      ) : (
        <DataTable
          columns={[
            { label: "Station" },
            { label: "Fuel", className: "hidden md:table-cell" },
            { label: "MW out", align: "right" },
            { label: "Since", align: "right", className: "hidden sm:table-cell" },
            { label: "Expected back", align: "right" },
            {
              label: `Price after ${data.hours_after}h`,
              align: "right",
              className: "hidden lg:table-cell",
              title: "Change in the GB price from the hour before the notice, and the usual change between those hours",
            },
          ]}
        >
          {shown.map((item) => (
            <OutageRow key={item.mrid} item={item} />
          ))}
        </DataTable>
      )}
      <p className="mt-2 max-w-3xl text-[12px] text-ink/60">
        The price column is filled only for unplanned outages that began around the time of their notice. Other things move
        the price in those hours too, so it does not show what the outage caused. Stations with no return date within two
        years are left out.
      </p>
    </section>
  );
}

function OutageRow({ item }: { item: Outage }) {
  return (
    <tr>
      <td className={cellClass}>
        {item.station || item.unit}
        <span className="block text-[12px] text-ink/60">
          {item.planned ? "Planned" : "Unplanned"}. {item.company}
        </span>
      </td>
      <td className={`${cellClass} hidden text-ink/75 md:table-cell`}>{item.fuel?.replace(/^Fossil /, "") ?? "—"}</td>
      <td className={numberClass}>{formatNumber(item.mw)}</td>
      <td className={`${numberClass} hidden sm:table-cell`}>{formatDay(item.start)}</td>
      <td className={numberClass}>{item.end ? formatDay(item.end) : "Not given"}</td>
      <td className={`${numberClass} hidden lg:table-cell`}>
        {item.price_change !== null && item.usual_change !== null ? (
          <>
            {signedPrice(item.price_change)}
            <span className="block text-[12px] text-ink/60">usually {signedPrice(item.usual_change)}</span>
          </>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

const size = (effect: OutageEffect) =>
  effect.to_mw ? `${effect.from_mw} to ${effect.to_mw} MW` : `${effect.from_mw} MW or more`;

function PastEffects({ data }: { data: Outages }) {
  const anyClear = data.effects.some((effect) => effect.clear);
  return (
    <section>
      <h2 className="text-[14px] font-semibold">What past outages did to the price</h2>
      <p className="mb-2 max-w-3xl text-[12px] text-ink/65">
        {data.effects.length === 0
          ? "There are not enough past cases to measure this yet."
          : anyClear
            ? "Sizes marked clear moved the price by more than chance would."
            : "No clear effect at any size. The price rose about as often as it fell, so an outage on its own says little about the next few hours."}
      </p>
      {data.effects.length > 0 ? (
        <DataTable
          columns={[
            { label: "Size of outage" },
            { label: "Past cases", align: "right" },
            { label: "Average extra change", align: "right", title: "Beyond the usual change at that time of day" },
            { label: "90% range", align: "right", className: "hidden sm:table-cell" },
            { label: "Rose more than usual", align: "right", className: "hidden sm:table-cell" },
            { label: "Effect", align: "right" },
          ]}
        >
          {data.effects.map((effect) => (
            <tr key={effect.from_mw}>
              <td className={cellClass}>{size(effect)}</td>
              <td className={numberClass}>{formatNumber(effect.outages)}</td>
              <td className={numberClass}>{signedPrice(effect.average)}</td>
              <td className={`${numberClass} hidden sm:table-cell`}>
                {signedPrice(effect.low)} to {signedPrice(effect.high)}
              </td>
              <td className={`${numberClass} hidden sm:table-cell`}>{formatPercent(effect.rose)}</td>
              <td className={numberClass}>{effect.clear ? "Clear" : "Not clear"}</td>
            </tr>
          ))}
        </DataTable>
      ) : null}
      <p className="mt-2 max-w-3xl text-[12px] text-ink/60">
        Our own calculation from <ElexonLink /> notices and prices, {formatDay(data.from)} to {formatDay(data.to)}. It
        compares the price {data.hours_after} hours after an unplanned outage was announced with the hour before, less the
        usual change between those hours over the 30 days before.
      </p>
    </section>
  );
}

export function ElexonLink() {
  return (
    <a
      href="https://bmrs.elexon.co.uk/remit"
      target="_blank"
      rel="noreferrer"
      className="underline underline-offset-2 hover:text-ink"
    >
      Elexon
    </a>
  );
}
