import type { Page } from "@playwright/test";

/**
 * One fixed day for every e2e spec whose numbers depend on "today" or "this month".
 *
 * The browser's clock is pinned here and every date the spec seeds or reads derives from the same constant, so the
 * result no longer depends on when the suite runs (a run that crosses midnight UTC or a month end, or a Node and a
 * browser time zone that differ). Never call `new Date()` or `Date.now()` without an argument in such a spec.
 * The server's own clock is not pinned: send `?today=${PINNED_DAY}` on the API calls that default to it.
 */
export const PINNED_DAY = "2026-11-16";
export const PINNED_MONTH = "2026-11-01";
export const PINNED_KEY = "202611";

/** The pinned day at local noon, a clock-independent Date (the browser's `new Date()` is this instant). */
export const pinnedNow = () => new Date(`${PINNED_DAY}T12:00:00`);

/** Fixes the page's clock at `PINNED_DAY` (or another `YYYY-MM-DD`), local noon. Call before the first `page.goto`. */
export const pinClock = (page: Page, day: string = PINNED_DAY) =>
  page.clock.setFixedTime(new Date(`${day}T12:00:00`));

const pad = (n: number) => String(n).padStart(2, "0");

/** The first of the month `delta` months from the pinned month: its `YYYYMM` key and `YYYY-MM-01` date. */
export const monthAt = (delta: number) => {
  const d = new Date(Date.UTC(2026, 10 + delta, 1));
  const [y, m] = [d.getUTCFullYear(), pad(d.getUTCMonth() + 1)];
  return { key: `${y}${m}`, iso: `${y}-${m}-01`, year: y, month: d.getUTCMonth() + 1 };
};
