// Every sport, as data: its name, its season calendar, a typical week (for estimates when the
// live schedule isn't to hand), and, for the sports this version can run contests for, its
// positions, roster, prices and default scoring. Contests, scoring and the pages read these
// and never name a sport themselves.
//
// The calendars are approximate patterns that repeat every year ("MM-DD"); a source's live
// schedule beats them wherever the app has it. Check them each season.

import type { RosterSlot, ScoringTable, SeasonPhase, SportId } from "./types.js";

export interface PhaseSpan {
  phase: Exclude<SeasonPhase, "offseason">;
  /** "MM-DD", inclusive; a span may wrap past New Year (09-10 .. 01-11). */
  from: string;
  to: string;
}

export interface BigEvent {
  name: string;
  from: string;
  to: string;
  /** Exact dates where they're known: { "2027": ["2027-02-14", "2027-02-14"] }. */
  exact?: Record<string, [string, string]>;
  /** How much it pulls a crowd (default 1): the Super Bowl 2, a midseason cup final 0.5. */
  weight?: number;
}

/** A typical week in the regular season: when games start (venue time) and how many. */
export interface WeekSlot {
  weekday: number;
  time: string;
  count: number;
}

export interface FantasyRules {
  /** Raw position → the group slots use ("PG" → "G"). Unknown positions are left out. */
  groups: Record<string, string>;
  groupLabels: Record<string, string>;
  roster: RosterSlot[];
  cap: number;
  /** Price floor and ceiling per group. */
  priceRange: Record<string, [number, number]>;
  scoring: ScoringTable;
  /** Stats worked out from others (a double-double). */
  derive?: (s: Record<string, number>) => Record<string, number>;
}

export interface SportDef {
  id: SportId;
  name: string;
  /** What a game is called: "games", "matches", "tournaments", "races". */
  unit: string;
  slateMode: "week" | "day";
  /** How heavily US bar crowds follow it (recommendation weight). */
  popularity: number;
  phases: PhaseSpan[];
  events: BigEvent[];
  week: WeekSlot[];
  /** Part of the season's weeks that have games (Champions League plays every other week or so). */
  density: number;
  /** A golf tournament runs four days: each counts as a game day. */
  eventDays: number;
  /** Contest rules, for the sports this version scores. */
  fantasy?: FantasyRules;
}

const every = (time: string, count: number, days = [0, 1, 2, 3, 4, 5, 6]): WeekSlot[] => days.map((weekday) => ({ weekday, time, count }));

// ---------------------------------------------------------------- scoring

const NFL_SCORING: ScoringTable = {
  rules: [
    { stat: "passYds", label: "Passing yard", points: 0.04 },
    { stat: "passTd", label: "Passing TD", points: 4 },
    { stat: "passInt", label: "Interception thrown", points: -1 },
    { stat: "rushYds", label: "Rushing yard", points: 0.1 },
    { stat: "rushTd", label: "Rushing TD", points: 6 },
    { stat: "rec", label: "Reception", points: 1 },
    { stat: "recYds", label: "Receiving yard", points: 0.1 },
    { stat: "recTd", label: "Receiving TD", points: 6 },
    { stat: "retTd", label: "Kick or punt return TD", points: 6 },
    { stat: "fumLost", label: "Fumble lost", points: -1 },
    { stat: "dstSack", label: "D/ST sack", points: 1 },
    { stat: "dstInt", label: "D/ST interception", points: 2 },
    { stat: "dstFumRec", label: "D/ST fumble recovery", points: 2 },
    { stat: "dstTd", label: "D/ST touchdown", points: 6 },
  ],
  bonuses: [
    { stat: "passYds", label: "300+ passing yards", min: 300, points: 3 },
    { stat: "rushYds", label: "100+ rushing yards", min: 100, points: 3 },
    { stat: "recYds", label: "100+ receiving yards", min: 100, points: 3 },
    { stat: "dstPtsAllowed", label: "D/ST: 0 points allowed", min: 0, max: 0, points: 10 },
    { stat: "dstPtsAllowed", label: "D/ST: 1-6 points allowed", min: 1, max: 6, points: 7 },
    { stat: "dstPtsAllowed", label: "D/ST: 7-13 points allowed", min: 7, max: 13, points: 4 },
    { stat: "dstPtsAllowed", label: "D/ST: 14-20 points allowed", min: 14, max: 20, points: 1 },
    { stat: "dstPtsAllowed", label: "D/ST: 28-34 points allowed", min: 28, max: 34, points: -1 },
    { stat: "dstPtsAllowed", label: "D/ST: 35+ points allowed", min: 35, points: -4 },
  ],
};

