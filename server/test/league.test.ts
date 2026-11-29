// Contests end to end, in-process: the app with a pretend ESPN (fixtures), a clock the test
// moves, and the pretend member picker. Covers entering, the cap, the check-in rule, both lock
// rules (with moved and postponed games), stat corrections, ties, staff tools and retention.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { scoreLine, SPORTS, type ContestView, type MyEntryView, type PoolPlayer } from "@fantasy/shared";
import { makeBarGames } from "../src/bargames.js";
import { createApp, type FantasyApp } from "../src/app.js";
import { DEV_COOKIE } from "../src/identity.js";
import { parseSummary } from "../src/sources/espn.js";
import { CHI, DET, FakeEspn, FakePoints, fixture, MIA, NYK, correct, type FakeGame } from "./fakes.js";

const PASSWORD = "staff-password-1";
const GB = { id: "9", abbreviation: "GB", displayName: "Green Bay Packers" };
const MIN = { id: "16", abbreviation: "MIN", displayName: "Minnesota Vikings" };
type J = Record<string, unknown>;

/** The recorded CHI-DET box score cut down to one team's players (so each can play a separate game). */
function oneTeam(teamId: string): J {
  const s = structuredClone(fixture("nfl-summary-401873081.json")) as { boxscore: { players: { team: { id: string } }[] } };
  s.boxscore.players = s.boxscore.players.filter((p) => p.team.id === teamId);
  return s as unknown as J;
}

interface Ctx {
  f: FantasyApp;
  espn: FakeEspn;
  events: { type: string; data?: J }[];
  setNow(iso: string): void;
  api<T = J>(method: string, url: string, body?: unknown, as?: { member?: string; checkedIn?: boolean | string; admin?: boolean }): Promise<{ status: number; body: T }>;
  poll(sport?: "nfl" | "nba"): Promise<void>;
  close(): Promise<void>;
}

