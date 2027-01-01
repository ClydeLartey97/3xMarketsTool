"use client";
/** How far to rely on each source: a measured record where there is one, a plain label where not. */
import { cellClass, DataTable, numberClass } from "@/components/data-table";
import { LivePanel } from "@/components/live-panel";
import { ElexonLink } from "@/components/outages-panel";
import type { NewsFeed, Outages } from "@/lib/api";
import { formatDay, formatNumber, formatPercent } from "@/lib/format";
import { useLiveData } from "@/lib/use-live-data";

export function SourcesPanel() {
  const outages = useLiveData<Outages>("/measured/outages");
  const feeds = useLiveData<NewsFeed[]>("/news/feeds");
  return (
    <div className="space-y-6">
      <section>
        <h2 className="text-[14px] font-semibold">Power companies</h2>
        <p className="mb-2 max-w-3xl text-[12px] text-ink/65">
          When a station breaks down, its owner has to say when it will be back. This is how often it was.
        </p>
        <LivePanel live={outages} name="the company records">
          {(data) => <Companies data={data} />}
        </LivePanel>
      </section>
      <section>
        <h2 className="text-[14px] font-semibold">News</h2>
        <p className="mb-2 max-w-3xl text-[12px] text-ink/65">
          What kind of publisher each one is. We have no way to measure how accurate their articles are, so there is no
          score.
        </p>
        <LivePanel live={feeds} name="the news sources">
          {(items) => (
            <DataTable
              columns={[
                { label: "Source" },
                { label: "Kind" },
                { label: "Articles held", align: "right" },
                { label: "Newest", align: "right", className: "hidden sm:table-cell" },
              ]}
            >
              {items.map((feed) => (
                <tr key={feed.name}>
                  <td className={cellClass}>{feed.name}</td>
                  <td className={`${cellClass} text-ink/75`}>{feed.kind}</td>
                  <td className={numberClass}>{formatNumber(feed.articles)}</td>
                  <td className={`${numberClass} hidden sm:table-cell`}>{feed.newest ? formatDay(feed.newest) : "—"}</td>
                </tr>
              ))}
            </DataTable>
          )}
        </LivePanel>
      </section>
    </div>
  );
}

function Companies({ data }: { data: Outages }) {
  const { record } = data;
  return (
    <>
      <DataTable
        columns={[
          { label: "Company" },
          { label: "Finished outages", align: "right" },
          { label: "Back on time", align: "right" },
          { label: "Typical delay when late", align: "right", className: "hidden sm:table-cell" },
        ]}
      >
        {record.companies.map((company) => (
          <tr key={company.company}>
            <td className={cellClass}>{company.company}</td>
            <td className={numberClass}>{formatNumber(company.outages)}</td>
            <td className={numberClass}>{formatPercent(company.on_time)}</td>
            <td className={`${numberClass} hidden sm:table-cell`}>
              {company.typical_delay_hours !== null ? delay(company.typical_delay_hours) : "—"}
            </td>
          </tr>
        ))}
      </DataTable>
      <p className="mt-2 max-w-3xl text-[12px] text-ink/60">
        Our own count from <ElexonLink /> notices, {formatDay(data.from)} to {formatDay(data.to)}: unplanned outages that
        have ended, compared with the first return time given. On time means no more than an hour late; a unit back early
        counts as on time.
        {record.on_time !== null
          ? ` Across all ${record.companies_seen} companies it was ${formatPercent(record.on_time)} of ${formatNumber(record.outages)} outages.`
          : ""}{" "}
        Companies with fewer than {record.min_outages} are not listed. Names are as registered with Elexon.
      </p>
    </>
  );
}

function delay(hours: number): string {
  return hours >= 48 ? `${formatNumber(hours / 24, 1)} days` : `${formatNumber(hours, 1)} hours`;
}