const NBA_SCORING: ScoringTable = {
  rules: [
    { stat: "pts", label: "Point", points: 1 },
    { stat: "fg3m", label: "Three-pointer made", points: 0.5 },
    { stat: "reb", label: "Rebound", points: 1.25 },
    { stat: "ast", label: "Assist", points: 1.5 },
    { stat: "stl", label: "Steal", points: 2 },
    { stat: "blk", label: "Block", points: 2 },
    { stat: "tov", label: "Turnover", points: -0.5 },
  ],
  bonuses: [
    { stat: "dd", label: "Double-double", min: 1, points: 1.5 },
    { stat: "td", label: "Triple-double", min: 1, points: 3 },
  ],
};

/** Double- and triple-doubles from points, rebounds, assists, steals and blocks. */
function basketballDerive(s: Record<string, number>): Record<string, number> {
  const tens = ["pts", "reb", "ast", "stl", "blk"].filter((k) => (s[k] ?? 0) >= 10).length;
  return { ...s, dd: tens >= 2 ? 1 : 0, td: tens >= 3 ? 1 : 0 };
}

// ---------------------------------------------------------------- sports

export const SPORTS: Record<SportId, SportDef> = {
  nfl: {
    id: "nfl",
    name: "NFL",
    unit: "games",
    slateMode: "week",
    popularity: 2,
    phases: [
      { phase: "preseason", from: "08-06", to: "09-09" },
      { phase: "regular", from: "09-10", to: "01-11" },
      { phase: "playoffs", from: "01-12", to: "02-15" },
    ],
    events: [
      { name: "Thanksgiving games", weight: 1, from: "11-22", to: "11-28", exact: { "2026": ["2026-11-26", "2026-11-26"], "2027": ["2027-11-25", "2027-11-25"] } },
      { name: "Wild Card weekend", weight: 1, from: "01-15", to: "01-19", exact: { "2027": ["2027-01-16", "2027-01-18"] } },
      { name: "the conference championships", weight: 1.2, from: "01-25", to: "02-01", exact: { "2027": ["2027-01-31", "2027-01-31"] } },
      { name: "the Super Bowl", weight: 2.5, from: "02-07", to: "02-15", exact: { "2027": ["2027-02-14", "2027-02-14"], "2028": ["2028-02-13", "2028-02-13"] } },
    ],
    week: [
      { weekday: 4, time: "20:15", count: 1 },
      { weekday: 0, time: "13:00", count: 8 },
      { weekday: 0, time: "16:15", count: 4 },
      { weekday: 0, time: "20:20", count: 1 },
      { weekday: 1, time: "20:15", count: 1 },
    ],
    density: 1,
    eventDays: 1,
    fantasy: {
      groups: { QB: "QB", RB: "RB", FB: "RB", WR: "WR", TE: "TE", DST: "DST" },
      groupLabels: { QB: "Quarterback", RB: "Running back", WR: "Wide receiver", TE: "Tight end", DST: "Defense / special teams" },
      roster: [
        { id: "QB", label: "QB", eligible: ["QB"], count: 1 },
        { id: "RB", label: "RB", eligible: ["RB"], count: 2 },
        { id: "WR", label: "WR", eligible: ["WR"], count: 3 },
        { id: "TE", label: "TE", eligible: ["TE"], count: 1 },
        { id: "FLEX", label: "Flex", eligible: ["RB", "WR", "TE"], count: 1 },
        { id: "DST", label: "D/ST", eligible: ["DST"], count: 1 },
      ],
      cap: 100,
      priceRange: { QB: [6, 20], RB: [4, 20], WR: [4, 19], TE: [3, 14], DST: [3, 8] },
      scoring: NFL_SCORING,
    },
  },
  ncaaf: {
    id: "ncaaf",
    name: "College football",
    unit: "games",
    slateMode: "week",
    popularity: 1.2,
    phases: [
      { phase: "regular", from: "08-24", to: "11-30" },
      // Conference championships, Army-Navy, the bowls and the playoff.
      { phase: "playoffs", from: "12-01", to: "01-21" },
    ],
    events: [
      { name: "rivalry week", weight: 0.8, from: "11-24", to: "11-30" },
      { name: "the conference championships", weight: 1.2, from: "12-01", to: "12-07" },
      { name: "the playoff semifinals", weight: 1, from: "01-07", to: "01-11" },
      { name: "the national championship", weight: 1.2, from: "01-15", to: "01-21" },
    ],
    week: [...every("12:00", 12, [6]), ...every("15:30", 12, [6]), ...every("19:30", 10, [6]), ...every("22:30", 3, [6]), ...every("19:30", 2, [4, 5])],
    density: 1,
    eventDays: 1,
  },
  nba: {
    id: "nba",
    name: "NBA",
    unit: "games",
    slateMode: "day",
    popularity: 1,
    phases: [
      { phase: "preseason", from: "10-01", to: "10-19" },
      { phase: "regular", from: "10-20", to: "04-12" },
      { phase: "playoffs", from: "04-13", to: "06-22" },
    ],
    events: [
      { name: "Christmas Day games", weight: 0.8, from: "12-25", to: "12-25" },
      { name: "the NBA Cup final", weight: 0.4, from: "12-14", to: "12-18" },
      { name: "the playoffs' opening weekend", weight: 0.8, from: "04-17", to: "04-20" },
      { name: "the NBA Finals", weight: 1.5, from: "06-02", to: "06-21" },
    ],
    week: [...every("19:00", 3, [1, 2, 3, 4, 5, 6]), ...every("19:30", 2, [1, 2, 3, 4, 5, 6]), ...every("22:00", 2, [1, 2, 3, 4, 5, 6]), ...every("15:30", 2, [0]), ...every("18:00", 3, [0])],
    density: 1,
    eventDays: 1,
    fantasy: {
      groups: { PG: "G", SG: "G", G: "G", SF: "F", PF: "F", F: "F", C: "C" },
      groupLabels: { G: "Guard", F: "Forward", C: "Center" },
      roster: [
        { id: "G", label: "G", eligible: ["G"], count: 2 },
        { id: "F", label: "F", eligible: ["F"], count: 2 },
        { id: "C", label: "C", eligible: ["C"], count: 1 },
        { id: "UTIL", label: "Util", eligible: ["G", "F", "C"], count: 2 },
      ],
      cap: 100,
      priceRange: { G: [4, 22], F: [4, 22], C: [4, 21] },
      scoring: NBA_SCORING,
      derive: basketballDerive,
    },
  },
  ncaab: {
    id: "ncaab",
    name: "College basketball",
    unit: "games",
    slateMode: "day",
    popularity: 0.9,
    phases: [
      { phase: "regular", from: "11-02", to: "03-15" },
      { phase: "playoffs", from: "03-16", to: "04-07" },
    ],
    events: [
      { name: "the conference tournaments", weight: 0.8, from: "03-03", to: "03-15" },
      { name: "March Madness", weight: 2.5, from: "03-16", to: "04-07" },
    ],
    week: [...every("19:00", 8, [1, 2, 3, 4, 5]), ...every("21:00", 6, [1, 2, 3, 4, 5]), ...every("12:00", 10, [6]), ...every("14:00", 10, [6]), ...every("16:00", 10, [6]), ...every("13:00", 5, [0])],
    density: 1,
    eventDays: 1,
  },
  wnba: {
    id: "wnba",
    name: "WNBA",
    unit: "games",
    slateMode: "day",
    popularity: 0.5,
    phases: [
      { phase: "preseason", from: "05-01", to: "05-13" },
      { phase: "regular", from: "05-14", to: "09-14" },
      { phase: "playoffs", from: "09-15", to: "10-20" },
    ],
    events: [
      { name: "the All-Star Game", weight: 0.4, from: "07-17", to: "07-21" },
      { name: "the WNBA Finals", weight: 1, from: "10-05", to: "10-20" },
    ],
    week: [...every("19:30", 2, [0, 2, 3, 4, 5, 6]), ...every("22:00", 1, [0, 2, 4, 5, 6])],
    density: 1,
    eventDays: 1,
  },
  mlb: {
    id: "mlb",
    name: "MLB",
    unit: "games",
    slateMode: "day",
    popularity: 0.85,
    phases: [
      { phase: "preseason", from: "02-20", to: "03-24" },
      { phase: "regular", from: "03-25", to: "09-28" },
      { phase: "playoffs", from: "09-29", to: "11-04" },
    ],
    events: [
      { name: "Opening Day", weight: 0.8, from: "03-25", to: "03-28" },
      { name: "the All-Star Game", weight: 0.4, from: "07-12", to: "07-16" },
      { name: "the World Series", weight: 1.6, from: "10-22", to: "11-04" },
    ],
    week: [...every("13:05", 3, [0, 3, 4, 6]), ...every("19:05", 8, [1, 2, 3, 4, 5, 6]), ...every("22:10", 4, [1, 2, 3, 4, 5, 6]), ...every("16:05", 6, [0])],
    density: 1,
    eventDays: 1,
  },
  nhl: {
    id: "nhl",
    name: "NHL",
    unit: "games",
    slateMode: "day",
    popularity: 0.8,
    phases: [
      { phase: "preseason", from: "09-20", to: "10-06" },
      { phase: "regular", from: "10-07", to: "04-16" },
      { phase: "playoffs", from: "04-17", to: "06-22" },
    ],
    events: [
      { name: "the Winter Classic", weight: 0.6, from: "01-01", to: "01-02" },
      { name: "the playoffs' first round", weight: 0.6, from: "04-17", to: "04-24" },
      { name: "the Stanley Cup Final", weight: 1.5, from: "06-01", to: "06-22" },
    ],
    week: [...every("19:00", 6, [2, 4, 6]), ...every("22:00", 3, [2, 4, 6]), ...every("19:00", 3, [0, 1, 3, 5]), ...every("21:30", 1, [0, 1, 3, 5])],
    density: 1,
    eventDays: 1,
  },
  epl: {
    id: "epl",
    name: "Premier League",
    unit: "matches",
    slateMode: "week",
    popularity: 0.55,
    phases: [{ phase: "regular", from: "08-15", to: "05-25" }],
    events: [
      { name: "Boxing Day", weight: 0.6, from: "12-26", to: "12-27" },
      { name: "the final day", weight: 0.6, from: "05-17", to: "05-25" },
    ],
    week: [...every("07:30", 1, [6]), ...every("10:00", 5, [6]), ...every("12:30", 1, [6]), ...every("09:00", 2, [0]), ...every("11:30", 1, [0])],
    density: 0.85,
    eventDays: 1,
  },
  mls: {
    id: "mls",
    name: "MLS",
    unit: "matches",
    slateMode: "week",
    popularity: 0.45,
    phases: [
      { phase: "preseason", from: "01-20", to: "02-20" },
      { phase: "regular", from: "02-21", to: "10-20" },
      { phase: "playoffs", from: "10-21", to: "12-08" },
    ],
    events: [{ name: "MLS Cup", weight: 0.8, from: "12-01", to: "12-08" }],
    week: [...every("19:30", 10, [6]), ...every("22:30", 3, [6]), ...every("19:30", 2, [3])],
    density: 0.9,
    eventDays: 1,
  },
  ucl: {
    id: "ucl",
    name: "Champions League",
    unit: "matches",
    slateMode: "week",
    popularity: 0.5,
    phases: [
      { phase: "regular", from: "09-15", to: "01-29" },
      { phase: "playoffs", from: "02-10", to: "06-01" },
    ],
    events: [
      { name: "the quarterfinals", weight: 0.6, from: "04-05", to: "04-16" },
      { name: "the semifinals", weight: 0.8, from: "04-26", to: "05-07" },
      { name: "the final", weight: 1.2, from: "05-25", to: "06-01" },
    ],
    week: [...every("12:45", 2, [2, 3]), ...every("15:00", 7, [2, 3])],
    density: 0.45,
    eventDays: 1,
  },
  pga: {
    id: "pga",
    name: "PGA Tour golf",
    unit: "tournaments",
    slateMode: "week",
    popularity: 0.5,
    phases: [
      { phase: "regular", from: "01-05", to: "08-04" },
      { phase: "playoffs", from: "08-05", to: "08-25" },
      // The fall events.
      { phase: "regular", from: "09-10", to: "11-22" },
    ],
    events: [
      { name: "the Masters", weight: 1.5, from: "04-06", to: "04-12" },
      { name: "the PGA Championship", weight: 1, from: "05-14", to: "05-24" },
      { name: "the U.S. Open", weight: 1, from: "06-11", to: "06-21" },
      { name: "the Open Championship", weight: 1, from: "07-14", to: "07-21" },
    ],
    // Tournaments run Thursday to Sunday; what counts is the afternoon TV window.
    week: [{ weekday: 4, time: "17:00", count: 1 }],
    density: 0.95,
    eventDays: 4,
  },
  nascar: {
    id: "nascar",
    name: "NASCAR Cup",
    unit: "races",
    slateMode: "week",
    popularity: 0.45,
    phases: [
      { phase: "preseason", from: "02-01", to: "02-10" },
      { phase: "regular", from: "02-11", to: "08-31" },
      { phase: "playoffs", from: "09-01", to: "11-10" },
    ],
    events: [
      { name: "the Daytona 500", weight: 1.5, from: "02-12", to: "02-18" },
      { name: "the championship race", weight: 0.8, from: "11-01", to: "11-10" },
    ],
    week: [{ weekday: 0, time: "15:00", count: 1 }],
    density: 0.9,
    eventDays: 1,
  },
};

