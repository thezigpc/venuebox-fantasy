// Provider data on disk, with timestamps: schedules, rosters and raw stat lines, per sport.
// Every request to a source goes through one queue, spaced out, so the app never hammers a
// free feed. Errors are counted per sport with a back-off, and shown to staff.
//
//   cache/<sport>/games.json       every game seen, with when each source day was fetched
//   cache/<sport>/players.json     the latest rosters
//   cache/<sport>/stats/<id>.json  one game's raw stat lines
//   cache/months/<sport>-<ym>.json game start times for a month (recommendations)
//
// The cache is capped (CACHE_MB): the oldest stat files that no contest needs go first.

import { mkdir, readdir, readFile, rm, stat, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { addDays, dayKey, SPORT_IDS, type Game, type GameStats, type Player, type SourceHealth, type SportId } from "@fantasy/shared";
import type { Logger } from "@bargames/gamekit/server";
import { SourceError, type StatsSource } from "./sources/types.js";

export interface SportsDataOptions {
  dir: string;
  source: () => StatsSource;
  log: Logger;
  now?: () => number;
  /** Venue time zone, for which venue day a game belongs to. */
  tz: () => string;
  capMb?: number;
  /** Gap between two requests to a source (ms). */
  spacingMs?: number;
  /** Game ids contests still need (never trimmed). */
  needed?: () => Set<string>;
}

interface SportCache {
  games: Map<string, Game>;
  /** Source day ("2026-12-06") → when it was fetched (ms). */
  days: Map<string, number>;
  players: Player[];
  playersAt: number;
}

const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000];

