// The patron page (routes.player "/"): pick a contest, build a lineup under the cap, watch
// points come in, check the standings. Anyone can look; entering needs a member (the box's
// check-in), or the pretend member picker in local development.

import { useEffect, useMemo, useState } from "react";
import { checkInWords, shortDay, shortTime, SPORTS, type ContestView, type MeView, type MyEntryView, type PoolPlayer, type RosterSlot, type SlateView } from "@fantasy/shared";
import { ApiError, get, request, usePoll } from "../api";
import { pts, StandingsTable } from "../ui/Standings";
import { useVenue } from "../useVenue";

type ContestItem = ContestView & { mine: boolean };
interface Config {
  gameName: string;
  timezone: string;
}

const STATUS_WORD: Record<string, string> = { questionable: "Questionable", doubtful: "Doubtful", out: "Out", ir: "Injured reserve", suspended: "Suspended" };

function useHash(): [string, (h: string) => void] {
  const [h, setH] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const on = () => setH(location.hash.slice(1));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [h, (next) => (location.hash = next)];
}

export function PhonePage() {
  useVenue();
  const cfg = usePoll<Config>("/api/config", 300_000).data;
  const me = usePoll<MeView>("/api/me", 60_000);
  const list = usePoll<{ contests: ContestItem[] }>("/api/contests", 20_000);
  const [hash, setHash] = useHash();
  const contestId = hash.startsWith("c=") ? hash.slice(2) : "";
  const tz = cfg?.timezone ?? "America/New_York";
  useEffect(() => {
    document.title = cfg?.gameName ?? "Fantasy League";
  }, [cfg?.gameName]);

  return (
    <div className="phone">
      <header className="ph-head">
        <h1>{cfg?.gameName ?? "Fantasy League"}</h1>
        <Who me={me.data} />
      </header>
      {me.data && !me.data.patron && <SignIn me={me.data} onChange={me.reload} />}
      {me.data?.patron && me.data.devPicker && <DevPicker me={me.data} onChange={me.reload} />}
      {contestId ? (
        <ContestPage id={contestId} me={me.data} tz={tz} onBack={() => setHash("")} onChanged={list.reload} />
      ) : (
        <ContestList list={list.data?.contests ?? null} error={list.error} tz={tz} open={(id) => setHash(`c=${id}`)} />
      )}
      <p className="muted small">Free to play. Prizes are venue rewards, never cash.</p>
    </div>
  );
}

function Who({ me }: { me: MeView | null }) {
  const p = me?.patron;
  if (!p) return null;
  return (
    <div className="who">
      <span className="avatar">{p.handle.slice(0, 1).toUpperCase()}</span>
      <b>{p.handle}</b>
    </div>
  );
}

function SignIn({ me, onChange }: { me: MeView; onChange: () => void }) {
  if (me.devPicker) return <DevPicker me={me} onChange={onChange} />;
  return (
    <div className="card stack">
      <b>Play along</b>
      <p className="muted" style={{ margin: 0 }}>
        Anyone can watch the standings. To pick a team, check in at the bar and scan the code it shows you: that makes this phone yours.
      </p>
      {me.signInUrl ? (
        <a className="button primary" href={me.signInUrl}>
          Sign in as a patron
        </a>
      ) : (
        <p className="muted small" style={{ margin: 0 }}>
          Signing in works on the venue's own network.
        </p>
      )}
    </div>
  );
}

function devCheckIn(p: MeView["patron"]): string {
  if (!p?.checkedInRecently) return "";
  if (!p.lastVisitAt) return "today";
  const h = Math.round((Date.now() - Date.parse(p.lastVisitAt)) / 3_600_000);
  return h >= 6 ? "8h" : h >= 2 ? "3h" : "now";
}

