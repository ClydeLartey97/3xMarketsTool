import { capitalise, formatUtc } from "@/lib/format";
import { prettyEventType } from "@/lib/typography";
import type { NewsArticle } from "@/types/domain";

const DIRECTION_TONE: Record<string, string> = {
  up: "text-price-up",
  bullish: "text-price-up",
  down: "text-price-dn",
  bearish: "text-price-dn",
};

export function NewsBriefs({ items }: { items: NewsArticle[] }) {
  if (items.length === 0) {
    return <p className="border-y border-seam py-3 text-[13px] text-ink/65">No recent articles for this market.</p>;
  }
  return (
    <ul className="divide-y divide-seam border-y border-seam">
      {items.map((item) => (
        <li key={item.id}>
          <a href={item.source_url} target="_blank" rel="noreferrer" className="group block py-3">
            <h4 className="text-[14px] font-medium leading-snug text-ink group-hover:underline">{item.display_title}</h4>
            {item.display_summary && item.display_summary !== item.display_title ? (
              <p className="mt-1 line-clamp-2 max-w-3xl text-[13px] text-ink/70">{item.display_summary}</p>
            ) : null}
            <p className="mt-1.5 flex flex-wrap gap-x-3 text-[12px] text-ink/60">
              <span>{item.source_name}</span>
              <span>{formatUtc(item.published_at)}</span>
              <span title={item.credibility_label}>Source rating {item.credibility_rating}/100</span>
              {item.event_type ? <span>{prettyEventType(item.event_type)}</span> : null}
              {item.price_direction && DIRECTION_TONE[item.price_direction] ? (
                <span className={DIRECTION_TONE[item.price_direction]}>
                  {capitalise(item.price_direction)} for prices
                </span>
              ) : null}
              {item.is_auto_translated ? <span>Translated from {item.source_language.toUpperCase()}</span> : null}
            </p>
          </a>
        </li>
      ))}
    </ul>
  );
}
