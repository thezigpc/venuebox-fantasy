// Contests: slates, prices, lineups, locks, scoring and standings. Everything here goes
// through a SportProvider, so no sport is named. Points are never stored: every total is
// recomputed from the raw stat lines in the cache, so a stat correction fixes itself.
//
// Nothing starts by itself: staff create a contest (a draft) and start it. A live contest
// ends by itself once its last day is over and its last slate is final, and staff then
// confirm the winners, queue venue points (the awards ledger; awards.ts sends them) and mark
// prizes handed out.

import { randomBytes } from "node:crypto";
import type { Logger } from "@bargames/gamekit/server";
import {
  addDays,
  checkLineup,
  daysBetween,
  dayKey,
  dayRange,
  generatePrices,
  isDayKey,
  isScoringTable,
  rank,
  recentAverage,
  round2,
  shortDay,
  shortTime,
  SPORTS,
  weekdayOf,
  type Contest,
  type ContestView,
  type Entry,
  type Game,
  type LineupPick,
  type LockRule,
  type MyEntryView,
  type Patron,
  type Award,
  ordinal,
  checkedInWithin,
  checkInWords,
  type Player,
  type PoolPlayer,
  type ScoringTable,
  type Slate,
  type SlateMode,
  type SlateState,
  type SlateView,
  type SportId,
  type StandingRow,
  type StatLine,
  type Tiebreak,
} from "@fantasy/shared";
import type { SportProvider } from "./sports/provider.js";
import type { Store } from "./store.js";

export class LeagueError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type FantasyEvent = "x-fantasy-contest-started" | "x-fantasy-lineups-locked" | "x-fantasy-leader-changed" | "x-fantasy-contest-ended";

export interface LeagueOptions {
  store: Store;
  provider: (sport: SportId) => SportProvider;
  now?: () => number;
  tz: () => string;
  /** Contest names and handles only: never a member id or contact. */
  emit: (type: FantasyEvent, data: Record<string, unknown>) => void;
  /** Can this box give venue points at all (not "may it now": that's the venue's switch)? */
  pointsPossible: () => boolean;
  log: Logger;
  /** Has the source answered for these venue days (so an empty day really has no games)? */
  scheduleKnown: (sport: SportId, from: string, to: string) => boolean;
  /** Every stored game's stat lines for a sport, newest game first (for prices). */
  history: (sport: SportId) => { final: boolean; lines: StatLine[] }[];
}

export interface ContestInput {
  name?: unknown;
  sport?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  slateMode?: unknown;
  lockRule?: unknown;
  tiebreak?: unknown;
  prizes?: unknown;
  cap?: unknown;
  scoring?: unknown;
}

const newId = (prefix: string) => `${prefix}${randomBytes(6).toString("hex")}`;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
const BLOCKED_STATUS = new Set(["ir", "suspended"]);
const MOVER_WINDOW_MS = 60 * 60_000;
const MOVER_SNAP_MS = 15 * 60_000;

/** A masked name for an entry whose handle staff hid. */
const maskedHandle = (e: Entry) => `Player ${e.id.slice(-3).toUpperCase()}`;
export const shownHandle = (e: Entry) => (e.hidden ? maskedHandle(e) : e.handle);

export class League {
  private readonly now: () => number;
  /** Movers: snapshots of each contest's season places. */
  private readonly moverSnaps = new Map<string, { at: number; places: Map<string, number> }[]>();
  private readonly leaders = new Map<string, string>();
  /** New stat lines arrived: prices read the history again. */
  invalidate(): void {
    this.fppgCache.clear();
  }

  /** fppg per sport, recomputed at most once a minute. */
  private readonly fppgCache = new Map<string, { at: number; byPlayer: Map<string, number> }>();

  constructor(private readonly o: LeagueOptions) {
    this.now = o.now ?? Date.now;
  }

  private get store() {
    return this.o.store;
  }

  today(): string {
    return dayKey(this.now(), this.o.tz());
  }

  contest(id: string): Contest {
    const c = this.store.contests.find((x) => x.id === id);
    if (!c) throw new LeagueError("There's no such contest.", 404);
    return c;
  }

  /** Game ids live and recent contests still need (the cache never trims them). */
  neededGames(): Set<string> {
    const out = new Set<string>();
    for (const c of this.store.contests) if (c.status !== "ended" || !c.purgedAt) for (const s of c.slates) for (const g of s.gameIds) out.add(g);
    return out;
  }

  /**
   * Sports with a live contest (the poller only polls these), with the days they need: from
   * the first day of the earliest slate that isn't final (a Thursday game in a week still being
   * played must be seen to finish), or yesterday, to the contest's last day.
   */
  activeSports(): Map<SportId, { from: string; to: string }> {
    const out = new Map<SportId, { from: string; to: string }>();
    const today = this.today();
    for (const c of this.store.contests) {
      if (c.status !== "live") continue;
      const open = this.currentSlate(c);
      let from = addDays(today, -1);
      if (open && open.from < from) from = open.from;
      if (from < c.startDate) from = c.startDate;
      const prev = out.get(c.sport);
      out.set(c.sport, { from: prev && prev.from < from ? prev.from : from, to: prev && prev.to > c.endDate ? prev.to : c.endDate });
    }
    return out;
  }

  // ---------------------------------------------------------------- creating and editing

  defaults(sport: SportId): Pick<Contest, "roster" | "cap" | "scoring" | "slateMode"> {
    const p = this.o.provider(sport);
    if (!p.rules) throw new LeagueError(`Contests for ${p.def.name} come in a later version.`);
    return { roster: p.rules.roster, cap: p.rules.cap, scoring: structuredClone(p.rules.scoring), slateMode: p.def.slateMode };
  }

