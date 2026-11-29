// One interface per sport. Contests, scoring and the pages only ever talk to a SportProvider;
// what a sport is (its positions, roster, scoring, calendar) comes from its definition in
// shared/sports.ts, and where its data comes from is the venue's StatsSource (via the cache).
// Adding a sport is a definition plus a scoring table, and its stat mapping in each source.

import { scoreLine, SPORTS, type FantasyRules, type Game, type GameStats, type PhaseSpan, type Player, type RosterSlot, type ScoringTable, type SportDef, type SportId, type StatLine } from "@fantasy/shared";
import type { SportsData } from "../data.js";

export interface SportProvider {
  readonly sport: SportId;
  readonly def: SportDef;
  /** Contest rules; undefined for sports this version can't score yet. */
  readonly rules?: FantasyRules;
  /** Games on venue days from..to, from the cache (the poller keeps it fresh). */
  schedule(from: string, to: string): Game[];
  /** Players, with team, position and injury status. */
  players(): Player[];
  /** Raw stat lines for these games (those the app has). */
  stats(gameIds: string[]): GameStats[];
  readonly positions: Record<string, string>;
  readonly roster: RosterSlot[];
  readonly defaultScoring?: ScoringTable;
  readonly calendar: PhaseSpan[];
  /** The slot group for a raw position, or undefined when it never plays in contests (a long snapper). */
  group(position: string): string | undefined;
  /** A stat line's fantasy points under a table (derived stats such as a double-double included). */
  score(line: StatLine, table: ScoringTable): number;
}

export function createProvider(sport: SportId, data: SportsData): SportProvider {
  const def = SPORTS[sport];
  const rules = def.fantasy;
  return {
    sport,
    def,
    rules,
    schedule: (from, to) => data.gamesBetween(sport, from, to),
    players: () => data.players(sport),
    stats: (ids) => ids.map((id) => data.gameStats(sport, id)).filter((s): s is GameStats => !!s),
    positions: rules?.groups ?? {},
    roster: rules?.roster ?? [],
    defaultScoring: rules?.scoring,
    calendar: def.phases,
    group: (pos) => rules?.groups[pos],
    score: (line, table) => scoreLine(rules?.derive ? rules.derive(line.stats) : line.stats, table),
  };
}
