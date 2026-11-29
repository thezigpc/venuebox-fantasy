// Places from points. Ties share a place ("1, 1, 3"), unless the contest breaks them with
// the "total" tiebreak: the guess closest to the tiebreak game's total points goes first
// (no guess goes last among the tied); equal distances still share.

import type { Tiebreak } from "./types.js";

export interface Ranked<T> {
  item: T;
  place: number;
}

export function rank<T>(items: T[], points: (t: T) => number, opts: { tiebreak?: Tiebreak; guess?: (t: T) => number | undefined; actualTotal?: number } = {}): Ranked<T>[] {
  const useTotal = opts.tiebreak?.kind === "total" && opts.actualTotal !== undefined && !!opts.guess;
  const dist = (t: T) => {
    if (!useTotal) return 0;
    const g = opts.guess!(t);
    return g === undefined ? Number.POSITIVE_INFINITY : Math.abs(g - opts.actualTotal!);
  };
  const sorted = [...items].sort((a, b) => points(b) - points(a) || dist(a) - dist(b));
  const out: Ranked<T>[] = [];
  sorted.forEach((item, i) => {
    const prev = out[i - 1];
    const same = prev && points(prev.item) === points(item) && dist(prev.item) === dist(item);
    out.push({ item, place: same ? prev.place : i + 1 });
  });
  return out;
}

/** "1st", "2nd", "T-3rd". */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}
