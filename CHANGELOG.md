# Changelog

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
