"use client";
/** What a change in wind has done to the price, and what the forecast implies. */
import { LivePanel } from "@/components/live-panel";
import type { WindEffect, WindEffects } from "@/lib/api";
import { formatDay, formatPercent, formatPrice } from "@/lib/format";
import { useLiveData } from "@/lib/use-live-data";

const MARKETS: Record<string, { name: string; currency: string; source: string; url: string; note: string | null }> = {
  GB_POWER: {
    name: "Great Britain",
    currency: "GBP",
    source: "Elexon",
    url: "https://bmrs.elexon.co.uk/wind-generation",
    note: null,
  },
  EPEX_DE: {
    name: "Germany",
    currency: "EUR",
    source: "Bundesnetzagentur | SMARD.de",
    url: "https://www.smard.de/en",
    note: "Germany's wind forecast is published after the next day's prices are set, so here it explains the price rather than predicting it.",
  },
};

export const hasWindEffect = (marketCode: string) => marketCode in MARKETS;

export function WindEffectPanel({ marketCode }: { marketCode?: string }) {
  const live = useLiveData<WindEffects>("/measured/wind");
  const codes = marketCode ? [marketCode] : Object.keys(MARKETS);
  return (
    <LivePanel live={live} name="the wind figures">
      {(data) => (
        <div className="divide-y divide-seam border-y border-seam">
          {codes.map((code) =>
            data.markets[code] ? (
              <Effect key={code} code={code} effect={data.markets[code]} windowDays={data.window_days} showName={!marketCode} />
            ) : (
              <p key={code} className="py-3 text-[13px] text-ink/65">
                There are not enough published days to measure this for {MARKETS[code].name}.
              </p>
            ),
          )}
        </div>
      )}
    </LivePanel>
  );
}

function Effect({
  code,
  effect,
  windowDays,
  showName,
}: {
  code: string;
  effect: WindEffect;
  windowDays: number;
  showName: boolean;
}) {
  const market = MARKETS[code];
  const price = (value: number) => formatPrice(Math.abs(value), market.currency);
  // Smallest to largest effect, whichever way round they are stored.
  const [least, most] = [effect.per_gw_low, effect.per_gw_high].sort((a, b) => Math.abs(a) - Math.abs(b));
  return (
    <div className="max-w-3xl space-y-2 py-3 text-[13px]">
      {showName ? <h3 className="text-[14px] font-medium">{market.name}</h3> : null}
      <p className="text-ink">
        Each extra GW of wind has {effect.per_gw < 0 ? "lowered" : "raised"} the day&apos;s average price by about{" "}
        {price(effect.per_gw)} per MWh over the last {windowDays} days. Over the past year this ranged from{" "}
        {price(least)} to {price(most)}.
      </p>
      <Next effect={effect} price={price} />
      {market.note ? <p className="text-ink/75">{market.note}</p> : null}
      <p className="text-[12px] text-ink/60">
        Our own calculation from{" "}
        <a href={market.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
          {market.source}
        </a>{" "}
        prices and wind output, tested on {effect.days} days from {formatDay(effect.tested_from)} to{" "}
        {formatDay(effect.tested_to)}. Allowing for wind made the price change easier to guess by{" "}
        {formatPercent(effect.error_cut)}, but the guess was still out by {price(effect.usual_miss)} on average, because
        other things move prices too.
      </p>
    </div>
  );
}

function Next({ effect, price }: { effect: WindEffect; price: (value: number) => string }) {
  const { next } = effect;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Berlin" });
  if (!next || next.day < today) {
    return <p className="text-ink/75">The wind forecast for the next day has not been published yet.</p>;
  }
  const direction = next.expected_price_change > 0 ? "higher" : "lower";
  return (
    <p className="text-ink">
      Wind is forecast to average {next.wind_gw.toFixed(1)} GW on {formatDay(next.day)}, against{" "}
      {next.wind_before_gw.toFixed(1)} GW the day before. On past form that alone points to a price about{" "}
      {price(next.expected_price_change)} {direction}.
      {next.big
        ? ` After changes this big (${effect.big_change_gw.toFixed(1)} GW or more), the price went the expected way on ${formatPercent(effect.big_days_right)} of ${effect.big_days} days.`
        : " This is a small change, so other things may matter more."}
      {next.published_price_change !== null
        ? ` The published price is ${price(next.published_price_change)} ${next.published_price_change > 0 ? "higher" : "lower"}.`
        : ""}
    </p>
  );
}
