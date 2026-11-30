# Fantasy League (Venuebox)

Free fantasy sports for a venue's regulars, as an app module for the Bar Games box. Patrons
pick a team of real athletes under a salary cap on their phones, score points from real
games, and climb a venue leaderboard over a "season" of days that staff choose. The
leaderboard runs on the venue TVs. Prizes are venue rewards (a bucket of wings), never cash.

It's box-only in spirit: entering needs a venue member (someone who checked in at the bar),
which only a box has. Standalone, the staff page and the TV board work, and patrons can
watch but not play.

## Free to enter, always

- **No entry fees, no buy-ins, no cash prizes, no betting language** ("odds", "wager").
  Paid entry plus prizes can make a contest a regulated fantasy contest, or gambling, in
  some states. Keep it free.
- **Prizes are venue rewards or items,** typed by staff. The app never moves money.
- Pick'em spreads (coming in 0.2.0) are for points only.

## Pages

| Route | Who | What |
|---|---|---|
| `/` | Patrons, on their phones | Contests, building a lineup under the cap (search, filter by team, sort by price or points), live points per player, standings (handles only), the rules |
| `/tv` | The venue TVs | The current slate's standings, season leaders with movers ("▲3 Kavaman"), the top players tonight, the prize, and a "Play free at" QR. Rotates between running contests. Sized for 720p to 4K. |
| `/admin` | Staff | What to run, contests, prices, patrons, prizes, polling health, the stats source and its key, settings |

## How it works

- **Sports.** All twelve are built in behind one `SportProvider` interface
  (`server/src/sports/provider.ts`): NFL, NBA, WNBA, MLB, NHL, college football, men's college
  basketball, Premier League, MLS, Champions League, PGA Tour golf and NASCAR Cup. Each has a
  season calendar and a typical week (`shared/src/sports.ts`). In 0.1.0, contests can be run
  for **NFL and NBA**; the others are recommended from their calendars and get their scoring
  in 0.2.0.
- **What to run.** The staff page ranks every sport for the next 7, 14 or 30 days: its phase
  (playoffs beat the regular season, the off-season scores nothing), how many games fall in
  the window, how many start while the venue is open (Settings → open hours), big events (the
  Super Bowl, March Madness, the finals, golf's majors), and the venue's own past entries. It
  explains itself: "NFL: playoffs, 6 games over 2 weekends, 4 during open hours". Counts come
  from the live schedule once it's fetched, from the calendar until then. Nothing starts by
  itself.
- **Contests** (salary cap). Slates are Tuesday-to-Monday weeks or single game days. Each
  player has a price from recent fantasy points per game (a floor and a ceiling per
  position); staff can nudge one. Prices follow the data until the first lineup is saved for
  a slate, and never change once it starts. Players lock when their game starts, or the
  whole lineup at the slate's first game (staff choose). A game that moves takes its lock time
  with it; a postponed game neither locks nor scores. Ties share a place, or are broken by the
  closest guess of the slate's last game's total points.
- **Scoring** is recomputed from the stored raw stat lines every time, so the source's stat
  corrections fix every total by themselves. Finished games are read again an hour and a day
  later to catch them. Points show as "live" while a game is on.
- **History.** Finished contests stay readable with each slate's winners. Season standings
  add the slates up.
- **Events** (contest names and handles only, never member ids):
  `x-fantasy-contest-started`, `x-fantasy-lineups-locked`, `x-fantasy-leader-changed`,
  `x-fantasy-contest-ended`.

## Patrons are members

Identity is behind one seam, `PatronIdentity` (`server/src/identity.ts`):

- **On a box:** the venue's members (SDK 0.22.0, check-in times from 0.24.0; manifest `"members": { "read": true }`).
  `bg.member(req)` gives a member id, a display name and "checked in today"; the app never
  sees a phone number or an email. A phone becomes a member's when it opens the link the
  check-in app shows. "Sign in as a patron" goes to `bg.memberSignInUrl()`.
- **Local development** (no box, `NODE_ENV` not `production`): a pretend member picker.
- **Standalone in production:** nobody can enter.

Entries store the member id and a snapshot of the display name, nothing else. The optional
**check-in rule** (Settings) lets only members who checked in at the bar today, or in the last
2 to 24 hours, set lineups. The hours use the member's last check-in time (SDK 0.24.0, box
0.35.0); an older box gives no time, so there it's "today".
Staff can hide a handle (the boards show "Player 3F2") or remove an entry. Prizes are marked
"handed out" by hand.

## Venue points

The box keeps one points balance per member (SDK 0.26.0, manifest `"members": { "points": true }`);
this app only gives. Staff choose the amounts under **Prizes and venue points**, all 0 (off) to
start:

- **For playing:** once per contest, when the first round the patron had a lineup in is over.
- **Round winner:** when a round is final (tied winners all get it).
- **1st, 2nd and 3rd:** the contest's places, when staff confirm the winners.

The venue must also switch points on for Fantasy League (box admin → Settings → Members →
"Who can give points"); until then awards wait, and the staff page and the box's Tonight page
say so. Each award is a row in `awards.json` whose id is the contest, what for and the member,
so a recount, a restart or a second confirm never gives twice. A row is saved as "sending"
before the box is asked; if the app stops before the box answers, it comes back as "check
this" and staff decide from the member's points log on the box ("It arrived" or "Send
again"). A missing or blocked member is skipped. Changing the amounts doesn't change what's
been given. Standalone there's nobody to give points to; in local development they go to
pretend balances.