export const sportName = (id: SportId) => SPORTS[id]?.name ?? id;

/** The sports contests can be run for in this version. */
export const playableSports = (): SportId[] => (Object.keys(SPORTS) as SportId[]).filter((id) => !!SPORTS[id].fantasy);

const md = (key: string) => key.slice(5);
const inSpan = (m: string, from: string, to: string) => (from <= to ? m >= from && m <= to : m >= from || m <= to);

/** The sport's phase on a venue day ("2026-12-06"). */
export function phaseOn(sport: SportId, key: string): SeasonPhase {
  const m = md(key);
  for (const p of SPORTS[sport].phases) if (inSpan(m, p.from, p.to)) return p.phase;
  return "offseason";
}

/** Big events touching the days from..to (inclusive day keys), with the days they span there. */
export function eventSpans(sport: SportId, from: string, to: string): { name: string; weight: number; start: string; end: string }[] {
  const out: { name: string; weight: number; start: string; end: string }[] = [];
  for (const e of SPORTS[sport].events) {
    // The year before too: a span that wraps past New Year starts in it.
    const years = [...new Set([String(Number(from.slice(0, 4)) - 1), from.slice(0, 4), to.slice(0, 4)])];
    for (const y of years) {
      const ex = e.exact?.[y];
      // Exact dates where known; else the pattern placed in this year (wrapping into the next).
      const start = ex ? ex[0] : `${y}-${e.from}`;
      const end = ex ? ex[1] : e.from <= e.to ? `${y}-${e.to}` : `${Number(y) + 1}-${e.to}`;
      if (start <= to && end >= from) {
        out.push({ name: e.name, weight: e.weight ?? 1, start, end });
        break;
      }
    }
  }
  return out;
}

export function eventsIn(sport: SportId, from: string, to: string): string[] {
  return eventSpans(sport, from, to).map((e) => e.name);
}

export const PHASE_WORDS: Record<SeasonPhase, string> = {
  preseason: "preseason",
  regular: "regular season",
  playoffs: "playoffs",
  offseason: "off-season",
};
