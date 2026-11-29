# Fantasy League (Venuebox): notes for Claude

A Bar Games box app module (`id: fantasy`, port 3018). Read `README.md` first, then
`BRIEF.md` (the original brief, kept local, not in the repo) and `BARGAMES.md` (the integration report).

- **Platform:** `C:\CodeProjects\GameBroker` (SDK in `integration/`, docs in `docs/SDK.md` and
  `docs/MEMBERS.md`). Don't edit it, GameKit or other modules; send needs to the GameBroker
  session as "SDK requests".
- **Layout:** `shared/` (pure logic: sports, scoring, prices, standings, recommendations),
  `server/` (`app.ts` routes, `league.ts` contests, `data.ts` cache, `poller.ts`, `sources/`,
  `identity.ts`, `rewards.ts`), `client/` (phone `/`, TV `/tv`, staff `/admin`).
- **Rules:** sport-specific logic stays in `shared/src/sports.ts` and the source adapters.
  Points are never stored, always recomputed from raw stat lines. Free to enter, no betting
  words, prizes never cash. Entries hold a member id and a handle only. Never log keys or
  provider URLs with keys (`redact()`).
- **Tests** never call real APIs: `server/test/fakes.ts` serves trimmed fixtures. Work out
  expected points by hand from the box score, not from the code.
- **Releasing:** bump `version` in `package.json`, `bargames.json` (and its `image` tag),
  `server/src/config.ts` `VERSION`, add a `CHANGELOG.md` entry, push to `main`: the workflow
  publishes `ghcr.io/thezigpc/fantasy:<version>`. Then tell the GameBroker session.
- **Testing on this PC:** check ports are free first; stop only your own processes by port.
  In Git Bash, `MSYS_NO_PATHCONV=1` for `--base /fantasy`, but it also breaks Windows paths in
  other env vars (DATA_DIR): set those as `C:/...`.