## Data sources

Behind one `StatsSource` interface (`server/src/sources/types.ts`), chosen under Sources and
keys. Everything a provider sends is parsed in its adapter; the rest of the app never sees a
provider URL or field name. Requests go out one at a time, at least a second apart. Answers
over 8 MB are refused; a month of schedules too big for one answer (men's college basketball:
12 MB and 1000+ games) is counted day by day instead.

| Source | Used for | Key | Terms and limits (checked 2026-11-29) |
|---|---|---|---|
| **ESPN public site JSON** (`site.api.espn.com/apis/site/v2/sports/...`), the default | Schedules for every sport; rosters and box scores for NFL and NBA | none | **Unofficial and undocumented**: no SLA, no published rate limit, and it can change without notice (the adapter checks every field and reports a "format" error to staff instead of guessing). ESPN's sites fall under the [Disney Terms of Use](https://disneytermsofuse.com/english/), which allow personal, non-commercial use and prohibit accessing them "using a robot, spider, script, or other automated means" and "commercial or business-related use" (§2.A, §2.B, §3.H). A venue running this is plausibly commercial use. **Read those terms before relying on it, and move to a licensed source if in doubt.** The app keeps its load low: rosters every 3 hours, schedules hourly, box scores every 90 s only while games are on, and only for sports with a running contest. |
| **Sleeper** (`api.sleeper.app`), planned for 0.2.0 | NFL and NBA players and stats | none | Official and read-only. [docs.sleeper.com](https://docs.sleeper.com/): "free to use for non-commercial purposes"; commercial use needs a licence from Sleeper. Stay under 1000 calls a minute or risk an IP block; call `/v1/players/nfl` at most once a day (about 5 MB). |
| **Paid source slot** (SportsDataIO or MySportsFeeds) | Everything, once its adapter is built (later) | API key, under Sources and keys | Licensed for commercial use under the provider's plan. The key is stored in `/data/secrets.json` (0600), never shown again, never logged (log lines go through `redact()`), never in the repo or a page. Choosing it now shows a clear error until the adapter exists. |

**Polling** (`server/src/poller.ts`): only sports with a running contest. While games are on
(started and not final, or starting within 10 minutes): the scoreboard and those games' box
scores every 90 seconds. Otherwise: the schedule for the next 14 days hourly (further out
every 6 hours) and rosters every 3 hours. Once a day per sport, up to 40 recent finished
games are read for prices. A source that errors backs off (30 s, 1, 2, 5, 10, 30, 60
minutes), and the staff page and the box's Tonight page show it.

## Data and privacy

Everything lives in `DATA_DIR` (`/data` on a box, so it's in the box's settings backup):

- `settings.json`: venue settings
- `secrets.json` (0600): the paid source's key
- `contests.json`: contests, slates, prices and payouts
- `entries.json`: entries (member id, handle snapshot, lineups)
- `awards.json`: venue points given or waiting (member id, handle, points, note)
- `cache/`: provider data with timestamps (schedules, rosters, raw stat lines). It's capped
  at `FANTASY_CACHE_MB` (default 200): the oldest stat files no contest needs go first. A
  season of two sports is a few MB.

A contest's entries are deleted 365 days after it ends (Settings); the winners' handles stay
with the contest. Logs carry ids, never a handle, a key or a provider URL with a key.

## Development

```bash
npm install
npm run dev            # server on :3018, client on :5190 (the pretend member picker is on)
npm test               # shared and server tests, from recorded fixtures (never real APIs)
npm run typecheck
npm run build && npm start
```

Against a pretend box (members, events, branding):

```bash
npm run build
npx bargames mock-box . --base /fantasy        # in Git Bash: MSYS_NO_PATHCONV=1 first
BG_GAME_ID=fantasy BG_CORE_URL=http://127.0.0.1:7199 BG_GAME_TOKEN=dev-token PORT=3018 BG_BASE_PATH=/fantasy node server/dist/index.js
# then http://localhost:7080/fantasy ; /fantasy/__bargames/dev/member makes the browser a member
npx bargames check
```

| Environment | Default | |
|---|---|---|
| `PORT` | 3018 | |
| `DATA_DIR` | `./data` | `/data` in the image |
| `ADMIN_PASSWORD` | (unset) | Standalone staff password; otherwise set on first visit to `/admin`. On a box, the box's staff sign-in works. |
| `GAME_NAME` | Fantasy League | Standalone name; the venue's rename wins on a box |
| `FANTASY_CACHE_MB` | 200 | The stats cache's cap |

Test fixtures in `server/test/fixtures` are real ESPN answers trimmed to the fields the
adapter reads (`server/test/fakes.ts` serves them).

## Layout

- `shared/`: types, sports and calendars, scoring, prices, lineup checks, standings,
  recommendations, time (venue days run 4 AM to 4 AM)
- `server/`: the app (`app.ts`), contests (`league.ts`), the cache (`data.ts`), the poller,
  sources, identity and rewards seams
- `client/`: the phone, TV and staff pages (React)
