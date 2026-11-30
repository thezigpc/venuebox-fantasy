// A pretend ESPN for tests: rosters and box scores from recorded fixtures (server/test/fixtures,
// trimmed real answers), and a schedule the test controls, so games can start, move, be
// postponed and have their stats corrected. Never calls the real API.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FetchJson } from "../src/sources/types.js";
import { SourceError } from "../src/sources/types.js";
import { RewardError, type RewardsHook } from "../src/rewards.js";


const here = path.dirname(fileURLToPath(import.meta.url));
export const fixture = (name: string): unknown => JSON.parse(readFileSync(path.join(here, "fixtures", name), "utf8"));

type J = Record<string, unknown>;

export interface FakeGame {
  id: string;
  /** ISO start. */
  start: string;
  home: { id: string; abbreviation: string; displayName: string };
  away: { id: string; abbreviation: string; displayName: string };
  state: "pre" | "in" | "post";
  completed?: boolean;
  /** "STATUS_POSTPONED" etc. */
  statusName?: string;
  homeScore?: number;
  awayScore?: number;
  /** The box score answer (a fixture's, possibly edited). */
  summary?: J;
}

export const CHI = { id: "3", abbreviation: "CHI", displayName: "Chicago Bears" };
export const DET = { id: "8", abbreviation: "DET", displayName: "Detroit Lions" };
export const MIA = { id: "14", abbreviation: "MIA", displayName: "Miami Heat" };
export const NYK = { id: "18", abbreviation: "NY", displayName: "New York Knicks" };

/** ESPN's day (US Eastern) for an ISO time: what dates=YYYYMMDD selects on. */
function espnDay(iso: string): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return p.replace(/-/g, "");
}

export class FakeEspn {
  games = new Map<string, { sport: string; g: FakeGame }>();
  calls: string[] = [];
  /** Make every request fail (feed down). */
  down = false;

  /** Sports (ESPN's path name) whose month answers are over the size cap. */
  tooBigMonths = new Set<string>();

  /** sport: "nfl", "nba", or ESPN's path name for others ("mens-college-basketball"). */
  add(sport: string, g: FakeGame): FakeGame {
    this.games.set(g.id, { sport, g });
    return g;
  }

  private event(g: FakeGame): J {
    const statusName = g.statusName ?? (g.state === "pre" ? "STATUS_SCHEDULED" : g.state === "in" ? "STATUS_IN_PROGRESS" : "STATUS_FINAL");
    const type = { name: statusName, state: g.state, completed: !!g.completed, shortDetail: g.state === "post" ? "Final" : g.state === "in" ? "Q2 5:00" : "" };
    return {
      id: g.id,
      date: g.start,
      competitions: [
        {
          date: g.start,
          status: { type },
          competitors: [
            { homeAway: "home", score: String(g.homeScore ?? 0), team: g.home },
            { homeAway: "away", score: String(g.awayScore ?? 0), team: g.away },
          ],
        },
      ],
    };
  }

  fetchJson: FetchJson = async (url) => {
    this.calls.push(url);
    if (this.down) throw new SourceError("The stats source answered 503.", "http", 503);
    const u = new URL(url);
    const parts = u.pathname.split("/");
    const sport = parts[parts.indexOf("sports") + 2]!; // football/nfl → nfl
    const endpoint = parts.slice(parts.indexOf("sports") + 3).join("/");
    if (endpoint === "scoreboard") {
      const dates = u.searchParams.get("dates") ?? "";
      if (dates.length === 6 && this.tooBigMonths.has(sport)) throw new SourceError("The stats source's answer was too large.", "size");
      const events = [...this.games.values()].filter((x) => x.sport === sport && (dates.length === 6 ? espnDay(x.g.start).startsWith(dates) : espnDay(x.g.start) === dates)).map((x) => this.event(x.g));
      return { events };
    }
    if (endpoint === "teams") return fixture(`${sport}-teams.json`);
    const roster = /^teams\/(\d+)\/roster$/.exec(endpoint);
    if (roster) return fixture(`${sport}-roster-${roster[1]}.json`);
    if (endpoint === "summary") {
      const id = u.searchParams.get("event")!;
      const x = this.games.get(id);
      if (!x) throw new SourceError("The stats source answered 404.", "http", 404);
      const g = x.g;
      const box = g.summary ? (g.summary.boxscore as J) : { players: [] };
      const ev = this.event(g) as { competitions: J[] };
      return { header: { competitions: [{ status: ev.competitions[0]!.status, competitors: ev.competitions[0]!.competitors }] }, boxscore: g.state === "pre" ? { players: [] } : box };
    }
    throw new SourceError(`The stats source answered 404 (${endpoint}).`, "http", 404);
  };
}

/** A box score fixture with one stat of one athlete changed (a stat correction). */
export function correct(summary: J, athleteId: string, category: string, key: string, value: string): J {
  const copy = structuredClone(summary) as { boxscore: { players: { statistics: { name: string; keys: string[]; athletes: { athlete: { id: string }; stats: string[] }[] }[] }[] } };
  for (const p of copy.boxscore.players)
    for (const s of p.statistics) {
      if (s.name !== category && category !== "*") continue;
      for (const a of s.athletes) if (a.athlete.id === athleteId) a.stats[s.keys.indexOf(key)] = value;
    }
  return copy as unknown as J;
}

/** A pretend box for venue points: the venue's switch, the balances, and a way to fail. */
export class FakePoints implements RewardsHook {
  readonly kind = "platform" as const;
  allowedNow: boolean | "unknown" = true;
  /** The next award answers with this instead of giving. */
  failNext: RewardError | undefined;
  readonly given: { memberId: string; points: number; note: string }[] = [];
  async allowed(): Promise<boolean | "unknown"> {
    return this.allowedNow;
  }
  async award(memberId: string, points: number, note: string): Promise<{ balance: number }> {
    if (this.allowedNow !== true) throw new RewardError("not-allowed", "403");
    const f = this.failNext;
    this.failNext = undefined;
    if (f) throw f;
    this.given.push({ memberId, points, note });
    return { balance: this.balance(memberId) };
  }
  balance(memberId: string): number {
    return this.given.filter((g) => g.memberId === memberId).reduce((n, g) => n + g.points, 0);
  }
}
