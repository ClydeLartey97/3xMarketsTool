type BackendOfflineStateProps = {
  title: string;
  detail?: string;
};

export function BackendOfflineState({
  title,
  detail = "The data service didn't respond. It may be starting up — try again in a minute.",
}: BackendOfflineStateProps) {
  return (
    <main className="py-16">
      <div className="max-w-xl border border-seam px-5 py-4">
        <h1 className="text-[15px] font-semibold text-ink">{title}</h1>
        <p className="mt-1 text-[13px] text-ink/65">{detail}</p>
        {process.env.NODE_ENV !== "production" ? (
          <pre className="mt-3 overflow-x-auto bg-surface px-3 py-2 font-mono text-[12px] text-ink/75">
            make dev
          </pre>
        ) : null}
      </div>
    </main>
  );
}
