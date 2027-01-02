export const QUOTE_FRESHNESS_MS = 30_000;
export const MAX_CLOCK_LEAD_MS = 5_000;

export function isExchangeTimestampFresh(time: number | undefined, now = Date.now(), maxAge = QUOTE_FRESHNESS_MS): boolean {
  return typeof time === 'number' && Number.isSafeInteger(time) && time > 0 &&
    time >= now - maxAge && time <= now + MAX_CLOCK_LEAD_MS;
}
