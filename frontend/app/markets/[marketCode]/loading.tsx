export default function LoadingMarket() {
  return (
    <main role="status" aria-label="Loading market">
      <div className="skeleton h-4 w-40" />
      <div className="skeleton mt-2 h-7 w-72 max-w-full" />
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="h-[460px] border border-seam lg:order-2" />
        <div className="h-[460px] border border-seam" />
      </div>
    </main>
  );
}
