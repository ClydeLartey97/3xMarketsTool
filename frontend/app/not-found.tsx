import Link from "next/link";

export const metadata = { title: "Not found" };

export default function NotFound() {
  return (
    <main className="py-16">
      <div className="max-w-xl border border-seam px-5 py-4">
        <h1 className="text-[15px] font-semibold text-ink">Page not found</h1>
        <p className="mt-1 text-[13px] text-ink/65">This page or market doesn&apos;t exist.</p>
        <Link href="/" className="mt-3 inline-block text-[13px] text-ink underline underline-offset-2">
          See all markets
        </Link>
      </div>
    </main>
  );
}
