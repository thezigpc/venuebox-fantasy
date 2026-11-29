// Fantasy points from raw stat lines. Always recomputed from the stored lines, so a stat
// correction from the source fixes every total by itself.

import type { ScoringTable } from "./types.js";

export function isScoringTable(v: unknown): v is ScoringTable {
  if (!v || typeof v !== "object") return false;
  const t = v as ScoringTable;
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n);
  return (
    Array.isArray(t.rules) &&
    Array.isArray(t.bonuses) &&
    t.rules.every((r) => r && typeof r.stat === "string" && typeof r.label === "string" && num(r.points)) &&
    t.bonuses.every((b) => b && typeof b.stat === "string" && typeof b.label === "string" && num(b.points) && num(b.min) && (b.max === undefined || num(b.max)))
  );
}

/** Rounded to two places: 0.1 per yard adds up in floating point. */
export const round2 = (n: number) => Math.round(n * 100) / 100;

export function scoreLine(stats: Record<string, number>, table: ScoringTable): number {
  let total = 0;
  for (const r of table.rules) total += (stats[r.stat] ?? 0) * r.points;
  for (const b of table.bonuses) {
    const v = stats[b.stat];
    if (v === undefined) continue;
    if (v >= b.min && (b.max === undefined || v <= b.max)) total += b.points;
  }
  return round2(total);
}

/** Each scoring line as a patron would read it: "Passing TD: 2 × 4 = 8". */
export function explainLine(stats: Record<string, number>, table: ScoringTable): { label: string; value: number; points: number }[] {
  const out: { label: string; value: number; points: number }[] = [];
  for (const r of table.rules) {
    const v = stats[r.stat] ?? 0;
    if (v) out.push({ label: r.label, value: v, points: round2(v * r.points) });
  }
  for (const b of table.bonuses) {
    const v = stats[b.stat];
    if (v !== undefined && v >= b.min && (b.max === undefined || v <= b.max) && b.points) out.push({ label: b.label, value: 1, points: b.points });
  }
  return out;
}
