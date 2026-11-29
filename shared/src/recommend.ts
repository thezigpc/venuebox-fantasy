// "What to run": ranks every sport for the next N days. A sport scores for games in the
// window (more for games that start while the bar is open, and for the days they fall on),
// for where it is in its season (playoffs beat the regular season, the off-season scores
// nothing), for big events, and, optionally, for how well the venue's past contests in it
// did. It explains itself in one line. Nothing here starts a contest.

import { eventSpans, PHASE_WORDS, phaseOn, SPORTS } from "./sports.js";
import { addDays, dayKey, dayRange, hhmmMinutes, localParts, openAtLocal, weekdayOf, type DEFAULT_OPEN_HOURS } from "./time.js";
import type { Recommendation, SeasonPhase, SportId } from "./types.js";

const PHASE_WEIGHT: Record<SeasonPhase, number> = { preseason: 0.1, regular: 1, playoffs: 1.3, offseason: 0.1 };
/** A golf tournament is on TV all afternoon: a day of play counts as open if the bar is open at 5 PM. */
const MULTI_DAY_TIME = 17 * 60;

export interface RecommendInput {
  /** Today's venue day ("2026-11-29"). */
  today: string;
  days: number;
  tz: string;
  openHours: typeof DEFAULT_OPEN_HOURS;
  /** Game start times from the live schedule, per sport, where the app has them. */
  schedules?: Partial<Record<SportId, string[]>>;
  /** Average entries per past contest, per sport (the venue's own history). */
  history?: Partial<Record<SportId, number>>;
}

interface GameAt {
  day: string;
  open: boolean;
  /** The first day of a game or event (a four-day tournament counts once). */
  first: boolean;
}

/** Games the sport's calendar expects in the window: its typical week, scaled by how dense its season is. */
function estimate(sport: SportId, from: string, to: string, openHours: RecommendInput["openHours"]): GameAt[] {
  const def = SPORTS[sport];
  const out: GameAt[] = [];
  // Starts at a half: a sport with games most weeks (0.95) rounds to one, not zero.
  let carry = 0.5;
  for (const day of dayRange(from, to)) {
    const phase = phaseOn(sport, day);
    if (phase === "offseason") continue;
    const wd = weekdayOf(day);
    for (const slot of def.week) {
      if (slot.weekday !== wd) continue;
      // Fewer games in the playoffs; a sparse season (every other week) keeps its share.
      carry += slot.count * def.density * (phase === "playoffs" ? 0.35 : 1);
      const n = Math.floor(carry);
      carry -= n;
      for (let i = 0; i < n; i++) {
        // A multi-day event: each of its days, at its TV time.
        for (let k = 0; k < def.eventDays; k++) {
          const d = addDays(day, k);
          if (d > to) break;
          out.push({ day: d, first: k === 0, open: openAtLocal((wd + k) % 7, def.eventDays > 1 ? MULTI_DAY_TIME : hhmmMinutes(slot.time), openHours.days) });
        }
      }
    }
  }
  return out;
}

