// A standings table: place, handle (with movers), points. Rows that just changed glow.
// Handles only: nothing here ever shows who a patron is beyond what they're called.

import { useEffect, useRef, useState } from "react";
import type { StandingRow } from "@fantasy/shared";

export const pts = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: n % 1 ? 1 : 0 });

function useChanged(rows: StandingRow[]): Set<string> {
  const prev = useRef(new Map<string, string>());
  const [changed, setChanged] = useState(new Set<string>());
  useEffect(() => {
    const next = new Map(rows.map((r) => [r.entryId, `${r.place}:${r.points}`]));
    const diff = new Set<string>();
    if (prev.current.size) for (const [id, sig] of next) if (prev.current.get(id) !== sig) diff.add(id);
    prev.current = next;
    if (!diff.size) return;
    setChanged(diff);
    const t = setTimeout(() => setChanged(new Set()), 4000);
    return () => clearTimeout(t);
  }, [rows]);
  return changed;
}

export function Move({ move }: { move?: number }) {
  if (!move) return null;
  return <span className={`move ${move > 0 ? "up" : "down"}`}>{move > 0 ? `▲${move}` : `▼${-move}`}</span>;
}

export function StandingsTable({ rows, me, label = "Pts", showMoves = true, empty = "No lineups yet." }: { rows: StandingRow[]; me?: string; label?: string; showMoves?: boolean; empty?: string }) {
  const changed = useChanged(rows);
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <table className="standings">
      <thead>
        <tr>
          <th className="place">#</th>
          <th className="name">Player</th>
          <th className="num total">{label}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.entryId} className={`${r.place === 1 ? "first" : ""} ${me === r.entryId ? "me" : ""} ${changed.has(r.entryId) ? "flash" : ""}`}>
            <td className="place">{r.place}</td>
            <td className="name">
              {r.handle}
              {showMoves && <Move move={r.move} />}
            </td>
            <td className="num total">
              {pts(r.points)}
              {r.live && <span className="muted small"> live</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
