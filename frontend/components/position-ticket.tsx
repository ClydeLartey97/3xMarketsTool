"use client";
/**
 * Position ticket: size, direction and horizon at the top, the resulting
 * Risk / Likely / Upside below, then the model checks and the save button.
 */
import type { Route } from "next";
import Link from "next/link";
import { useEffect, useId, useState, type Ref } from "react";

import type { RiskAssessment } from "@/lib/api";
import { capitalise, formatGbp, toneClass } from "@/lib/format";
import { HORIZON_OPTIONS, MIN_POSITION, type TradeInputs } from "@/lib/use-trade-inputs";

const POSITION_PRESETS = [1_000, 5_000, 10_000, 25_000, 100_000];

const groupDigits = (value: number) =>
  new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }).format(value);

/** Accepts "25000", "25,000", "£25k" and "1.5m". */
function parsePosition(text: string): number | null {
  const match = /^£?([\d.]+)([km]?)$/i.exec(text.replace(/[,\s]/g, ""));
  if (!match) return null;
  const multiplier = { "": 1, k: 1_000, m: 1_000_000 }[match[2].toLowerCase()] ?? 1;
  const value = Math.round(Number(match[1]) * multiplier);
  return Number.isFinite(value) ? value : null;
}

const RESULTS = [
  { key: "risk_gbp", label: "Risk", note: "Average loss in the worst 5% of paths", tone: "text-price-dn", signed: false },
  { key: "likely_gbp", label: "Likely", note: "Average across all paths", tone: null, signed: true },
  { key: "upside_gbp", label: "Upside", note: "Only 1 path in 20 does better", tone: null, signed: true },
] as const;

const GATE: Record<string, { label: string; tone: string }> = {
  clear: { label: "Clear", tone: "text-price-up" },
  watch: { label: "Watch", tone: "text-price-warn" },
  block: { label: "Block", tone: "text-price-dn" },
};

export type PositionTicketProps = {
  inputs: TradeInputs;
  onChange: (patch: Partial<TradeInputs>) => void;
  fromOpenPosition: boolean;
  data: RiskAssessment | null;
  loading: boolean;
  /** Loading, and the backend is still starting. */
  waking: boolean;
  error: string | null;
  onRetry: () => void;
  /** No published price to assess this market with. */
  noPrice: boolean;
  saving: boolean;
  saved: boolean;
  saveError: string | null;
  onSave: () => void;
  sizeInputRef: Ref<HTMLInputElement>;
  resultsRef: Ref<HTMLDivElement>;
};