async function writeAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, file);
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export class SportsData {
  private readonly root: string;
  private readonly sports = new Map<SportId, SportCache>();
  private readonly stats = new Map<string, GameStats>();
  private readonly months = new Map<string, { at: number; starts: string[] }>();
  private readonly health = new Map<SportId, SourceHealth & { retryAt?: number }>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequest = 0;
  private pending = new Map<string, Promise<unknown>>();
  private lastTrim = 0;
  readonly now: () => number;

  constructor(private readonly o: SportsDataOptions) {
    this.root = path.join(o.dir, "cache");
    this.now = o.now ?? Date.now;
  }

  private cache(sport: SportId): SportCache {
    let c = this.sports.get(sport);
    if (!c) this.sports.set(sport, (c = { games: new Map(), days: new Map(), players: [], playersAt: 0 }));
    return c;
  }

  async init(): Promise<void> {
    for (const sport of SPORT_IDS) {
      const dir = path.join(this.root, sport);
      const g = await readJson<{ games: Game[]; days: Record<string, number> }>(path.join(dir, "games.json"));
      if (g && Array.isArray(g.games)) {
        const c = this.cache(sport);
        for (const game of g.games) if (game && typeof game.id === "string") c.games.set(game.id, game);
        for (const [d, at] of Object.entries(g.days ?? {})) if (typeof at === "number") c.days.set(d, at);
      }
      const p = await readJson<{ at: number; players: Player[] }>(path.join(dir, "players.json"));
      if (p && Array.isArray(p.players)) Object.assign(this.cache(sport), { players: p.players, playersAt: p.at ?? 0 });
      const files = await readdir(path.join(dir, "stats")).catch(() => [] as string[]);
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const s = await readJson<GameStats>(path.join(dir, "stats", f));
        if (s && typeof s.gameId === "string" && Array.isArray(s.lines)) this.stats.set(`${sport}:${s.gameId}`, s);
      }
    }
    const mdir = path.join(this.root, "months");
    for (const f of await readdir(mdir).catch(() => [] as string[])) {
      const m = await readJson<{ at: number; starts: string[] }>(path.join(mdir, f));
      if (m && Array.isArray(m.starts)) this.months.set(f.replace(/\.json$/, ""), m);
    }
  }

  // ---------------------------------------------------------------- reads (memory only)

  game(sport: SportId, id: string): Game | undefined {
    return this.cache(sport).games.get(id);
  }

  /** Games on venue days from..to (inclusive), by start time. */
  gamesBetween(sport: SportId, from: string, to: string): Game[] {
    const tz = this.o.tz();
    return [...this.cache(sport).games.values()].filter((g) => {
      const d = dayKey(g.start, tz);
      return d >= from && d <= to;
    }).sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  }

  /** Have the source days covering these venue days been fetched (at all)? */
  daysKnown(sport: SportId, from: string, to: string): boolean {
    const c = this.cache(sport);
    for (let d = from; d <= to; d = addDays(d, 1)) if (!c.days.has(d)) return false;
    return true;
  }

  players(sport: SportId): Player[] {
    return this.cache(sport).players;
  }

  playersAt(sport: SportId): number {
    return this.cache(sport).playersAt;
  }

  gameStats(sport: SportId, gameId: string): GameStats | undefined {
    return this.stats.get(`${sport}:${gameId}`);
  }

  /** Every stored game's stats for a sport, newest game first. */
  allStats(sport: SportId): { game: Game; stats: GameStats }[] {
    const c = this.cache(sport);
    const out: { game: Game; stats: GameStats }[] = [];
    for (const [key, s] of this.stats) {
      if (!key.startsWith(`${sport}:`)) continue;
      const g = c.games.get(s.gameId);
      if (g) out.push({ game: g, stats: s });
    }
    return out.sort((a, b) => b.game.start.localeCompare(a.game.start));
  }

  monthStarts(sport: SportId, month: string): string[] | undefined {
    return this.months.get(`${sport}-${month}`)?.starts;
  }

  monthAge(sport: SportId, month: string): number {
    const m = this.months.get(`${sport}-${month}`);
    return m ? this.now() - m.at : Number.POSITIVE_INFINITY;
  }

  dayAge(sport: SportId, day: string): number {
    const at = this.cache(sport).days.get(day);
    return at ? this.now() - at : Number.POSITIVE_INFINITY;
  }

  // ---------------------------------------------------------------- health

  healthOf(sport: SportId): SourceHealth {
    const h = this.health.get(sport);
    const { retryAt: _r, ...rest } = h ?? { sport, source: this.o.source().id, errors: 0, mode: "off" as const };
    return { ...rest, source: this.o.source().id };
  }

  setMode(sport: SportId, mode: SourceHealth["mode"], nextAt?: number): void {
    const h = this.health.get(sport) ?? { sport, source: this.o.source().id, errors: 0, mode };
    h.mode = mode;
    if (nextAt) h.nextAt = new Date(nextAt).toISOString();
    else delete h.nextAt;
    this.health.set(sport, h);
  }

  /** Backing off after errors: don't call this sport's source yet. */
  backingOff(sport: SportId): boolean {
    const r = this.health.get(sport)?.retryAt;
    return !!r && r > this.now();
  }

  private ok(sport: SportId): void {
    const h = this.health.get(sport) ?? { sport, source: this.o.source().id, errors: 0, mode: "idle" as const };
    h.lastOk = new Date(this.now()).toISOString();
    h.errors = 0;
    delete h.retryAt;
    this.health.set(sport, h);
  }

  private fail(sport: SportId, err: unknown): void {
    const h = this.health.get(sport) ?? { sport, source: this.o.source().id, errors: 0, mode: "idle" as const };
    h.errors += 1;
    h.lastError = err instanceof SourceError ? err.message : "Something went wrong reading the stats source.";
    h.lastErrorAt = new Date(this.now()).toISOString();
    h.retryAt = this.now() + BACKOFF_MS[Math.min(h.errors - 1, BACKOFF_MS.length - 1)]!;
    this.health.set(sport, h);
    this.o.log.warn("source", "request failed", { sport, source: this.o.source().id, err: h.lastError, errors: h.errors });
  }

  // ---------------------------------------------------------------- the queue

  /** One request at a time, `spacingMs` apart; the same key while in flight joins the first. */
  private request<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const inflight = this.pending.get(key);
    if (inflight) return inflight as Promise<T>;
    const spacing = this.o.spacingMs ?? 1000;
    const run = this.queue.then(async () => {
      const wait = this.lastRequest + spacing - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastRequest = Date.now();
      return fn();
    });
    this.queue = run.catch(() => undefined);
    const p = run.finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  // ---------------------------------------------------------------- refreshes

  private async saveGames(sport: SportId): Promise<void> {
    const c = this.cache(sport);
    await writeAtomic(path.join(this.root, sport, "games.json"), { games: [...c.games.values()], days: Object.fromEntries(c.days) });
  }

  /** Fetches one source day unless it's fresher than maxAgeMs. Returns its games. */
  async refreshDay(sport: SportId, day: string, maxAgeMs: number): Promise<Game[] | undefined> {
    if (this.dayAge(sport, day) < maxAgeMs) return undefined;
    const src = this.o.source();
    if (!src.schedules(sport)) return undefined;
    try {
      const games = await this.request(`day:${sport}:${day}`, () => src.day(sport, day));
      const c = this.cache(sport);
      for (const g of games) c.games.set(g.id, g);
      c.days.set(day, this.now());
      await this.saveGames(sport);
      this.ok(sport);
      return games;
    } catch (err) {
      this.fail(sport, err);
      throw err;
    }
  }

  async refreshPlayers(sport: SportId, maxAgeMs: number): Promise<void> {
    const c = this.cache(sport);
    if (this.now() - c.playersAt < maxAgeMs) return;
    const src = this.o.source();
    if (!src.scores(sport)) return;
    try {
      const players = await this.request(`players:${sport}`, () => src.players(sport));
      c.players = players;
      c.playersAt = this.now();
      await writeAtomic(path.join(this.root, sport, "players.json"), { at: c.playersAt, players });
      this.ok(sport);
    } catch (err) {
      this.fail(sport, err);
      throw err;
    }
  }

  /** Fetches a game's stat lines (and, from them, whether it's final). */
  async refreshStats(sport: SportId, game: Game): Promise<GameStats> {
    const src = this.o.source();
    try {
      const fresh = await this.request(`stats:${sport}:${game.id}`, () => src.stats(sport, game));
      const prev = this.stats.get(`${sport}:${game.id}`);
      const s: GameStats = { ...fresh };
      if (fresh.final) {
        s.finalAt = prev?.finalAt ?? new Date(this.now()).toISOString();
        s.rechecks = prev?.final ? (prev.rechecks ?? 0) + 1 : 0;
      }
      this.stats.set(`${sport}:${game.id}`, s);
      await writeAtomic(path.join(this.root, sport, "stats", `${game.id.replace(/[^\w-]/g, "_")}.json`), s);
      // The summary knows the game's state before the scoreboard is polled again.
      const c = this.cache(sport);
      const g = c.games.get(game.id);
      if (g && fresh.final && !g.final) {
        c.games.set(game.id, { ...g, final: true, state: "post" });
        await this.saveGames(sport);
      }
      this.ok(sport);
      void this.trimSoon();
      return s;
    } catch (err) {
      this.fail(sport, err);
      throw err;
    }
  }

  async refreshMonth(sport: SportId, month: string, maxAgeMs: number): Promise<void> {
    if (this.monthAge(sport, month) < maxAgeMs) return;
    const src = this.o.source();
    if (!src.schedules(sport)) return;
    try {
      const starts = await this.request(`month:${sport}:${month}`, () => src.month(sport, month)).catch((err) => {
        if (err instanceof SourceError && err.kind === "size") return this.monthByDay(sport, month);
        throw err;
      });
      const m = { at: this.now(), starts };
      this.months.set(`${sport}-${month}`, m);
      await writeAtomic(path.join(this.root, "months", `${sport}-${month}.json`), m);
      this.ok(sport);
    } catch (err) {
      this.fail(sport, err);
      throw err;
    }
  }

  /**
   * A month counted day by day, for a sport whose month is too big for one answer. Each day
   * goes through the queue like any request (one at a time, spaced), so it takes a while: it
   * only runs for "What to run", in the background, at most twice a day per month.
   */
  private async monthByDay(sport: SportId, month: string): Promise<string[]> {
    const src = this.o.source();
    const starts = new Map<string, string>();
    for (let day = `${month}-01`; day.startsWith(month); day = addDays(day, 1)) {
      const games = await this.request(`monthday:${sport}:${day}`, () => src.day(sport, day));
      for (const g of games) if (g.state !== "canceled") starts.set(g.id, g.start);
    }
    return [...starts.values()];
  }

  /** Forget a sport's errors (staff pressed "Try now"). */
  resetBackoff(sport: SportId): void {
    const h = this.health.get(sport);
    if (h) delete h.retryAt;
  }

  // ---------------------------------------------------------------- the cap

  private async trimSoon(): Promise<void> {
    if (this.now() - this.lastTrim < 10 * 60_000) return;
    this.lastTrim = this.now();
    await this.trim().catch((err) => this.o.log.warn("cache", "trim failed", { err: String(err) }));
  }

  /** Deletes the oldest stat files no contest needs until the cache fits its cap. */
  async trim(): Promise<{ bytes: number; removed: number }> {
    const cap = (this.o.capMb ?? 200) * 1024 * 1024;
    const needed = this.o.needed?.() ?? new Set<string>();
    const files: { file: string; key: string; size: number; start: string }[] = [];
    let bytes = 0;
    for (const sport of SPORT_IDS) {
      const dir = path.join(this.root, sport, "stats");
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        const file = path.join(dir, f);
        const st = await stat(file).catch(() => null);
        if (!st) continue;
        bytes += st.size;
        const id = f.replace(/\.json$/, "");
        const g = this.cache(sport).games.get(id);
        files.push({ file, key: `${sport}:${id}`, size: st.size, start: g?.start ?? "" });
      }
      for (const f of ["games.json", "players.json"]) bytes += (await stat(path.join(this.root, sport, f)).catch(() => null))?.size ?? 0;
    }
    let removed = 0;
    files.sort((a, b) => a.start.localeCompare(b.start));
    for (const f of files) {
      if (bytes <= cap) break;
      if (needed.has(f.key.split(":")[1]!)) continue;
      await rm(f.file, { force: true });
      this.stats.delete(f.key);
      bytes -= f.size;
      removed++;
    }
    if (removed) this.o.log.info("cache", "trimmed", { removed, mb: Math.round(bytes / 1048576) });
    return { bytes, removed };
  }
}