  create(input: ContestInput): Contest {
    const sport = input.sport as SportId;
    if (!(sport in SPORTS)) throw new LeagueError("Pick a sport.");
    const d = this.defaults(sport);
    const today = this.today();
    const c: Contest = {
      id: newId("c"),
      name: text(input.name, 60) || `${SPORTS[sport].name} league`,
      sport,
      format: "salary",
      status: "draft",
      startDate: today,
      endDate: addDays(today, 27),
      slateMode: d.slateMode,
      roster: d.roster,
      cap: d.cap,
      scoring: d.scoring,
      lockRule: "player",
      tiebreak: { kind: "shared" },
      prizes: "",
      slates: [],
      payouts: [],
      createdAt: new Date(this.now()).toISOString(),
    };
    this.apply(c, input);
    this.store.contests.push(c);
    return c;
  }

  /** Applies an edit; what may change depends on the contest's status. */
  apply(c: Contest, p: ContestInput): void {
    const draft = c.status === "draft";
    if (p.name !== undefined) {
      const n = text(p.name, 60);
      if (!n) throw new LeagueError("Give the contest a name.");
      c.name = n;
    }
    if (p.prizes !== undefined) c.prizes = text(p.prizes, 500);
    if (c.status === "ended") {
      if (p.startDate !== undefined || p.endDate !== undefined || p.scoring !== undefined || p.cap !== undefined) throw new LeagueError("A finished contest can only be renamed or have its prizes changed.");
      return;
    }
    if (p.startDate !== undefined) {
      if (!draft) throw new LeagueError("A started contest keeps its start date.");
      if (!isDayKey(p.startDate)) throw new LeagueError("Pick a start date.");
      c.startDate = p.startDate;
    }
    if (p.endDate !== undefined) {
      if (!isDayKey(p.endDate)) throw new LeagueError("Pick an end date.");
      if (!draft && p.endDate < this.today()) throw new LeagueError("A running contest can't end in the past. End it now instead.");
      c.endDate = p.endDate;
    }
    if (c.endDate < c.startDate) throw new LeagueError("The contest ends before it starts.");
    if (daysBetween(c.startDate, c.endDate) > 200) throw new LeagueError("A contest can run for up to 200 days.");
    if (p.slateMode !== undefined) {
      if (!draft) throw new LeagueError("A started contest keeps its slates.");
      if (p.slateMode !== "week" && p.slateMode !== "day") throw new LeagueError("Slates are weekly or daily.");
      c.slateMode = p.slateMode as SlateMode;
    }
    if (p.lockRule !== undefined) {
      if (!draft) throw new LeagueError("A started contest keeps its lock rule.");
      if (p.lockRule !== "player" && p.lockRule !== "slate") throw new LeagueError("Unknown lock rule.");
      c.lockRule = p.lockRule as LockRule;
    }
    if (p.tiebreak !== undefined) {
      if (!draft) throw new LeagueError("A started contest keeps its tiebreak.");
      const k = (p.tiebreak as Tiebreak | null)?.kind;
      if (k !== "shared" && k !== "total") throw new LeagueError("Unknown tiebreak.");
      c.tiebreak = { kind: k };
    }
    if (p.cap !== undefined) {
      if (!draft) throw new LeagueError("A started contest keeps its cap.");
      const n = Number(p.cap);
      if (!Number.isInteger(n) || n < 20 || n > 1000) throw new LeagueError("The cap is a whole number from 20 to 1000.");
      c.cap = n;
    }
    if (p.scoring !== undefined) c.scoring = this.checkScoring(c.sport, p.scoring);
  }

  /** A scoring table may change its points, never its stats (those come from the source). */
  private checkScoring(sport: SportId, v: unknown): ScoringTable {
    const def = this.o.provider(sport).defaultScoring;
    if (!def || !isScoringTable(v)) throw new LeagueError("That scoring table isn't valid.");
    const ok = (n: number) => Number.isFinite(n) && Math.abs(n) <= 100;
    if (v.rules.length !== def.rules.length || v.bonuses.length !== def.bonuses.length) throw new LeagueError("The scoring table's lines can be changed, not added or removed.");
    const rules = def.rules.map((r, i) => {
      const n = v.rules[i]!;
      if (n.stat !== r.stat || !ok(n.points)) throw new LeagueError(`Points for "${r.label}" must be between -100 and 100.`);
      return { ...r, points: round2(n.points) };
    });
    const bonuses = def.bonuses.map((b, i) => {
      const n = v.bonuses[i]!;
      if (n.stat !== b.stat || n.min !== b.min || n.max !== b.max || !ok(n.points)) throw new LeagueError(`Points for "${b.label}" must be between -100 and 100.`);
      return { ...b, points: round2(n.points) };
    });
    return { rules, bonuses };
  }

  update(id: string, p: ContestInput): Contest {
    const c = this.contest(id);
    const copy = structuredClone(c);
    this.apply(copy, p);
    const endMoved = copy.endDate !== c.endDate;
    Object.assign(c, copy);
    if (c.status === "live") {
      if (endMoved) this.reslate(c);
      this.syncSlates(c);
    }
    return c;
  }

  /**
   * A running contest got a new end date. The date blocks are made again; a slate that already
   * exists (same first day) keeps its prices and lineups and takes the block's new last day,
   * unless it has started. Old slates past the new end go, unless they've started.
   */
  private reslate(c: Contest): void {
    const hasStarted = (s: Slate) => this.games(c, s).some((g) => this.started(g));
    const byId = new Map(c.slates.map((s) => [s.id, s]));
    const next: Slate[] = [];
    for (const b of this.slateBlocks(c)) {
      const old = byId.get(b.id);
      byId.delete(b.id);
      if (!old) next.push(b);
      else {
        if (!hasStarted(old)) Object.assign(old, { to: b.to, label: b.label });
        next.push(old);
      }
    }
    for (const old of byId.values()) if (hasStarted(old) || old.winners) next.push(old);
    c.slates = next.sort((a, b) => a.from.localeCompare(b.from));
  }

