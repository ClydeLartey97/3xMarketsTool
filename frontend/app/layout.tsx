import "./globals.css";

import { IBM_Plex_Sans, Newsreader } from "next/font/google";
import { ReactNode } from "react";

import { AppShell } from "@/components/app-shell";
import { ThemeProvider } from "@/components/theme-provider";

// IBM Plex Sans for everything (numbers use its tabular figures, no monospace
// font), Newsreader for the wordmark only. Self-hosted by next/font.
const plexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-sans",
  display: "swap",
});

const newsreader = Newsreader({
  subsets: ["latin"],
  style: ["normal", "italic"],
  weight: ["500"],
  variable: "--font-logo",
  display: "swap",
});

export const metadata = {
  title: { default: "3xMarkets", template: "%s · 3xMarkets" },
  description: "Wholesale power prices, forecasts and position risk.",
  icons: {
    icon: "/icon.svg",
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${plexSans.variable} ${newsreader.variable}`}>
      <body>
        <ThemeProvider>
          <AppShell>{children}</AppShell>
        </ThemeProvider>
      </body>
    </html>
  );
}
