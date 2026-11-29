export * from "./types.js";
export * from "./time.js";
export * from "./sports.js";
export * from "./scoring.js";
export * from "./salary.js";
export * from "./standings.js";
export * from "./recommend.js";
export * from "./redact.js";

export const DEFAULT_NAME = "Fantasy League";
export const APP_ID = "fantasy";

/** Handles: what a patron is called on the boards. */
/** The check-in rule's choices: 0 is "today" (the box's checkedInRecently). */
export const CHECK_IN_HOURS = [0, 2, 4, 6, 12, 24] as const;

/**
 * Did this patron check in recently enough? Within `hours` of `now` when the box gives the last
 * check-in time (SDK 0.24.0); otherwise, and for hours 0, the box's "checked in today".
 */
export function checkedInWithin(p: { checkedInRecently: boolean; lastVisitAt?: string }, hours: number, now: number): boolean {
  if (hours > 0 && p.lastVisitAt) {
    const t = Date.parse(p.lastVisitAt);
    if (Number.isFinite(t)) return now - t <= hours * 3_600_000 && t <= now + 300_000;
  }
  return p.checkedInRecently;
}

/** What the rule says to a patron who doesn't meet it. */
export const checkInWords = (hours: number) => (hours > 0 ? `in the last ${hours} hours` : "today");

export const cleanHandle = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 32);
