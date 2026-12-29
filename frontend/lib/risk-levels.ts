import type { RiskAssessment } from "@/types/domain";

/**
 * Closing price at which the position makes `pnlGbp`. A short gains when the
 * price falls, so its sign flips. Used by both charts so they always agree.
 */
export function priceForPnl(data: RiskAssessment, pnlGbp: number): number {
  const sign = data.direction === "short" ? -1 : 1;
  return data.spot_price * (1 + (sign * pnlGbp) / Math.max(1, data.position_gbp));
}
