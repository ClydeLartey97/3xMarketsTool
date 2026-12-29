export default function Loading() {
  return (
    <main role="status" aria-label="Loading">
      <div className="skeleton h-6 w-40" />
      <div className="mt-5 h-[420px] border border-seam" />
    </main>
  );
}
