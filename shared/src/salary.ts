// Salary cap: prices from recent fantasy points per game, and lineup checks.

import type { LineupPick, RosterSlot } from "./types.js";

export interface PriceInput {
  playerId: string;
  group: string;
  /** Recent fantasy points per game; undefined when there's no history (a rookie, a new source). */
  fppg?: number;
}

/**
 * Prices per group: the best scorer in a group gets its ceiling, nobody goes under its floor,
 * and the curve between is gentle (power 0.8) so mid-range players stay affordable. Whole
 * numbers. A player without history gets the floor. Staff nudges win.
 */
export function generatePrices(players: PriceInput[], ranges: Record<string, [number, number]>, nudges: Record<string, number> = {}): Record<string, number> {
  const best = new Map<string, number>();
  for (const p of players) if (p.fppg !== undefined && p.fppg > 0) best.set(p.group, Math.max(best.get(p.group) ?? 0, p.fppg));
  const out: Record<string, number> = {};
  for (const p of players) {
    const range = ranges[p.group];
    if (!range) continue;
    const [lo, hi] = range;
    const top = best.get(p.group) ?? 0;
    const share = top > 0 && p.fppg !== undefined && p.fppg > 0 ? Math.min(1, p.fppg / top) : 0;
    out[p.playerId] = Math.round(lo + (hi - lo) * Math.pow(share, 0.8));
  }
  for (const [id, price] of Object.entries(nudges)) if (id in out && Number.isFinite(price)) out[id] = Math.max(1, Math.round(price));
  return out;
}

/** Average fantasy points over the last `games` games (most recent first). */
export function recentAverage(points: number[], games = 5): number | undefined {
  const recent = points.slice(0, games);
  if (!recent.length) return undefined;
  return Math.round((recent.reduce((a, b) => a + b, 0) / recent.length) * 100) / 100;
}

export interface LineupPlayer {
  id: string;
  group: string;
  price: number;
}

export interface LineupCheck {
  ok: boolean;
  errors: string[];
  spent: number;
  /** Slots still empty. */
  open: number;
}

/**
 * Checks picks against the roster and the cap: each slot filled by an eligible player, no
 * player twice, every pick priced for this slate. `partial` allows empty slots (saving as you go).
 */
export function checkLineup(picks: LineupPick[], roster: RosterSlot[], cap: number, players: Map<string, LineupPlayer>, partial = false): LineupCheck {
  const errors: string[] = [];
  const seen = new Set<string>();
  const used = new Map<string, number>();
  let spent = 0;
  for (const pick of picks) {
    const slot = roster.find((s) => s.id === pick.slot);
    if (!slot) {
      errors.push(`There's no ${pick.slot} spot.`);
      continue;
    }
    const p = players.get(pick.playerId);
    if (!p) {
      errors.push("A player in the lineup isn't playing in this slate.");
      continue;
    }
    if (seen.has(p.id)) errors.push("A player is in the lineup twice.");
    seen.add(p.id);
    if (!slot.eligible.includes(p.group)) errors.push(`That player can't play ${slot.label}.`);
    used.set(slot.id, (used.get(slot.id) ?? 0) + 1);
    spent += p.price;
  }
  let open = 0;
  for (const slot of roster) {
    const n = used.get(slot.id) ?? 0;
    if (n > slot.count) errors.push(`Too many players at ${slot.label}.`);
    if (n < slot.count) open += slot.count - n;
  }
  if (!partial && open > 0) errors.push(`Fill every spot (${open} still open).`);
  if (spent > cap) errors.push(`That's ${spent - cap} over the cap of ${cap}.`);
  return { ok: errors.length === 0, errors: [...new Set(errors)], spent, open };
}

export const rosterSize = (roster: RosterSlot[]) => roster.reduce((n, s) => n + s.count, 0);
