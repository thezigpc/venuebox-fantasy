// ESPN's public site JSON (site.api.espn.com/apis/site/v2/sports/...): free, no key, and
// unofficial. No SLA, it can change without notice, and ESPN's terms limit automated and
// commercial use (see README "Data sources"). So it's isolated here: everything ESPN-shaped is
// parsed in this file, every field is checked, and a change shows up as a "format" error on
// the admin page rather than as wrong points. The poller caches hard and spaces requests.
//
// ESPN's calendar days are US Eastern. Its stat names are mapped to the app's own keys here.

import { compactDay, type Game, type GameState, type GameStats, type Player, type PlayerStatus, type SportId, type StatLine, type TeamRef } from "@fantasy/shared";
import { SourceError, type FetchJson, type StatsSource } from "./types.js";

const BASE = "https://site.api.espn.com/apis/site/v2/sports";

/**
 * ESPN's path per sport, the "groups" filter where the default is too narrow (college), and
 * whether a month is too big for one answer. Division I men's basketball plays 1000+ games a
 * month in season: one answer is 12 MB and ESPN cuts it at 1000 games (measured 2026-11-29).
 */
const PATHS: Record<SportId, { path: string; groups?: string; monthByDay?: boolean }> = {
  nfl: { path: "football/nfl" },
  ncaaf: { path: "football/college-football", groups: "80" },
  nba: { path: "basketball/nba" },
  ncaab: { path: "basketball/mens-college-basketball", groups: "50", monthByDay: true },
  wnba: { path: "basketball/wnba" },
  mlb: { path: "baseball/mlb" },
  nhl: { path: "hockey/nhl" },
  epl: { path: "soccer/eng.1" },
  mls: { path: "soccer/usa.1" },
  ucl: { path: "soccer/uefa.champions" },
  pga: { path: "golf/pga" },
  nascar: { path: "racing/nascar-premier" },
};

/** ESPN's most games in one scoreboard answer. */
const MONTH_LIMIT = 1000;

/** The sports this version reads stats for. */
const SCORED: SportId[] = ["nfl", "nba"];

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/** "12" → 12; "10-19" → 10 (made); "--" → 0. */
const num = (v: unknown): number => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const m = /^[+]?(-?\d+(?:\.\d+)?)/.exec(str(v).trim());
  return m ? Number(m[1]) : 0;
};

function formatError(what: string): SourceError {
  return new SourceError(`ESPN's ${what} didn't look as expected (the feed may have changed).`, "format");
}

function team(v: unknown): TeamRef {
  const t = obj(v);
  const color = str(t.color);
  return { id: str(t.id), abbr: str(t.abbreviation) || str(t.shortDisplayName), name: str(t.displayName) || str(t.name), ...(/^[0-9a-f]{6}$/i.test(color) ? { color: color.toLowerCase() } : {}) };
}

function gameState(status: J): { state: GameState; final: boolean } {
  const type = obj(status.type);
  const name = str(type.name).toUpperCase();
  const state = str(type.state);
  if (name.includes("POSTPONED")) return { state: "postponed", final: false };
  if (name.includes("CANCELED") || name.includes("CANCELLED")) return { state: "canceled", final: false };
  if (name.includes("SUSPENDED")) return { state: "delayed", final: false };
  if (name.includes("DELAY") && state !== "in") return { state: "delayed", final: false };
  if (state === "in") return { state: "in", final: false };
  if (state === "post") return { state: "post", final: type.completed === true };
  return { state: "pre", final: false };
}

