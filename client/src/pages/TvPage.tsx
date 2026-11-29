// The TV view (routes.table "/tv"): nobody touches it. It rotates between the running
// contests: the current slate's standings (paged when they don't fit), the season's leaders
// with movers, the top players tonight, and a "Join at" QR. Sized in vh, so it reads the same
// across a bar at 720p, 1080p and 4K. It survives network blips and reloads itself when the
// app is updated.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { JoinAddress, VenueAnnouncement } from "@bargames/gamekit/client";
import { isOnBox, joinDisplay, tableMode, type TableModeController } from "@bargames/sdk/client";
import type { ContestView, StandingRow } from "@fantasy/shared";
import { usePoll } from "../api";
import { Qr } from "../ui/Qr";
import { Move, pts, StandingsTable } from "../ui/Standings";
import { useVenue } from "../useVenue";

const ROTATE_MS = 20_000;
const PAGE_MS = 8000;

function PagedTable({ rows, label }: { rows: StandingRow[]; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [per, setPer] = useState(9);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const rowH = (window.innerHeight * 6.6) / 100;
      setPer(Math.max(3, Math.floor((el.clientHeight - rowH * 1.4) / rowH)));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const [page, setPage] = useState(0);
  useEffect(() => {
    setPage(0);
    if (pages < 2) return;
    const t = setInterval(() => setPage((p) => (p + 1) % pages), PAGE_MS);
    return () => clearInterval(t);
  }, [pages]);
  const p = Math.min(page, pages - 1);
  return (
    <div className="tv-table" ref={box}>
      <StandingsTable rows={rows.slice(p * per, p * per + per)} label={label} showMoves={false} empty="No lineups yet: scan the code to play." />
      {pages > 1 && (
        <div className="page-dots">
          {Array.from({ length: pages }, (_, i) => (
            <span key={i} className={i === p ? "on" : ""} />
          ))}
        </div>
      )}
    </div>
  );
}

/** "New leader" for a few seconds when the slate's top spot changes. */
function useLeaderFlash(c: ContestView): string | null {
  const rows = c.current?.standings ?? [];
  const top = rows.filter((r) => r.place === 1 && r.points > 0);
  const key = top.length === 1 ? top[0]!.handle : "";
  const prev = useRef<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    const was = prev.current;
    prev.current = key;
    if (was === null || !key || was === key) return;
    setShown(key);
    const t = setTimeout(() => setShown(null), 6000);
    return () => clearTimeout(t);
  }, [key]);
  return shown;
}

const STATE_WORD = { open: "Lineups open", upcoming: "Coming up", live: "Live", final: "Final" } as const;

