/** Shared number, price and time formatting. */

export function formatGbp(value: number, signed = false): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : signed && value > 0 ? "+" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}£${(abs / 1_000_000).toFixed(2)}m`;
  if (abs >= 100_000) return `${sign}£${(abs / 1000).toFixed(0)}k`;
  if (abs >= 10_000) return `${sign}£${(abs / 1000).toFixed(1)}k`;
  if (abs >= 1000) return `${sign}£${(abs / 1000).toFixed(2)}k`;
  return `${sign}£${abs.toFixed(0)}`;
}

/** Position sizes are typed by hand, so show them in full: £12,500. */
export function formatSize(value: number): string {
  return `£${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }).format(value)}`;
}

const SYMBOLS: Record<string, string> = { GBP: "£", EUR: "€", USD: "$" };

export function formatPrice(value: number, currency?: string | null): string {
  const symbol = currency ? (SYMBOLS[currency] ?? `${currency} `) : "";
  return `${value < 0 ? "-" : ""}${symbol}${Math.abs(value).toFixed(2)}`;
}

export function formatSigned(value: number, digits = 2): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
}

export function formatPercent(value: number, digits = 0): string {
  return `${(value * 100).toFixed(digits)}%`;
}

export function toneClass(value: number): string {
  return value > 0 ? "text-price-up" : value < 0 ? "text-price-dn" : "text-ink/70";
}

/**
 * Backend timestamps are UTC, but SQLite drops the offset. Without this the
 * browser would read a bare "2026-12-29T05:00:00" as local time.
 */
export function parseUtc(value: string): Date {
  return new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
}

export function formatUtc(value: string): string {
  const date = parseUtc(value);
  if (Number.isNaN(date.getTime())) return "—";
  return `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date)} UTC`;
}

export function capitalise(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}
