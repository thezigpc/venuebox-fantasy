// The ESPN adapter, from recorded answers: stat lines and their points per sport (worked out
// by hand from the box scores), rosters, game states.

import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreLine, SPORTS } from "@fantasy/shared";
import { parseRoster, parseScoreboard, parseSummary, EspnSource } from "../src/sources/espn.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "@bargames/gamekit/server";
import { SportsData } from "../src/data.js";
import { fixture, FakeEspn, CHI, DET, MIA, NYK } from "./fakes.js";

const nflPoints = (stats: Record<string, number>) => scoreLine(stats, SPORTS.nfl.fantasy!.scoring);
const nbaPoints = (stats: Record<string, number>) => scoreLine(SPORTS.nba.fantasy!.derive!(stats), SPORTS.nba.fantasy!.scoring);

test("NFL box score: player lines and both defences", () => {
  const s = parseSummary("nfl", "401873081", fixture("nfl-summary-401873081.json"));
  assert.equal(s.final, true);
  const by = new Map(s.lines.map((l) => [l.playerId, l]));
  // Caleb Williams: 345 pass yds, 2 TD, 15 rush yds = 13.8 + 8 + 1.5 + 3 (300+).
  assert.deepEqual(by.get("4431611")!.stats, { passYds: 345, passTd: 2, passInt: 0, rushYds: 15, rushTd: 0, fumLost: 0 });
  assert.equal(nflPoints(by.get("4431611")!.stats), 26.3);
  // D'Andre Swift: 65 rush yds + TD, 7 catches for 97 = 6.5 + 6 + 7 + 9.7.
  assert.equal(nflPoints(by.get("4259545")!.stats), 29.2);
  // Jared Goff: 313 yds, 1 TD, 1 INT, 10 rush yds, a 3-yard catch = 12.52 + 4 - 1 + 1 + 0.3 + 3.
  assert.equal(nflPoints(by.get("3046779")!.stats), 19.82);
  // Chicago's defence: 1 interception, 35 allowed = 2 - 4. Detroit's: 4 sacks, a fumble recovered, 39 allowed = 4 + 2 - 4.
  assert.deepEqual(by.get("dst-3")!.stats, { dstSack: 0, dstInt: 1, dstTd: 0, dstFumRec: 0, dstPtsAllowed: 35 });
  assert.equal(nflPoints(by.get("dst-3")!.stats), -2);
  assert.equal(nflPoints(by.get("dst-8")!.stats), 2);
  assert.equal(by.get("dst-8")!.team, "DET");
});

test("NBA box score: lines, double-doubles, and players who didn't play are left out", () => {
  const s = parseSummary("nba", "401909326", fixture("nba-summary-401909326.json"));
  const by = new Map(s.lines.map((l) => [l.name, l]));
  // Giannis: 22 pts, 23 reb, 3 ast, 2 TO = 22 + 28.75 + 4.5 - 1 + 1.5.
  assert.equal(nbaPoints(by.get("Giannis Antetokounmpo")!.stats), 55.75);
  // Bam Adebayo: 25 pts, a three, 7 reb, a steal, 2 blocks = 25 + 0.5 + 8.75 + 2 + 4.
  assert.equal(nbaPoints(by.get("Bam Adebayo")!.stats), 40.25);
  // Karl-Anthony Towns: 19 pts, a three, 10 reb, 4 ast, 3 TO, a block, double-double = 19 + 0.5 + 12.5 + 6 - 1.5 + 2 + 1.5.
  assert.equal(nbaPoints(by.get("Karl-Anthony Towns")!.stats), 40);
  for (const name of ["Simone Fontecchio", "Dalton Knecht"]) assert.equal(by.has(name), false, `${name} didn't play`);
});

test("rosters: positions and injuries; NFL's practice squad is left out", () => {
  const det = parseRoster(fixture("nfl-roster-8.json"), { id: "8", abbr: "DET", name: "Detroit Lions" });
  assert.ok(det.length > 40);
  assert.ok(det.every((p) => p.team === "DET" && p.teamId === "8"));
  assert.ok(det.some((p) => p.position === "QB"));
  assert.ok(det.some((p) => p.status === "out" || p.status === "ir"), "injured players are marked");
  const raw = fixture("nfl-roster-8.json") as { athletes: { position: string; items: unknown[] }[] };
  const squad = raw.athletes.find((g) => g.position === "practiceSquad")!.items.length;
  const all = raw.athletes.reduce((n, g) => n + g.items.length, 0);
  assert.equal(det.length, all - squad);
  const mia = parseRoster(fixture("nba-roster-14.json"), { id: "14", abbr: "MIA", name: "Miami Heat" });
  assert.ok(mia.some((p) => p.name === "Bam Adebayo" && p.position === "C"));
});

