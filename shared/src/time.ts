// Venue-local time. A venue's "day" runs from 4 AM to 4 AM (as the box's check-in day does),
// so a game at 12:30 AM belongs to the night before.

export const DAY_ROLLOVER_HOUR = 4;
export const DEFAULT_TIMEZONE = "America/New_York";

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  /** Sunday = 0. */
  weekday: number;
  hour: number;
  minute: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });
    fmtCache.set(tz, f);
  }
  return f;
}

export function validTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function localParts(at: string | number | Date, tz: string): LocalParts {
  const parts = fmt(tz).formatToParts(new Date(at));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: WEEKDAYS.indexOf(get("weekday")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-06": the venue day a moment belongs to (before 4 AM counts as the day before). */
export function dayKey(at: string | number | Date, tz: string): string {
  const t = new Date(at).getTime() - DAY_ROLLOVER_HOUR * 3600_000;
  const p = localParts(t, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export const isDayKey = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));

/** Day keys are calendar dates: arithmetic in UTC is exact. */
export function addDays(key: string, n: number): string {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(key: string): number {
  return new Date(`${key}T12:00:00Z`).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400_000);
}

export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let k = from; k <= to && out.length < 400; k = addDays(k, 1)) out.push(k);
  return out;
}

/** "20261206": the source's date format. */
export const compactDay = (key: string) => key.replace(/-/g, "");

const minutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

export const isHhmm = (v: unknown): v is string => typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v) && minutes(v) < 24 * 60;

/**
 * Is the venue open when a game starts? `days[weekday]` is that day's open and close; a close
 * at or before the open means past midnight (16:00-02:00). A start in the small hours counts
 * against the day before's hours.
 */
export function duringOpenHours(at: string | number | Date, tz: string, days: { open: string; close: string }[]): boolean {
  const p = localParts(at, tz);
  return openAtLocal(p.weekday, p.hour * 60 + p.minute, days);
}

/** The same, for a local weekday and minute of the day. */
export function openAtLocal(weekday: number, t: number, days: { open: string; close: string }[]): boolean {
  const check = (weekday: number, t: number) => {
    const d = days[weekday];
    if (!d || !d.open || !d.close) return false;
    const o = minutes(d.open);
    let c = minutes(d.close);
    if (Number.isNaN(o) || Number.isNaN(c)) return false;
    if (c <= o) c += 24 * 60;
    return t >= o && t < c;
  };
  return check(weekday, t) || check((weekday + 6) % 7, t + 24 * 60);
}

export const hhmmMinutes = minutes;

export const DEFAULT_OPEN_HOURS = {
  days: [
    { open: "11:00", close: "02:00" }, // Sun
    { open: "16:00", close: "02:00" }, // Mon
    { open: "16:00", close: "02:00" },
    { open: "16:00", close: "02:00" },
    { open: "16:00", close: "02:00" },
    { open: "12:00", close: "02:00" }, // Fri
    { open: "11:00", close: "02:00" }, // Sat
  ],
};

/** "Sun 1:00 PM" in the venue's zone. */
export function shortTime(at: string | number | Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(at));
  } catch {
    return new Date(at).toISOString().slice(0, 16);
  }
}

/** "Dec 6" from a day key. */
export function shortDay(key: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${key}T12:00:00Z`));
}
