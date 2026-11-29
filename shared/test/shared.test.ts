import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  checkLineup,
  checkedInWithin,
  checkInWords,
  dayKey,
  DEFAULT_OPEN_HOURS,
  duringOpenHours,
  eventsIn,
  generatePrices,
  phaseOn,
  rank,
  recentAverage,
  recommend,
  redact,
  safeUrl,
  scoreLine,
  SPORTS,
  type ScoringTable,
} from "../src/index.js";

const NY = "America/New_York";

test("venue days roll over at 4 AM, in the venue's zone", () => {
  // 00:20 Eastern on Friday is still Thursday night at the bar.
  assert.equal(dayKey("2026-11-27T05:20:00Z", NY), "2026-11-26");
  assert.equal(dayKey("2026-11-27T09:05:00Z", NY), "2026-11-27");
  assert.equal(dayKey("2026-11-27T05:20:00Z", "America/Los_Angeles"), "2026-11-26");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("open hours run past midnight and count small hours against the night before", () => {
  const h = DEFAULT_OPEN_HOURS.days;
  assert.equal(duringOpenHours("2026-12-06T18:00:00Z", NY, h), true); // Sun 1 PM
  assert.equal(duringOpenHours("2026-12-07T06:30:00Z", NY, h), true); // Mon 1:30 AM, Sunday's hours
  assert.equal(duringOpenHours("2026-12-07T08:00:00Z", NY, h), false); // Mon 3 AM
  assert.equal(duringOpenHours("2026-12-08T17:00:00Z", NY, h), false); // Tue noon: opens at 4 PM
  const closedMonday = h.map((d, i) => (i === 1 ? { open: "", close: "" } : d));
  assert.equal(duringOpenHours("2026-12-08T01:15:00Z", NY, closedMonday), false); // Mon 8:15 PM
});

test("a scoring table: points per unit, bonuses in ranges, rounding", () => {
  const t: ScoringTable = {
    rules: [
      { stat: "yds", label: "Yard", points: 0.1 },
      { stat: "td", label: "TD", points: 6 },
    ],
    bonuses: [
      { stat: "yds", label: "100+", min: 100, points: 3 },
      { stat: "allowed", label: "0 allowed", min: 0, max: 0, points: 10 },
      { stat: "allowed", label: "1-6 allowed", min: 1, max: 6, points: 7 },
    ],
  };
  assert.equal(scoreLine({ yds: 99, td: 1 }, t), 15.9);
  assert.equal(scoreLine({ yds: 100 }, t), 13);
  assert.equal(scoreLine({ allowed: 0 }, t), 10);
  assert.equal(scoreLine({ allowed: 6 }, t), 7);
  assert.equal(scoreLine({}, t), 0, "a missing stat never triggers a range bonus");
  assert.equal(scoreLine({ yds: 0.3 * 10 }, t), 0.3);
});

test("NFL and NBA default tables (hand-worked lines)", () => {
  const nfl = SPORTS.nfl.fantasy!.scoring;
  // 345 passing yards, 2 TD, 15 rushing yards: 13.8 + 8 + 1.5 + 3 (300+ bonus).
  assert.equal(scoreLine({ passYds: 345, passTd: 2, passInt: 0, rushYds: 15, fumLost: 0 }, nfl), 26.3);
  // D/ST: 4 sacks, 1 fumble recovery, 39 allowed: 4 + 2 - 4.
  assert.equal(scoreLine({ dstSack: 4, dstInt: 0, dstFumRec: 1, dstTd: 0, dstPtsAllowed: 39 }, nfl), 2);
  const nba = SPORTS.nba.fantasy!;
  // 22 pts, 23 reb, 3 ast, 2 TO: 22 + 28.75 + 4.5 - 1 + 1.5 (double-double).
  assert.equal(scoreLine(nba.derive!({ pts: 22, reb: 23, ast: 3, tov: 2, stl: 0, blk: 0, fg3m: 0 }), nba.scoring), 55.75);
  // Triple-double gets both bonuses.
  assert.equal(scoreLine(nba.derive!({ pts: 10, reb: 10, ast: 10 }), nba.scoring), 10 + 12.5 + 15 + 1.5 + 3);
});

test("prices: the best in a group gets the ceiling, no history gets the floor, nudges win", () => {
  const prices = generatePrices(
    [
      { playerId: "a", group: "QB", fppg: 25 },
      { playerId: "b", group: "QB", fppg: 12.5 },
      { playerId: "c", group: "QB" },
      { playerId: "d", group: "TE", fppg: 0 },
      { playerId: "x", group: "K", fppg: 9 },
    ],
    { QB: [6, 20], TE: [3, 14] },
    { b: 15 },
  );
  assert.equal(prices.a, 20);
  assert.equal(prices.b, 15, "nudged");
  assert.equal(prices.c, 6);
  assert.equal(prices.d, 3);
  assert.equal("x" in prices, false, "groups without a price range aren't priced");
  const un = generatePrices([{ playerId: "a", group: "QB", fppg: 25 }, { playerId: "b", group: "QB", fppg: 12.5 }], { QB: [6, 20] });
  assert.ok(un.b! > 6 && un.b! < 20 && un.b! > 6 + (20 - 6) / 2, "a gentle curve: half the points is more than half the range");
  assert.equal(recentAverage([30, 10, 20, 0, 40, 100], 5), 20);
  assert.equal(recentAverage([]), undefined);
});

test("salary-cap lineups: slots, eligibility, duplicates, the cap", () => {
  const roster = SPORTS.nfl.fantasy!.roster;
  const players = new Map(
    [
      ["qb", "QB", 20],
      ["rb1", "RB", 15],
      ["rb2", "RB", 12],
      ["wr1", "WR", 10],
      ["wr2", "WR", 9],
      ["wr3", "WR", 8],
      ["te", "TE", 7],
      ["rb3", "RB", 10],
      ["dst", "DST", 5],
    ].map(([id, group, price]) => [id as string, { id: id as string, group: group as string, price: price as number }]),
  );
  const full = [
    { slot: "QB", playerId: "qb" },
    { slot: "RB", playerId: "rb1" },
    { slot: "RB", playerId: "rb2" },
    { slot: "WR", playerId: "wr1" },
    { slot: "WR", playerId: "wr2" },
    { slot: "WR", playerId: "wr3" },
    { slot: "TE", playerId: "te" },
    { slot: "FLEX", playerId: "rb3" },
    { slot: "DST", playerId: "dst" },
  ];
  const ok = checkLineup(full, roster, 100, players);
  assert.deepEqual([ok.ok, ok.spent, ok.open], [true, 96, 0]);
  const over = checkLineup(full, roster, 90, players);
  assert.equal(over.ok, false);
  assert.match(over.errors.join(" "), /6 over the cap/);
  assert.match(checkLineup([{ slot: "TE", playerId: "qb" }], roster, 100, players, true).errors.join(" "), /can't play TE/);
  assert.match(checkLineup([{ slot: "RB", playerId: "rb1" }, { slot: "FLEX", playerId: "rb1" }], roster, 100, players, true).errors.join(" "), /twice/);
  assert.match(checkLineup(full.slice(0, 3), roster, 100, players).errors.join(" "), /6 still open/);
  assert.equal(checkLineup(full.slice(0, 3), roster, 100, players, true).ok, true, "partial saves are fine");
  assert.match(checkLineup([...full, { slot: "QB", playerId: "rb3" }], roster, 200, players).errors.join(" "), /Too many players at QB|can't play QB/);
});

test("standings: ties share a place; the total-points tiebreak breaks them", () => {
  const rows = [
    { id: "a", pts: 50, guess: 40 },
    { id: "b", pts: 50, guess: 47 },
    { id: "c", pts: 50 },
    { id: "d", pts: 30, guess: 45 },
    { id: "e", pts: 30, guess: 45 },
  ];
  const shared = rank(rows, (r) => r.pts).map((r) => `${r.item.id}${r.place}`);
  assert.deepEqual(shared, ["a1", "b1", "c1", "d4", "e4"]);
  const broken = rank(rows, (r) => r.pts, { tiebreak: { kind: "total" }, guess: (r) => r.guess, actualTotal: 45 }).map((r) => `${r.item.id}${r.place}`);
  assert.deepEqual(broken, ["b1", "a2", "c3", "d4", "e4"], "closest guess first, no guess last, equal guesses still share");
  const notYet = rank(rows, (r) => r.pts, { tiebreak: { kind: "total" }, guess: (r) => r.guess }).map((r) => r.place);
  assert.deepEqual(notYet, [1, 1, 1, 4, 4], "until the tiebreak game is final, ties share");
});

test("season calendars: phases and big events, also across New Year", () => {
  assert.equal(phaseOn("nfl", "2026-12-06"), "regular");
  assert.equal(phaseOn("nfl", "2027-01-20"), "playoffs");
  assert.equal(phaseOn("nfl", "2027-04-01"), "offseason");
  assert.equal(phaseOn("mlb", "2026-12-06"), "offseason");
  assert.equal(phaseOn("ncaab", "2027-03-20"), "playoffs");
  assert.deepEqual(eventsIn("nfl", "2027-02-08", "2027-02-21"), ["the Super Bowl"]);
  assert.deepEqual(eventsIn("nfl", "2027-02-15", "2027-02-21"), [], "exact date beats the pattern");
  assert.ok(eventsIn("ncaab", "2027-03-10", "2027-03-24").includes("March Madness"));
  assert.ok(eventsIn("nhl", "2026-12-28", "2027-01-05").includes("the Winter Classic"));
});

const recDays = (today: string, days: number, schedules = {}) => recommend({ today, days, tz: NY, openHours: DEFAULT_OPEN_HOURS, schedules });

test("recommendations: in-season sports rank, off-season ones score nothing, reasons read well", () => {
  const dec = recDays("2026-12-01", 14);
  const by = new Map(dec.map((r) => [r.sport, r]));
  assert.equal(dec[0]!.sport, "nfl", "NFL leads a US bar in December");
  assert.equal(by.get("mlb")!.score, 0);
  assert.equal(by.get("wnba")!.score, 0);
  assert.ok(by.get("nba")!.score > by.get("mls")!.score);
  assert.ok(by.get("nfl")!.playable && by.get("nba")!.playable && !by.get("nhl")!.playable);
  assert.match(by.get("nfl")!.reason, /^NFL: regular season, about \d+ games over 2 weekends, (all|\d+) during open hours$/);
  assert.equal(by.get("mlb")!.reason, "MLB: off-season, no games in the next 14 days");
  // March: college basketball's tournament.
  const mar = new Map(recDays("2027-03-14", 14).map((r) => [r.sport, r]));
  assert.match(mar.get("ncaab")!.reason, /March Madness/);
  assert.ok(mar.get("ncaab")!.score > mar.get("nhl")!.score);
  // Super Bowl fortnight: the big event's bonus outweighs a short playoff week.
  const feb = recDays("2027-02-08", 7);
  assert.equal(feb[0]!.sport, "nfl");
  assert.match(feb[0]!.reason, /playoffs.*the Super Bowl/);
});

test("recommendations: the live schedule beats the calendar, and open hours matter", () => {
  // Six games over two weekends, four of them while the bar is open (1 PM and 4:25 PM Sundays), two at 3 AM.
  const starts = ["2027-01-17T18:00:00Z", "2027-01-17T21:25:00Z", "2027-01-24T18:00:00Z", "2027-01-24T21:25:00Z", "2027-01-18T08:00:00Z", "2027-01-25T08:00:00Z"];
  const r = recDays("2027-01-14", 14, { nfl: starts }).find((x) => x.sport === "nfl")!;
  assert.equal(r.basis, "schedule");
  assert.equal(r.reason, "NFL: playoffs, 6 games over 2 weekends, 4 during open hours; Wild Card weekend");
  const late = recDays("2027-01-14", 14, { nfl: starts.map((s) => s.replace(/T\d\d:\d\d/, "T08:00")) }).find((x) => x.sport === "nfl")!;
  assert.ok(late.score < r.score, "games at 3 AM count for less");
  const golf = recDays("2027-04-05", 7, { pga: ["2027-04-08T12:00:00Z"] }).find((x) => x.sport === "pga")!;
  assert.match(golf.reason, /^PGA Tour golf: regular season, 1 tournament over 1 weekend, 4 days of play during open hours; the Masters$/);
});

test("the check-in rule: within N hours when the box gives a time, else 'today'", () => {
  const now = Date.parse("2026-12-02T17:00:00Z");
  const at = (iso: string) => ({ checkedInRecently: true, lastVisitAt: iso });
  assert.equal(checkedInWithin(at("2026-12-02T13:00:00Z"), 4, now), true); // exactly 4 hours
  assert.equal(checkedInWithin(at("2026-12-02T12:59:00Z"), 4, now), false);
  assert.equal(checkedInWithin(at("2026-12-01T12:00:00Z"), 0, now), true); // "today" is the box's word
  assert.equal(checkedInWithin({ checkedInRecently: true }, 4, now), true); // an older box: no time
  assert.equal(checkedInWithin({ checkedInRecently: false }, 4, now), false); // never checked in
  assert.equal(checkedInWithin(at("2026-12-03T17:00:00Z"), 4, now), false); // a time from the future
  assert.equal(checkInWords(6), "in the last 6 hours");
  assert.equal(checkInWords(0), "today");
});

test("logs never carry a key", () => {
  assert.equal(redact("GET https://api.example.com/v3/nfl?key=abc123&x=1"), "GET https://api.example.com/v3/nfl?key=***&x=1");
  assert.equal(redact('{"Ocp-Apim-Subscription-Key":"s3cr3t"}'), '{"Ocp-Apim-Subscription-Key":"***"}');
  assert.equal(redact("authorization: Bearer abc.def"), "authorization: ***");
  assert.equal(safeUrl("https://api.example.com/v3/nfl/scores?key=abc"), "api.example.com/v3/nfl/scores");
});
