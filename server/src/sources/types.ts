// Where sports data comes from. One interface, chosen per venue under the admin settings:
// ESPN's public JSON (the free default), and later Sleeper and a paid source. Each source
// turns its own format into the app's Game / Player / StatLine. Nothing outside a source
// knows a provider URL or a provider's field names.

import type { Game, GameStats, Player, SportId } from "@fantasy/shared";

export class SourceError extends Error {
  constructor(
    message: string,
    /**
     * "http" (an error status), "network", "format" (the provider changed its answer),
     * "unsupported", "config", or "size" (more than one answer can hold: ask for less).
     */
    readonly kind: "http" | "network" | "format" | "unsupported" | "config" | "size",
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface StatsSource {
  readonly id: string;
  readonly label: string;
  /** Sports it can give schedules for (recommendations). */
  schedules(sport: SportId): boolean;
  /** Sports it can give players and stats for (contests). */
  scores(sport: SportId): boolean;
  /** The games on one of the source's calendar days ("2026-12-06"). */
  day(sport: SportId, day: string): Promise<Game[]>;
  /** Start times of the games in a month ("2026-12"): for counting, not for contests. */
  /**
   * Start times for a month, for counting. Throws SourceError "size" when a month is too big
   * for one answer: the cache then counts it day by day (with day()).
   */
  month(sport: SportId, month: string): Promise<string[]>;
  players(sport: SportId): Promise<Player[]>;
  /** Raw stat lines for one game, with whether the source calls it final. */
  stats(sport: SportId, game: Game): Promise<GameStats>;
}

/** GET a URL and parse JSON. Injected, so tests answer from fixtures and never call real APIs. */
export type FetchJson = (url: string, opts?: { headers?: Record<string, string>; timeoutMs?: number }) => Promise<unknown>;

const MAX_BYTES = 8 * 1024 * 1024;

/** The real thing: Node's fetch, a timeout, a size cap, and errors that never carry the URL's query. */
export function createFetchJson(userAgent: string): FetchJson {
  return async (url, opts = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000);
    let res: Response;
    try {
      res = await fetch(url, { headers: { "user-agent": userAgent, accept: "application/json", ...opts.headers }, signal: ctrl.signal });
    } catch (err) {
      clearTimeout(timer);
      throw new SourceError(ctrl.signal.aborted ? "The stats source didn't answer in time." : "Couldn't reach the stats source.", "network");
    }
    try {
      if (!res.ok) throw new SourceError(`The stats source answered ${res.status}.`, "http", res.status);
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MAX_BYTES) throw new SourceError("The stats source's answer was too large.", "size");
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new SourceError("The stats source's answer was too large.", "size");
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new SourceError("The stats source didn't answer with JSON.", "format");
      }
    } finally {
      clearTimeout(timer);
    }
  };
}