function Board({ c, join }: { c: ContestView; join: { url: string; short: string } }) {
  const s = c.current;
  const leader = useLeaderFlash(c);
  const slateRows = s?.standings ?? [];
  const movers = c.season.filter((r) => (r.move ?? 0) > 0).sort((a, b) => (b.move ?? 0) - (a.move ?? 0)).slice(0, 3);
  const showSlate = slateRows.length > 0;
  return (
    <div className="tv-board">
      <header className="tv-head">
        <div className="grow">
          <div className="sub">
            {c.sportName} {s ? `· ${s.label}` : ""}
          </div>
          <h1>{c.name}</h1>
        </div>
        {s && <span className={`chip ${s.state === "live" ? "live" : s.state === "final" ? "final" : ""}`}>{STATE_WORD[s.state]}</span>}
      </header>
      <div className="tv-body">
        <main className="tv-main">
          <h3>{showSlate ? (s!.from === s!.to ? "Tonight" : "This week") : "Season"}</h3>
          <PagedTable rows={showSlate ? slateRows : c.season} label={showSlate ? "Pts" : "Total"} />
        </main>
        <aside className="tv-side">
          {showSlate && c.season.length > 0 && (
            <section>
              <h3>Season</h3>
              <div className="lines">
                {c.season.slice(0, 4).map((r) => (
                  <div key={r.entryId} className="line">
                    <span>
                      {r.place}. {r.handle}
                      <Move move={r.move} />
                    </span>
                    <b>{pts(r.points)}</b>
                  </div>
                ))}
              </div>
            </section>
          )}
          {movers.length > 0 && (
            <section>
              <h3>Movers</h3>
              <div className="lines">
                {movers.map((r) => (
                  <div key={r.entryId} className="line">
                    <span>
                      <span className="move up">▲{r.move}</span> {r.handle}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
          {s && s.topPlayers.length > 0 && (
            <section>
              <h3>Top players{s.from === s.to ? " tonight" : ""}</h3>
              <div className="lines">
                {s.topPlayers.slice(0, 4).map((p) => (
                  <div key={p.playerId} className="line">
                    <span>
                      {p.name} <span className="muted">{p.team}</span>
                    </span>
                    <b>{pts(p.points)}</b>
                  </div>
                ))}
              </div>
            </section>
          )}
          {c.prizes && (
            <section>
              <h3>Prize</h3>
              <div className="lines">
                <span>{c.prizes}</span>
              </div>
            </section>
          )}
          <section className="tv-qr">
            <Qr text={join.url} size={190} />
            <JoinAddress url={join.short} label="Play free at" lines={3} minScale={0.8} />
          </section>
        </aside>
      </div>
      {leader && (
        <div className="tv-toast" key={leader}>
          New leader: {leader}
        </div>
      )}
    </div>
  );
}

export function TvPage() {
  const venue = useVenue();
  const tv = usePoll<{ name: string; contests: ContestView[] }>("/api/tv", 10_000);
  const cfg = usePoll<{ build: string }>("/api/config", 5 * 60_000).data;
  const tm = useRef<TableModeController | null>(null);

  // On a box: hide the pointer, keep the screen awake, mark the page as a shared screen.
  useEffect(() => {
    if (!venue) return;
    const t = tableMode(venue);
    tm.current = t;
    return () => {
      t.stop();
      if (tm.current === t) tm.current = null;
    };
  }, [venue]);
  useEffect(() => tm.current?.setState(tv.error ? "reconnecting" : "connected"), [tv.error]);

  // A TV left on for days picks up a new version by itself.
  const build = useRef<string | null>(null);
  useEffect(() => {
    if (!cfg?.build) return;
    if (build.current && build.current !== cfg.build) location.reload();
    build.current = cfg.build;
  }, [cfg?.build]);

  const contests = tv.data?.contests ?? [];
  const [idx, setIdx] = useState(0);
  const key = contests.map((c) => c.id).join(",");
  useEffect(() => {
    if (contests.length < 2) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % contests.length), ROTATE_MS);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    document.title = `${tv.data?.name ?? "Fantasy League"} TV`;
  }, [tv.data?.name]);

  const join = joinDisplay(isOnBox(venue) ? venue : null, "/");
  const shown = contests.length ? contests[idx % contests.length] : undefined;
  return (
    <div className="tv">
      <VenueAnnouncement ctx={venue} />
      <div className="tv-frame">
        {shown ? (
          <Board key={shown.id} c={shown} join={join} />
        ) : (
          <div className="tv-idle">
            <h1>{tv.data?.name ?? "Fantasy League"}</h1>
            <p>{tv.data ? "No contest running right now. Ask the staff what's next." : "Loading…"}</p>
            <div className="tv-qr" style={{ marginTop: "2vh" }}>
              <Qr text={join.url} size={190} />
              <JoinAddress url={join.short} label="Play free at" lines={2} minScale={0.8} />
            </div>
          </div>
        )}
      </div>
      {contests.length > 1 && (
        <div className="tv-rotation">
          {contests.map((c, i) => (
            <span key={c.id} className={i === idx % contests.length ? "on" : ""} />
          ))}
        </div>
      )}
    </div>
  );
}
