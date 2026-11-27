import { DashboardData } from "@/types/domain";

function formatSignedImpact(value: number | null | undefined) {
  if (typeof value !== "number") return "Unscored";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

const SEVERITY_STYLES: Record<string, { badge: string; border: string }> = {
  high: { badge: "bg-price-dn/10 text-price-dn", border: "border-price-dn/20" },
  medium: { badge: "bg-price-warn/10 text-price-warn", border: "border-price-warn/20" },
  low: { badge: "bg-ink/5 text-ink/45", border: "border-seam" },
};

export function SignalStack({ dashboard }: { dashboard: DashboardData }) {
  const forwardWindow = dashboard.forecasts.slice(0, 12);
  const baseCase =
    forwardWindow.reduce((sum, p) => sum + p.point_estimate, 0) / Math.max(forwardWindow.length, 1);
  const bullCase = Math.max(
    ...forwardWindow.map((p) => p.upper_bound),
    dashboard.latest_forecast?.upper_bound ?? 0,
  );
  const bearCase = Math.min(
    ...forwardWindow.map((p) => p.lower_bound),
    dashboard.latest_forecast?.lower_bound ?? Infinity,
  );
  const catalysts = dashboard.recent_events.slice(0, 4).map((event) => ({
    id: `event-${event.id}`,
    title: event.title,
    subtitle: `${event.event_type.replaceAll("_", " ")} · ${event.affected_region}`,
    impact: formatSignedImpact(event.estimated_price_impact_pct),
    impactRaw: event.estimated_price_impact_pct,
    confidence: Math.round(event.confidence * 100),
    severity: event.severity,
  }));

  return (
    <section className="border border-seam px-4 pb-1 pt-4">
      <div className="mb-4">
        <h2 className="text-[13px] font-semibold text-ink">Signals</h2>
      </div>

      {/* Scenario cards */}
      <div className="mb-4 grid grid-cols-3 gap-4">
        <div className="border-b border-seam py-2">
          <p className="mb-2 eyebrow text-[9px] text-ink/30">Base case</p>
          <p className="font-mono text-lg tabular-nums text-ink">${baseCase.toFixed(2)}</p>
          <p className="mt-1 text-xs text-ink/40">12h avg forward price</p>
        </div>
        <div className="border-b border-seam py-2">
          <p className="mb-2 eyebrow text-[9px] text-ink/55">High case</p>
          <p className="font-mono text-lg tabular-nums text-price-up">${bullCase.toFixed(2)}</p>
          <p className="mt-1 text-xs text-ink/45">Upper band, next 12h</p>
        </div>
        <div className="border-b border-seam py-2">
          <p className="mb-2 eyebrow text-[9px] text-ink/55">Low case</p>
          <p className="font-mono text-lg tabular-nums text-price-hot">${bearCase.toFixed(2)}</p>
          <p className="mt-1 text-xs text-ink/45">Lower band, next 12h</p>
        </div>
      </div>

      {/* Catalyst rows */}
      {catalysts.length > 0 ? (
        <div>
          <p className="mb-2 eyebrow text-[9px] text-ink/30">Catalysts</p>
          {catalysts.map((catalyst) => {
            const style = SEVERITY_STYLES[catalyst.severity] ?? SEVERITY_STYLES.low;
            const impactColor =
              typeof catalyst.impactRaw === "number" && catalyst.impactRaw > 0
                ? "text-price-up"
                : typeof catalyst.impactRaw === "number" && catalyst.impactRaw < 0
                ? "text-price-dn"
                : "text-ink/40";

            return (
              <div
                key={catalyst.id}
                className="border-b border-seam py-3 last:border-b-0"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="truncate text-sm font-medium text-ink">{catalyst.title}</p>
                    <p className="mt-0.5 eyebrow text-[10px] text-ink/32">
                      {catalyst.subtitle}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`text-sm font-semibold tabular-nums ${impactColor}`}>
                      {catalyst.impact}
                    </span>
                    <span className={`rounded px-2 py-0.5 eyebrow text-[9px] ${style.badge}`}>
                      {catalyst.severity}
                    </span>
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <div className="h-1 flex-1 overflow-hidden rounded-full bg-seam">
                    <div
                      className="h-full rounded-full bg-ink/20"
                      style={{ width: `${catalyst.confidence}%` }}
                    />
                  </div>
                  <span className="text-[10px] tabular-nums text-ink/35">{catalyst.confidence}% conf</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="py-3 text-center">
          <p className="text-[13px] text-ink/50">No active catalysts</p>
        </div>
      )}
    </section>
  );
}
