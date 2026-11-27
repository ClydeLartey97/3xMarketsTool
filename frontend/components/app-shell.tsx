"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode } from "react";

import { ThemeToggle } from "@/components/theme-toggle";

const navItems = [
  { href: "/", label: "Markets" },
  { href: "/radar", label: "Radar" },
  { href: "/grid", label: "Grid" },
  { href: "/events", label: "Events" },
  { href: "/power-bi", label: "Reports" },
  { href: "/developer", label: "API" },
] as const satisfies ReadonlyArray<{ href: Route; label: string }>;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="sticky top-0 z-50 border-b border-seam bg-bg">
        <div className="mx-auto flex h-11 max-w-[1440px] items-center gap-8 px-6">
          <Link href="/" className="flex items-baseline" aria-label="3xMarkets home">
            <span className="font-logo text-[22px] font-medium leading-none tracking-[-0.01em] text-ink">
              3<span className="logo-x italic">x</span>Markets
            </span>
          </Link>
          <nav className="hidden h-full items-stretch gap-5 md:flex">
            {navItems.map((item) => {
              const active =
                pathname === item.href ||
                (item.href !== "/" && pathname.startsWith(item.href));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center border-b-2 text-[13px] ${
                    active
                      ? "border-ink text-ink"
                      : "border-transparent text-ink/55 hover:text-ink"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </div>
        <nav className="flex gap-5 overflow-x-auto border-t border-seam px-6 md:hidden" aria-label="Sections">
          {navItems.map((item) => {
            const active =
              pathname === item.href || (item.href !== "/" && pathname.startsWith(item.href));
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`shrink-0 border-b-2 py-2 text-[13px] ${
                  active ? "border-ink text-ink" : "border-transparent text-ink/55"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </header>

      <div className="mx-auto max-w-[1440px] px-6 py-6">{children}</div>
    </div>
  );
}
