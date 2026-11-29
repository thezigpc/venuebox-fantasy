// The staff page (routes.admin "/admin"): what to run, contests (create, edit, start, end,
// prices), patrons (hide a handle, remove an entry), prizes (mark handed out, confirm
// winners), polling health per sport, the stats source and its key, and venue settings.
// Nothing starts by itself: the recommendations only fill in the form.

import { useEffect, useState, type ReactNode } from "react";
import { BoxAdminLink } from "@bargames/gamekit/client";
import { addDays, CHECK_IN_HOURS, shortDay, type Award, type ContestView, type MemberPoints, type OpenHours, type Payout, type PoolPlayer, type Recommendation, type RosterSlot, type ScoringTable, type SourceHealth, type SportId } from "@fantasy/shared";
import { adminApi, adminGet, ApiError, usePoll } from "../api";
import { AuthGate, useStaffAuth } from "../ui/Auth";
import { useVenue } from "../useVenue";

type AdminContest = ContestView & { format: string; slateMode: "week" | "day"; scoring: ScoringTable; payouts: Payout[]; confirmedAt?: string; purgedAt?: string; winners: string[]; createdAt: string };
interface AdminState {
  name: string;
  version: string;
  timezone: string;
  timezoneFromBox: boolean;
  onBox: boolean;
  /** false: a checked-in member came without a check-in time (an older box). */
  checkInTimes?: boolean;
  identity: "platform" | "dev" | "none";
  /** Venue points: who gives them here, and whether the venue switched them on (as last asked). */
  points: { kind: "platform" | "dev" | "none"; allowed: boolean | "unknown"; checkedAt?: string };
  awards: Award[];
  settings: { name: string; timezone: string; openHours: OpenHours; checkInRequired: boolean; checkInHours: number; memberPoints: MemberPoints; retentionDays: number; source: string; paidProvider: string; paidKeySet: boolean };
  sources: { id: string; label: string }[];
  sports: { id: SportId; name: string; playable: boolean; slateMode: "week" | "day"; defaults: { roster: RosterSlot[]; cap: number; scoring: ScoringTable } | null }[];
  health: (SourceHealth & { sportName: string; playersAt?: string })[];
  contests: AdminContest[];
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ago = (iso?: string) => {
  if (!iso) return "never";
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};

function useAction(after: () => void) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      if (done) setMsg({ ok: true, text: done });
      after();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? err.message : "That didn't work." });
    } finally {
      setBusy(false);
    }
  };
  return { busy, msg, run, setMsg };
}

const Msg = ({ msg }: { msg: { ok: boolean; text: string } | null }) => (msg ? <div className={`banner ${msg.ok ? "" : "bad"}`}>{msg.text}</div> : null);

export function AdminPage() {
  const venue = useVenue();
  const { phase, check, signOut } = useStaffAuth();
  return (
    <AuthGate title="Fantasy League staff" phase={phase} check={check}>
      <Admin onSignOut={() => void signOut()} venue={!!venue} />
    </AuthGate>
  );
}

function Admin({ onSignOut }: { onSignOut: () => void; venue: boolean }) {
  const venue = useVenue();
  const state = usePoll<AdminState>("/api/admin/state", 20_000, adminGet);
  const st = state.data;
  const [form, setForm] = useState<Partial<FormValues> | null>(null);
  useEffect(() => {
    document.title = "Fantasy League staff";
  }, []);
  if (!st) return <p className="muted center-page">{state.error || "Loading…"}</p>;
  const newContest = (v: Partial<FormValues>) => {
    setForm(v);
    setTimeout(() => document.getElementById("contest-form")?.scrollIntoView({ behavior: "smooth" }), 50);
  };
  return (
    <div className="admin">
      <div className="spread">
        <div>
          <h1 style={{ margin: 0 }}>{st.name}: staff</h1>
          <span className="muted small">
            Version {st.version} · {st.onBox ? "on the venue box" : "standalone"} · times in {st.timezone}
          </span>
        </div>
        <div className="row">
          <BoxAdminLink ctx={venue} />
          <button className="small" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>
      <nav>
        {[
          ["what", "What to run"],
          ["contests", "Contests"],
          ["patrons", "Patrons"],
          ["prizes", "Prizes"],
          ["health", "Polling"],
          ["sources", "Sources and keys"],
          ["settings", "Settings"],
        ].map(([id, label]) => (
          <a key={id} href={`#${id}`}>
            {label}
          </a>
        ))}
      </nav>
      {st.identity !== "platform" && (
        <div className="banner warn">
          {st.identity === "dev"
            ? "Not on a venue box: patrons are pretend members (development only)."
            : "Not on a venue box: patrons can watch but can't sign in to play."}
        </div>
      )}
      <WhatToRun st={st} onPick={newContest} />
      <Contests st={st} reload={state.reload} form={form} setForm={setForm} newContest={newContest} />
      <Patrons st={st} />
      <Prizes st={st} reload={state.reload} />
      <Health st={st} reload={state.reload} />
      <Sources st={st} reload={state.reload} />
      <Settings st={st} reload={state.reload} />
    </div>
  );
}