export function parseScoreboard(sport: SportId, json: unknown): Game[] {
  const root = obj(json);
  if (!Array.isArray(root.events)) throw formatError("scoreboard");
  const out: Game[] = [];
  for (const ev of arr(root.events)) {
    const e = obj(ev);
    const comp = obj(arr(e.competitions)[0]);
    const id = str(e.id);
    const start = str(comp.date) || str(e.date);
    if (!id || Number.isNaN(Date.parse(start))) continue;
    const st = gameState(obj(comp.status ?? e.status));
    const comps = arr(comp.competitors).map(obj);
    const home = comps.find((c) => c.homeAway === "home") ?? comps[0] ?? {};
    const away = comps.find((c) => c.homeAway === "away") ?? comps[1] ?? {};
    const statusType = obj(obj(comp.status ?? e.status).type);
    out.push({
      id,
      sport,
      start: new Date(start).toISOString(),
      ...st,
      home: team(home.team),
      away: team(away.team),
      ...(home.score !== undefined && st.state !== "pre" ? { homeScore: num(home.score) } : {}),
      ...(away.score !== undefined && st.state !== "pre" ? { awayScore: num(away.score) } : {}),
      ...(str(statusType.shortDetail) ? { detail: str(statusType.shortDetail) } : {}),
    });
  }
  return out;
}

function injuryStatus(s: string): PlayerStatus | undefined {
  const v = s.toLowerCase();
  if (!v) return undefined;
  if (v.includes("injured reserve") || v === "ir" || v.includes("reserve")) return "ir";
  if (v.includes("suspen")) return "suspended";
  if (v.includes("out")) return "out";
  if (v.includes("doubtful")) return "doubtful";
  if (v.includes("questionable") || v.includes("day-to-day") || v.includes("probable")) return "questionable";
  return undefined;
}

/** One team's roster. NFL rosters come in groups (offense, injured reserve…); NBA's is flat. */
export function parseRoster(json: unknown, teamRef: TeamRef): Player[] {
  const root = obj(json);
  if (!Array.isArray(root.athletes)) throw formatError("roster");
  const out: Player[] = [];
  const add = (a: J, group?: string) => {
    const id = str(a.id);
    const name = str(a.displayName) || str(a.fullName);
    if (!id || !name) return;
    const pos = str(obj(a.position).abbreviation);
    const inj = obj(arr(a.injuries)[0]);
    const injStatus = str(inj.status);
    let status: PlayerStatus = injuryStatus(injStatus) ?? "active";
    if (group === "injuredReserveOrOut" && status === "active") status = "ir";
    if (group === "suspended") status = "suspended";
    const statusType = str(obj(a.status).type).toLowerCase();
    if (statusType && statusType !== "active" && status === "active") status = "out";
    out.push({ id, name, teamId: teamRef.id, team: teamRef.abbr, position: pos, status, ...(injStatus ? { injury: injStatus } : {}) });
  };
  for (const g of arr(root.athletes)) {
    const go = obj(g);
    if (Array.isArray(go.items)) {
      const group = str(go.position);
      if (group === "practiceSquad") continue;
      for (const a of go.items) add(obj(a), group);
    } else add(go);
  }
  return out;
}

export function parseTeams(json: unknown): TeamRef[] {
  const leagues = arr(obj(arr(obj(json).sports)[0]).leagues);
  const teams = arr(obj(leagues[0]).teams);
  if (!teams.length) throw formatError("team list");
  return teams.map((t) => team(obj(t).team)).filter((t) => t.id && t.abbr);
}

// ---------------------------------------------------------------- stat lines

/** ESPN stat key → the app's key, per box score category. */
const NFL_MAP: Record<string, Record<string, string>> = {
  passing: { passingYards: "passYds", passingTouchdowns: "passTd", interceptions: "passInt" },
  rushing: { rushingYards: "rushYds", rushingTouchdowns: "rushTd" },
  receiving: { receptions: "rec", receivingYards: "recYds", receivingTouchdowns: "recTd" },
  fumbles: { fumblesLost: "fumLost" },
  kickReturns: { kickReturnTouchdowns: "retTd" },
  puntReturns: { puntReturnTouchdowns: "retTd" },
  kicking: { totalKickingPoints: "kickPts" },
};

const NBA_MAP: Record<string, string> = {
  minutes: "min",
  points: "pts",
  rebounds: "reb",
  assists: "ast",
  turnovers: "tov",
  steals: "stl",
  blocks: "blk",
  "threePointFieldGoalsMade-threePointFieldGoalsAttempted": "fg3m",
  "fieldGoalsMade-fieldGoalsAttempted": "fgm",
};