  remove(id: string): void {
    const c = this.contest(id);
    if (c.status === "live") throw new LeagueError("End the contest before deleting it.", 409);
    this.store.contests = this.store.contests.filter((x) => x.id !== id);
    this.store.entries = this.store.entries.filter((e) => e.contestId !== id);
  }

  start(id: string): Contest {
    const c = this.contest(id);
    if (c.status !== "draft") throw new LeagueError("That contest has already started.", 409);
    if (c.endDate < this.today()) throw new LeagueError("That contest's dates are in the past.");
    c.status = "live";
    c.startedAt = new Date(this.now()).toISOString();
    c.slates = this.slateBlocks(c);
    this.syncSlates(c);
    this.o.emit("x-fantasy-contest-started", { contest: c.name, sport: SPORTS[c.sport].name });
    this.o.log.info("contest", "started", { contestId: c.id, sport: c.sport, slates: c.slates.length });
    return c;
  }

  end(id: string): Contest {
    const c = this.contest(id);
    if (c.status !== "live") throw new LeagueError("Only a running contest can be ended.", 409);
    // Bring it up to date first (that may already finish it, when its last day is over).
    this.syncSlates(c);
    if (c.status === "live") this.finish(c);
    return c;
  }

  /** Called with the contest's slates already in sync. */
  private finish(c: Contest): void {
    c.status = "ended";
    c.endedAt = new Date(this.now()).toISOString();
    const season = this.seasonRows(c);
    const top = season.filter((r) => r.place === 1 && r.points > 0);
    c.winners = top.map((r) => r.handle);
    for (const r of top) {
      const e = this.store.entries.find((x) => x.id === r.entryId);
      if (e && !c.payouts.some((p) => p.scope === "season" && p.memberId === e.memberId)) c.payouts.push({ scope: "season", memberId: e.memberId, handle: shownHandle(e), place: 1 });
    }
    this.o.emit("x-fantasy-contest-ended", { contest: c.name, winners: c.winners });
    this.o.log.info("contest", "ended", { contestId: c.id, entries: this.entriesOf(c).length });
  }

  // ---------------------------------------------------------------- slates

  /** The contest's slates as date blocks: each day, or Tuesday-to-Monday weeks. */
  slateBlocks(c: Contest): Slate[] {
    const out: Slate[] = [];
    const mk = (from: string, to: string): Slate => ({
      id: `s${from.replace(/-/g, "")}`,
      label: from === to ? `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][weekdayOf(from)]} ${shortDay(from)}` : `${shortDay(from)} - ${shortDay(to)}`,
      from,
      to,
      gameIds: [],
      prices: {},
      nudges: {},
    });
    if (c.slateMode === "day") {
      for (const d of dayRange(c.startDate, c.endDate)) out.push(mk(d, d));
      return out;
    }
    let from = c.startDate;
    while (from <= c.endDate) {
      // The week ends on the Monday on or after `from`.
      const toMonday = (1 - weekdayOf(from) + 7) % 7;
      let to = addDays(from, toMonday);
      if (to > c.endDate) to = c.endDate;
      out.push(mk(from, to));
      from = addDays(to, 1);
    }
    return out;
  }

  private games(c: Contest, s: Slate): Game[] {
    const p = this.o.provider(c.sport);
    const ids = new Set(s.gameIds);
    return p.schedule(s.from, s.to).filter((g) => ids.has(g.id));
  }

  started(g: Game): boolean {
    if (g.state === "in" || g.state === "post") return true;
    if (g.state === "pre") return Date.parse(g.start) <= this.now();
    return false;
  }

  private playable = (g: Game) => g.state !== "postponed" && g.state !== "canceled";

  slateState(c: Contest, s: Slate, current?: Slate): SlateState {
    const games = this.games(c, s);
    const played = games.filter(this.playable);
    const dayOver = this.today() > s.to;
    if (games.length && played.every((g) => g.final) && (played.length > 0 || dayOver)) return "final";
    if (!played.length && dayOver) return "final";
    if (played.some((g) => this.started(g))) return "live";
    return s === (current ?? this.currentSlate(c)) ? "open" : "upcoming";
  }

  /** The slate being set or played now: the first one that isn't final. */
  currentSlate(c: Contest): Slate | undefined {
    for (const s of c.slates) {
      const games = this.games(c, s).filter(this.playable);
      const final = (games.length > 0 && games.every((g) => g.final)) || (!games.length && this.today() > s.to);
      if (!final) return s;
    }
    return undefined;
  }

  firstStart(c: Contest, s: Slate): string | undefined {
    return this.games(c, s).filter(this.playable).map((g) => g.start).sort()[0];
  }

