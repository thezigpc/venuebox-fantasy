// The data model, shared by the server and the pages. Sport-specific detail lives in the
// sport definitions (sports.ts) and the stats sources; nothing here names a sport.

export const SPORT_IDS = ["nfl", "ncaaf", "nba", "ncaab", "wnba", "mlb", "nhl", "epl", "mls", "ucl", "pga", "nascar"] as const;
export type SportId = (typeof SPORT_IDS)[number];
export const isSportId = (v: unknown): v is SportId => typeof v === "string" && (SPORT_IDS as readonly string[]).includes(v);

/** pre: not started; in: being played; post: over (final once `final`). */
export type GameState = "pre" | "in" | "post" | "postponed" | "canceled" | "delayed";

export interface TeamRef {
  id: string;
  abbr: string;
  name: string;
  /** "0076b6": a plain colour chip, never a logo. */
  color?: string;
}

export interface Game {
  id: string;
  sport: SportId;
  /** ISO start time (the current one: a moved game carries its new time). */
  start: string;
  state: GameState;
  /** The source says the result is final (stat corrections may still come). */
  final: boolean;
  home: TeamRef;
  away: TeamRef;
  homeScore?: number;
  awayScore?: number;
  /** "Q3 4:12", "Final", "Postponed". */
  detail?: string;
}

export type PlayerStatus = "active" | "questionable" | "doubtful" | "out" | "ir" | "suspended";

export interface Player {
  id: string;
  name: string;
  teamId: string;
  team: string;
  position: string;
  status: PlayerStatus;
  /** "Out (ankle)": shown as a warning. */
  injury?: string;
}

/** One player's raw numbers in one game, under the sport's own stat keys. */
export interface StatLine {
  playerId: string;
  name: string;
  teamId: string;
  team: string;
  stats: Record<string, number>;
}

export interface GameStats {
  gameId: string;
  sport: SportId;
  final: boolean;
  fetchedAt: string;
  lines: StatLine[];
  /** When the app first saw it final, and how many times it has checked again for corrections since. */
  finalAt?: string;
  rechecks?: number;
}

/** Points for each unit of a stat (0.04 per passing yard = 1 per 25). */
export interface ScoringRule {
  stat: string;
  label: string;
  points: number;
}

/** Points when a stat falls in a range (a 300-yard bonus, points-allowed tiers). */
export interface ScoringBonus {
  stat: string;
  label: string;
  min: number;
  max?: number;
  points: number;
}

export interface ScoringTable {
  rules: ScoringRule[];
  bonuses: ScoringBonus[];
}

export interface RosterSlot {
  id: string;
  label: string;
  /** Position groups that may fill it. */
  eligible: string[];
  count: number;
}

export type ContestFormat = "salary";
export type SlateMode = "week" | "day";
export type LockRule = "player" | "slate";
export type Tiebreak = { kind: "shared" } | { kind: "total" };
export type ContestStatus = "draft" | "live" | "ended";

export interface Slate {
  id: string;
  label: string;
  /** Venue-local day keys, inclusive: "2026-12-03".."2026-12-08". */
  from: string;
  to: string;
  gameIds: string[];
  /** Fixed once the slate's first game starts. */
  prices: Record<string, number>;
  pricedAt?: string;
  /** Staff nudges, kept across a recompute. */
  nudges: Record<string, number>;
  /** "Lineups locked" was announced. */
  lockAnnounced?: boolean;
  /** For the "total" tiebreak: the game whose total points patrons guess (the slate's last). */
  tiebreakGameId?: string;
  /** Handles of the slate's winners, kept once it's final (they outlive the entries). */
  winners?: string[];
}

export interface Payout {
  /** A slate's id, or "season". */
  scope: string;
  memberId: string;
  handle: string;
  place: number;
  paidAt?: string;
}

/** Venue points staff give (Settings); 0 is off. The box keeps the balances. */
export interface MemberPoints {
  /** Once per contest, when a round the patron had a lineup in is over. */
  played: number;
  /** Each round's winners (ties all get it). */
  roundWin: number;
  /** The contest's 1st, 2nd and 3rd places, given when staff confirm the winners. */
  places: [number, number, number];
}

export const NO_MEMBER_POINTS: MemberPoints = { played: 0, roundWin: 0, places: [0, 0, 0] };

/**
 * One gift of venue points. Its id says what for (contest, round or season, member), so the
 * same result never gives twice. "sending" is written before the box is asked; one found
 * after a restart becomes "unsure" and waits for staff, never sent again by itself.
 */
export interface Award {
  id: string;
  contestId: string;
  /** A slate's id, or "season". */
  scope: string;
  kind: "played" | "round" | "place";
  place?: number;
  /** "" once the contest's entries are deleted. */
  memberId: string;
  handle: string;
  points: number;
  /** What the member's points log says, e.g. "Sunday Football · Dec 1 - Dec 7 · 1st place". */
  note: string;
  status: "pending" | "sending" | "given" | "unsure" | "skipped" | "cancelled";
  /** The last reason it wasn't given. */
  error?: string;
  createdAt: string;
  givenAt?: string;
  tries: number;
}

