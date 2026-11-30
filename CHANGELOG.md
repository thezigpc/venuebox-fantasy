# Changelog

## 0.1.3 (2026-11-29)

- "What to run" counts men's college basketball again. A month of it is 12 MB from ESPN, over
  the app's 8 MB cap, and cut at 1000 games (December has about 1325), so it errored and fell
  back to the calendar. It's now counted day by day (31 requests, spaced like every other,
  in the background). Any other sport whose month comes back over the cap or cut short falls
  back the same way.

## 0.1.2 (2026-11-29)

SDK 0.26.0: venue points.

- Staff set venue points under Prizes and venue points: for playing (once per contest),
  each round's winner, and the contest's 1st, 2nd and 3rd (given when staff confirm the
  winners). All start at 0, so nothing is given until staff choose. Notes read like
  "Sunday Football · Dec 1 - Dec 7 · 1st place".
- An awards ledger (`/data/awards.json`) gives each result once, whatever the recounts,
  restarts or second confirms. An award is saved as "sending" before the box is asked; one
  the box never answered becomes "check this" for staff, never sent again by itself.
- Points wait while the venue hasn't switched them on (box Settings → Members), and the
  box's Tonight page says so. A missing or blocked member is skipped.
- The phone shows the points on offer (Rules) and what an entry has earned.
- Manifest: `"members": { "read": true, "points": true }`.

## 0.1.1 (2026-11-29)

SDK 0.24.0.

- The check-in rule can be "checked in at the bar in the last 2, 4, 6, 12 or 24 hours"
  (Settings), from the member's last check-in time (`MemberPublic.lastVisitAt`, box 0.35.0).
  On an older box, which gives no time, it falls back to "checked in today", and the staff
  page says so.
- The pretend member picker can check in "just now", hours ago, or "today" with no time
  (an older box).

## 0.1.0 (2026-11-29)

First release. SDK 0.23.0, GameKit 0.10.6.

- Salary-cap contests for NFL and NBA on ESPN's public feed: weekly or daily slates,
  prices from recent fantasy points per game (staff can nudge), player or whole-lineup locks
  that follow moved games, postponed games that neither lock nor score, live and final
  points recomputed from raw stat lines (stat corrections fix themselves), shared places or
  a total-points tiebreak, season standings, past slates' winners.
- "What to run" for all twelve sports, from their calendars and live schedules, weighted by
  the venue's open hours and big events.
- Patrons are venue members (`bg.member`, SDK 0.22.0); an optional "checked in today" rule
  for lineups; a pretend member picker for local work.
- Phone, TV (`/tv`) and staff (`/admin`) pages; polling health per sport with back-off;
  a paid source slot with its key in the app's secrets; entries deleted 365 days after a
  contest ends.
- Events: `x-fantasy-contest-started`, `x-fantasy-lineups-locked`,
  `x-fantasy-leader-changed`, `x-fantasy-contest-ended` (names and handles only).