async function setup(start: string, opts: { production?: boolean; points?: FakePoints } = {}): Promise<Ctx> {
  const dir = await mkdtemp(path.join(tmpdir(), "fantasy-test-"));
  const espn = new FakeEspn();
  let t = Date.parse(start);
  const bg = makeBarGames({ defaultName: "Fantasy League" });
  const events: { type: string; data?: J }[] = [];
  (bg as unknown as { emit: (e: { type: string; data?: J }) => void }).emit = (e) => void events.push(e);
  const f = await createApp({ dataDir: dir, bg, adminPassword: PASSWORD, fetchJson: espn.fetchJson, now: () => t, spacingMs: 0, poll: false, production: opts.production, ...(opts.points ? { rewards: opts.points } : {}) });
  const server = f.app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let token = "";
  const api: Ctx["api"] = async (method, url, body, as = {}) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (as.member) headers.cookie = `${DEV_COOKIE}=${as.member}${as.checkedIn === true ? ":in" : as.checkedIn ? `:${as.checkedIn}` : ""}`;
    if (as.admin) {
      if (!token) {
        const r = await fetch(`${base}/api/admin/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
        token = ((await r.json()) as { token: string }).token;
      }
      headers.authorization = `Bearer ${token}`;
    }
    const r = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as never };
  };
  return {
    f,
    espn,
    events,
    setNow: (iso) => void (t = Date.parse(iso)),
    api,
    async poll(sport = "nfl") {
      const span = f.league.activeSports().get(sport);
      if (span) await f.poller.pollSport(sport, span);
      await f.sync();
    },
    async close() {
      await f.close();
      await new Promise((r) => server.close(r));
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

/** The Thanksgiving game (final, for prices), then a week: DET hosts GB Thursday night, CHI hosts MIN Sunday. */
function nflWeek(espn: FakeEspn): { thu: FakeGame; sun: FakeGame } {
  espn.add("nfl", { id: "401873081", start: "2026-11-26T18:00:00Z", home: DET, away: CHI, state: "post", completed: true, homeScore: 35, awayScore: 39, summary: fixture("nfl-summary-401873081.json") as J });
  const thu = espn.add("nfl", { id: "g-thu", start: "2026-12-04T01:15:00Z", home: DET, away: GB, state: "pre" });
  const sun = espn.add("nfl", { id: "g-sun", start: "2026-12-06T18:00:00Z", home: CHI, away: MIN, state: "pre" });
  // The next week: CHI at DET on Sunday.
  espn.add("nfl", { id: "g-wk2", start: "2026-12-13T18:00:00Z", home: DET, away: CHI, state: "pre" });
  return { thu, sun };
}

async function startNfl(c: Ctx, extra: J = {}): Promise<string> {
  const created = await c.api<{ id: string }>("POST", "/api/admin/contests", { name: "Sunday Funday", sport: "nfl", startDate: "2026-12-01", endDate: "2026-12-14", prizes: "Free wings for the week's winner", ...extra }, { admin: true });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const started = await c.api("POST", `/api/admin/contests/${created.body.id}/start`, {}, { admin: true });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await c.poll();
  return created.body.id;
}

/** A full lineup that fits the cap: the cheapest eligible player for each spot, or as asked. */
function lineupFrom(pool: PoolPlayer[], prefer: (p: PoolPlayer) => number = (p) => p.price): { slot: string; playerId: string }[] {
  const roster = SPORTS.nfl.fantasy!.roster;
  const used = new Set<string>();
  const picks: { slot: string; playerId: string }[] = [];
  for (const slot of roster)
    for (let i = 0; i < slot.count; i++) {
      const p = pool.filter((x) => slot.eligible.includes(x.group) && !used.has(x.id) && x.status === "active").sort((a, b) => prefer(a) - prefer(b))[0]!;
      used.add(p.id);
      picks.push({ slot: slot.id, playerId: p.id });
    }
  return picks;
}

test("a weekly NFL contest: prices, entering, the cap, locks as games start, live and final points, a stat correction", async () => {
  const c = await setup("2026-12-02T17:00:00Z"); // Wed noon, Eastern
  try {
    const { thu } = nflWeek(c.espn);
    const id = await startNfl(c);
    assert.equal(c.events[0]!.type, "x-fantasy-contest-started");
    assert.deepEqual(c.events[0]!.data, { contest: "Sunday Funday", sport: "NFL" });

    const list = await c.api<{ contests: ContestView[] }>("GET", "/api/contests");
    const view = list.body.contests[0]!;
    assert.deepEqual(view.slates.map((s) => [s.from, s.to]), [["2026-12-01", "2026-12-07"], ["2026-12-08", "2026-12-14"]]);
    assert.equal(view.current!.state, "open");

    // Prices from last week's box score: Caleb Williams (26.3 there) is the priciest QB; no history gets the floor.
    const pool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    const caleb = pool.find((p) => p.name === "Caleb Williams")!;
    const goff = pool.find((p) => p.name === "Jared Goff")!;
    assert.equal(caleb.price, 20);
    assert.ok(goff.price > 6 && goff.price < 20, `Goff ${goff.price}`);
    assert.equal(caleb.fppg, 26.3);
    assert.ok(pool.some((p) => p.id === "dst-8" && p.price >= 3), "D/STs are in the pool");
    assert.ok(pool.every((p) => p.team === "DET" || p.team === "CHI"));
    assert.equal(pool.find((p) => p.team === "DET")!.matchup, "DET vs GB · Thu 8:15 PM");

    // Not a member: can watch, can't enter.
    assert.equal((await c.api("POST", `/api/contests/${id}/enter`, {})).status, 401);
    const me0 = await c.api<{ patron: unknown; devPicker: boolean }>("GET", "/api/me");
    assert.deepEqual([me0.body.patron, me0.body.devPicker], [null, true]);

    // Over the cap.
    const pricey = lineupFrom(pool, (p) => -p.price);
    const over = await c.api<{ error: string }>("PUT", `/api/contests/${id}/lineup`, { picks: pricey }, { member: "dev-sam" });
    assert.equal(over.status, 400);
    assert.match(over.body.error, /over the cap of 100/);

    // A lineup with Goff at QB and the cheapest others.
    const picks = lineupFrom(pool).map((p) => (p.slot === "QB" ? { slot: "QB", playerId: goff.id } : p));
    const saved = await c.api<{ warnings: string[]; me: MyEntryView }>("PUT", `/api/contests/${id}/lineup`, { picks }, { member: "dev-sam" });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.me.picks.length, 9);
    // Prices are fixed now that someone has a lineup (until staff recompute).
    const pricedAt = c.f.store.contests[0]!.slates[0]!.pricedAt;
    c.setNow("2026-12-02T19:00:00Z");
    await c.poll();
    assert.equal(c.f.store.contests[0]!.slates[0]!.pricedAt, pricedAt);

    // Thursday night: DET-GB is on. DET players are locked; CHI players can still change.
    c.setNow("2026-12-04T01:30:00Z");
    thu.state = "in";
    thu.summary = oneTeam("8");
    await c.poll();
    assert.ok(c.events.some((e) => e.type === "x-fantasy-lineups-locked" && (e.data as J).slate === "Dec 1 - Dec 7"));
    const swapDet = picks.map((p) => (p.slot === "QB" ? { slot: "QB", playerId: caleb.id } : p));
    const locked = await c.api<{ error: string }>("PUT", `/api/contests/${id}/lineup`, { picks: swapDet }, { member: "dev-sam" });
    assert.equal(locked.status, 409);
    assert.match(locked.body.error, /Jared Goff's game has started/);
    const chiFlexPool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    assert.equal(chiFlexPool.find((p) => p.id === goff.id)!.locked, true);
    assert.equal(chiFlexPool.find((p) => p.id === caleb.id)!.locked, false);
    // Riley joins late with only CHI players: that's fine.
    const chiOnly = lineupFrom(chiFlexPool.filter((p) => p.team === "CHI" || p.group === "DST")).filter((p) => !["dst-8"].includes(p.playerId));
    const riley = await c.api<{ me: MyEntryView }>("PUT", `/api/contests/${id}/lineup`, { picks: chiOnly.filter((p) => chiFlexPool.find((x) => x.id === p.playerId)!.team === "CHI") }, { member: "dev-riley" });
    assert.equal(riley.status, 200, JSON.stringify(riley.body));

    // Live points: Goff's line from the box score so far.
    const goffLine = parseSummary("nfl", "x", oneTeam("8")).lines.find((l) => l.playerId === goff.id)!;
    const goffPts = scoreLine(goffLine.stats, SPORTS.nfl.fantasy!.scoring);
    let me = (await c.api<{ me: MyEntryView }>("GET", `/api/contests/${id}`, undefined, { member: "dev-sam" })).body.me;
    const goffPick = me.picks.find((p) => p.playerId === goff.id)!;
    assert.deepEqual([goffPick.points, goffPick.live, goffPick.locked], [goffPts, true, true]);
    assert.equal(goffPts, 19.82);

    // Final. Then ESPN corrects Goff's yards (313 → 213): an hour later the total follows.
    c.setNow("2026-12-04T05:00:00Z");
    thu.state = "post";
    thu.completed = true;
    thu.homeScore = 24;
    thu.awayScore = 20;
    await c.poll();
    me = (await c.api<{ me: MyEntryView }>("GET", `/api/contests/${id}`, undefined, { member: "dev-sam" })).body.me;
    const before = me.total;
    assert.equal(me.picks.find((p) => p.playerId === goff.id)!.live, false);
    thu.summary = correct(oneTeam("8"), goff.id, "passing", "passingYards", "213");
    c.setNow("2026-12-04T06:05:00Z");
    await c.poll();
    me = (await c.api<{ me: MyEntryView }>("GET", `/api/contests/${id}`, undefined, { member: "dev-sam" })).body.me;
    // 100 fewer yards: 4 points, and the 300-yard bonus (3).
    assert.equal(Math.round((before - me.total) * 100) / 100, 7);
    assert.equal(me.picks.find((p) => p.playerId === goff.id)!.points, 12.82);

    const standings = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest.current!.standings;
    assert.deepEqual(standings.map((r) => r.handle).sort(), ["Big Sam", "Riley"]);
    assert.ok(JSON.stringify(c.events).indexOf("dev-") === -1, "events never carry member ids");
  } finally {
    await c.close();
  }
});

test("prices follow the data until the first lineup: a slate priced before any box score is repriced", async () => {
  const c = await setup("2026-12-02T17:00:00Z");
  try {
    nflWeek(c.espn);
    const created = await c.api<{ id: string }>("POST", "/api/admin/contests", { sport: "nfl", startDate: "2026-12-01", endDate: "2026-12-07" }, { admin: true });
    c.f.league.start(created.body.id);
    // The minute timer runs while the first poll has rosters and the schedule but no box scores yet.
    for (const d of ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]) await c.f.data.refreshDay("nfl", d, 0);
    await c.f.data.refreshPlayers("nfl", 0);
    await c.f.sync();
    const early = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${created.body.id}/pool`)).body.players;
    assert.equal(early.find((p) => p.name === "Caleb Williams")!.price, 6, "no history yet: the floor");
    await c.poll();
    const later = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${created.body.id}/pool`)).body.players;
    assert.equal(later.find((p) => p.name === "Caleb Williams")!.price, 20);
  } finally {
    await c.close();
  }
});

test("the check-in rule: only members who checked in today may change lineups", async () => {
  const c = await setup("2026-12-02T17:00:00Z");
  try {
    nflWeek(c.espn);
    const id = await startNfl(c);
    assert.equal((await c.api("PUT", "/api/admin/settings", { checkInRequired: true }, { admin: true })).status, 200);
    const pool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    const no = await c.api<{ error: string }>("PUT", `/api/contests/${id}/lineup`, { picks: lineupFrom(pool) }, { member: "dev-sam" });
    assert.equal(no.status, 403);
    assert.match(no.body.error, /Check in/);
    assert.equal((await c.api("POST", `/api/contests/${id}/enter`, {}, { member: "dev-sam" })).status, 403);
    const yes = await c.api("PUT", `/api/contests/${id}/lineup`, { picks: lineupFrom(pool) }, { member: "dev-sam", checkedIn: true });
    assert.equal(yes.status, 200);
    const me = await c.api<{ checkInRequired: boolean; checkInOk: boolean; patron: { checkedInRecently: boolean } }>("GET", "/api/me", undefined, { member: "dev-sam" });
    assert.deepEqual([me.body.checkInRequired, me.body.checkInOk, me.body.patron.checkedInRecently], [true, false, false]);
  } finally {
    await c.close();
  }
});

test("the check-in rule within N hours: uses the box's check-in time, else its 'today'", async () => {
  const c = await setup("2026-12-02T17:00:00Z");
  try {
    nflWeek(c.espn);
    const id = await startNfl(c);
    assert.equal((await c.api("PUT", "/api/admin/settings", { checkInRequired: true, checkInHours: 4 }, { admin: true })).status, 200);
    assert.equal((await c.api("PUT", "/api/admin/settings", { checkInHours: 5 }, { admin: true })).status, 400);
    const pool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    const picks = lineupFrom(pool);
    // 5 hours before the fake clock's 17:00: too long ago for "4 hours".
    const old = await c.api<{ error: string }>("PUT", `/api/contests/${id}/lineup`, { picks }, { member: "dev-sam", checkedIn: "2026-12-02T12:00:00.000Z" });
    assert.equal(old.status, 403);
    assert.match(old.body.error, /in the last 4 hours/);
    // 3 hours before: fine.
    assert.equal((await c.api("PUT", `/api/contests/${id}/lineup`, { picks }, { member: "dev-sam", checkedIn: "2026-12-02T14:00:00.000Z" })).status, 200);
    const me = await c.api<{ checkInHours: number; checkInOk: boolean }>("GET", "/api/me", undefined, { member: "dev-sam", checkedIn: "2026-12-02T14:00:00.000Z" });
    assert.deepEqual([me.body.checkInHours, me.body.checkInOk], [4, true]);
    // An older box: checked in today, no time. Falls back to "today", and staff are told.
    assert.equal((await c.api("PUT", `/api/contests/${id}/lineup`, { picks }, { member: "dev-riley", checkedIn: true })).status, 200);
    const st = await c.api<{ checkInTimes?: boolean }>("GET", "/api/admin/state", undefined, { admin: true });
    assert.equal(st.body.checkInTimes, false);
  } finally {
    await c.close();
  }
});

test("whole-lineup lock: follows a moved first game; a postponed game neither locks nor scores", async () => {
  const c = await setup("2026-12-02T17:00:00Z");
  try {
    const { thu, sun } = nflWeek(c.espn);
    const id = await startNfl(c, { lockRule: "slate" });
    const pool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    const picks = lineupFrom(pool);
    assert.equal((await c.api("PUT", `/api/contests/${id}/lineup`, { picks }, { member: "dev-sam" })).status, 200);

    // Thursday's game moves to Saturday: at Thursday night's old time, lineups are still open.
    thu.start = "2026-12-05T21:30:00Z";
    await c.poll();
    c.setNow("2026-12-04T01:30:00Z");
    await c.poll();
    const swap = [...picks];
    swap[swap.length - 1] = { slot: "DST", playerId: picks.at(-1)!.playerId === "dst-8" ? "dst-3" : "dst-8" };
    assert.equal((await c.api("PUT", `/api/contests/${id}/lineup`, { picks: swap }, { member: "dev-sam" })).status, 200);

    // Saturday: it starts, and the whole lineup locks (Sunday's players too).
    c.setNow("2026-12-05T21:31:00Z");
    thu.state = "in";
    await c.poll();
    const after = await c.api<{ error: string }>("PUT", `/api/contests/${id}/lineup`, { picks }, { member: "dev-sam" });
    assert.equal(after.status, 409);
    assert.match(after.body.error, /locked/);

    // Sunday's game is postponed: CHI players score nothing, and once the week is over the slate is final.
    sun.statusName = "STATUS_POSTPONED";
    thu.state = "post";
    thu.completed = true;
    thu.summary = oneTeam("8");
    c.setNow("2026-12-06T20:00:00Z");
    await c.poll();
    const me = (await c.api<{ me: MyEntryView }>("GET", `/api/contests/${id}`, undefined, { member: "dev-sam" })).body.me;
    for (const p of me.picks.filter((x) => x.team === "CHI")) {
      assert.equal(p.points, 0);
      assert.equal(p.warning, "Game postponed.");
    }
    c.setNow("2026-12-08T15:00:00Z");
    await c.poll();
    const v = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest;
    assert.equal(v.slates[0]!.state, "final");
    assert.deepEqual(v.slates[0]!.winners, ["Big Sam"]);
    assert.equal(v.current!.id, v.slates[1]!.id, "the next week is up");
  } finally {
    await c.close();
  }
});

test("ties share a place, the total-points tiebreak breaks them; staff hide, remove, pay and confirm; old entries go", async () => {
  const c = await setup("2026-12-02T17:00:00Z");
  try {
    const { thu, sun } = nflWeek(c.espn);
    const id = await startNfl(c, { tiebreak: { kind: "total" }, endDate: "2026-12-07" });
    const pool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    const picks = lineupFrom(pool);
    const view = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest;
    assert.equal(view.current!.tiebreakGame!.id, "g-sun", "the slate's last game");
    for (const [m, guess] of [["dev-sam", 40], ["dev-riley", 44], ["dev-kava", undefined]] as const) {
      const r = await c.api("PUT", `/api/contests/${id}/lineup`, { picks, tiebreakGuess: guess }, { member: m });
      assert.equal(r.status, 200);
    }
    c.setNow("2026-12-06T23:30:00Z");
    for (const g of [thu, sun]) Object.assign(g, { state: "post", completed: true });
    thu.summary = oneTeam("8");
    sun.summary = oneTeam("3");
    sun.homeScore = 27;
    sun.awayScore = 17;
    await c.poll();
    const rows = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest.current!.standings;
    // Same lineup, same points: Riley's 44 is closest to 27 + 17, then Sam's 40, then no guess.
    assert.deepEqual(rows.map((r) => [r.handle, r.place]), [["Riley", 1], ["Big Sam", 2], ["Kavaman", 3]]);
    const season = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest.season;
    assert.deepEqual(season.map((r) => r.place), [1, 1, 1], "the season's ties share");

    // Staff: hide a handle (the boards mask it), remove an entry.
    const entries = (await c.api<{ entries: { entryId: string; handle: string }[] }>("GET", `/api/admin/contests/${id}/entries`, undefined, { admin: true })).body.entries;
    const kava = entries.find((e) => e.handle === "Kavaman")!;
    assert.equal((await c.api("PUT", `/api/admin/entries/${kava.entryId}`, { hidden: true }, { admin: true })).status, 200);
    let names = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest.season.map((r) => r.handle);
    assert.ok(!names.includes("Kavaman") && names.some((n) => /^Player [0-9A-F]{3}$/.test(n)));
    assert.equal((await c.api("DELETE", `/api/admin/entries/${kava.entryId}`, undefined, { admin: true })).status, 200);
    names = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest.season.map((r) => r.handle);
    assert.equal(names.length, 2);

    // The week ends: the contest finishes by itself, winners and prizes are listed.
    c.setNow("2026-12-08T15:00:00Z");
    await c.poll();
    const contest = c.f.store.contests[0]!;
    assert.equal(contest.status, "ended");
    assert.deepEqual(contest.slates[0]!.winners, ["Riley"]);
    const ended = c.events.find((e) => e.type === "x-fantasy-contest-ended")!;
    assert.deepEqual((ended.data as { winners: string[] }).winners.sort(), ["Big Sam", "Riley"]);
    const slatePrize = contest.payouts.find((p) => p.scope === contest.slates[0]!.id)!;
    assert.equal((await c.api("PUT", `/api/admin/contests/${id}/payouts`, { scope: slatePrize.scope, memberId: slatePrize.memberId, paid: true }, { admin: true })).status, 200);
    assert.ok(c.f.store.contests[0]!.payouts.find((p) => p.scope === slatePrize.scope)!.paidAt);
    assert.equal((await c.api("POST", `/api/admin/contests/${id}/confirm`, {}, { admin: true })).status, 200);

    // A year later the entries are deleted; the winners' names stay with the contest.
    c.setNow("2027-12-10T15:00:00Z");
    assert.equal(c.f.league.purge(), 2);
    assert.equal(c.f.store.entries.length, 0);
    assert.deepEqual(c.f.store.contests[0]!.slates[0]!.winners, ["Riley"]);
  } finally {
    await c.close();
  }
});

test("a daily NBA contest scores from the box score", async () => {
  const c = await setup("2026-11-27T15:00:00Z");
  try {
    const g = c.espn.add("nba", { id: "401909326", start: "2026-11-28T00:00:00Z", home: NYK, away: MIA, state: "pre", summary: fixture("nba-summary-401909326.json") as J });
    const created = await c.api<{ id: string }>("POST", "/api/admin/contests", { name: "Hoops", sport: "nba", startDate: "2026-11-27", endDate: "2026-11-28" }, { admin: true });
    await c.api("POST", `/api/admin/contests/${created.body.id}/start`, {}, { admin: true });
    await c.poll("nba");
    const id = created.body.id;
    const view = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest;
    assert.deepEqual(view.slates.map((s) => s.label), ["Fri Nov 27"], "a day with no games isn't a slate");
    const pool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    const giannis = pool.find((p) => p.name === "Giannis Antetokounmpo");
    const bam = pool.find((p) => p.name === "Bam Adebayo")!;
    const kat = pool.find((p) => p.name === "Karl-Anthony Towns")!;
    const others = pool.filter((p) => ![bam.id, kat.id, giannis?.id].includes(p.id) && p.status === "active");
    const pick = (group: string, skip: string[]) => others.find((p) => p.group === group && !skip.includes(p.id))!.id;
    const g1 = pick("G", []), g2 = pick("G", [g1]), f1 = pick("F", []), f2 = pick("F", [f1]);
    const picks = [
      { slot: "G", playerId: g1 },
      { slot: "G", playerId: g2 },
      { slot: "F", playerId: f1 },
      { slot: "F", playerId: f2 },
      { slot: "C", playerId: bam.id },
      { slot: "UTIL", playerId: kat.id },
      { slot: "UTIL", playerId: pick("G", [g1, g2]) },
    ];
    const saved = await c.api<{ error?: string }>("PUT", `/api/contests/${id}/lineup`, { picks }, { member: "dev-jo" });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    c.setNow("2026-11-28T03:00:00Z");
    Object.assign(g, { state: "post", completed: true, homeScore: 105, awayScore: 108 });
    await c.poll("nba");
    const me = (await c.api<{ me: MyEntryView }>("GET", `/api/contests/${id}`, undefined, { member: "dev-jo" })).body.me;
    assert.equal(me.picks.find((p) => p.playerId === bam.id)!.points, 40.25);
    assert.equal(me.picks.find((p) => p.playerId === kat.id)!.points, 40);
  } finally {
    await c.close();
  }
});

test("a feed that's down: errors and back-off show on the admin page; nothing else breaks", async () => {
  const c = await setup("2026-12-02T17:00:00Z");
  try {
    nflWeek(c.espn);
    const id = await startNfl(c);
    c.espn.down = true;
    c.setNow("2026-12-02T19:00:00Z");
    await c.poll();
    const calls = c.espn.calls.length;
    await c.poll();
    assert.equal(c.espn.calls.length, calls, "backing off: no new requests");
    const st = (await c.api<{ health: { sport: string; errors: number; lastError: string; mode: string }[] }>("GET", "/api/admin/state", undefined, { admin: true })).body;
    const nfl = st.health.find((h) => h.sport === "nfl")!;
    assert.equal(nfl.errors, 1);
    assert.match(nfl.lastError, /503/);
    assert.equal(st.health.find((h) => h.sport === "nba")!.mode, "off", "sports with no contest aren't polled");
    assert.equal((await c.api("GET", `/api/contests/${id}`)).status, 200);
    assert.ok(c.espn.calls.every((u) => !/key=|token=/.test(u)));
  } finally {
    await c.close();
  }
});

test("standalone: the old name and branding, the dev picker only outside production; recommendations for every sport", async () => {
  const c = await setup("2026-12-02T17:00:00Z");
  try {
    const cfg = await c.api<{ gameName: string }>("GET", "/api/config");
    assert.equal(cfg.body.gameName, "Fantasy League");
    const venue = await c.api<{ standalone: boolean }>("GET", "/__bargames/venue.json");
    assert.equal(venue.body.standalone, true);
    assert.equal((await c.api("GET", "/api/dev/members")).status, 200);
    const rec = await c.api<{ list: { sport: string; reason: string; score: number }[] }>("GET", "/api/admin/recommendations?days=14", undefined, { admin: true });
    assert.equal(rec.body.list.length, 12);
    assert.ok(rec.body.list.slice(0, 2).some((r) => r.sport === "nfl"), "NFL is near the top in December");
    assert.equal((await c.api("GET", "/api/admin/state")).status, 401, "staff only");
    // A draft contest is invisible to patrons; a sport without scoring can't be started.
    const draft = await c.api<{ id: string }>("POST", "/api/admin/contests", { sport: "nfl" }, { admin: true });
    assert.equal((await c.api("GET", `/api/contests/${draft.body.id}`)).status, 404);
    const nhl = await c.api<{ error: string }>("POST", "/api/admin/contests", { sport: "nhl" }, { admin: true });
    assert.equal(nhl.status, 400);
    assert.match(nhl.body.error, /later version/);
  } finally {
    await c.close();
  }
  const prod = await setup("2026-12-02T17:00:00Z", { production: true });
  try {
    assert.equal((await prod.api("GET", "/api/dev/members")).status, 404);
    const me = await prod.api<{ patron: unknown; devPicker: boolean }>("GET", "/api/me", undefined, { member: "dev-sam" });
    assert.deepEqual([me.body.patron, me.body.devPicker], [null, false], "no pretend members in production");
  } finally {
    await prod.close();
  }
});

void CHI;

test("venue points: off by default; playing, the round's winner and the top three, each given once", async () => {
  const points = new FakePoints();
  const c = await setup("2026-12-02T17:00:00Z", { points });
  try {
    const { thu, sun } = nflWeek(c.espn);
    const id = await startNfl(c, { name: "Sunday Football", tiebreak: { kind: "total" }, endDate: "2026-12-07" });
    let view = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest;
    assert.equal(view.memberPoints, undefined, "nothing on offer until staff set amounts");
    assert.equal((await c.api("PUT", "/api/admin/settings", { memberPoints: { played: 10, roundWin: -1, places: [500, 250, 100] } }, { admin: true })).status, 400);
    assert.equal((await c.api("PUT", "/api/admin/settings", { memberPoints: { played: 10, roundWin: 100, places: [500, 250, 100] } }, { admin: true })).status, 200);
    view = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest;
    assert.deepEqual(view.memberPoints, { played: 10, roundWin: 100, places: [500, 250, 100] });

    const pool = (await c.api<{ players: PoolPlayer[] }>("GET", `/api/contests/${id}/pool`)).body.players;
    const picks = lineupFrom(pool);
    // Sam and Riley the same full lineup (Riley's guess wins the tiebreak); Jo an empty one.
    for (const [m, guess] of [["dev-sam", 40], ["dev-riley", 44]] as const) assert.equal((await c.api("PUT", `/api/contests/${id}/lineup`, { picks, tiebreakGuess: guess }, { member: m })).status, 200);
    assert.equal((await c.api("POST", `/api/contests/${id}/enter`, {}, { member: "dev-jo" })).status, 200);
    assert.equal(c.f.store.awards.length, 0, "nothing for entering alone, nothing before a round is over");

    c.setNow("2026-12-06T23:30:00Z");
    for (const g of [thu, sun]) Object.assign(g, { state: "post", completed: true });
    thu.summary = oneTeam("8");
    sun.summary = oneTeam("3");
    sun.homeScore = 27;
    sun.awayScore = 17;
    await c.poll();
    await c.f.awarder.flush();
    const sam = "dev-sam", riley = "dev-riley";
    const week = c.f.store.contests[0]!.slates[0]!.label;
    assert.deepEqual(
      points.given.map((g) => [g.memberId, g.points, g.note]).sort(),
      [
        [riley, 10, "Sunday Football · played"],
        [riley, 100, `Sunday Football · ${week} · 1st place`],
        [sam, 10, "Sunday Football · played"],
      ].sort(),
    );

    // Recounts, more polls and the contest's end give nothing twice.
    c.setNow("2026-12-08T15:00:00Z");
    await c.poll();
    await c.poll();
    await c.f.awarder.flush();
    assert.equal(points.given.length, 3);
    assert.equal(c.f.store.contests[0]!.status, "ended");

    // Staff confirm: the season's places (Sam and Riley tie for 1st). Twice is still once.
    const season = (await c.api<{ contest: ContestView }>("GET", `/api/contests/${id}`)).body.contest.season;
    assert.deepEqual(season.filter((r) => r.points > 0).map((r) => r.place), [1, 1]);
    assert.equal((await c.api("POST", `/api/admin/contests/${id}/confirm`, {}, { admin: true })).status, 200);
    assert.equal((await c.api("POST", `/api/admin/contests/${id}/confirm`, {}, { admin: true })).status, 200);
    await c.f.awarder.flush();
    assert.equal(points.given.length, 5);
    assert.deepEqual([points.balance(sam), points.balance(riley), points.balance("dev-jo")], [510, 610, 0]);
    assert.ok(points.given.some((g) => g.memberId === sam && g.note === "Sunday Football · 1st place"));

    // The phone shows what an entry earned; staff see the ledger.
    const me = (await c.api<{ me: MyEntryView }>("GET", `/api/contests/${id}`, undefined, { member: "dev-riley" })).body.me;
    assert.equal(me.awards.reduce((n, a) => n + a.points, 0), 610);
    assert.ok(me.awards.every((a) => a.given));
    const st = await c.api<{ awards: { status: string }[]; points: { allowed: unknown } }>("GET", "/api/admin/state", undefined, { admin: true });
    assert.deepEqual([st.body.awards.length, st.body.awards.every((a) => a.status === "given"), st.body.points.allowed], [5, true, true]);
  } finally {
    await c.close();
  }
});
