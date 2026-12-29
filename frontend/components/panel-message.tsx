import type { ReactNode } from "react";

/** Plain bordered note for loading, empty and error states. */
export function PanelMessage({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div role="status" className="border border-seam px-4 py-3 text-[13px] text-ink/65">
      {children}
      {onRetry ? (
        <button type="button" onClick={onRetry} className="ml-2 text-ink underline underline-offset-2">
          Try again
        </button>
      ) : null}
    </div>
  );
}