  /**
   * Brings a live contest's slates up to date with the schedule: their games (a game moved
   * into or out of a slate's days follows), prices for the slate about to be played, lock and
   * final announcements, winners, and the season's end.
   */
  syncSlates(c: Contest): void {
    if (c.status === "draft") return;
    const p = this.o.provider(c.sport);
    const hasLineups = (s: Slate) => this.entriesOf(c).some((e) => e.lineups[s.id]);
    for (const s of c.slates) {
      const state = s.winners ? "final" : undefined;
      if (state) continue;
      const games = p.schedule(s.from, s.to).filter((g) => g.state !== "canceled");
      // Once a slate has started, a game can't leave it (a lineup may already count on it).
      const started = this.games(c, s).some((g) => this.started(g));
      const keep = started ? new Set(s.gameIds) : new Set<string>();
      s.gameIds = [...new Set([...games.map((g) => g.id), ...keep])];
      const sorted = this.games(c, s).filter(this.playable).sort((a, b) => b.start.localeCompare(a.start));
      if (!started) s.tiebreakGameId = sorted[0]?.id;
    }
    // Days the source has answered for that have no games: drop those slates (none with lineups).
    c.slates = c.slates.filter((s) => s.gameIds.length || hasLineups(s) || !this.scheduleKnown(c, s) || s.winners);
    const current = this.currentSlate(c);
    if (current && c.status === "live") this.priceSlate(c, current, false);
    for (const s of c.slates) {
      const state = this.slateState(c, s, current);
      if ((state === "live" || state === "final") && !s.lockAnnounced) {
        s.lockAnnounced = true;
        if (c.status === "live") this.o.emit("x-fantasy-lineups-locked", { contest: c.name, slate: s.label, rule: c.lockRule === "slate" ? "whole lineup" : "as games start" });
      }
      if (state === "final" && !s.winners) {
        const rows = this.slateRows(c, s);
        const top = rows.filter((r) => r.place === 1 && r.points > 0);
        s.winners = top.map((r) => r.handle);
        for (const r of top) {
          const e = this.store.entries.find((x) => x.id === r.entryId);
          if (e && !c.payouts.some((x) => x.scope === s.id && x.memberId === e.memberId)) c.payouts.push({ scope: s.id, memberId: e.memberId, handle: shownHandle(e), place: 1 });
        }
        // Venue points: playing (once per contest) and the round's winners.
        const mp = this.store.settings.memberPoints;
        for (const e of this.entriesOf(c)) if (e.lineups[s.id]?.picks.length) this.queueAward(c, e, "played", "contest", mp.played, `${c.name} · played`);
        for (const r of top) {
          const e = this.store.entries.find((x) => x.id === r.entryId);
          if (e) this.queueAward(c, e, "round", s.id, mp.roundWin, `${c.name} · ${s.label} · 1st place`, 1);
        }
      }
    }
    if (c.status === "live") {
      this.checkLeader(c);
      if (this.today() > c.endDate && !this.currentSlate(c)) this.finish(c);
    }
  }

  private scheduleKnown(c: Contest, s: Slate): boolean {
    return this.o.scheduleKnown(c.sport, s.from, s.to);
  }

  private checkLeader(c: Contest): void {
    const rows = this.seasonRows(c);
    const top = rows.filter((r) => r.place === 1 && r.points > 0);
    const key = top.length === 1 ? top[0]!.entryId : "";
    const prev = this.leaders.get(c.id);
    this.leaders.set(c.id, key);
    if (prev !== undefined && key && prev !== key) this.o.emit("x-fantasy-leader-changed", { contest: c.name, leader: top[0]!.handle });
  }

  // ---------------------------------------------------------------- players and prices

  /** Recent fantasy points per game under this contest's scoring. */
  private fppg(c: Contest): Map<string, number> {
    const key = `${c.id}`;
    const hit = this.fppgCache.get(key);
    if (hit && this.now() - hit.at < 60_000) return hit.byPlayer;
    const p = this.o.provider(c.sport);
    const points = new Map<string, number[]>();
    for (const s of this.o.history(c.sport)) {
      if (!s.final) continue;
      for (const line of s.lines) {
        let arr = points.get(line.playerId);
        if (!arr) points.set(line.playerId, (arr = []));
        arr.push(p.score(line, c.scoring));
      }
    }
    const byPlayer = new Map<string, number>();
    for (const [id, pts] of points) byPlayer.set(id, recentAverage(pts) ?? 0);
    this.fppgCache.set(key, { at: this.now(), byPlayer });
    return byPlayer;
  }

  /** Who can be picked for a slate: players on teams with a game in it, minus injured reserve. */
  private slatePlayers(c: Contest, s: Slate): { player: Player; group: string; games: Game[] }[] {
    const p = this.o.provider(c.sport);
    const games = this.games(c, s);
    const byTeam = new Map<string, Game[]>();
    for (const g of games) for (const t of [g.home.id, g.away.id]) byTeam.set(t, [...(byTeam.get(t) ?? []), g]);
    const out: { player: Player; group: string; games: Game[] }[] = [];
    for (const pl of p.players()) {
      const group = p.group(pl.position);
      const tg = byTeam.get(pl.teamId);
      if (!group || !tg || BLOCKED_STATUS.has(pl.status)) continue;
      out.push({ player: pl, group, games: tg });
    }
    return out;
  }

  /**
   * Prices a slate. They follow the data (new box scores, rosters) until the first lineup is
   * saved for it; then they're fixed, except when staff recompute (`force`). Never once its
   * first game has started.
   */
  priceSlate(c: Contest, s: Slate, force: boolean): void {
    const started = this.games(c, s).some((g) => this.started(g));
    if (started) return;
    const taken = this.entriesOf(c).some((e) => e.lineups[s.id]);
    if (!force && s.pricedAt && taken) return;
    const rules = this.o.provider(c.sport).rules;
    if (!rules) return;
    const fp = this.fppg(c);
    const pool = this.slatePlayers(c, s);
    if (!pool.length) return;
    s.prices = generatePrices(
      pool.map((x) => ({ playerId: x.player.id, group: x.group, fppg: fp.get(x.player.id) })),
      rules.priceRange,
      s.nudges,
    );
    s.pricedAt = new Date(this.now()).toISOString();
  }

