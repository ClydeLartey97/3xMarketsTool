import { WakeWatcher } from "@/components/wake-watcher";

type BackendOfflineStateProps = {
  title: string;
  detail?: string;
};

export function BackendOfflineState({
  title,
  detail = "The data service sleeps when nobody has used it for a while and takes about a minute to start.",
}: BackendOfflineStateProps) {
  return (
    <main className="py-16">
      <div className="max-w-xl border border-seam px-5 py-4">
        <h1 className="text-[15px] font-semibold text-ink">{title}</h1>
        <p className="mt-1 text-[13px] text-ink/65">{detail}</p>
        <WakeWatcher />
      </div>
    </main>
  );
}
