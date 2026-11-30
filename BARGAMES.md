# Bar Games integration report: Fantasy League 0.1.3

- **Module:** `fantasy`, kind `app`, port 3018, `routing.basePath: true`, SDK 0.26.0, level 2.
- **Manifest extras:** `"network": { "internet": true }` (the stats feeds), `"members": { "read": true, "points": true }`.
- **Image:** `ghcr.io/thezigpc/fantasy:0.1.3`.

## Checks

`npx bargames validate .`: `✓ fantasy@0.1.3 (sdk level 2)`, with the expected warning that
the image isn't pinned by digest.

`npx bargames check` against `npx bargames mock-box . --base /fantasy`:

```
fantasy@0.1.3 · level 2 · http://127.0.0.1:3018
✓ health /health → 200
✓ /__bargames/venue.json returns the box's branding ("Fantasy League (mock)")
✓ /__bargames/theme.css served
✓ phone page (routes.player) / → 200
✓ TV view (routes.table) /tv → 200
all checks passed
```

Also on the mock box, through the gateway at `/fantasy`:
- signed out, `/api/me` offers `bg.memberSignInUrl("/")`;
- after `/fantasy/__bargames/dev/member`, `bg.member(req)` gives member `…a1` "Big Sam",
  `checkedInRecently: true` and `lastVisitAt` (SDK 0.24.0); the app stored the id and the handle only;
- a contest started and Big Sam saved an NBA lineup; the mock box printed
  `x-fantasy-contest-started {"contest":"Hoops Nightly","sport":"NBA"}` (declared, no ✗);
- the phone and TV pages load under the path prefix with the test branding.

## Events

All carry the contest's name and handles only: never a member id or contact.

| Event | Emitted at | `data` |
|---|---|---|
| `x-fantasy-contest-started` | `server/src/league.ts:314` (staff press Start) | `{ contest, sport }` |
| `x-fantasy-lineups-locked` | `server/src/league.ts:439` (a slate's first game starts) | `{ contest, slate, rule: "as games start" \| "whole lineup" }` |
| `x-fantasy-leader-changed` | `server/src/league.ts:467` (a new single season leader) | `{ contest, leader }` |
| `x-fantasy-contest-ended` | `server/src/league.ts:339` (its last day is over and its last slate final, or staff press End) | `{ contest, winners: string[] }` |

## Commands

None. An app with no rooms; the status provider answers `{ rooms: [] }`.

## TV view

`routes.table` is `/tv` (no room code: it shows every running contest in turn). It uses
`tableMode()` (no pointer, wake lock, shared-screen mark, "reconnecting" state),
`VenueAnnouncement`, and GameKit's `JoinAddress` with a QR for `joinDisplay(ctx, "/")`.
Sized in vh; checked at 1280x720, 1920x1080 and 3840x2160 with no overflow. It reloads
itself when `/api/config`'s build changes.

## Box attention items

Every minute on a box (`server/src/app.ts`, the minute timer): a sport whose stats failed 3
times in a row (`error`, links `/admin#health`), winners to confirm and prizes to hand out
(`info` with `count`, links `/admin#prizes`).

## Container

- Writes only to `/data`: `settings.json`, `secrets.json` (0600), `contests.json`,
  `entries.json`, `admin.json` (GameKit's staff password), `cache/` (capped at 200 MB).
- Runs as uid 1000 on a read-only root, like the other modules (Dockerfile copied from
  Movies). Not built on this PC (no Docker here): the clean-checkout build is the publish
  workflow's.

## Standalone

Standalone it keeps its own staff password and name. Off a box in development, the pretend
member picker stands in for members (`/api/dev/*`, refused in production). Tests cover the
standalone name, `venue.json` saying standalone, and no picker in production.

## Venue points (SDK 0.26.0)

- `PlatformRewards` (`server/src/rewards.ts`): `bg.members.access().points` for the venue's
  switch; `bg.members.awardPoints(memberId, points, note)`. MemberError 403 → ask `access()`:
  switched off (wait) or a blocked member (skip); 404 → skip; another status → try again
  next minute; no answer → "unsure" for staff (it may have arrived).
- Amounts are Fantasy's settings (playing, round winner, 1st/2nd/3rd), default 0.
- The ledger (`awards.json`) keys each award by contest, kind, scope and member: once only.
- Notes: "Sunday Football · played", "Sunday Football · Dec 1 - Dec 7 · 1st place",
  "Sunday Football · 2nd place". No handles in logs (award ids only).
- Box attention: "venue points to check" (`warn`, unsure awards) and "points are waiting for
  the venue to switch them on" (`info`), both linking `/admin#prizes`.
- On the 0.26.0 mock box: `access().points` true; `awardPoints("…a1", 25, "Probe · 1st place")`
  answered the new balance (the box logged `fantasy gave …a1 25`); an unknown member mapped
  to "skipped"; `bargames check` passed.

## Business hours (SDK 0.24.0)

Not used. Fantasy is played from anywhere, so no `"openHoursOnly"`. Its own open hours
(Settings) only weight "What to run".

## SDK requests

1. **Awarding member points from an app.** Done in SDK 0.26.0. 0.1.2 gives points with
   `bg.members.awardPoints` (`server/src/rewards.ts`) from its own ledger
   (`server/src/awards.ts`); see the Venue points section above.
2. **When a member last checked in.** Done in SDK 0.24.0 (`lastVisitAt`); 0.1.1 uses it for
   "checked in within the last N hours" (`shared/src/index.ts` `checkedInWithin`), and
   `checkedInRecently` on older boxes.
3. **Pushing final standings into Leaderboard** (a season's result as a `GameResult`-like
   record with handles and points, or a Leaderboard command). Not built; listed for later.
4. **Handle moderation.** When members' handles go through the platform's moderation,
   `describeMember` returning `undefined` for a blocked member is enough; meanwhile staff can
   hide a handle in this app.