  private price(c: Contest, s: Slate, playerId: string, group: string): number {
    return s.prices[playerId] ?? s.nudges[playerId] ?? this.o.provider(c.sport).rules?.priceRange[group]?.[0] ?? 1;
  }

  private matchup(g: Game, teamId: string): string {
    const home = g.home.id === teamId;
    return `${home ? g.home.abbr : g.away.abbr} ${home ? "vs" : "@"} ${home ? g.away.abbr : g.home.abbr} · ${shortTime(g.start, this.o.tz())}`;
  }

  pool(c: Contest, s = this.currentSlate(c)): PoolPlayer[] {
    if (!s) return [];
    const fp = this.fppg(c);
    const slateLocked = c.lockRule === "slate" && this.games(c, s).some((g) => this.started(g));
    return this.slatePlayers(c, s)
      .map(({ player, group, games }) => {
        const g = games[0]!;
        return {
          ...player,
          group,
          price: this.price(c, s, player.id, group),
          fppg: fp.get(player.id) ?? 0,
          gameId: g.id,
          matchup: this.matchup(g, player.teamId),
          locked: slateLocked || games.some((x) => this.started(x)),
        };
      })
      .sort((a, b) => b.price - a.price || b.fppg - a.fppg || a.name.localeCompare(b.name));
  }

  nudge(c: Contest, playerId: string, price: number | null): void {
    const s = this.currentSlate(c);
    if (!s || c.status !== "live") throw new LeagueError("There's no slate being set right now.", 409);
    if (this.games(c, s).some((g) => this.started(g))) throw new LeagueError("Prices are fixed once the slate's first game starts.", 409);
    if (price === null) delete s.nudges[playerId];
    else {
      if (!Number.isInteger(price) || price < 1 || price > c.cap) throw new LeagueError(`A price is a whole number from 1 to ${c.cap}.`);
      s.nudges[playerId] = price;
    }
    if (s.pricedAt) {
      if (price === null) {
        // Back to the generated price.
        this.priceSlate(c, s, true);
      } else s.prices[playerId] = price;
    }
  }

  recomputePrices(c: Contest): void {
    const s = this.currentSlate(c);
    if (!s || c.status !== "live") throw new LeagueError("There's no slate being set right now.", 409);
    if (this.games(c, s).some((g) => this.started(g))) throw new LeagueError("Prices are fixed once the slate's first game starts.", 409);
    this.fppgCache.delete(c.id);
    this.priceSlate(c, s, true);
  }

  // ---------------------------------------------------------------- entries and lineups

  entriesOf(c: Contest): Entry[] {
    return this.store.entries.filter((e) => e.contestId === c.id);
  }

  entryFor(c: Contest, memberId: string): Entry | undefined {
    return this.store.entries.find((e) => e.contestId === c.id && e.memberId === memberId);
  }

  /** Whether a patron meets the venue's check-in rule now (true when there's no rule). */
  checkInOk(patron: Patron): boolean {
    const s = this.store.settings;
    return !s.checkInRequired || checkedInWithin(patron, s.checkInHours, this.now());
  }

  private mayChange(patron: Patron | null): Patron {
    if (!patron) throw new LeagueError("Sign in as a patron to play.", 401);
    if (!this.checkInOk(patron)) throw new LeagueError(`Check in at the bar ${checkInWords(this.store.settings.checkInHours)} to set your lineup.`, 403);
    return patron;
  }

  enter(c: Contest, patron: Patron | null): Entry {
    const who = this.mayChange(patron);
    if (c.status !== "live") throw new LeagueError("That contest isn't open for entries.", 409);
    const have = this.entryFor(c, who.memberId);
    if (have) return have;
    const e: Entry = { id: newId("e"), contestId: c.id, memberId: who.memberId, handle: who.handle, createdAt: new Date(this.now()).toISOString(), lineups: {} };
    this.store.entries.push(e);
    return e;
  }

  /** Keeps an entry's handle in step with what the platform calls the member now. */
  refreshHandle(e: Entry, handle: string): boolean {
    if (!handle || e.handle === handle) return false;
    e.handle = handle;
    return true;
  }

