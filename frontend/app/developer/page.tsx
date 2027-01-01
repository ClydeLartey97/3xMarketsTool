import { PageHeader } from "@/components/page-header";

const ENDPOINTS = [
  { method: "GET", path: "/markets", desc: "List configured markets" },
  { method: "GET", path: "/markets/{id}/prices", desc: "Recent price history (default 168h)" },
  { method: "GET", path: "/markets/{id}/forecast", desc: "Hourly forecasts (default 48h)" },
  { method: "GET", path: "/markets/{id}/events", desc: "Events for one market" },
  { method: "GET", path: "/markets/{id}/alerts", desc: "Active alerts" },
  { method: "GET", path: "/dashboard/{code}", desc: "Dashboard data bundle" },
  { method: "GET", path: "/events", desc: "Events across all markets" },
  { method: "GET", path: "/measured/hedges", desc: "Hedge ratios between markets, tested over the past year" },
  { method: "GET", path: "/measured/wind", desc: "What wind does to the GB and German price" },
  { method: "GET", path: "/measured/outages", desc: "GB outages now, past price effects and company records" },
  { method: "GET", path: "/news/feeds", desc: "News feeds and what kind of publisher each one is" },
  { method: "GET", path: "/grid/gb", desc: "GB boundary flows and limits, and cable flows" },
  { method: "GET", path: "/integrations/power-bi/embed-config", desc: "Power BI embed config" },
  { method: "POST", path: "/forecasts/run", desc: "Run a forecast for a market" },
  { method: "POST", path: "/articles/ingest", desc: "Ingest an article and extract events" },
  { method: "POST", path: "/risk-assessment", desc: "Risk, likely and upside for a position" },
  { method: "POST", path: "/markets/{code}/refresh", desc: "Refresh source data and clear caches" },
  { method: "GET", path: "/health", desc: "Health check" },
];

const SOURCES: Array<[string, string]> = [
  ["Elexon BMRS", "Great Britain: market index prices, demand, wind, outage notices and cable flows"],
  ["NESO", "Great Britain: day-ahead boundary flows and limits"],
  ["PV_Live", "Great Britain: solar, estimated by Sheffield Solar"],
  ["SMARD.de", "Germany: day-ahead prices, demand, wind, wind forecasts and solar. France: day-ahead prices"],
  ["RTE", "France: demand, wind and solar"],
  ["elprisetjustnu.se", "Sweden SE3: day-ahead prices"],
  ["eSett", "Sweden SE3: demand, wind and solar"],
  ["NYISO", "New York City: real-time prices, demand and wind"],
  ["Open-Meteo", "Temperature, wind speed and rain"],
  ["ECB", "Daily exchange rates to GBP"],
  ["RSS", "Energy news feeds"],
  ["None yet", "ERCOT, PJM and ISO-NE have no price feed, so they show no figures"],
];

export const metadata = { title: "API" };

export default function DeveloperPage() {
  return (
    <main className="space-y-6">
      <PageHeader
        title="API"
        description={
          <>
            FastAPI service, base path <code className="font-mono">/api</code>. All endpoints except{" "}
            <code className="font-mono">/health</code> need a bearer token.
          </>
        }
      />

      <div className="overflow-x-auto border border-seam">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-seam bg-surface text-left text-[12px] text-ink/65">
            <th className="w-20 px-3 py-2 font-medium">Method</th>
            <th className="px-3 py-2 font-medium">Path</th>
            <th className="px-3 py-2 font-medium">Description</th>
          </tr>
        </thead>
        <tbody>
          {ENDPOINTS.map(({ method, path, desc }) => (
            <tr key={path + method} className="border-b border-seam last:border-b-0">
              <td className="px-3 py-2 font-mono text-[12px] text-ink/60">{method}</td>
              <td className="px-3 py-2 font-mono text-[12px] text-ink">{path}</td>
              <td className="px-3 py-2 text-ink/65">{desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <section>
          <h2 className="mb-2 text-[13px] font-semibold">Data sources</h2>
          <dl className="space-y-1 text-[13px]">
            {SOURCES.map(([source, detail]) => (
              <div key={source} className="flex gap-3">
                <dt className="w-36 shrink-0 font-mono text-[12px] text-ink/70">{source}</dt>
                <dd className="text-ink/60">{detail}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section>
          <h2 className="mb-2 text-[13px] font-semibold">Notes</h2>
          <ul className="list-disc space-y-1 pl-4 text-[13px] text-ink/65">
            <li>The backend handles ingestion, features, event extraction and forecasting (gradient boosting by default).</li>
            <li>Forecasts are cached for 15 minutes unless a data refresh invalidates them.</li>
            <li>Fresh prices are pulled for every market every 3 hours in production (DATA_REFRESH_INTERVAL_MINUTES).</li>
            <li>Power BI embedding is optional and only active when service-principal settings are present.</li>
          </ul>
          <pre className="mt-3 overflow-x-auto bg-surface px-3 py-2 font-mono text-[12px] text-ink/75">{`cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000`}</pre>
        </section>
      </div>
    </main>
  );
}