test("scoreboards: states, postponements, and scores only once a game is on", () => {
  const games = parseScoreboard("nfl", fixture("nfl-scoreboard-20261126.json"));
  assert.equal(games.length, 3);
  assert.deepEqual([games[0]!.state, games[0]!.final, games[0]!.home.abbr, games[0]!.homeScore, games[0]!.home.color], ["post", true, "DET", 35, "0076b6"]);
  const ev = (name: string, state: string, completed = false) => ({ events: [{ id: "1", date: "2026-12-06T18:00Z", competitions: [{ date: "2026-12-06T18:00Z", status: { type: { name, state, completed } }, competitors: [{ homeAway: "home", score: "0", team: DET }, { homeAway: "away", score: "0", team: CHI }] }] }] });
  assert.equal(parseScoreboard("nfl", ev("STATUS_POSTPONED", "post"))[0]!.state, "postponed");
  assert.equal(parseScoreboard("nfl", ev("STATUS_CANCELED", "post"))[0]!.state, "canceled");
  assert.equal(parseScoreboard("nfl", ev("STATUS_RAIN_DELAY", "pre"))[0]!.state, "delayed");
  const pre = parseScoreboard("nfl", ev("STATUS_SCHEDULED", "pre"))[0]!;
  assert.equal(pre.homeScore, undefined);
  assert.equal(pre.start, "2026-12-06T18:00:00.000Z");
  assert.throws(() => parseScoreboard("nfl", { nope: true }), /didn't look as expected/);
});

test("the source: rosters for every team plus a D/ST each; requests carry no key", async () => {
  const fake = new FakeEspn();
  const src = new EspnSource(fake.fetchJson);
  const players = await src.players("nfl");
  assert.ok(players.some((p) => p.id === "dst-3" && p.position === "DST" && p.team === "CHI"));
  assert.ok(players.some((p) => p.team === "DET") && players.some((p) => p.team === "CHI"));
  assert.ok(fake.calls.every((u) => u.startsWith("https://site.api.espn.com/apis/site/v2/sports/football/nfl/")));
  await assert.rejects(src.players("nhl"), /later version/);
  assert.equal(src.scores("nba"), true);
  assert.equal(src.scores("mlb"), false);
  assert.equal(src.schedules("mlb"), true);
});

test("a month too big for one answer is counted day by day, through the same queue", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fantasy-month-"));
  try {
    const espn = new FakeEspn();
    const src = new EspnSource(espn.fetchJson);
    const data = new SportsData({ dir, source: () => src, log: createLogger({ write: () => undefined }), tz: () => "America/New_York", spacingMs: 0 });
    await data.init();
    const team = (id: string) => ({ id, abbreviation: id, displayName: id });
    espn.add("mens-college-basketball", { id: "cb1", start: "2026-12-05T17:00:00Z", home: team("1"), away: team("2"), state: "pre" });
    espn.add("mens-college-basketball", { id: "cb2", start: "2026-12-31T23:00:00Z", home: team("3"), away: team("4"), state: "pre" });
    espn.add("mens-college-basketball", { id: "cb-jan", start: "2027-01-02T17:00:00Z", home: team("1"), away: team("4"), state: "pre" });

    // Men's college basketball: never asks for the month (12 MB, cut at 1000 games); one ask per day.
    await data.refreshMonth("ncaab", "2026-12", 0);
    const asked = espn.calls.filter((u) => u.includes("mens-college-basketball/scoreboard"));
    assert.equal(asked.length, 31);
    assert.ok(asked.every((u) => /dates=202612\d\d&/.test(u)), "days only, never the month");
    assert.deepEqual(data.monthStarts("ncaab", "2026-12")!.sort(), ["2026-12-05T17:00:00.000Z", "2026-12-31T23:00:00.000Z"]);
    assert.equal(data.healthOf("ncaab").errors, 0);

    // A sport whose month answer comes back over the size cap falls back the same way.
    espn.add("nba", { id: "nb1", start: "2026-12-10T00:30:00Z", home: NYK, away: MIA, state: "pre" });
    espn.tooBigMonths.add("nba");
    await data.refreshMonth("nba", "2026-12", 0);
    assert.deepEqual(data.monthStarts("nba", "2026-12"), ["2026-12-10T00:30:00.000Z"]);
    assert.equal(data.healthOf("nba").errors, 0);

    // Everyone else: still one request for the month.
    espn.add("nfl", { id: "nf1", start: "2026-12-06T18:00:00Z", home: DET, away: CHI, state: "pre" });
    const before = espn.calls.length;
    await data.refreshMonth("nfl", "2026-12", 0);
    assert.equal(espn.calls.length - before, 1);
    assert.match(espn.calls.at(-1)!, /dates=202612&/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