  saveLineup(c: Contest, patron: Patron | null, picks: LineupPick[], tiebreakGuess?: number): { entry: Entry; warnings: string[] } {
    const who = this.mayChange(patron);
    if (c.status !== "live") throw new LeagueError("That contest isn't running.", 409);
    const s = this.currentSlate(c);
    if (!s) throw new LeagueError("There's no slate to set a lineup for.", 409);
    const games = this.games(c, s);
    const anyStarted = games.some((g) => this.started(g));
    if (c.lockRule === "slate" && anyStarted) throw new LeagueError(`Lineups for ${s.label} are locked: the first game has started.`, 409);
    const entry = this.enter(c, who);
    const before = entry.lineups[s.id]?.picks ?? [];
    const pool = new Map(this.pool(c, s).map((p) => [p.id, p]));
    // Players already in the lineup stay pickable even if they've left the pool since (injury).
    const known = new Map<string, { id: string; group: string; price: number }>();
    for (const [id, p] of pool) known.set(id, { id, group: p.group, price: p.price });
    const allPlayers = new Map(this.o.provider(c.sport).players().map((p) => [p.id, p]));
    for (const b of before) {
      if (known.has(b.playerId)) continue;
      const pl = allPlayers.get(b.playerId);
      const group = pl ? this.o.provider(c.sport).group(pl.position) : undefined;
      if (group) known.set(b.playerId, { id: b.playerId, group, price: this.price(c, s, b.playerId, group) });
    }
    const lockedNow = (id: string) => {
      const pl = pool.get(id) ?? allPlayers.get(id);
      if (!pl) return false;
      return games.some((g) => (g.home.id === pl.teamId || g.away.id === pl.teamId) && this.started(g));
    };
    const clean: LineupPick[] = [];
    for (const raw of picks) {
      if (!raw || typeof raw.slot !== "string" || typeof raw.playerId !== "string") throw new LeagueError("That lineup isn't valid.");
      clean.push({ slot: raw.slot.slice(0, 20), playerId: raw.playerId.slice(0, 40) });
    }
    // A player whose game has started can't come in, go out, or change spot.
    for (const b of before) {
      if (!lockedNow(b.playerId)) continue;
      if (!clean.some((x) => x.playerId === b.playerId && x.slot === b.slot)) throw new LeagueError(`${allPlayers.get(b.playerId)?.name ?? "A player"}'s game has started: they stay where they are.`, 409);
    }
    for (const n of clean) {
      if (before.some((b) => b.playerId === n.playerId && b.slot === n.slot)) continue;
      if (lockedNow(n.playerId)) throw new LeagueError(`${allPlayers.get(n.playerId)?.name ?? "That player"}'s game has already started.`, 409);
    }
    const check = checkLineup(clean, c.roster, c.cap, known, true);
    if (!check.ok) throw new LeagueError(check.errors[0]!);
    let guess: number | undefined;
    if (c.tiebreak.kind === "total" && tiebreakGuess !== undefined && tiebreakGuess !== null) {
      const g = Number(tiebreakGuess);
      if (!Number.isInteger(g) || g < 0 || g > 999) throw new LeagueError("The tiebreak guess is a whole number of points.");
      const tbGame = games.find((x) => x.id === s.tiebreakGameId);
      if (tbGame && this.started(tbGame) && g !== entry.lineups[s.id]?.tiebreakGuess) throw new LeagueError("The tiebreak game has started: the guess is locked.", 409);
      guess = g;
    } else guess = entry.lineups[s.id]?.tiebreakGuess;
    entry.lineups[s.id] = { picks: clean, updatedAt: new Date(this.now()).toISOString(), ...(guess !== undefined ? { tiebreakGuess: guess } : {}) };
    const warnings: string[] = [];
    if (check.open) warnings.push(`${check.open} ${check.open === 1 ? "spot is" : "spots are"} still open.`);
    for (const n of clean) {
      const pl = pool.get(n.playerId);
      if (pl && pl.status !== "active") warnings.push(`${pl.name} is listed as ${pl.status}.`);
    }
    return { entry, warnings };
  }

  // ---------------------------------------------------------------- scoring and standings

  /**
   * A pick's points in a slate: their lines in the slate's games, from the stored stat lines.
   * Live while one of their games (found by the line, or by their team) is being played.
   */
  private pickPoints(c: Contest, s: Slate, playerId: string, teamId: string | undefined): { points: number; live: boolean } {
    const p = this.o.provider(c.sport);
    const games = this.games(c, s);
    let points = 0;
    let live = false;
    const stats = new Map(p.stats(games.map((g) => g.id)).map((st) => [st.gameId, st]));
    for (const g of games) {
      const line = stats.get(g.id)?.lines.find((l) => l.playerId === playerId);
      const theirs = !!line || (!!teamId && (g.home.id === teamId || g.away.id === teamId));
      if (!theirs) continue;
      if (line) points += p.score(line, c.scoring);
      if (!g.final && this.started(g)) live = true;
    }
    return { points: round2(points), live };
  }

  private teamOf(c: Contest): Map<string, string> {
    return new Map(this.o.provider(c.sport).players().map((x) => [x.id, x.teamId]));
  }

  private entryPoints(c: Contest, s: Slate, e: Entry, teams = this.teamOf(c)): { points: number; live: boolean } {
    const l = e.lineups[s.id];
    if (!l) return { points: 0, live: false };
    let points = 0;
    let live = false;
    for (const pick of l.picks) {
      const r = this.pickPoints(c, s, pick.playerId, teams.get(pick.playerId));
      points += r.points;
      live ||= r.live;
    }
    return { points: round2(points), live };
  }

  slateRows(c: Contest, s: Slate): StandingRow[] {
    const entries = this.entriesOf(c).filter((e) => e.lineups[s.id]?.picks.length);
    const teams = this.teamOf(c);
    const pts = new Map(entries.map((e) => [e.id, this.entryPoints(c, s, e, teams)]));
    const tb = c.tiebreak.kind === "total" ? this.games(c, s).find((g) => g.id === s.tiebreakGameId) : undefined;
    const actual = tb && tb.final && tb.homeScore !== undefined && tb.awayScore !== undefined ? tb.homeScore + tb.awayScore : undefined;
    return rank(entries, (e) => pts.get(e.id)!.points, { tiebreak: c.tiebreak, guess: (e) => e.lineups[s.id]?.tiebreakGuess, ...(actual !== undefined ? { actualTotal: actual } : {}) }).map(({ item: e, place }) => ({
      entryId: e.id,
      handle: shownHandle(e),
      place,
      points: pts.get(e.id)!.points,
      live: pts.get(e.id)!.live,
      ...(e.lineups[s.id]?.tiebreakGuess !== undefined ? { tiebreakGuess: e.lineups[s.id]!.tiebreakGuess } : {}),
    }));
  }