interface TeamBox {
  team: TeamRef;
  categories: { name: string; keys: string[]; athletes: { id: string; name: string; stats: unknown[]; dnp: boolean }[] }[];
}

function boxTeams(json: unknown): TeamBox[] {
  const box = obj(obj(json).boxscore);
  if (!Array.isArray(box.players)) return [];
  return arr(box.players).map((p) => {
    const po = obj(p);
    return {
      team: team(po.team),
      categories: arr(po.statistics).map((c) => {
        const co = obj(c);
        return {
          name: str(co.name),
          keys: arr(co.keys).map(str),
          athletes: arr(co.athletes).map((a) => {
            const ao = obj(a);
            const ath = obj(ao.athlete);
            return { id: str(ath.id), name: str(ath.displayName), stats: arr(ao.stats), dnp: ao.didNotPlay === true };
          }),
        };
      }),
    };
  });
}

function nflLines(teams: TeamBox[], scores: Map<string, number>): StatLine[] {
  const lines = new Map<string, StatLine>();
  const line = (id: string, name: string, t: TeamRef) => {
    let l = lines.get(id);
    if (!l) lines.set(id, (l = { playerId: id, name, teamId: t.id, team: t.abbr, stats: {} }));
    return l;
  };
  // Team defence: its own sacks, interceptions caught and touchdowns; the other side's fumbles lost.
  const dst = new Map<string, { sack: number; int: number; td: number; fumLost: number }>();
  for (const tb of teams) {
    const d = { sack: 0, int: 0, td: 0, fumLost: 0 };
    dst.set(tb.team.id, d);
    for (const cat of tb.categories) {
      const map = NFL_MAP[cat.name] ?? {};
      for (const a of cat.athletes) {
        if (!a.id) continue;
        const vals = (k: string) => num(a.stats[cat.keys.indexOf(k)]);
        if (cat.name === "defensive") {
          d.sack += vals("sacks");
          d.td += vals("defensiveTouchdowns");
          continue;
        }
        if (cat.name === "interceptions") {
          d.int += vals("interceptions");
          continue;
        }
        if (cat.name === "kickReturns" || cat.name === "puntReturns") d.td += vals(cat.name === "kickReturns" ? "kickReturnTouchdowns" : "puntReturnTouchdowns");
        if (cat.name === "fumbles") d.fumLost += vals("fumblesLost");
        const l = line(a.id, a.name, tb.team);
        for (const [espnKey, ours] of Object.entries(map)) {
          const i = cat.keys.indexOf(espnKey);
          if (i >= 0) l.stats[ours] = (l.stats[ours] ?? 0) + num(a.stats[i]);
        }
      }
    }
  }
  for (const tb of teams) {
    const other = teams.find((t) => t.team.id !== tb.team.id);
    const d = dst.get(tb.team.id)!;
    const stats: Record<string, number> = { dstSack: d.sack, dstInt: d.int, dstTd: d.td, dstFumRec: other ? dst.get(other.team.id)!.fumLost : 0 };
    const allowed = other ? scores.get(other.team.id) : undefined;
    if (allowed !== undefined) stats.dstPtsAllowed = allowed;
    lines.set(`dst-${tb.team.id}`, { playerId: `dst-${tb.team.id}`, name: `${tb.team.name} D/ST`, teamId: tb.team.id, team: tb.team.abbr, stats });
  }
  return [...lines.values()];
}

function nbaLines(teams: TeamBox[]): StatLine[] {
  const out: StatLine[] = [];
  for (const tb of teams) {
    for (const cat of tb.categories) {
      for (const a of cat.athletes) {
        if (!a.id || a.dnp || !a.stats.length) continue;
        const stats: Record<string, number> = {};
        cat.keys.forEach((k, i) => {
          const ours = NBA_MAP[k];
          if (ours) stats[ours] = num(a.stats[i]);
        });
        out.push({ playerId: a.id, name: a.name, teamId: tb.team.id, team: tb.team.abbr, stats });
      }
    }
  }
  return out;
}