/** Local development only: be one of the pretend members. */
function DevPicker({ me, onChange }: { me: MeView; onChange: () => void }) {
  const members = usePoll<{ members: { memberId: string; handle: string }[] }>("/api/dev/members", 600_000).data?.members ?? [];
  // The pretend check-in: none, "now", an older box's "today" (no time), or some hours ago.
  const [checkedIn, setCheckedIn] = useState<string>(devCheckIn(me.patron));
  const pick = async (memberId: string | null, when = checkedIn) => {
    const value = when === "now" ? true : when === "today" ? "today" : when.endsWith("h") ? new Date(Date.now() - parseInt(when, 10) * 3_600_000).toISOString() : false;
    await request("POST", "/api/dev/member", { memberId, checkedIn: value });
    onChange();
  };
  return (
    <details className="card dev-picker" open={!me.patron}>
      <summary>Pretend member (development only)</summary>
      <div className="stack" style={{ marginTop: 10 }}>
        <div className="row">
          {members.map((m) => (
            <button key={m.memberId} className={me.patron?.memberId === m.memberId ? "primary small" : "small"} onClick={() => void pick(m.memberId)}>
              {m.handle}
            </button>
          ))}
          {me.patron && (
            <button className="small" onClick={() => void pick(null)}>
              Sign out
            </button>
          )}
        </div>
        <label>
          Checked in{" "}
          <select
            value={checkedIn}
            onChange={(e) => {
              setCheckedIn(e.target.value);
              if (me.patron) void pick(me.patron.memberId, e.target.value);
            }}
          >
            <option value="">never</option>
            <option value="now">just now</option>
            <option value="3h">3 hours ago</option>
            <option value="8h">8 hours ago</option>
            <option value="today">today (older box, no time)</option>
          </select>
        </label>
      </div>
    </details>
  );
}

function slateLine(c: ContestView, tz: string): string {
  const s = c.current;
  if (!s) return c.status === "ended" ? "Finished" : "";
  if (s.state === "final") return `${s.label}: final`;
  if (s.state === "live") return `${s.label}: games on now`;
  if (c.lockRule === "slate" && s.firstStart) return `${s.label}: lineups lock ${shortTime(s.firstStart, tz)}`;
  return `${s.label}: lineups lock as each game starts`;
}

function ContestList({ list, error, tz, open }: { list: ContestItem[] | null; error: string; tz: string; open: (id: string) => void }) {
  if (error && !list) return <p className="error">{error}</p>;
  if (!list) return <p className="muted">Loading…</p>;
  const live = list.filter((c) => c.status === "live");
  const past = list.filter((c) => c.status === "ended");
  if (!list.length)
    return (
      <div className="card">
        <b>No contests right now.</b>
        <p className="muted">Ask the staff what's coming up.</p>
      </div>
    );
  return (
    <div className="stack">
      {live.map((c) => (
        <button key={c.id} className="card contest-card" onClick={() => open(c.id)}>
          <div className="spread">
            <span className="chip">{c.sportName}</span>
            {c.mine ? <span className="chip final">You're in</span> : <span className="chip">{c.entries} playing</span>}
          </div>
          <h2>{c.name}</h2>
          <span className="muted small">
            {shortDay(c.startDate)} - {shortDay(c.endDate)} · {slateLine(c, tz)}
          </span>
          {c.prizes && <span className="small">🏆 {c.prizes}</span>}
          {c.season[0] && c.season[0].points > 0 && (
            <span className="small">
              Leader: <b>{c.season.filter((r) => r.place === 1).map((r) => r.handle).join(", ")}</b> ({pts(c.season[0].points)})
            </span>
          )}
        </button>
      ))}
      {past.length > 0 && <h3 className="muted">Finished</h3>}
      {past.map((c) => (
        <button key={c.id} className="card contest-card" onClick={() => open(c.id)}>
          <span className="chip">{c.sportName}</span>
          <h2>{c.name}</h2>
          <span className="muted small">
            {shortDay(c.startDate)} - {shortDay(c.endDate)} · Winner: {c.season.filter((r) => r.place === 1).map((r) => r.handle).join(", ") || "none"}
          </span>
        </button>
      ))}
    </div>
  );
}

type Tab = "team" | "standings" | "rules";

function ContestPage({ id, me, tz, onBack, onChanged }: { id: string; me: MeView | null; tz: string; onBack: () => void; onChanged: () => void }) {
  const detail = usePoll<{ contest: ContestView; me: MyEntryView | null }>(`/api/contests/${id}`, 12_000);
  const [tab, setTab] = useState<Tab>("team");
  const c = detail.data?.contest;
  if (detail.error && !c)
    return (
      <div className="stack">
        <button className="link back" onClick={onBack}>
          ← All contests
        </button>
        <p className="error">{detail.error}</p>
      </div>
    );
  if (!c) return <p className="muted">Loading…</p>;
  return (
    <div className="stack">
      <button className="link back" onClick={onBack}>
        ← All contests
      </button>
      <div>
        <span className="chip">{c.sportName}</span>
        <h2 style={{ marginTop: 8 }}>{c.name}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          {slateLine(c, tz)}
        </p>
      </div>
      <div className="tabs">
        {(["team", "standings", "rules"] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
            {t === "team" ? "My team" : t === "standings" ? "Standings" : "How it works"}
          </button>
        ))}
      </div>
      {tab === "team" && <TeamTab c={c} mine={detail.data!.me} me={me} tz={tz} onSaved={() => (detail.reload(), onChanged())} />}
      {tab === "standings" && <StandingsTab c={c} mine={detail.data!.me} />}
      {tab === "rules" && <RulesTab c={c} />}
    </div>
  );
}