  /** Season standings: every slate added up. Ties share a place. */
  seasonRows(c: Contest): StandingRow[] {
    const entries = this.entriesOf(c).filter((e) => Object.keys(e.lineups).length);
    const totals = new Map<string, { points: number; live: boolean }>();
    const teams = this.teamOf(c);
    for (const e of entries) {
      let points = 0;
      let live = false;
      for (const s of c.slates) {
        if (!e.lineups[s.id]) continue;
        const r = this.entryPoints(c, s, e, teams);
        points += r.points;
        live ||= r.live;
      }
      totals.set(e.id, { points: round2(points), live });
    }
    const rows = rank(entries, (e) => totals.get(e.id)!.points).map(({ item: e, place }) => ({ entryId: e.id, handle: shownHandle(e), place, points: totals.get(e.id)!.points, live: totals.get(e.id)!.live }) as StandingRow);
    // Movers: against the oldest of the snapshots taken every 15 minutes over the last hour.
    const places = new Map(rows.map((r) => [r.entryId, r.place]));
    const snaps = this.moverSnaps.get(c.id) ?? [];
    const now = this.now();
    if (!snaps.length || now - snaps[snaps.length - 1]!.at >= MOVER_SNAP_MS) snaps.push({ at: now, places });
    while (snaps.length > 1 && now - snaps[0]!.at > MOVER_WINDOW_MS) snaps.shift();
    this.moverSnaps.set(c.id, snaps);
    const ref = snaps[0]!.places;
    for (const r of rows) {
      const was = ref.get(r.entryId);
      if (was !== undefined && was !== r.place) r.move = was - r.place;
    }
    return rows;
  }

  topPlayers(c: Contest, s: Slate, n = 5): SlateView["topPlayers"] {
    const p = this.o.provider(c.sport);
    const players = new Map(p.players().map((x) => [x.id, x]));
    const all: SlateView["topPlayers"] = [];
    for (const st of p.stats(s.gameIds)) for (const line of st.lines) all.push({ playerId: line.playerId, name: line.name, team: line.team, position: players.get(line.playerId)?.position ?? "", points: p.score(line, c.scoring) });
    return all.sort((a, b) => b.points - a.points).slice(0, n);
  }

  slateView(c: Contest, s: Slate, current?: Slate): SlateView {
    const games = this.games(c, s);
    const tb = games.find((g) => g.id === s.tiebreakGameId);
    const first = this.firstStart(c, s);
    return {
      id: s.id,
      label: s.label,
      from: s.from,
      to: s.to,
      state: this.slateState(c, s, current),
      ...(first ? { firstStart: first } : {}),
      standings: this.slateRows(c, s),
      ...(c.tiebreak.kind === "total" && tb ? { tiebreakGame: { id: tb.id, label: `${tb.away.abbr} @ ${tb.home.abbr} · ${shortTime(tb.start, this.o.tz())}` } } : {}),
      games,
      topPlayers: this.topPlayers(c, s),
    };
  }

  view(c: Contest): ContestView {
    const current = this.currentSlate(c);
    const shown = current ?? c.slates[c.slates.length - 1];
    return {
      id: c.id,
      name: c.name,
      sport: c.sport,
      sportName: SPORTS[c.sport].name,
      status: c.status,
      startDate: c.startDate,
      endDate: c.endDate,
      prizes: c.prizes,
      cap: c.cap,
      roster: c.roster,
      lockRule: c.lockRule,
      tiebreak: c.tiebreak,
      scoring: c.scoring,
      ...(shown && c.status !== "draft" ? { current: this.slateView(c, shown, current) } : {}),
      slates: c.slates.map((s) => ({ id: s.id, label: s.label, from: s.from, to: s.to, state: c.status === "draft" ? "upcoming" : this.slateState(c, s, current), winners: s.winners ?? [] })),
      season: c.status === "draft" ? [] : this.seasonRows(c),
      entries: this.entriesOf(c).length,
      ...(this.pointsOnOffer() ? { memberPoints: this.store.settings.memberPoints } : {}),
    };
  }

  private pointsOnOffer(): boolean {
    const mp = this.store.settings.memberPoints;
    return this.o.pointsPossible() && (mp.played > 0 || mp.roundWin > 0 || mp.places.some((n) => n > 0));
  }

  myEntry(c: Contest, memberId: string): MyEntryView | null {
    const e = this.entryFor(c, memberId);
    if (!e) return null;
    const s = this.currentSlate(c) ?? c.slates[c.slates.length - 1];
    const lineup = s ? e.lineups[s.id] : undefined;
    const p = this.o.provider(c.sport);
    const players = new Map(p.players().map((x) => [x.id, x]));
    const games = s ? this.games(c, s) : [];
    const picks: MyEntryView["picks"] = [];
    for (const pick of lineup?.picks ?? []) {
      const pl = players.get(pick.playerId);
      const group = pl ? p.group(pl.position) : undefined;
      const r = s ? this.pickPoints(c, s, pick.playerId, pl?.teamId) : { points: 0, live: false };
      const tg = pl ? games.filter((g) => g.home.id === pl.teamId || g.away.id === pl.teamId) : [];
      let warning: string | undefined;
      if (pl && !tg.length) warning = "No game in this slate (bye).";
      else if (tg.length && tg.every((g) => g.state === "postponed")) warning = "Game postponed.";
      else if (pl && pl.status !== "active") warning = pl.injury ? `Listed as ${pl.injury}.` : `Listed as ${pl.status}.`;
      picks.push({
        slot: pick.slot,
        playerId: pick.playerId,
        name: pl?.name ?? "Unknown player",
        team: pl?.team ?? "",
        position: pl?.position ?? "",
        price: s && group ? this.price(c, s, pick.playerId, group) : 0,
        points: r.points,
        live: r.live,
        locked: c.lockRule === "slate" ? games.some((g) => this.started(g)) : tg.some((g) => this.started(g)),
        ...(warning ? { warning } : {}),
      });
    }
    const slateRow = s ? this.slateRows(c, s).find((r) => r.entryId === e.id) : undefined;
    const seasonRow = this.seasonRows(c).find((r) => r.entryId === e.id);
    return {
      entryId: e.id,
      handle: shownHandle(e),
      ...(lineup ? { lineup } : {}),
      picks,
      total: round2(picks.reduce((a, b) => a + b.points, 0)),
      ...(slateRow ? { place: slateRow.place } : {}),
      ...(seasonRow ? { seasonPlace: seasonRow.place, seasonPoints: seasonRow.points } : {}),
      awards: this.store.awards
        .filter((a) => a.contestId === c.id && a.memberId === memberId && (a.status === "given" || a.status === "pending" || a.status === "sending" || a.status === "unsure"))
        .map((a) => ({ points: a.points, note: a.note, given: a.status === "given" })),
    };
  }