function Section({ id, title, children, intro }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="card stack">
      <h2>{title}</h2>
      {intro && <p className="muted" style={{ margin: 0 }}>{intro}</p>}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- what to run

function WhatToRun({ st, onPick }: { st: AdminState; onPick: (v: Partial<FormValues>) => void }) {
  const [days, setDays] = useState(14);
  const rec = usePoll<{ list: Recommendation[]; updating: boolean }>(`/api/admin/recommendations?days=${days}`, 30_000, adminGet);
  const list = rec.data?.list ?? [];
  const top = Math.max(1, ...list.map((r) => r.score));
  const today = new Date().toISOString().slice(0, 10);
  return (
    <Section id="what" title="What to run" intro="Every sport, ranked for the coming days: where it is in its season, how many games air while you're open, and big events. Pick one to fill in a new contest.">
      <div className="tabs" style={{ maxWidth: 420 }}>
        {[7, 14, 30].map((d) => (
          <button key={d} className={days === d ? "on" : ""} onClick={() => setDays(d)}>
            Next {d} days
          </button>
        ))}
      </div>
      {rec.data?.updating && <p className="muted small">Checking the live schedules… (the counts get exact in a minute)</p>}
      <div>
        {list.map((r) => (
          <div key={r.sport} className="rec">
            <span className="score">{r.score}</span>
            <div>
              <div>{r.reason}</div>
              <div className="bar">
                <span style={{ width: `${(r.score / top) * 100}%` }} />
              </div>
            </div>
            {r.playable ? (
              <button className="small" disabled={r.score === 0} onClick={() => onPick({ sport: r.sport, name: `${r.sportName} league`, startDate: today, endDate: addDays(today, days - 1) })}>
                Set up
              </button>
            ) : (
              <span className="chip">Scoring in 0.2.0</span>
            )}
          </div>
        ))}
      </div>
      {!list.length && <p className="muted">{rec.error || "Loading…"}</p>}
      <p className="muted small">Times are counted in {st.timezone} against your open hours (Settings).</p>
    </Section>
  );
}

// ---------------------------------------------------------------- contests

interface FormValues {
  id?: string;
  status?: string;
  name: string;
  sport: SportId;
  startDate: string;
  endDate: string;
  slateMode: "week" | "day";
  lockRule: "player" | "slate";
  tiebreak: "shared" | "total";
  cap: string;
  prizes: string;
  scoring?: ScoringTable;
}

function ContestForm({ st, initial, onDone, onCancel }: { st: AdminState; initial: Partial<FormValues>; onDone: () => void; onCancel: () => void }) {
  const playable = st.sports.filter((s) => s.playable);
  const sport = initial.sport ?? playable[0]!.id;
  const def = st.sports.find((s) => s.id === sport)!;
  const today = new Date().toISOString().slice(0, 10);
  const [v, setV] = useState<FormValues>({
    name: "",
    startDate: today,
    endDate: addDays(today, 27),
    slateMode: def.slateMode,
    lockRule: "player",
    tiebreak: "shared",
    cap: String(def.defaults?.cap ?? 100),
    prizes: "",
    ...initial,
    sport,
    scoring: initial.scoring ?? def.defaults?.scoring,
  });
  const [showScoring, setShowScoring] = useState(false);
  const act = useAction(onDone);
  const status = v.status ?? "draft";
  const draft = status === "draft";
  const ended = status === "ended";
  const set = (patch: Partial<FormValues>) => setV((x) => ({ ...x, ...patch }));
  const changeSport = (s: SportId) => {
    const d = st.sports.find((x) => x.id === s)!;
    set({ sport: s, slateMode: d.slateMode, cap: String(d.defaults?.cap ?? 100), scoring: d.defaults?.scoring, name: v.name || `${d.name} league` });
  };
  const submit = () =>
    act.run(async () => {
      const body: Record<string, unknown> = { name: v.name, prizes: v.prizes };
      if (!ended) Object.assign(body, { endDate: v.endDate, scoring: v.scoring });
      if (draft) Object.assign(body, { sport: v.sport, startDate: v.startDate, slateMode: v.slateMode, lockRule: v.lockRule, tiebreak: { kind: v.tiebreak }, cap: Number(v.cap) });
      if (v.id) await adminApi.put(`/contests/${v.id}`, body);
      else await adminApi.post("/contests", body);
    });
  return (
    <div className="card stack" id="contest-form" style={{ background: "var(--bg)" }}>
      <h3>{v.id ? `Edit ${v.name}` : "New contest"}</h3>
      <div className="form-grid">
        <label>
          Name
          <input value={v.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} placeholder="Sunday Funday" />
        </label>
        <label>
          Sport
          <select value={v.sport} disabled={!draft || !!v.id} onChange={(e) => changeSport(e.target.value as SportId)}>
            {playable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Starts
          <input type="date" value={v.startDate} disabled={!draft} onChange={(e) => set({ startDate: e.target.value })} />
        </label>
        <label>
          Ends
          <input type="date" value={v.endDate} disabled={ended} onChange={(e) => set({ endDate: e.target.value })} />
        </label>
        <label>
          Slates
          <select value={v.slateMode} disabled={!draft} onChange={(e) => set({ slateMode: e.target.value as "week" | "day" })}>
            <option value="week">Weekly (Tuesday to Monday)</option>
            <option value="day">Each game day</option>
          </select>
        </label>
        <label>
          Lineups lock
          <select value={v.lockRule} disabled={!draft} onChange={(e) => set({ lockRule: e.target.value as "player" | "slate" })}>
            <option value="player">Each player at their game's start</option>
            <option value="slate">Whole lineup at the first game</option>
          </select>
        </label>
        <label>
          Ties
          <select value={v.tiebreak} disabled={!draft} onChange={(e) => set({ tiebreak: e.target.value as "shared" | "total" })}>
            <option value="shared">Share the place</option>
            <option value="total">Closest guess of the last game's total points</option>
          </select>
        </label>
        <label>
          Cap
          <input type="text" inputMode="numeric" value={v.cap} disabled={!draft} onChange={(e) => set({ cap: e.target.value.replace(/\D/g, "") })} />
        </label>
      </div>
      <label>
        Prizes (venue rewards or items, never cash)
        <textarea rows={2} maxLength={500} value={v.prizes} onChange={(e) => set({ prizes: e.target.value })} placeholder="Weekly winner: a bucket of wings. Season winner: a $25 bar tab." />
      </label>
      {v.scoring && !ended && (
        <div>
          <button className="link" onClick={() => setShowScoring((x) => !x)}>
            {showScoring ? "Hide scoring" : "Edit scoring"}
          </button>
          {showScoring && <ScoringEditor table={v.scoring} onChange={(scoring) => set({ scoring })} />}
        </div>
      )}
      <Msg msg={act.msg} />
      <div className="row">
        <button className="primary" disabled={act.busy} onClick={() => void submit()}>
          {v.id ? "Save" : "Create as a draft"}
        </button>
        <button onClick={onCancel}>Cancel</button>
      </div>
      {!v.id && <p className="muted small">A draft isn't shown to patrons. Start it from the list when it's ready.</p>}
    </div>
  );
}

function ScoringEditor({ table, onChange }: { table: ScoringTable; onChange: (t: ScoringTable) => void }) {
  const num = (s: string) => (s === "" || s === "-" ? 0 : Number(s));
  return (
    <div className="scoring-grid" style={{ marginTop: 8 }}>
      {table.rules.map((r, i) => (
        <label key={`r${i}`}>
          {r.label}
          <input type="text" inputMode="decimal" defaultValue={String(r.points)} onChange={(e) => Number.isFinite(num(e.target.value)) && onChange({ ...table, rules: table.rules.map((x, k) => (k === i ? { ...x, points: num(e.target.value) } : x)) })} />
        </label>
      ))}
      {table.bonuses.map((b, i) => (
        <label key={`b${i}`}>
          {b.label}
          <input type="text" inputMode="decimal" defaultValue={String(b.points)} onChange={(e) => Number.isFinite(num(e.target.value)) && onChange({ ...table, bonuses: table.bonuses.map((x, k) => (k === i ? { ...x, points: num(e.target.value) } : x)) })} />
        </label>
      ))}
    </div>
  );
}

function Contests({ st, reload, form, setForm, newContest }: { st: AdminState; reload: () => void; form: Partial<FormValues> | null; setForm: (f: Partial<FormValues> | null) => void; newContest: (v: Partial<FormValues>) => void }) {
  const act = useAction(reload);
  const [prices, setPrices] = useState<string | null>(null);
  const order = { live: 0, draft: 1, ended: 2 } as Record<string, number>;
  const list = [...st.contests].sort((a, b) => order[a.status]! - order[b.status]! || b.startDate.localeCompare(a.startDate));
  return (
    <Section id="contests" title="Contests" intro="Several can run at once. Each patron enters each contest once. Free to enter, always.">
      {form ? (
        <ContestForm st={st} initial={form} onDone={() => (setForm(null), reload())} onCancel={() => setForm(null)} />
      ) : (
        <div>
          <button className="primary" onClick={() => newContest({})}>
            New contest
          </button>
        </div>
      )}
      <Msg msg={act.msg} />
      <div className="table-wrap">
        <table className="plain">
          <thead>
            <tr>
              <th>Contest</th>
              <th>Dates</th>
              <th>Now</th>
              <th>Entries</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id}>
                <td>
                  <b>{c.name}</b>
                  <div className="muted small">
                    {c.sportName} · {c.slateMode === "week" ? "weekly" : "daily"} · {c.lockRule === "slate" ? "whole lineup locks" : "players lock at their game"}
                  </div>
                </td>
                <td className="small">
                  {shortDay(c.startDate)} - {shortDay(c.endDate)}
                </td>
                <td className="small">
                  <span className={`chip ${c.status === "live" ? "live" : c.status === "ended" ? "final" : ""}`}>{c.status === "live" ? "Running" : c.status === "draft" ? "Draft" : "Finished"}</span>
                  {c.current && c.status === "live" && (
                    <div className="muted">
                      {c.current.label}: {c.current.state}
                    </div>
                  )}
                  {c.status === "ended" && c.winners.length > 0 && <div className="muted">🏆 {c.winners.join(", ")}</div>}
                </td>
                <td>{c.entries}</td>
                <td>
                  <div className="row" style={{ justifyContent: "flex-end" }}>
                    <button className="small" onClick={() => newContest({ id: c.id, status: c.status, name: c.name, sport: c.sport, startDate: c.startDate, endDate: c.endDate, slateMode: c.slateMode, lockRule: c.lockRule, tiebreak: c.tiebreak.kind, cap: String(c.cap), prizes: c.prizes, scoring: c.scoring })}>
                      Edit
                    </button>
                    {c.status === "draft" && (
                      <button className="small primary" disabled={act.busy} onClick={() => void act.run(() => adminApi.post(`/contests/${c.id}/start`), `${c.name} started: patrons can join now.`)}>
                        Start
                      </button>
                    )}
                    {c.status === "live" && (
                      <button className="small" onClick={() => setPrices(prices === c.id ? null : c.id)}>
                        Prices
                      </button>
                    )}
                    {c.status === "live" && (
                      <button className="small danger" disabled={act.busy} onClick={() => confirm(`End ${c.name} now? Its standings become final.`) && void act.run(() => adminApi.post(`/contests/${c.id}/end`), `${c.name} ended.`)}>
                        End
                      </button>
                    )}
                    {c.status !== "live" && (
                      <button className="small danger" disabled={act.busy} onClick={() => confirm(`Delete ${c.name} and its entries?`) && void act.run(() => adminApi.del(`/contests/${c.id}`), "Deleted.")}>
                        Delete
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && <p className="muted">No contests yet. "What to run" suggests one.</p>}
      </div>
      {prices && <Prices contestId={prices} onClose={() => setPrices(null)} />}
    </Section>
  );
}

function Prices({ contestId, onClose }: { contestId: string; onClose: () => void }) {
  const pool = usePoll<{ slate: { id: string; label: string; nudges: Record<string, number>; pricedAt?: string } | null; players: PoolPlayer[] }>(`/api/admin/contests/${contestId}/pool`, 60_000, adminGet);
  const act = useAction(pool.reload);
  const [q, setQ] = useState("");
  const s = pool.data?.slate;
  const needle = q.trim().toLowerCase();
  const players = (pool.data?.players ?? []).filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.team.toLowerCase() === needle).slice(0, 80);
  return (
    <div className="card stack" style={{ background: "var(--bg)" }}>
      <div className="spread">
        <h3 style={{ margin: 0 }}>Prices {s ? `for ${s.label}` : ""}</h3>
        <button className="small" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        From recent fantasy points per game, with a floor and a ceiling per position. They're fixed once the slate's first game starts. {s?.pricedAt ? `Worked out ${ago(s.pricedAt)}.` : "Not worked out yet: they appear once the rosters load."}
      </p>
      <div className="row">
        <input className="grow" type="search" placeholder="Find a player or team (DET)" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} />
        <button className="small" disabled={act.busy} onClick={() => void act.run(() => adminApi.post(`/contests/${contestId}/prices/recompute`), "Prices worked out again.")}>
          Recompute all
        </button>
      </div>
      <Msg msg={act.msg} />
      <div className="table-wrap">
        <table className="plain">
          <thead>
            <tr>
              <th>Player</th>
              <th>Pts/game</th>
              <th>Price</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {players.map((p) => (
              <PriceRow key={p.id} p={p} nudged={s?.nudges[p.id] !== undefined} save={(price) => act.run(() => adminApi.put(`/contests/${contestId}/prices/${encodeURIComponent(p.id)}`, { price }))} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PriceRow({ p, nudged, save }: { p: PoolPlayer; nudged: boolean; save: (price: number | null) => Promise<void> }) {
  const [v, setV] = useState(String(p.price));
  useEffect(() => setV(String(p.price)), [p.price]);
  return (
    <tr>
      <td>
        {p.name} <span className="muted small">{p.team} {p.position}</span>
        {p.status !== "active" && <span className="chip warn" style={{ marginLeft: 6 }}>{p.status}</span>}
      </td>
      <td>{p.fppg}</td>
      <td>
        <input type="text" inputMode="numeric" value={v} style={{ width: "5em", minHeight: 38 }} onChange={(e) => setV(e.target.value.replace(/\D/g, ""))} disabled={p.locked} />
      </td>
      <td className="row" style={{ justifyContent: "flex-end" }}>
        {v !== String(p.price) && (
          <button className="small primary" onClick={() => void save(Number(v))}>
            Set
          </button>
        )}
        {nudged && (
          <button className="small" onClick={() => void save(null)}>
            Reset
          </button>
        )}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------- patrons and prizes

function Patrons({ st }: { st: AdminState }) {
  const choices = st.contests.filter((c) => c.status !== "draft" && !c.purgedAt);
  const [id, setId] = useState(choices[0]?.id ?? "");
  const entries = usePoll<{ entries: { entryId: string; handle: string; hidden: boolean; createdAt: string; slates: number; points: number }[] }>(id ? `/api/admin/contests/${id}/entries` : null, 30_000, adminGet);
  const act = useAction(entries.reload);
  return (
    <Section id="patrons" title="Patrons" intro="Entries per contest. Hide a handle that shouldn't be on the TV (the boards show a neutral name), or remove an entry.">
      {choices.length ? (
        <label style={{ maxWidth: 360 }}>
          Contest
          <select value={id} onChange={(e) => setId(e.target.value)}>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="muted">Entries show up here once a contest is running.</p>
      )}
      <Msg msg={act.msg} />
      {entries.data && (
        <div className="table-wrap">
          <table className="plain">
            <thead>
              <tr>
                <th>Handle</th>
                <th>Joined</th>
                <th>Lineups</th>
                <th>Points</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {entries.data.entries.map((e) => (
                <tr key={e.entryId}>
                  <td>
                    {e.handle} {e.hidden && <span className="chip warn">hidden</span>}
                  </td>
                  <td className="small">{ago(e.createdAt)}</td>
                  <td>{e.slates}</td>
                  <td>{e.points}</td>
                  <td className="row" style={{ justifyContent: "flex-end" }}>
                    <button className="small" onClick={() => void act.run(() => adminApi.put(`/entries/${e.entryId}`, { hidden: !e.hidden }))}>
                      {e.hidden ? "Show handle" : "Hide handle"}
                    </button>
                    <button className="small danger" onClick={() => confirm(`Remove ${e.handle}'s entry?`) && void act.run(() => adminApi.del(`/entries/${e.entryId}`), "Entry removed.")}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!entries.data.entries.length && <p className="muted">No entries yet.</p>}
        </div>
      )}
    </Section>
  );
}

function Prizes({ st, reload }: { st: AdminState; reload: () => void }) {
  const act = useAction(reload);
  const withPrizes = st.contests.filter((c) => c.payouts.length || (c.status === "ended" && !c.confirmedAt));
  return (
    <Section id="prizes" title="Prizes and venue points" intro="Hand prizes out at the bar and mark them here. Venue points go to members' balances on the box by themselves.">
      <VenuePoints st={st} reload={reload} />
      {!withPrizes.length && <p className="muted">Winners appear here as slates finish.</p>}
      {withPrizes.map((c) => (
        <div key={c.id} className="stack">
          <div className="spread">
            <b>{c.name}</b>
            {c.status === "ended" && !c.confirmedAt && (
              <button className="small primary" disabled={act.busy} onClick={() => void act.run(() => adminApi.post(`/contests/${c.id}/confirm`), "Winners confirmed.")}>
                Confirm winners
              </button>
            )}
            {c.confirmedAt && <span className="chip final">Confirmed</span>}
          </div>
          {c.prizes && <span className="muted small">{c.prizes}</span>}
          <table className="plain">
            <tbody>
              {c.payouts.map((p) => (
                <tr key={`${p.scope}:${p.memberId}`}>
                  <td>{p.scope === "season" ? "Season" : (c.slates.find((s) => s.id === p.scope)?.label ?? p.scope)}</td>
                  <td>{p.handle}</td>
                  <td style={{ textAlign: "right" }}>
                    {p.memberId ? (
                      <label className="check" style={{ justifyContent: "flex-end" }}>
                        <input type="checkbox" checked={!!p.paidAt} onChange={(e) => void act.run(() => adminApi.put(`/contests/${c.id}/payouts`, { scope: p.scope, memberId: p.memberId, paid: e.target.checked }))} />
                        Handed out
                      </label>
                    ) : (
                      <span className="muted small">entries deleted</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <Msg msg={act.msg} />
    </Section>
  );
}

const AWARD_WORDS: Record<Award["status"], string> = {
  pending: "waiting",
  sending: "sending",
  given: "given",
  unsure: "check this",
  skipped: "not given",
  cancelled: "cancelled",
};

/** The amounts staff give, whether the box lets this app give them, and what's been given. */
function VenuePoints({ st, reload }: { st: AdminState; reload: () => void }) {
  const act = useAction(reload);
  const mp = st.settings.memberPoints;
  const [form, setForm] = useState({ played: String(mp.played), roundWin: String(mp.roundWin), p1: String(mp.places[0]), p2: String(mp.places[1]), p3: String(mp.places[2]) });
  const field = (k: keyof typeof form, label: string) => (
    <label>
      {label}
      <input type="text" inputMode="numeric" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value.replace(/\D/g, "").slice(0, 5) })} />
    </label>
  );
  const n = (v: string) => Number(v || 0);
  const awards = st.awards.slice(0, 60);
  const contestName = (id: string) => st.contests.find((c) => c.id === id)?.name ?? "";
  if (st.points.kind === "none") return <p className="muted small">Venue points need the venue box: standalone, there's nobody to give them to.</p>;
  const allowed = st.points.allowed;
  return (
    <div className="stack">
      <b>Venue points</b>
      {st.points.kind === "dev" && <p className="muted small" style={{ margin: 0 }}>Development: points go to pretend balances in memory.</p>}
      {st.points.kind === "platform" && (
        <div className="spread">
          <span className={allowed === false ? "banner warn" : "muted small"}>
            {allowed === true
              ? "The venue lets Fantasy League give points."
              : allowed === false
                ? "The venue hasn't switched points on for Fantasy League yet: box admin → Settings → Members → \"Who can give points\". Points wait until it does."
                : "Not asked the box yet."}
          </span>
          <button className="small" disabled={act.busy} onClick={() => void act.run(() => adminApi.post("/points/check"), "Asked the box.")}>
            Check again
          </button>
        </div>
      )}
      <p className="muted small" style={{ margin: 0 }}>
        0 is off. Playing counts once per contest, when the first round they had a lineup in is over. Round winners get theirs when the round is final; the contest's top three when you confirm the winners. Ties all get the place's points. Changing these doesn't change points already given.
      </p>
      <div className="form-grid">
        {field("played", "For playing")}
        {field("roundWin", "Round winner")}
        {field("p1", "1st place")}
        {field("p2", "2nd place")}
        {field("p3", "3rd place")}
      </div>
      <div>
        <button
          className="primary small"
          disabled={act.busy}
          onClick={() => void act.run(() => adminApi.put("/settings", { memberPoints: { played: n(form.played), roundWin: n(form.roundWin), places: [n(form.p1), n(form.p2), n(form.p3)] } }), "Saved.")}
        >
          Save points
        </button>
      </div>
      {awards.length > 0 && (
        <div className="table-wrap">
          <table className="plain">
            <thead>
              <tr>
                <th>Member</th>
                <th>For</th>
                <th style={{ textAlign: "right" }}>Points</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {awards.map((a) => (
                <tr key={a.id}>
                  <td>{a.memberId ? a.handle : <span className="muted">entries deleted</span>}</td>
                  <td>
                    {a.note || contestName(a.contestId)}
                    {a.error && a.status !== "given" && <div className="muted small">{a.error}</div>}
                  </td>
                  <td style={{ textAlign: "right" }}>{a.points}</td>
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    <span className={a.status === "given" ? "chip final" : a.status === "unsure" ? "chip live" : "chip"}>{AWARD_WORDS[a.status]}</span>
                    {a.status === "unsure" && (
                      <>
                        {" "}
                        <button className="small" disabled={act.busy} title="The member's points log on the box shows it" onClick={() => void act.run(() => adminApi.post(`/awards/${encodeURIComponent(a.id)}`, { action: "given" }))}>
                          It arrived
                        </button>{" "}
                        <button className="small" disabled={act.busy} title="It isn't in the member's points log" onClick={() => void act.run(() => adminApi.post(`/awards/${encodeURIComponent(a.id)}`, { action: "retry" }))}>
                          Send again
                        </button>
                      </>
                    )}
                    {a.status === "pending" && (
                      <>
                        {" "}
                        <button className="small" disabled={act.busy} onClick={() => void act.run(() => adminApi.post(`/awards/${encodeURIComponent(a.id)}`, { action: "cancel" }))}>
                          Cancel
                        </button>
                      </>
                    )}
                    {(a.status === "skipped" || a.status === "cancelled") && a.memberId && (
                      <>
                        {" "}
                        <button className="small" disabled={act.busy} onClick={() => void act.run(() => adminApi.post(`/awards/${encodeURIComponent(a.id)}`, { action: "retry" }))}>
                          Send
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Msg msg={act.msg} />
    </div>
  );
}

// ---------------------------------------------------------------- polling, sources, settings

function Health({ st, reload }: { st: AdminState; reload: () => void }) {
  const act = useAction(reload);
  const shown = st.health.filter((h) => h.mode !== "off" || h.lastOk || h.lastError);
  return (
    <Section id="health" title="Polling" intro="Only sports with a running contest are polled: every 90 seconds while games are on, otherwise hourly. A source that errors is retried less and less often.">
      {!shown.length && <p className="muted">Nothing to poll: no contest is running.</p>}
      {shown.length > 0 && (
        <div className="table-wrap">
          <table className="plain">
            <thead>
              <tr>
                <th>Sport</th>
                <th>Now</th>
                <th>Last good fetch</th>
                <th>Rosters</th>
                <th>Problems</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((h) => (
                <tr key={h.sport}>
                  <td>{h.sportName}</td>
                  <td>
                    <span className={`chip ${h.mode === "live" ? "live" : ""}`}>{h.mode === "live" ? "Games on" : h.mode === "idle" ? "Hourly" : "Off"}</span>
                  </td>
                  <td className="small">{ago(h.lastOk)}</td>
                  <td className="small">{ago(h.playersAt)}</td>
                  <td className={h.errors ? "error small" : "small muted"}>{h.errors ? `${h.errors} in a row: ${h.lastError} (${ago(h.lastErrorAt)})` : "none"}</td>
                  <td>
                    {h.mode !== "off" && (
                      <button className="small" disabled={act.busy} onClick={() => void act.run(() => adminApi.post(`/sources/${h.sport}/retry`), `${h.sportName} fetched.`)}>
                        Try now
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Msg msg={act.msg} />
    </Section>
  );
}

function Sources({ st, reload }: { st: AdminState; reload: () => void }) {
  const act = useAction(reload);
  const [key, setKey] = useState("");
  const current = st.settings.source === "paid" ? `paid:${st.settings.paidProvider}` : "espn";
  return (
    <Section
      id="sources"
      title="Sources and keys"
      intro="Where scores and stats come from. The free source is ESPN's public feed: unofficial, with no guarantee it keeps working, and its terms limit automated and commercial use (see the README). A paid source slot is here for when you need one."
    >
      <label style={{ maxWidth: 420 }}>
        Stats source
        <select value={current} onChange={(e) => void act.run(() => adminApi.put("/settings", { source: e.target.value }), "Source changed.")}>
          {st.sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <label className="grow" style={{ maxWidth: 420 }}>
          Paid source API key {st.settings.paidKeySet ? "(saved; type a new one to replace it)" : ""}
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={st.settings.paidKeySet ? "••••••••" : "Paste the key"} />
        </label>
        <button disabled={act.busy || !key} onClick={() => void act.run(() => adminApi.put("/secrets/paid", { key }).then(() => setKey("")), "Key saved.")}>
          Save key
        </button>
        {st.settings.paidKeySet && (
          <button className="danger" disabled={act.busy} onClick={() => void act.run(() => adminApi.put("/secrets/paid", { key: "" }), "Key removed.")}>
            Remove
          </button>
        )}
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        The key stays on this box: it's never shown again, logged or put in a backup outside the box's own settings.
      </p>
      <Msg msg={act.msg} />
    </Section>
  );
}

function Settings({ st, reload }: { st: AdminState; reload: () => void }) {
  const act = useAction(reload);
  const s = st.settings;
  const [hours, setHours] = useState(s.openHours.days);
  const [tz, setTz] = useState(s.timezone);
  const [retention, setRetention] = useState(String(s.retentionDays));
  const [name, setName] = useState(s.name);
  return (
    <Section id="settings" title="Settings">
      <label className="check">
        <input type="checkbox" checked={s.checkInRequired} onChange={(e) => void act.run(() => adminApi.put("/settings", { checkInRequired: e.target.checked }), "Saved.")} />
        Lineups can only be set by patrons who checked in at the bar
        <select
          value={s.checkInHours}
          disabled={!s.checkInRequired}
          onChange={(e) => void act.run(() => adminApi.put("/settings", { checkInHours: Number(e.target.value) }), "Saved.")}
        >
          {CHECK_IN_HOURS.map((h) => (
            <option key={h} value={h}>
              {h === 0 ? "today" : `in the last ${h} hours`}
            </option>
          ))}
        </select>
      </label>
      {s.checkInRequired && s.checkInHours > 0 && st.onBox && st.checkInTimes === false && (
        <p className="muted small">This box doesn't give check-in times yet (it needs box 0.35.0), so "today" applies until it does.</p>
      )}
      <div className="form-grid">
        {!st.onBox && (
          <label>
            Name (standalone)
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Fantasy League" />
          </label>
        )}
        <label>
          Time zone {st.timezoneFromBox ? "(the box's)" : ""}
          <input value={st.timezoneFromBox ? st.timezone : tz} disabled={st.timezoneFromBox} onChange={(e) => setTz(e.target.value)} placeholder="America/New_York" />
        </label>
        <label>
          Keep entries after a contest ends (days)
          <input type="text" inputMode="numeric" value={retention} onChange={(e) => setRetention(e.target.value.replace(/\D/g, ""))} />
        </label>
      </div>
      <div>
        <b>Open hours</b>
        <p className="muted small" style={{ margin: "2px 0 8px" }}>
          For "What to run": games that air while you're open count most. A close earlier than the open runs past midnight. Leave both empty for a day you're closed.
        </p>
        <div className="hours-grid">
          {hours.map((d, i) => (
            <div key={i} className="hours-day">
              <b style={{ width: "3em" }}>{DAYS[i]}</b>
              <input type="time" value={d.open} aria-label={`${DAYS[i]} opens`} onChange={(e) => setHours(hours.map((x, k) => (k === i ? { ...x, open: e.target.value } : x)))} />
              <input type="time" value={d.close} aria-label={`${DAYS[i]} closes`} onChange={(e) => setHours(hours.map((x, k) => (k === i ? { ...x, close: e.target.value } : x)))} />
            </div>
          ))}
        </div>
      </div>
      <Msg msg={act.msg} />
      <div>
        <button
          className="primary"
          disabled={act.busy}
          onClick={() => void act.run(() => adminApi.put("/settings", { openHours: { days: hours }, retentionDays: Number(retention), ...(st.timezoneFromBox ? {} : { timezone: tz }), ...(st.onBox ? {} : { name }) }), "Settings saved.")}
        >
          Save settings
        </button>
      </div>
    </Section>
  );
}