function fromSchedule(sport: SportId, starts: string[], from: string, to: string, tz: string, openHours: RecommendInput["openHours"]): GameAt[] {
  const out: GameAt[] = [];
  const span = SPORTS[sport].eventDays;
  for (const s of starts) {
    const p = localParts(s, tz);
    const first = dayKey(s, tz);
    // A four-day golf tournament counts each of its days (same tee time each day).
    for (let i = 0; i < span; i++) {
      const day = addDays(first, i);
      if (day < from || day > to) continue;
      out.push({ day, first: i === 0, open: openAtLocal((p.weekday + i) % 7, span > 1 ? MULTI_DAY_TIME : p.hour * 60 + p.minute, openHours.days) });
    }
  }
  return out;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "NFL: playoffs, 6 games over 2 weekends, 4 during open hours; the Super Bowl". */
function explain(r: { name: string; unit: string; phase: SeasonPhase; games: number; basis: "schedule" | "calendar"; days: number; events: string[]; weekly: boolean; weekends: number; gameDays: number; openGames: number; openDays: number; multiDay: boolean }): string {
  const one = r.unit.replace(/s$/, "");
  const head = `${r.name}: ${PHASE_WORDS[r.phase]}`;
  if (r.games === 0) return `${head}, no ${r.unit} in the next ${r.days} days`;
  const count = `${r.basis === "calendar" ? "about " : ""}${plural(r.games, one, r.unit)}`;
  // Weekly sports by weekends ("6 games over 2 weekends"); the rest, and midweek-only ones, by days.
  const spread = r.weekly && r.weekends ? plural(r.weekends, "weekend", "weekends") : plural(r.gameDays, "day", "days");
  const open = r.multiDay ? `${plural(r.openDays, "day", "days")} of play during open hours` : r.openGames === r.games ? "all during open hours" : r.openGames === 0 ? "none during open hours" : `${r.openGames} during open hours`;
  return `${head}, ${count} over ${spread}, ${open}${r.events.length ? `; ${r.events.join(", ")}` : ""}`;
}

/** The weekend a Friday, Saturday or Sunday belongs to (its Saturday); other days have none. */
const weekendOf = (day: string): string | undefined => {
  const wd = weekdayOf(day);
  return wd === 5 ? addDays(day, 1) : wd === 6 ? day : wd === 0 ? addDays(day, -1) : undefined;
};

export function recommend(input: RecommendInput): Recommendation[] {
  const from = input.today;
  const to = addDays(from, input.days - 1);
  const histMax = Math.max(0, ...Object.values(input.history ?? {}).map((n) => n ?? 0));
  const out: Recommendation[] = [];
  for (const sport of Object.keys(SPORTS) as SportId[]) {
    const def = SPORTS[sport];
    const sched = input.schedules?.[sport];
    const basis: Recommendation["basis"] = sched ? "schedule" : "calendar";
    const slots = sched ? fromSchedule(sport, sched, from, to, input.tz, input.openHours) : estimate(sport, from, to, input.openHours);
    const games = sched ? sched.filter((s) => {
      const d = dayKey(s, input.tz);
      return d >= addDays(from, -(def.eventDays - 1)) && d <= to;
    }).length : slots.filter((g) => g.first).length;
    const openSlots = slots.filter((g) => g.open);
    const openDays = new Set(openSlots.map((g) => g.day));
    const gameDays = new Set(slots.map((g) => g.day));
    // Phase: the one most game days fall in (else today's).
    const phaseCount = new Map<SeasonPhase, number>();
    for (const d of gameDays) {
      const p = phaseOn(sport, d);
      phaseCount.set(p, (phaseCount.get(p) ?? 0) + 1);
    }
    let phase: SeasonPhase = phaseOn(sport, from);
    let best = 0;
    for (const [p, n] of phaseCount) if (n > best || (n === best && PHASE_WEIGHT[p] > PHASE_WEIGHT[phase])) (phase = p), (best = n);
    const avgWeight = gameDays.size ? [...gameDays].reduce((a, d) => a + PHASE_WEIGHT[phaseOn(sport, d)], 0) / gameDays.size : 0;
    const openGames = openSlots.length;
    // A big event counts when one of the window's game days falls in it.
    const spans = eventSpans(sport, from, to).filter((e) => [...gameDays].some((d) => d >= e.start && d <= e.end));
    const events = spans.map((e) => e.name);
    let score = 0;
    if (games > 0) {
      const activity = 6 * Math.sqrt(openDays.size / input.days) * avgWeight + 2.5 * Math.log2(1 + (openGames + 0.3 * (slots.length - openGames)) * avgWeight);
      score = def.popularity * (activity + 5 * Math.min(2.5, spans.reduce((a, e) => a + e.weight, 0)));
      const h = input.history?.[sport];
      if (h && histMax > 0) score += 3 * (h / histMax);
    }
    score = Math.round(score * 10) / 10;
    const reason = explain({ name: def.name, unit: def.unit, phase, games, basis, days: input.days, events, weekly: def.slateMode === "week", weekends: new Set([...gameDays].map(weekendOf).filter(Boolean)).size, gameDays: gameDays.size, openGames, openDays: openDays.size, multiDay: def.eventDays > 1 });
    out.push({ sport, sportName: def.name, score, phase, games, openHourGames: openGames, gameDays: gameDays.size, events, reason, playable: !!def.fantasy, basis });
  }
  return out.sort((a, b) => b.score - a.score || a.sportName.localeCompare(b.sportName));
}