/** The roster as one row per spot: QB, RB, RB, WR… */
const spots = (roster: RosterSlot[]) => roster.flatMap((s) => Array.from({ length: s.count }, () => s));

function TeamTab({ c, mine, me, tz, onSaved }: { c: ContestView; mine: MyEntryView | null; me: MeView | null; tz: string; onSaved: () => void }) {
  const s = c.current;
  const [pool, setPool] = useState<PoolPlayer[] | null>(null);
  const [draft, setDraft] = useState<(string | null)[] | null>(null);
  const [guess, setGuess] = useState("");
  const [picking, setPicking] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const slotList = useMemo(() => spots(c.roster), [c.roster]);

  const loadPool = () =>
    void get<{ players: PoolPlayer[] }>(`/api/contests/${c.id}/pool`)
      .then((r) => setPool(r.players))
      .catch(() => setPool([]));
  useEffect(loadPool, [c.id, s?.id]);
  // The saved lineup, spot by spot (until the patron starts editing).
  useEffect(() => {
    if (draft !== null) return;
    const out: (string | null)[] = slotList.map(() => null);
    for (const p of mine?.lineup?.picks ?? []) {
      const i = slotList.findIndex((sl, k) => sl.id === p.slot && out[k] === null);
      if (i >= 0) out[i] = p.playerId;
    }
    setDraft(out);
    if (mine?.lineup?.tiebreakGuess !== undefined) setGuess(String(mine.lineup.tiebreakGuess));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine?.lineup?.updatedAt, slotList]);

  if (c.status !== "live" || !s) return <FinalTeam mine={mine} />;
  const byId = new Map((pool ?? []).map((p) => [p.id, p]));
  const savedPicks = new Map((mine?.picks ?? []).map((p) => [p.playerId, p]));
  const d = draft ?? slotList.map(() => null);
  const priceOf = (id: string) => byId.get(id)?.price ?? savedPicks.get(id)?.price ?? 0;
  const spent = d.reduce((n, id) => n + (id ? priceOf(id) : 0), 0);
  const left = c.cap - spent;
  const savedKey = JSON.stringify(mine?.lineup?.picks.map((p) => [p.slot, p.playerId]).sort() ?? []);
  const draftKey = JSON.stringify(d.map((id, i) => (id ? [slotList[i]!.id, id] : null)).filter(Boolean).sort());
  const dirty = savedKey !== draftKey || (c.tiebreak.kind === "total" && guess !== String(mine?.lineup?.tiebreakGuess ?? ""));
  const patron = me?.patron;
  const blockedByCheckIn = !!me?.checkInRequired && !!patron && !me.checkInOk;
  const slateLocked = c.lockRule === "slate" && s.state !== "open";
  const isLocked = (id: string) => slateLocked || byId.get(id)?.locked || savedPicks.get(id)?.locked || false;
  const canEdit = !!patron && !blockedByCheckIn && !slateLocked && s.state !== "final";

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const picks = d.map((id, i) => (id ? { slot: slotList[i]!.id, playerId: id } : null)).filter(Boolean);
      const r = await request<{ warnings: string[] }>("PUT", `/api/contests/${c.id}/lineup`, { picks, tiebreakGuess: guess === "" ? null : Number(guess) });
      setMsg({ kind: "ok", text: ["Saved.", ...r.warnings].join(" ") });
      setDraft(null);
      onSaved();
    } catch (err) {
      setMsg({ kind: "bad", text: err instanceof ApiError ? err.message : "That didn't save." });
      if (err instanceof ApiError && err.status === 409) loadPool();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {blockedByCheckIn && <div className="banner warn">Check in at the bar {checkInWords(me.checkInHours)} to change your lineup.</div>}
      {slateLocked && <div className="banner">Lineups for {s.label} are locked. Points update as the games go.</div>}
      {mine && (s.state === "live" || s.state === "final") && (
        <div className="card spread">
          <div>
            <div className="muted small">{s.label}</div>
            <b style={{ fontSize: "1.6em" }}>{pts(mine.total)}</b> pts
          </div>
          <div style={{ textAlign: "right" }}>
            {mine.place && <div>Place {mine.place}</div>}
            {mine.seasonPlace && <div className="muted small">Season: #{mine.seasonPlace} · {pts(mine.seasonPoints ?? 0)}</div>}
          </div>
        </div>
      )}
      {mine && mine.awards.length > 0 && (
        <div className="card stack">
          <b>Your venue points: {mine.awards.reduce((n, a) => n + a.points, 0)}</b>
          {mine.awards.map((a, i) => (
            <span key={i} className="small">
              +{a.points} {a.note.split(" · ").slice(1).join(" · ")} {!a.given && <span className="muted">(on the way)</span>}
            </span>
          ))}
        </div>
      )}
      <div>
        <div className="spread small">
          <span>
            Cap <b>{c.cap}</b> · spent <b>{spent}</b>
          </span>
          <b className={left < 0 ? "error" : ""}>{left} left</b>
        </div>
        <div className={`cap-bar ${left < 0 ? "over" : ""}`}>
          <span style={{ width: `${Math.min(100, (spent / c.cap) * 100)}%` }} />
        </div>
      </div>
      {slotList.map((sl, i) => {
        const id = d[i];
        if (!id)
          return (
            <button key={i} className="slot empty" disabled={!canEdit} onClick={() => setPicking(i)}>
              <span className="pos">{sl.label}</span>
              <span className="muted">{canEdit ? "Tap to pick a player" : "Empty"}</span>
              <span />
            </button>
          );
        const p = byId.get(id);
        const saved = savedPicks.get(id);
        const locked = isLocked(id);
        const warning = saved?.warning ?? (p && p.status !== "active" ? STATUS_WORD[p.status] : undefined);
        return (
          <div key={i} className="slot">
            <span className="pos">{sl.label}</span>
            <div className="who-line">
              <b>{p?.name ?? saved?.name ?? "Player"}</b>
              <span className="muted small">
                {p?.team ?? saved?.team} {p?.position ?? saved?.position} · cost {priceOf(id)} {p?.matchup ? `· ${p.matchup}` : ""}
              </span>
              <div className="row" style={{ gap: 6, marginTop: 4 }}>
                {locked && <span className="chip lock">🔒 Started</span>}
                {saved?.live && <span className="chip live">Live</span>}
                {warning && <span className="chip warn">{warning}</span>}
              </div>
            </div>
            {saved && (s.state === "live" || s.state === "final") ? (
              <span className="pts">{pts(saved.points)}</span>
            ) : canEdit && !locked ? (
              <button className="small" onClick={() => setDraft(d.map((x, k) => (k === i ? null : x)))} aria-label={`Remove ${p?.name ?? "player"}`}>
                ✕
              </button>
            ) : (
              <span />
            )}
          </div>
        );
      })}
      {c.tiebreak.kind === "total" && s.tiebreakGame && (
        <label>
          Tiebreak: total points in {s.tiebreakGame.label}
          <input type="text" inputMode="numeric" value={guess} disabled={!canEdit} maxLength={3} onChange={(e) => setGuess(e.target.value.replace(/\D/g, ""))} />
        </label>
      )}
      {msg && <div className={`banner ${msg.kind === "bad" ? "bad" : ""}`}>{msg.text}</div>}
      {!patron && <p className="muted">Sign in as a patron to pick a team.</p>}
      {canEdit && dirty && (
        <div className="save-bar">
          <div>
            <button onClick={() => (setDraft(null), setMsg(null))} disabled={busy}>
              Undo
            </button>
            <button className="primary" onClick={() => void save()} disabled={busy || left < 0}>
              {left < 0 ? `${-left} over the cap` : busy ? "Saving…" : mine?.lineup ? "Save changes" : "Enter with this team"}
            </button>
          </div>
        </div>
      )}
      {picking !== null && pool && (
        <Picker
          slot={slotList[picking]!}
          pool={pool}
          taken={new Set(d.filter((x): x is string => !!x))}
          left={left}
          tz={tz}
          onPick={(id) => {
            setDraft(d.map((x, k) => (k === picking ? id : x)));
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}

function Picker({ slot, pool, taken, left, onPick, onClose }: { slot: RosterSlot; pool: PoolPlayer[]; taken: Set<string>; left: number; tz: string; onPick: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [team, setTeam] = useState("");
  const [sort, setSort] = useState<"price" | "fppg" | "cheap">("price");
  const eligible = pool.filter((p) => slot.eligible.includes(p.group) && !taken.has(p.id));
  const teams = [...new Set(eligible.map((p) => p.team))].sort();
  const needle = q.trim().toLowerCase();
  const shown = eligible
    .filter((p) => (!team || p.team === team) && (!needle || p.name.toLowerCase().includes(needle)))
    .sort((a, b) => (sort === "price" ? b.price - a.price : sort === "cheap" ? a.price - b.price : b.fppg - a.fppg) || a.name.localeCompare(b.name))
    .slice(0, 150);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet-body" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Pick a ${slot.label}`}>
        <div className="sheet-head">
          <div className="spread">
            <b>
              Pick a {slot.label} · {left} left
            </b>
            <button className="small" onClick={onClose}>
              Close
            </button>
          </div>
          <input type="search" placeholder="Search players" value={q} onChange={(e) => setQ(e.target.value)} autoCapitalize="none" />
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <select value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team">
              <option value="">All teams</option>
              {teams.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort">
              <option value="price">Priciest first</option>
              <option value="cheap">Cheapest first</option>
              <option value="fppg">Most points per game</option>
            </select>
          </div>
        </div>
        <div className="sheet-list">
          {shown.length === 0 && <p className="muted">Nobody matches.</p>}
          {shown.map((p) => {
            const over = p.price > left;
            const cant = p.locked || over;
            return (
              <button key={p.id} className={`player-row ${cant ? "cant" : ""}`} disabled={cant} onClick={() => onPick(p.id)}>
                <b>{p.name}</b>
                <span className="price">{p.price}</span>
                <span className="meta">
                  <span>
                    {p.team} {p.position}
                  </span>
                  {p.matchup && <span>· {p.matchup}</span>}
                  <span>· {pts(p.fppg)} pts/game</span>
                  {p.status !== "active" && <span className="chip warn">{STATUS_WORD[p.status] ?? p.status}</span>}
                  {p.locked && <span className="chip lock">🔒 Game started</span>}
                  {!p.locked && over && <span className="chip">{p.price - left} over</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function FinalTeam({ mine }: { mine: MyEntryView | null }) {
  if (!mine) return <p className="muted">You didn't play this one.</p>;
  return (
    <div className="stack">
      <div className="card spread">
        <b>Your last lineup</b>
        <b>{pts(mine.total)} pts</b>
      </div>
      {mine.picks.map((p) => (
        <div key={p.playerId} className="slot">
          <span className="pos">{p.slot}</span>
          <div className="who-line">
            <b>{p.name}</b>
            <span className="muted small">
              {p.team} {p.position}
            </span>
          </div>
          <span className="pts">{pts(p.points)}</span>
        </div>
      ))}
    </div>
  );
}

function StandingsTab({ c, mine }: { c: ContestView; mine: MyEntryView | null }) {
  const [view, setView] = useState<"slate" | "season">("slate");
  const [past, setPast] = useState<string>("");
  const pastSlate = usePoll<{ slate: SlateView }>(past ? `/api/contests/${c.id}/slates/${past}` : null, 60_000).data?.slate;
  const s = past && pastSlate ? pastSlate : c.current;
  return (
    <div className="stack">
      <div className="tabs">
        <button className={view === "slate" ? "on" : ""} onClick={() => setView("slate")}>
          {c.current?.label ?? "This slate"}
        </button>
        <button className={view === "season" ? "on" : ""} onClick={() => setView("season")}>
          Season
        </button>
      </div>
      {view === "slate" && s && (
        <>
          <StandingsTable rows={s.standings} me={mine?.entryId} showMoves={false} />
          {s.topPlayers.length > 0 && (
            <div className="card">
              <b>Top players</b>
              {s.topPlayers.map((p) => (
                <div key={p.playerId} className="spread small" style={{ padding: "4px 0" }}>
                  <span>
                    {p.name} <span className="muted">{p.team}</span>
                  </span>
                  <b>{pts(p.points)}</b>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {view === "season" && <StandingsTable rows={c.season} me={mine?.entryId} label="Total" />}
      {c.slates.some((x) => x.state === "final") && (
        <div className="card stack">
          <b>Past slates</b>
          {c.slates
            .filter((x) => x.state === "final")
            .map((x) => (
              <button key={x.id} className="small" onClick={() => (setPast(x.id), setView("slate"))} style={{ justifyContent: "space-between" }}>
                <span>{x.label}</span>
                <span className="muted">🏆 {x.winners.join(", ") || "no winner"}</span>
              </button>
            ))}
          {past && (
            <button className="link" onClick={() => setPast("")}>
              Back to the current slate
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** "50 for playing · 100 for a round win · 1st 500, 2nd 250" */
function pointsWords(mp: NonNullable<ContestView["memberPoints"]>): string[] {
  const out: string[] = [];
  if (mp.played) out.push(`${mp.played} for playing`);
  if (mp.roundWin) out.push(`${mp.roundWin} for winning a round`);
  const places = mp.places.map((n, i) => (n ? `${["1st", "2nd", "3rd"][i]} ${n}` : "")).filter(Boolean);
  if (places.length) out.push(`${places.join(", ")} at the end`);
  return out;
}

function RulesTab({ c }: { c: ContestView }) {
  const def = c.scoring.rules.length ? { scoring: c.scoring } : SPORTS[c.sport].fantasy;
  return (
    <div className="stack">
      <div className="card stack">
        <b>Prizes</b>
        <span>{c.prizes || "Ask the staff."}</span>
        <span className="muted small">Free to enter. Prizes are venue rewards or items, never cash.</span>
      </div>
      {c.memberPoints && (
        <div className="card stack">
          <b>Venue points</b>
          <span>{pointsWords(c.memberPoints).join(" · ")}</span>
          <span className="muted small">They go on your member balance at the bar.</span>
        </div>
      )}
      <div className="card stack">
        <b>Your team</b>
        <span>
          {c.roster.map((r) => `${r.count > 1 ? `${r.count} ` : ""}${r.label}`).join(", ")}, for {c.cap} or less.
        </span>
        <span className="muted small">
          {c.lockRule === "slate" ? "The whole lineup locks when the slate's first game starts." : "Each player locks when their game starts; change the rest until theirs do."} Several people can pick the same player.
          {c.tiebreak.kind === "total" ? " Ties are broken by the closest guess of the tiebreak game's total points." : " Ties share a place."}
        </span>
      </div>
      {def && (
        <div className="card stack">
          <b>Scoring</b>
          <table className="plain">
            <tbody>
              {def.scoring.rules.map((r) => (
                <tr key={r.stat}>
                  <td>{r.label}</td>
                  <td className="num">{r.points > 0 ? "+" : ""}{r.points}</td>
                </tr>
              ))}
              {def.scoring.bonuses.map((b) => (
                <tr key={b.label}>
                  <td>{b.label}</td>
                  <td className="num">{b.points > 0 ? "+" : ""}{b.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