export function parseSummary(sport: SportId, gameId: string, json: unknown, fetchedAt = new Date().toISOString()): GameStats {
  const root = obj(json);
  const header = obj(root.header);
  const comp = obj(arr(header.competitions)[0]);
  if (!Object.keys(comp).length) throw formatError("game summary");
  const st = gameState(obj(comp.status));
  const scores = new Map<string, number>();
  for (const c of arr(comp.competitors)) {
    const co = obj(c);
    const t = team(co.team);
    if (t.id && co.score !== undefined) scores.set(t.id, num(co.score));
  }
  const teams = boxTeams(json);
  let lines: StatLine[] = [];
  if (sport === "nfl") lines = teams.length ? nflLines(teams, scores) : [];
  else if (sport === "nba") lines = nbaLines(teams);
  else throw new SourceError(`Stats for ${sport} come in a later version.`, "unsupported");
  // A game that hasn't started has no box score yet; that's fine. One that has, should.
  if (!lines.length && st.state === "post") throw formatError("box score");
  return { gameId, sport, final: st.final, fetchedAt, lines };
}

// ---------------------------------------------------------------- the source

export class EspnSource implements StatsSource {
  readonly id = "espn";
  readonly label = "ESPN public feed (free, unofficial)";

  constructor(private readonly fetchJson: FetchJson) {}

  schedules(sport: SportId): boolean {
    return sport in PATHS;
  }

  scores(sport: SportId): boolean {
    return SCORED.includes(sport);
  }

  private url(sport: SportId, endpoint: string, params: Record<string, string> = {}): string {
    const p = PATHS[sport];
    const q = new URLSearchParams({ ...(p.groups ? { groups: p.groups } : {}), ...params });
    const qs = q.toString();
    return `${BASE}/${p.path}/${endpoint}${qs ? `?${qs}` : ""}`;
  }

  async day(sport: SportId, day: string): Promise<Game[]> {
    return parseScoreboard(sport, await this.fetchJson(this.url(sport, "scoreboard", { dates: compactDay(day), limit: "300" })));
  }

  async month(sport: SportId, month: string): Promise<string[]> {
    // A whole month in one request (ESPN refuses ranges of days). Counts only: it can come back
    // unsorted or a little short, so contests never use it. Too big for one answer (known, over
    // the size cap, or cut at the limit): the cache counts it day by day instead.
    if (PATHS[sport].monthByDay) throw new SourceError("A month is too big for one answer.", "size");
    const raw = await this.fetchJson(this.url(sport, "scoreboard", { dates: month.replace("-", ""), limit: String(MONTH_LIMIT) }));
    const events = (raw as { events?: unknown })?.events;
    if (Array.isArray(events) && events.length >= MONTH_LIMIT) throw new SourceError("The month's answer was cut short.", "size");
    const games = parseScoreboard(sport, raw);
    return [...new Map(games.filter((g) => g.state !== "canceled").map((g) => [g.id, g.start])).values()];
  }

  async players(sport: SportId): Promise<Player[]> {
    if (!this.scores(sport)) throw new SourceError(`Players for ${sport} come in a later version.`, "unsupported");
    const teams = parseTeams(await this.fetchJson(this.url(sport, "teams", { limit: "100" })));
    const out: Player[] = [];
    for (const t of teams) {
      const roster = parseRoster(await this.fetchJson(this.url(sport, `teams/${encodeURIComponent(t.id)}/roster`)), t);
      out.push(...roster);
      if (sport === "nfl") out.push({ id: `dst-${t.id}`, name: `${t.name} D/ST`, teamId: t.id, team: t.abbr, position: "DST", status: "active" });
    }
    if (!out.length) throw formatError("rosters");
    return out;
  }

  async stats(sport: SportId, game: Game): Promise<GameStats> {
    return parseSummary(sport, game.id, await this.fetchJson(this.url(sport, "summary", { event: game.id })));
  }
}
