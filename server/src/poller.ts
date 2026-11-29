// When to call the stats source. Only sports with a running contest are polled:
//   - games on (started, not final; or starting within 10 minutes): the scoreboard and those
//     games' stat lines every 90 s;
//   - otherwise: the schedule for the contest's coming days hourly (days further out every
//     6 hours), rosters every 3 hours;
//   - a game that turned final is read again an hour later and a day later, to pick up stat
//     corrections, then left alone;
//   - once per sport and day, recent finished games are read for prices (fantasy points per
//     game), at most 40 of them, oldest last.
// A sport whose source errors backs off (data.ts). Requests queue up one at a time.

import { addDays, dayKey, type Game, type SportId } from "@fantasy/shared";
import type { Logger } from "@bargames/gamekit/server";
import type { SportsData } from "./data.js";

export interface PollerOptions {
  data: SportsData;
  log: Logger;
  /** Sports with a live contest, and the venue days they cover. */
  active: () => Map<SportId, { from: string; to: string }>;
  /** Game ids live contests have in their slates. */
  needed: () => Set<string>;
  /** After new data arrived: re-sync contests, push events. */
  changed: (sport: SportId) => void | Promise<void>;
  tz: () => string;
  now?: () => number;
  tickMs?: number;
}

const LIVE_MS = 90_000;
const HOUR = 3600_000;
const BACKFILL_DAYS: Partial<Record<SportId, number>> = { nfl: 21, nba: 8 };
const BACKFILL_GAMES = 40;
const RECHECKS_MS = [HOUR, 24 * HOUR];

export class Poller {
  private timer?: NodeJS.Timeout;
  /** Each sport's run in progress: a second call joins it rather than starting another. */
  private running = new Map<SportId, Promise<void>>();
  private backfilled = new Map<SportId, string>();
  private readonly now: () => number;

  constructor(private readonly o: PollerOptions) {
    this.now = o.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.o.tickMs ?? 15_000);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(): Promise<void> {
    const active = this.o.active();
    for (const sport of ["nfl", "ncaaf", "nba", "ncaab", "wnba", "mlb", "nhl", "epl", "mls", "ucl", "pga", "nascar"] as SportId[]) {
      if (!active.has(sport)) this.o.data.setMode(sport, "off");
    }
    await Promise.all([...active].map(([sport, span]) => this.pollSport(sport, span)));
  }

  /** Runs one sport's due work. While a run is going, waits for it; while backing off, does nothing. */
  pollSport(sport: SportId, span: { from: string; to: string }): Promise<void> {
    const inflight = this.running.get(sport);
    if (inflight) return inflight;
    if (this.o.data.backingOff(sport)) return Promise.resolve();
    const run = (async () => {
      let changed = false;
      try {
        changed = await this.work(sport, span);
      } catch {
        // Counted and shown by data.ts; the back-off decides when to try again.
        changed = true;
      }
      if (changed) await this.o.changed(sport);
    })().finally(() => this.running.delete(sport));
    this.running.set(sport, run);
    return run;
  }

  /** Waits for every run in progress (shutdown, tests). */
  async idle(): Promise<void> {
    await Promise.all([...this.running.values()].map((p) => p.catch(() => undefined)));
  }

  private liveGames(sport: SportId): Game[] {
    const tz = this.o.tz();
    const today = dayKey(this.now(), tz);
    const now = this.now();
    return this.o.data.gamesBetween(sport, addDays(today, -1), today).filter((g) => {
      if (g.state === "in") return true;
      if (g.state === "post" && !g.final) return true;
      if (g.state === "pre" || g.state === "delayed") {
        const t = Date.parse(g.start);
        return t - now < 10 * 60_000 && now - t < 8 * HOUR;
      }
      return false;
    });
  }

  private async work(sport: SportId, span: { from: string; to: string }): Promise<boolean> {
    const d = this.o.data;
    const tz = this.o.tz();
    const today = dayKey(this.now(), tz);
    let changed = false;
    const live = this.liveGames(sport);
    d.setMode(sport, live.length ? "live" : "idle", this.now() + (live.length ? LIVE_MS : HOUR));

    // The schedule. Source days are US Eastern for ESPN; a venue day can reach into the next one.
    // From the first day still needed (an earlier day of a slate that isn't final), else yesterday.
    const from = span.from;
    const lastNear = addDays(today, 13) < span.to ? addDays(today, 13) : span.to;
    for (let day = from; day <= addDays(lastNear, 1); day = addDays(day, 1)) {
      const near = day >= addDays(today, -1) && day <= addDays(today, 1);
      const maxAge = live.length && near ? LIVE_MS - 5000 : HOUR;
      if (await d.refreshDay(sport, day, maxAge)) changed = true;
    }
    for (let day = addDays(lastNear, 2); day <= addDays(span.to, 1); day = addDays(day, 1)) {
      if (await d.refreshDay(sport, day, 6 * HOUR)) changed = true;
    }

    await d.refreshPlayers(sport, 3 * HOUR);

    // Stat lines: games being played, games just finished, and corrections.
    const needed = this.o.needed();
    const games = d.gamesBetween(sport, addDays(span.from, -1), addDays(today, 1)).filter((g) => needed.has(g.id));
    for (const g of games) {
      if (!this.statsDue(sport, g)) continue;
      await d.refreshStats(sport, g);
      changed = true;
    }

    if (this.backfilled.get(sport) !== today) {
      await this.backfill(sport, today);
      this.backfilled.set(sport, today);
      changed = true;
    }
    return changed;
  }

  /** Does this game's stat file need reading now? */
  statsDue(sport: SportId, g: Game): boolean {
    const s = this.o.data.gameStats(sport, g.id);
    const now = this.now();
    if (g.state === "postponed" || g.state === "canceled") return false;
    if (g.state === "pre" && Date.parse(g.start) > now) return false;
    const age = s ? now - Date.parse(s.fetchedAt) : Number.POSITIVE_INFINITY;
    if (!s) return true;
    if (!s.final) return age >= LIVE_MS - 5000;
    // Final: read again after an hour and after a day, then never.
    const n = s.rechecks ?? 0;
    const since = now - Date.parse(s.finalAt ?? s.fetchedAt);
    return n < RECHECKS_MS.length && since >= RECHECKS_MS[n]!;
  }

  /** Recent finished games, for prices. Past days are read once (their schedule doesn't change). */
  private async backfill(sport: SportId, today: string): Promise<void> {
    const days = BACKFILL_DAYS[sport];
    if (!days) return;
    const d = this.o.data;
    for (let i = 1; i <= days; i++) await d.refreshDay(sport, addDays(today, -i), 7 * 24 * HOUR);
    const missing = d
      .gamesBetween(sport, addDays(today, -days), addDays(today, -1))
      .filter((g) => g.final && !d.gameStats(sport, g.id))
      .sort((a, b) => b.start.localeCompare(a.start))
      .slice(0, BACKFILL_GAMES);
    for (const g of missing) await d.refreshStats(sport, g);
    if (missing.length) this.o.log.info("poller", "read recent games for prices", { sport, games: missing.length });
  }
}
