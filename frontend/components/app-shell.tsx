"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect } from "react";

import { MarketFinder } from "@/components/market-finder";
import { ThemeToggle } from "@/components/theme-toggle";

const navItems = [
  { href: "/", label: "Markets" },
  { href: "/positions", label: "Positions" },
  { href: "/radar", label: "Radar" },
  { href: "/events", label: "Events" },
  { href: "/grid", label: "Grid" },
  { href: "/developer", label: "API" },
] as const satisfies ReadonlyArray<{ href: Route; label: string }>;

function isActive(pathname: string, href: string): boolean {
  // Individual market pages belong to the Markets section.
  if (href === "/") return pathname === "/" || pathname.startsWith("/markets");
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  // Start waking the backend as soon as any page opens, so it is ready sooner
  // for whatever the visitor does next.
  useEffect(() => {
    fetch("/api/backend/health", { cache: "no-store" }).catch(() => {});
  }, []);

  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="sticky top-0 z-50 border-b border-seam bg-bg">
        <div className="mx-auto flex h-11 max-w-[1440px] items-center gap-8 px-4 sm:px-6">
          <Link href="/" className="flex items-baseline" aria-label="3xMarkets home">
            <span className="font-logo text-[22px] font-medium leading-none tracking-[-0.01em] text-ink">
              3<span className="logo-x italic">x</span>Markets
            </span>
          </Link>
          <nav className="hidden h-full items-stretch gap-5 md:flex" aria-label="Main">
            {navItems.map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center border-b-2 text-[13px] ${
                    active
                      ? "border-ink text-ink"
                      : "border-transparent text-ink/65 hover:text-ink"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <MarketFinder />
            <ThemeToggle />
          </div>
        </div>
        <nav className="flex gap-5 overflow-x-auto border-t border-seam px-4 sm:px-6 md:hidden" aria-label="Main">
          {navItems.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`shrink-0 border-b-2 py-2.5 text-[13px] ${
                  active ? "border-ink text-ink" : "border-transparent text-ink/65"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </header>

      <div className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6 sm:py-6">{children}</div>
    </div>
  );
}