export interface Contest {
  id: string;
  name: string;
  sport: SportId;
  format: ContestFormat;
  status: ContestStatus;
  /** Venue-local day keys, inclusive. */
  startDate: string;
  endDate: string;
  slateMode: SlateMode;
  roster: RosterSlot[];
  cap: number;
  scoring: ScoringTable;
  lockRule: LockRule;
  tiebreak: Tiebreak;
  prizes: string;
  slates: Slate[];
  payouts: Payout[];
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  /** Winners confirmed by staff (rewards hook called). */
  confirmedAt?: string;
  /** Handles of the season's winners, kept once it ends. */
  winners?: string[];
  /** When its entries were deleted (the venue's retention setting). */
  purgedAt?: string;
}

export interface LineupPick {
  slot: string;
  playerId: string;
}

export interface Lineup {
  picks: LineupPick[];
  updatedAt: string;
  /** The "total" tiebreak: the patron's guess of the tiebreak game's total points. */
  tiebreakGuess?: number;
}

export interface Entry {
  id: string;
  contestId: string;
  memberId: string;
  /** What the member was called when they entered (refreshed from the platform). */
  handle: string;
  hidden?: boolean;
  createdAt: string;
  lineups: Record<string, Lineup>;
}

export interface StandingRow {
  entryId: string;
  handle: string;
  place: number;
  points: number;
  /** Some of the points are from games still being played. */
  live: boolean;
  /** Places moved since the last snapshot (+ is up). */
  move?: number;
  tiebreakGuess?: number;
}

/** What the phone, the TV and the admin page get for one contest. */
export interface ContestView {
  id: string;
  name: string;
  sport: SportId;
  sportName: string;
  status: ContestStatus;
  startDate: string;
  endDate: string;
  prizes: string;
  cap: number;
  roster: RosterSlot[];
  lockRule: LockRule;
  tiebreak: Tiebreak;
  scoring: ScoringTable;
  /** The slate lineups are being set or played for now. */
  current?: SlateView;
  slates: { id: string; label: string; from: string; to: string; state: SlateState; winners: string[] }[];
  season: StandingRow[];
  entries: number;
  /** The venue points on offer, when staff set some and this box can give them. */
  memberPoints?: MemberPoints;
}

export type SlateState = "upcoming" | "open" | "live" | "final";

export interface SlateView {
  id: string;
  label: string;
  from: string;
  to: string;
  state: SlateState;
  /** ISO time of the first game (the whole lineup locks then with lockRule "slate"). */
  firstStart?: string;
  standings: StandingRow[];
  tiebreakGame?: { id: string; label: string };
  games: Game[];
  /** The best athletes of the slate so far: "top players tonight". */
  topPlayers: { playerId: string; name: string; team: string; position: string; points: number }[];
}

export interface PoolPlayer extends Player {
  price: number;
  /** Fantasy points per game in recent games (what the price came from). */
  fppg: number;
  gameId?: string;
  /** "BUF @ KC Sun 1:00 PM". */
  matchup?: string;
  /** Their game has started: they can't be added or dropped (lockRule "player"). */
  locked: boolean;
  /** Group used for slot eligibility ("RB", "G"…). */
  group: string;
}

export interface MyEntryView {
  entryId: string;
  handle: string;
  lineup?: Lineup;
  /** Points per pick for the current slate. */
  picks: { slot: string; playerId: string; name: string; team: string; position: string; price: number; points: number; live: boolean; locked: boolean; warning?: string }[];
  total: number;
  place?: number;
  seasonPlace?: number;
  seasonPoints?: number;
  /** Venue points this entry earned (given or on the way). */
  awards: { points: number; note: string; given: boolean }[];
}

export interface Patron {
  memberId: string;
  handle: string;
  checkedInRecently: boolean;
  /** Their last check-in (ISO), from SDK 0.24.0 boxes; absent when they never checked in, or on an older box. */
  lastVisitAt?: string;
  /** The pretend member picker (local work only). */
  dev?: boolean;
}

export interface MeView {
  patron: Patron | null;
  /** Where to send someone who isn't signed in; absent when nobody can sign in here. */
  signInUrl?: string;
  /** Lineups need a recent check-in (venue setting). */
  checkInRequired: boolean;
  /** How recent: within this many hours, or 0 for "today". */
  checkInHours: number;
  /** Whether this patron meets the check-in rule right now (true when there's no rule). */
  checkInOk: boolean;
  devPicker: boolean;
}

export interface OpenHours {
  /** Sunday = 0. "HH:MM"; a close earlier than the open runs past midnight. Empty: closed. */
  days: { open: string; close: string }[];
}

export interface Recommendation {
  sport: SportId;
  sportName: string;
  score: number;
  phase: SeasonPhase;
  games: number;
  openHourGames: number;
  gameDays: number;
  events: string[];
  /** "NFL: playoffs, 6 games over 2 weekends, 4 during open hours". */
  reason: string;
  /** Contests can be run for it in this version. */
  playable: boolean;
  /** Counts from the live schedule, or estimated from the sport's calendar. */
  basis: "schedule" | "calendar";
}

export type SeasonPhase = "preseason" | "regular" | "playoffs" | "offseason";

export interface SourceHealth {
  sport: SportId;
  source: string;
  lastOk?: string;
  lastError?: string;
  lastErrorAt?: string;
  errors: number;
  /** Polling: "live" (games on), "idle" (hourly), "off" (no contest). */
  mode: "live" | "idle" | "off";
  nextAt?: string;
}