export function PositionTicket({
  inputs,
  onChange,
  fromOpenPosition,
  data,
  loading,
  waking,
  error,
  onRetry,
  noPrice,
  saving,
  saved,
  saveError,
  onSave,
  sizeInputRef,
  resultsRef,
}: PositionTicketProps) {
  const sizeId = useId();
  // The text being typed. Kept apart from the applied size so the field can
  // be empty or half-finished without the value jumping.
  const [draft, setDraft] = useState(() => groupDigits(inputs.position));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(groupDigits(inputs.position));
  }, [inputs.position, editing]);

  const parsed = parsePosition(draft);
  const invalid = parsed === null || parsed < MIN_POSITION;
  const horizons = HORIZON_OPTIONS.includes(inputs.horizon)
    ? HORIZON_OPTIONS
    : [...HORIZON_OPTIONS, inputs.horizon].sort((a, b) => a - b);

  const segment = (active: boolean) =>
    `h-full flex-1 text-[13px] tabular-nums ${active ? "bg-ink text-bg" : "text-ink/70 hover:bg-surface hover:text-ink"}`;

  // A run takes a few seconds in production, so say so and dim old figures.
  const working = !noPrice && (loading || (!data && !error));

  return (
    <section aria-label="Position" className="divide-y divide-seam border border-seam">
      <div className="space-y-3 px-4 py-3.5">
        <div>
          <label htmlFor={sizeId} className="mb-1 block text-[12px] text-ink/65">
            Position size
          </label>
          <div
            className={`flex h-9 items-center gap-1 rounded border bg-bg px-2.5 focus-within:border-ink/60 ${
              invalid ? "border-price-dn" : "border-seam-hi"
            }`}
          >
            <span aria-hidden="true" className="text-[14px] text-ink/60">£</span>
            <input
              ref={sizeInputRef}
              id={sizeId}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={draft}
              aria-invalid={invalid}
              aria-describedby={invalid ? `${sizeId}-error` : undefined}
              onFocus={() => setEditing(true)}
              onChange={(event) => {
                setDraft(event.target.value);
                const next = parsePosition(event.target.value);
                if (next !== null && next >= MIN_POSITION) onChange({ position: next });
              }}
              onBlur={() => setEditing(false)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              className="w-full bg-transparent text-[16px] tabular-nums text-ink outline-none sm:text-[14px]"
            />
          </div>
          {invalid ? (
            <p id={`${sizeId}-error`} className="mt-1 text-[12px] text-price-dn">
              Enter £{MIN_POSITION} or more.
            </p>
          ) : null}
          <div className="mt-1 flex justify-between" role="group" aria-label="Common sizes">
            {POSITION_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={inputs.position === preset}
                onClick={() => {
                  setDraft(groupDigits(preset));
                  onChange({ position: preset });
                }}
                className={`py-1 text-[12px] tabular-nums ${
                  inputs.position === preset ? "text-ink underline underline-offset-4" : "text-ink/65 hover:text-ink"
                }`}
              >
                £{preset / 1000}k
              </button>
            ))}
          </div>
        </div>

        <div role="group" aria-label="Direction">
          <span className="mb-1 block text-[12px] text-ink/65">Direction</span>
          <div className="flex h-9 divide-x divide-seam overflow-hidden rounded border border-seam-hi">
            {(["long", "short"] as const).map((direction) => (
              <button
                key={direction}
                type="button"
                aria-pressed={inputs.direction === direction}
                title={direction === "long" ? "Gains when the price rises" : "Gains when the price falls"}
                onClick={() => onChange({ direction })}
                className={segment(inputs.direction === direction)}
              >
                {capitalise(direction)}
              </button>
            ))}
          </div>
        </div>

        <div role="group" aria-label="Horizon">
          <span className="mb-1 block text-[12px] text-ink/65">Horizon</span>
          <div className="flex h-9 divide-x divide-seam overflow-hidden rounded border border-seam-hi">
            {horizons.map((hours) => (
              <button
                key={hours}
                type="button"
                aria-pressed={inputs.horizon === hours}
                aria-label={`${hours} hour${hours === 1 ? "" : "s"}`}
                onClick={() => onChange({ horizon: hours })}
                className={segment(inputs.horizon === hours)}
              >
                {hours}h
              </button>
            ))}
          </div>
        </div>

        {fromOpenPosition ? <p className="text-[12px] text-ink/65">Filled in from your open position.</p> : null}
      </div>

      <div ref={resultsRef} aria-live="polite" aria-busy={loading} className="px-4 py-3.5">
        {noPrice ? (
          <p className="text-[13px] text-price-warn">
            There is no live price for this market, so there are no risk figures.
          </p>
        ) : (
          <dl className="space-y-2.5">
            {RESULTS.map((row) => (
              <div key={row.key} className="grid grid-cols-[1fr_auto] items-baseline gap-x-3">
                <dt className="text-[13px] text-ink">{row.label}</dt>
                <dd className={`text-[22px] font-medium leading-tight tabular-nums ${data ? (row.tone ?? toneClass(data[row.key])) : "text-ink/50"} ${loading ? "opacity-50" : ""}`}>
                  {data ? formatGbp(data[row.key], row.signed) : "—"}
                </dd>
                <dd className="col-span-2 text-[12px] text-ink/60">{row.note}</dd>
              </div>
            ))}
          </dl>
        )}
        {waking && !noPrice ? (
          <p className="mt-3 text-[12px] text-ink/65">
            The data service is starting, which takes about a minute. The figures will appear on their own.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 text-[12px] text-price-dn">
            {error}{" "}
            <button type="button" onClick={onRetry} className="text-ink underline underline-offset-2">
              Try again
            </button>
          </p>
        ) : null}
      </div>

      {data?.decision_gate && !noPrice ? <Checks gate={data.decision_gate} /> : null}

      <div className="px-4 py-3.5">
        <button
          type="button"
          onClick={onSave}
          disabled={!data || loading || saving || saved || invalid || noPrice}
          className="h-9 w-full rounded bg-ink text-[13px] font-medium text-bg hover:bg-ink/85 disabled:cursor-not-allowed disabled:bg-ink/10 disabled:text-ink/60"
        >
          {saving ? "Saving…" : saved ? "Saved" : noPrice ? "No live price" : working ? "Working out risk…" : "Save position"}
        </button>
        <p role="status" className="mt-2 text-[12px] text-ink/60">
          {saveError ? (
            <span className="text-price-dn">{saveError}</span>
          ) : saved ? (
            <>
              Position saved.{" "}
              <Link href={"/positions" as Route} className="text-ink underline underline-offset-2">
                View positions
              </Link>
            </>
          ) : (
            <>
              {data?.n_paths ? `${data.n_paths.toLocaleString("en-GB")} simulated paths. ` : ""}Not financial advice.
            </>
          )}
        </p>
      </div>
    </section>
  );
}

/** Verdict first, then whatever didn't pass. The full list is one click away. */
function Checks({ gate }: { gate: RiskAssessment["decision_gate"] }) {
  const verdict = GATE[gate.action] ?? GATE.watch;
  const passed = gate.checks.filter((check) => check.status === "pass").length;
  return (
    <div className="px-4 py-3.5 text-[13px]">
      <p>
        <span className={`font-semibold ${verdict.tone}`}>{verdict.label}</span>
        <span className="ml-2 text-ink/65">
          {passed} of {gate.checks.length} checks passed
        </span>
      </p>
      <ul className="mt-1.5 space-y-1 text-[12px] leading-snug text-ink/75">
        {gate.reasons.slice(0, 3).map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <details className="mt-2">
        <summary className="cursor-pointer text-[12px] text-ink/65 hover:text-ink">All checks</summary>
        <dl className="mt-1.5 space-y-1 text-[12px]">
          {gate.checks.map((check) => (
            <div key={check.label} className="flex justify-between gap-3">
              <dt className="text-ink/65">{check.label}</dt>
              <dd
                className={`tabular-nums ${
                  check.status === "pass"
                    ? "text-ink"
                    : check.status === "fail"
                      ? "text-price-dn"
                      : "text-price-warn"
                }`}
              >
                {check.value}
                <span className="ml-1.5">
                  {check.status === "pass" ? "ok" : check.status === "fail" ? "fail" : "caution"}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