  // ---------------------------------------------------------------- staff

  entriesAdmin(c: Contest): { entryId: string; handle: string; hidden: boolean; createdAt: string; slates: number; points: number }[] {
    const season = new Map(this.seasonRows(c).map((r) => [r.entryId, r.points]));
    return this.entriesOf(c).map((e) => ({ entryId: e.id, handle: e.handle, hidden: !!e.hidden, createdAt: e.createdAt, slates: Object.keys(e.lineups).length, points: season.get(e.id) ?? 0 }));
  }

  setHidden(entryId: string, hidden: boolean): Entry {
    const e = this.store.entries.find((x) => x.id === entryId);
    if (!e) throw new LeagueError("There's no such entry.", 404);
    e.hidden = hidden;
    // The boards and the payout list follow.
    for (const c of this.store.contests) for (const p of c.payouts) if (p.memberId === e.memberId && c.id === e.contestId) p.handle = shownHandle(e);
    return e;
  }

  removeEntry(entryId: string): void {
    const e = this.store.entries.find((x) => x.id === entryId);
    if (!e) throw new LeagueError("There's no such entry.", 404);
    this.store.entries = this.store.entries.filter((x) => x.id !== entryId);
    for (const a of this.store.awards) if (a.contestId === e.contestId && a.memberId === e.memberId && a.status === "pending") a.status = "cancelled";
  }

  markPaid(c: Contest, scope: string, memberId: string, paid: boolean): void {
    const p = c.payouts.find((x) => x.scope === scope && x.memberId === memberId);
    if (!p) throw new LeagueError("There's no such prize.", 404);
    if (paid) p.paidAt = new Date(this.now()).toISOString();
    else delete p.paidAt;
  }

  /** Staff confirm the winners: the season's top three get their venue points. */
  confirm(c: Contest): void {
    if (c.status !== "ended") throw new LeagueError("Confirm the winners once the contest has ended.", 409);
    if (c.confirmedAt) return;
    const places = this.store.settings.memberPoints.places;
    for (const r of this.seasonRows(c)) {
      if (r.points <= 0 || r.place > 3) continue;
      const e = this.store.entries.find((x) => x.id === r.entryId);
      if (e) this.queueAward(c, e, "place", "season", places[r.place - 1]!, `${c.name} · ${ordinal(r.place)} place`, r.place);
    }
    c.confirmedAt = new Date(this.now()).toISOString();
  }

  // ---------------------------------------------------------------- venue points

  /**
   * Adds a gift of points to the ledger, once: the id is the contest, what for and the member,
   * so a recount, a restart or a second confirm never gives twice. 0 points (off) adds nothing.
   */
  private queueAward(c: Contest, e: Entry, kind: Award["kind"], scope: string, points: number, note: string, place?: number): void {
    if (!(points > 0) || !this.o.pointsPossible()) return;
    const id = `${c.id}:${kind}:${scope}:${e.memberId}`;
    if (this.store.awards.some((a) => a.id === id)) return;
    this.store.awards.push({
      id,
      contestId: c.id,
      scope,
      kind,
      ...(place ? { place } : {}),
      memberId: e.memberId,
      handle: shownHandle(e),
      points: Math.min(10000, Math.round(points)),
      note: note.slice(0, 120),
      status: "pending",
      createdAt: new Date(this.now()).toISOString(),
      tries: 0,
    });
  }

  /** Staff on an award: "given" (they checked the member's points), "retry" or "cancel". */
  settleAward(id: string, action: string): void {
    const a = this.store.awards.find((x) => x.id === id);
    if (!a) throw new LeagueError("There's no such award.", 404);
    if (action === "given" && (a.status === "unsure" || a.status === "pending")) {
      a.status = "given";
      a.givenAt = new Date(this.now()).toISOString();
    } else if (action === "retry" && (a.status === "unsure" || a.status === "skipped" || a.status === "cancelled") && a.memberId) {
      a.status = "pending";
      delete a.error;
    } else if (action === "cancel" && (a.status === "unsure" || a.status === "pending")) a.status = "cancelled";
    else throw new LeagueError("That can't be done to this award now.", 409);
  }

  /** Deletes entries of contests that ended more than `retentionDays` ago. Winners' handles stay. */
  purge(): number {
    const days = this.store.settings.retentionDays;
    let n = 0;
    for (const c of this.store.contests) {
      if (c.status !== "ended" || c.purgedAt || !c.endedAt) continue;
      if (this.now() - Date.parse(c.endedAt) < days * 86400_000) continue;
      const before = this.store.entries.length;
      this.store.entries = this.store.entries.filter((e) => e.contestId !== c.id);
      n += before - this.store.entries.length;
      c.purgedAt = new Date(this.now()).toISOString();
      for (const p of c.payouts) p.memberId = "";
      for (const a of this.store.awards) if (a.contestId === c.id) a.memberId = "";
    }
    return n;
  }
}
