export const SHOP_TIME_ZONE = "Asia/Karachi";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Offset in milliseconds between UTC and the given time zone at an instant,
 * computed from Intl so no timezone database dependency is needed.
 */
function timeZoneOffsetMs(timeZone: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const values: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  }
  const asUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    values.hour,
    values.minute,
    values.second,
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** UTC instant of local midnight on a YYYY-MM-DD date in the time zone. */
function zonedMidnightUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day);
  let start = guess - timeZoneOffsetMs(timeZone, new Date(guess));
  // Recompute at the candidate instant in case the offset changes across
  // midnight (not the case for Asia/Karachi, but keeps the helper honest).
  const refined = guess - timeZoneOffsetMs(timeZone, new Date(start));
  if (refined !== start) {
    start = refined;
  }
  return new Date(start);
}

export interface KarachiDayRange {
  /** YYYY-MM-DD in Asia/Karachi. */
  date: string;
  /** Inclusive start instant (Karachi midnight) in UTC. */
  start: Date;
  /** Exclusive end instant (next Karachi midnight) in UTC. */
  end: Date;
}

/** Today's date (YYYY-MM-DD) in Asia/Karachi. */
export function todayInKarachi(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SHOP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Day boundaries for a shop-local date. Defaults to today in Asia/Karachi.
 * Throws on malformed or impossible dates.
 */
export function karachiDayRange(
  dateStr?: string,
  now: Date = new Date(),
): KarachiDayRange {
  const date = dateStr?.trim() || todayInKarachi(now);
  if (!DATE_PATTERN.test(date)) {
    throw new Error("Date must use YYYY-MM-DD format");
  }
  const [year, month, day] = date.split("-").map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error("Date is not a valid calendar date");
  }
  const start = zonedMidnightUtc(year, month, day, SHOP_TIME_ZONE);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const end = zonedMidnightUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    SHOP_TIME_ZONE,
  );
  return { date, start, end };
}
