import type { ReactNode } from "react";

/** Page title with an optional one-line description and right-hand meta. */
export function PageHeader({
  title,
  description,
  meta,
}: {
  title: string;
  description?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
      <div>
        <h1 className="text-lg font-semibold text-ink">{title}</h1>
        {description ? <p className="mt-0.5 text-[13px] text-ink/60">{description}</p> : null}
      </div>
      {meta ? <p className="text-[12px] text-ink/50">{meta}</p> : null}
    </header>
  );
}
