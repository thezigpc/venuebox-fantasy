// The HTTP app: the patron pages' API (contests, the player pool, entering and lineups), the
// TV's, the staff API (contests, recommendations, sources, patrons, prizes, settings) and the
// built client. Built by a function, so tests run it in-process with a fake stats source.

import { existsSync } from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import type { BarGames } from "@bargames/sdk/server";
import { adminRouter, createAdminAuth, createJsonStore, serveSpa, type AdminAuth } from "@bargames/gamekit/server";
import {
  addDays,
  dayKey,
  DEFAULT_NAME,
  DEFAULT_TIMEZONE,
  isHhmm,
  isSportId,
  playableSports,
  recommend,
  SPORTS,
  SPORT_IDS,
  validTimezone,
  type Contest,
  type MeView,
  type Patron,
  CHECK_IN_HOURS,
  type SportId,
} from "@fantasy/shared";
import { venueInfo } from "./bargames.js";
import { VERSION } from "./config.js";
import { SportsData } from "./data.js";
import { chooseIdentity, DEV_COOKIE, DEV_MEMBERS, type PatronIdentity } from "./identity.js";
import { League, LeagueError } from "./league.js";
import { log } from "./log.js";
import { Poller } from "./poller.js";
import { Awarder } from "./awards.js";
import { chooseRewards, type RewardsHook } from "./rewards.js";
import { createProvider, type SportProvider } from "./sports/provider.js";
import { EspnSource } from "./sources/espn.js";
import { PaidSource, PAID_PROVIDERS } from "./sources/paid.js";
import { createFetchJson, type FetchJson, type StatsSource } from "./sources/types.js";
import { cleanMemberPoints, Store } from "./store.js";

export interface AppOptions {
  dataDir: string;
  bg: BarGames;
  adminPassword?: string;
  gameName?: string;
  clientDist?: string;
  basePath?: string;
  production?: boolean;
  /** Tests: answers for the stats source (never the real APIs). */
  fetchJson?: FetchJson;
  identity?: PatronIdentity;
  rewards?: RewardsHook;
  now?: () => number;
  /** Gap between source requests (tests: 0). */
  spacingMs?: number;
  capMb?: number;
  /** Tests drive the poller by hand. */
  poll?: boolean;
}

export interface FantasyApp {
  app: express.Express;
  store: Store;
  league: League;
  data: SportsData;
  poller: Poller;
  auth: AdminAuth;
  identity: PatronIdentity;
  rewards: RewardsHook;
  awarder: Awarder;
  /** Re-syncs every running contest and saves (the minute timer runs it too). */
  sync(): Promise<void>;
  close(): Promise<void>;
}

const safe =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    void fn(req, res).catch(next);

/** The dev cookie's check-in part (see DevIdentity). */
function devFlag(v: unknown): string {
  if (v === true) return `:${new Date().toISOString()}`;
  if (v === "today") return ":in";
  if (typeof v === "string" && Number.isFinite(Date.parse(v))) return `:${new Date(Date.parse(v)).toISOString()}`;
  return "";
}

export async function createApp(o: AppOptions): Promise<FantasyApp> {
  const bg = o.bg;
  const now = o.now ?? Date.now;
  const store = new Store(o.dataDir);
  await store.init();

  // ---------------------------------------------------------------- venue: name and time zone
  let venueName: string | null = null;
  let venueTz: string | null = null;
  const refreshVenue = () =>
    void venueInfo(bg)
      .then((v) => {
        venueName = v.name;
        venueTz = v.timezone && validTimezone(v.timezone) ? v.timezone : null;
      })
      .catch(() => undefined);
  refreshVenue();
  const tz = () => venueTz ?? (validTimezone(store.settings.timezone) ? store.settings.timezone : DEFAULT_TIMEZONE);
  const name = () => venueName ?? (store.settings.name || o.gameName || DEFAULT_NAME);

  // ---------------------------------------------------------------- sources, data, sports
  const fetchJson = o.fetchJson ?? createFetchJson(`VenueboxFantasy/${VERSION}`);
  const espn = new EspnSource(fetchJson);
  const source = (): StatsSource => (store.settings.source === "paid" ? new PaidSource(store.settings.paidProvider, () => store.secrets.paidKey) : espn);

  let league!: League;
  const data = new SportsData({ dir: o.dataDir, source, log, now, tz, capMb: o.capMb, spacingMs: o.spacingMs, needed: () => league.neededGames() });
  await data.init();
  const providers = new Map<SportId, SportProvider>(SPORT_IDS.map((s) => [s, createProvider(s, data)]));
  const provider = (s: SportId) => providers.get(s)!;

  const rewards = o.rewards ?? chooseRewards(bg, !!o.production, log);
  league = new League({
    store,
    provider,
    now,
    tz,
    pointsPossible: () => rewards.kind !== "none",
    log,
    // The contest name and handles only; the box fans these out to lights, sound and feeds.
    emit: (type, d) => bg.emit({ type, data: d }),
    scheduleKnown: (sport, from, to) => data.daysKnown(sport, from, to),
    history: (sport) => data.allStats(sport).map((x) => x.stats),
  });

  const identity = o.identity ?? chooseIdentity(bg, !!o.production);

  // Saves only what changed.
  let savedContests = JSON.stringify(store.contests);
  let savedEntries = JSON.stringify(store.entries);
  let savedAwards = JSON.stringify(store.awards);
  const awarder = new Awarder({ store, rewards, log, now });
  /** Sends pending venue points in the background. */
  const sendPoints = () => void awarder.flush().catch((err) => log.error("points", "failed", { err: String(err) }));
  async function save(): Promise<void> {
    const c = JSON.stringify(store.contests);
    if (c !== savedContests) {
      savedContests = c;
      await store.saveContests();
    }
    const e = JSON.stringify(store.entries);
    if (e !== savedEntries) {
      savedEntries = e;
      await store.saveEntries();
    }
    const a = JSON.stringify(store.awards);
    if (a !== savedAwards) {
      savedAwards = a;
      await store.saveAwards();
      if (store.awards.some((x) => x.status === "pending" && x.memberId)) sendPoints();
    }
  }

  async function sync(): Promise<void> {
    for (const c of store.contests) if (c.status === "live") league.syncSlates(c);
    await save();
  }

  const poller = new Poller({
    data,
    log,
    tz,
    now,
    active: () => league.activeSports(),
    needed: () => league.neededGames(),
    changed: () => {
      league.invalidate();
      return sync().catch((err) => log.error("sync", "failed", { err: String(err) }));
    },
  });
  if (o.poll !== false) poller.start();

  const auth = createAdminAuth({
    store: createJsonStore(o.dataDir),
    envPassword: o.adminPassword ?? "",
    saltFormat: "bytes",
    failsAllowed: bg.connected ? undefined : Number.POSITIVE_INFINITY,
    venuePassword: (pw, ip) => bg.checkVenuePassword(pw, ip),
    onBox: bg.connected,
  });
  await auth.init();

  // ---------------------------------------------------------------- patrons

  /** Whether the box gives check-in times; unknown until a checked-in member is seen. */
  let checkInTimes: boolean | undefined;

  /** The patron behind a request, with every entry's handle kept in step. */
  async function patron(req: Request): Promise<Patron | null> {
    const p = await identity.current(req);
    // A checked-in member with no time means an older box (before SDK 0.24.0 / box 0.35.0).
    if (p?.checkedInRecently) checkInTimes = !!p.lastVisitAt;
    if (p) for (const e of store.entries) if (e.memberId === p.memberId) league.refreshHandle(e, p.handle);
    return p;
  }

  const shownContests = (): Contest[] => {
    const cutoff = addDays(league.today(), -30);
    return store.contests.filter((c) => c.status === "live" || (c.status === "ended" && !c.purgedAt && (c.endedAt ? dayKey(c.endedAt, tz()) >= cutoff : true)));
  };

  // ---------------------------------------------------------------- HTTP

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);
  app.use(bg.middleware());

  app.get("/health", (_req, res) => void res.json({ ok: true }));

  app.get("/api/config", (_req, res) => {
    res.set("Cache-Control", "no-cache");
    res.json({ gameName: name(), build: VERSION, timezone: tz() });
  });

  app.get(
    "/api/me",
    safe(async (req, res) => {
      const p = await patron(req);
      const s = store.settings;
      const body: MeView = { patron: p, checkInRequired: s.checkInRequired, checkInHours: s.checkInHours, checkInOk: p ? league.checkInOk(p) : false, devPicker: identity.kind === "dev" };
      if (!p) {
        const url = await identity.signInUrl("/");
        if (url) body.signInUrl = url;
      }
      await save();
      res.set("Cache-Control", "no-store");
      res.json(body);
    }),
  );

  // The pretend member picker: local work only (no box, not production).
  if (identity.kind === "dev") {
    app.get("/api/dev/members", (_req, res) => void res.json({ members: DEV_MEMBERS }));
    app.post("/api/dev/member", express.json({ limit: "1kb" }), (req, res) => {
      // checkedIn: true is "checked in now" (as an SDK 0.24.0 box says it), "today" is an older
      // box's "checked in today" with no time, an ISO time is a check-in then.
      const b = (req.body ?? {}) as { memberId?: unknown; checkedIn?: unknown };
      const m = DEV_MEMBERS.find((x) => x.memberId === b.memberId);
      if (!m) {
        res.setHeader("Set-Cookie", `${DEV_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
        return void res.json({ ok: true });
      }
      res.setHeader("Set-Cookie", `${DEV_COOKIE}=${encodeURIComponent(`${m.memberId}${devFlag(b.checkedIn)}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      res.json({ ok: true });
    });
  }

  app.get(
    "/api/contests",
    safe(async (req, res) => {
      const p = await patron(req);
      const contests = shownContests().map((c) => ({ ...league.view(c), mine: p ? !!league.entryFor(c, p.memberId) : false }));
      res.set("Cache-Control", "no-store");
      res.json({ contests });
    }),
  );

  const contestOf = (req: Request): Contest => {
    const c = league.contest(String(req.params.id));
    if (c.status === "draft") throw new LeagueError("There's no such contest.", 404);
    return c;
  };

  app.get(
    "/api/contests/:id",
    safe(async (req, res) => {
      const c = contestOf(req);
      const p = await patron(req);
      res.set("Cache-Control", "no-store");
      res.json({ contest: league.view(c), me: p ? league.myEntry(c, p.memberId) : null });
    }),
  );

  app.get(
    "/api/contests/:id/pool",
    safe(async (req, res) => {
      const c = contestOf(req);
      const s = league.currentSlate(c);
      res.set("Cache-Control", "no-store");
      res.json({ slate: s ? { id: s.id, label: s.label, state: league.slateState(c, s) } : null, players: league.pool(c) });
    }),
  );

  app.get(
    "/api/contests/:id/slates/:slate",
    safe(async (req, res) => {
      const c = contestOf(req);
      const s = c.slates.find((x) => x.id === String(req.params.slate));
      if (!s) throw new LeagueError("There's no such slate.", 404);
      res.json({ slate: league.slateView(c, s) });
    }),
  );

  const json = express.json({ limit: "16kb" });

  app.post(
    "/api/contests/:id/enter",
    json,
    safe(async (req, res) => {
      const c = contestOf(req);
      const e = league.enter(c, await patron(req));
      await save();
      res.json({ ok: true, entryId: e.id });
    }),
  );

  app.put(
    "/api/contests/:id/lineup",
    json,
    safe(async (req, res) => {
      const c = contestOf(req);
      const b = (req.body ?? {}) as { picks?: unknown; tiebreakGuess?: unknown };
      if (!Array.isArray(b.picks) || b.picks.length > 30) throw new LeagueError("That lineup isn't valid.");
      const p = await patron(req);
      const r = league.saveLineup(c, p, b.picks as { slot: string; playerId: string }[], b.tiebreakGuess === undefined || b.tiebreakGuess === null || b.tiebreakGuess === "" ? undefined : Number(b.tiebreakGuess));
      await save();
      res.json({ ok: true, warnings: r.warnings, me: league.myEntry(c, p!.memberId) });
    }),
  );

  app.get(
    "/api/tv",
    safe(async (_req, res) => {
      res.set("Cache-Control", "no-store");
      res.json({ name: name(), contests: store.contests.filter((c) => c.status === "live").map((c) => league.view(c)) });
    }),
  );

  // ---------------------------------------------------------------- staff

  const admin = adminRouter({ auth, clientIp: (req) => bg.clientIp(req), trusted: (req) => bg.isStaff(req), bodyLimit: "64kb" });

  function adminState() {
    return {
      name: name(),
      version: VERSION,
      timezone: tz(),
      timezoneFromBox: !!venueTz,
      onBox: bg.connected,
      identity: identity.kind,
      points: { kind: rewards.kind, allowed: awarder.state.allowed, checkedAt: awarder.state.checkedAt },
      awards: [...store.awards].reverse().slice(0, 300),
      settings: { ...store.settings, paidKeySet: !!store.secrets.paidKey },
      checkInTimes,
      sources: [{ id: "espn", label: espn.label }, ...PAID_PROVIDERS.map((p) => ({ id: `paid:${p.id}`, label: `${p.label} (paid, adapter coming later)` }))],
      sports: SPORT_IDS.map((s) => ({ id: s, name: SPORTS[s].name, playable: playableSports().includes(s), slateMode: SPORTS[s].slateMode, defaults: SPORTS[s].fantasy ? { roster: SPORTS[s].fantasy!.roster, cap: SPORTS[s].fantasy!.cap, scoring: SPORTS[s].fantasy!.scoring } : null })),
      health: SPORT_IDS.map((s) => ({ ...data.healthOf(s), sportName: SPORTS[s].name, playersAt: data.playersAt(s) ? new Date(data.playersAt(s)).toISOString() : undefined })),
      contests: store.contests.map((c) => ({
        ...league.view(c),
        format: c.format,
        slateMode: c.slateMode,
        scoring: c.scoring,
        payouts: c.payouts,
        confirmedAt: c.confirmedAt,
        purgedAt: c.purgedAt,
        winners: c.winners ?? [],
        createdAt: c.createdAt,
      })),
    };
  }

  admin.get("/state", (_req, res) => void res.json(adminState()));

  let monthsRun: Promise<void> | null = null;
  admin.get(
    "/recommendations",
    safe(async (req, res) => {
      const days = [7, 14, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 14;
      const today = league.today();
      const last = addDays(today, days - 1);
      const months = [...new Set([today.slice(0, 7), last.slice(0, 7)])];
      // The live schedule where the app has it (fetched in the background, cached for 12 hours).
      const schedules: Partial<Record<SportId, string[]>> = {};
      let pending = false;
      for (const s of SPORT_IDS) {
        const got = months.map((m) => data.monthStarts(s, m));
        if (got.every((g) => g)) schedules[s] = got.flat() as string[];
        if (months.some((m) => data.monthAge(s, m) > 12 * 3600_000)) pending = true;
      }
      if (pending && !monthsRun && source().schedules("nfl")) {
        monthsRun = (async () => {
          for (const s of SPORT_IDS) for (const m of months) await data.refreshMonth(s, m, 12 * 3600_000).catch(() => undefined);
        })().finally(() => (monthsRun = null));
      }
      // The venue's own history: average entries per finished contest, per sport.
      const hist = new Map<SportId, number[]>();
      for (const c of store.contests) if (c.status === "ended") hist.set(c.sport, [...(hist.get(c.sport) ?? []), store.entries.filter((e) => e.contestId === c.id).length]);
      const history: Partial<Record<SportId, number>> = {};
      for (const [s, n] of hist) history[s] = n.reduce((a, b) => a + b, 0) / n.length;
      res.json({ days, updating: pending, list: recommend({ today, days, tz: tz(), openHours: store.settings.openHours, schedules, history }) });
    }),
  );

  admin.post(
    "/contests",
    safe(async (req, res) => {
      const c = league.create((req.body ?? {}) as Record<string, unknown>);
      await save();
      res.json({ ok: true, id: c.id });
    }),
  );

  admin.put(
    "/contests/:id",
    safe(async (req, res) => {
      league.update(String(req.params.id), (req.body ?? {}) as Record<string, unknown>);
      await save();
      res.json({ ok: true });
    }),
  );

  admin.delete(
    "/contests/:id",
    safe(async (req, res) => {
      league.remove(String(req.params.id));
      await save();
      res.json({ ok: true });
    }),
  );

  admin.post(
    "/contests/:id/start",
    safe(async (req, res) => {
      const c = league.start(String(req.params.id));
      await save();
      // Fetch its schedule and players now rather than at the next tick.
      const span = league.activeSports().get(c.sport);
      if (span) void poller.pollSport(c.sport, span);
      res.json({ ok: true });
    }),
  );

  admin.post(
    "/contests/:id/end",
    safe(async (req, res) => {
      league.end(String(req.params.id));
      await save();
      res.json({ ok: true });
    }),
  );

  admin.post(
    "/contests/:id/confirm",
    safe(async (req, res) => {
      league.confirm(league.contest(String(req.params.id)));
      await save();
      res.json({ ok: true });
    }),
  );

  admin.post(
    "/contests/:id/prices/recompute",
    safe(async (req, res) => {
      league.recomputePrices(league.contest(String(req.params.id)));
      await save();
      res.json({ ok: true });
    }),
  );

  admin.put(
    "/contests/:id/prices/:player",
    safe(async (req, res) => {
      const b = (req.body ?? {}) as { price?: unknown };
      league.nudge(league.contest(String(req.params.id)), String(req.params.player), b.price === null || b.price === undefined || b.price === "" ? null : Number(b.price));
      await save();
      res.json({ ok: true });
    }),
  );

  admin.get(
    "/contests/:id/pool",
    safe(async (req, res) => {
      const c = league.contest(String(req.params.id));
      const s = league.currentSlate(c);
      res.json({ slate: s ? { id: s.id, label: s.label, nudges: s.nudges, pricedAt: s.pricedAt } : null, players: league.pool(c) });
    }),
  );

  admin.get(
    "/contests/:id/entries",
    safe(async (req, res) => {
      res.json({ entries: league.entriesAdmin(league.contest(String(req.params.id))) });
    }),
  );

  admin.put(
    "/entries/:id",
    safe(async (req, res) => {
      const b = (req.body ?? {}) as { hidden?: unknown };
      league.setHidden(String(req.params.id), !!b.hidden);
      await save();
      res.json({ ok: true });
    }),
  );

  admin.delete(
    "/entries/:id",
    safe(async (req, res) => {
      league.removeEntry(String(req.params.id));
      await save();
      res.json({ ok: true });
    }),
  );

  admin.post(
    "/awards/:id",
    safe(async (req, res) => {
      const b = (req.body ?? {}) as { action?: unknown };
      league.settleAward(String(req.params.id), String(b.action ?? ""));
      await save();
      res.json({ ok: true });
    }),
  );

  /** Asks the box again whether the venue lets this app give points, and sends what's waiting. */
  admin.post(
    "/points/check",
    safe(async (_req, res) => {
      const allowed = await awarder.check();
      if (allowed === true) await awarder.flush();
      res.json({ ok: true, allowed });
    }),
  );

  admin.put(
    "/contests/:id/payouts",
    safe(async (req, res) => {
      const b = (req.body ?? {}) as { scope?: unknown; memberId?: unknown; paid?: unknown };
      league.markPaid(league.contest(String(req.params.id)), String(b.scope ?? ""), String(b.memberId ?? ""), !!b.paid);
      await save();
      res.json({ ok: true });
    }),
  );

  admin.put(
    "/settings",
    safe(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const s = { ...store.settings };
      if (b.name !== undefined) s.name = typeof b.name === "string" ? b.name.trim().slice(0, 40) : "";
      if (b.timezone !== undefined) {
        if (b.timezone !== "" && !validTimezone(b.timezone)) throw new LeagueError("That isn't a time zone (try America/New_York).");
        s.timezone = String(b.timezone);
      }
      if (b.checkInRequired !== undefined) s.checkInRequired = !!b.checkInRequired;
      if (b.checkInHours !== undefined) {
        const n = Number(b.checkInHours);
        if (!(CHECK_IN_HOURS as readonly number[]).includes(n)) throw new LeagueError(`Choose ${CHECK_IN_HOURS.join(", ")} hours (0 is "today").`);
        s.checkInHours = n;
      }
      if (b.retentionDays !== undefined) {
        const n = Number(b.retentionDays);
        if (!Number.isInteger(n) || n < 7 || n > 3650) throw new LeagueError("Keep entries for 7 to 3650 days.");
        s.retentionDays = n;
      }
      if (b.memberPoints !== undefined) {
        const mp = cleanMemberPoints(b.memberPoints);
        if (!mp) throw new LeagueError("Venue points are whole numbers from 0 to 10000.");
        s.memberPoints = mp;
      }
      if (b.openHours !== undefined) {
        const days = (b.openHours as { days?: unknown })?.days;
        if (!Array.isArray(days) || days.length !== 7) throw new LeagueError("Open hours need all seven days.");
        s.openHours = {
          days: days.map((d) => {
            const x = (d ?? {}) as { open?: unknown; close?: unknown };
            if ((x.open === "" || x.open === undefined) && (x.close === "" || x.close === undefined)) return { open: "", close: "" };
            if (!isHhmm(x.open) || !isHhmm(x.close)) throw new LeagueError("Times look like 16:00.");
            return { open: x.open, close: x.close };
          }),
        };
      }
      if (b.source !== undefined) {
        if (b.source === "espn") s.source = "espn";
        else if (typeof b.source === "string" && b.source.startsWith("paid:") && PAID_PROVIDERS.some((p) => `paid:${p.id}` === b.source)) {
          s.source = "paid";
          s.paidProvider = b.source.slice(5);
        } else throw new LeagueError("Unknown stats source.");
      }
      store.settings = s;
      await store.saveSettings();
      res.json({ ok: true });
    }),
  );

  admin.put(
    "/secrets/paid",
    safe(async (req, res) => {
      const b = (req.body ?? {}) as { key?: unknown };
      const key = typeof b.key === "string" ? b.key.trim() : "";
      if (key.length > 200 || /\s/.test(key)) throw new LeagueError("That doesn't look like an API key.");
      store.secrets.paidKey = key;
      await store.saveSecrets();
      log.info("settings", key ? "paid source key saved" : "paid source key removed");
      res.json({ ok: true, set: !!key });
    }),
  );

  admin.post(
    "/sources/:sport/retry",
    safe(async (req, res) => {
      const sport = String(req.params.sport);
      if (!isSportId(sport)) throw new LeagueError("Unknown sport.");
      data.resetBackoff(sport);
      const span = league.activeSports().get(sport);
      if (span) await poller.pollSport(sport, span);
      res.json({ ok: true, health: data.healthOf(sport) });
    }),
  );

  app.use("/api/admin", admin);
  app.use("/api", (_req, res) => void res.status(404).json({ ok: false, error: "Not found." }));

  // ---------------------------------------------------------------- client
  const indexHtml = o.clientDist ? path.join(o.clientDist, "index.html") : "";
  if (indexHtml && existsSync(indexHtml)) {
    serveSpa(app, { dist: o.clientDist!, ...(o.basePath !== undefined ? { basePath: o.basePath } : {}) });
  } else if (o.clientDist) {
    log.warn("boot", "client build not found; serving the API only", { path: o.clientDist });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof LeagueError) return void res.status(err.status).json({ ok: false, error: err.message });
    const status = (err as { status?: number }).status ?? (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) log.error("http", "request failed", { err: String(err) });
    if (!res.headersSent) res.status(status).json({ ok: false, error: status === 404 ? "Not found." : status < 500 ? "Bad request." : "Something went wrong." });
  });

  // ---------------------------------------------------------------- every minute
  // Locks and finals follow the clock as well as the feed; the box's Tonight page hears about
  // feed trouble and winners waiting; old entries go after the venue's retention period.
  let lastAttention = "";
  let lastPurge = "";
  const minute = setInterval(() => {
    refreshVenue();
    void (async () => {
      await sync();
      const today = league.today();
      if (lastPurge !== today) {
        lastPurge = today;
        const n = league.purge();
        if (n) {
          log.info("retention", "deleted old entries", { entries: n });
          await save();
        }
      }
      sendPoints();
      if (!bg.connected) return;
      const items: { level: "info" | "warn" | "error"; message: string; actionPath: string; count?: number }[] = [];
      for (const [sport] of league.activeSports()) {
        const h = data.healthOf(sport);
        if (h.errors >= 3) items.push({ level: "error", message: `Fantasy League: ${SPORTS[sport].name} stats aren't updating (${h.lastError ?? "source error"})`, actionPath: "/admin#health" });
      }
      const toConfirm = store.contests.filter((c) => c.status === "ended" && !c.confirmedAt && c.payouts.length).length;
      if (toConfirm) items.push({ level: "info", message: "Fantasy League: winners to confirm", actionPath: "/admin#prizes", count: toConfirm });
      const unpaid = store.contests.reduce((n, c) => n + c.payouts.filter((p) => !p.paidAt && p.memberId).length, 0);
      if (unpaid) items.push({ level: "info", message: "Fantasy League: prizes to hand out", actionPath: "/admin#prizes", count: unpaid });
      const unsure = store.awards.filter((a) => a.status === "unsure").length;
      if (unsure) items.push({ level: "warn", message: "Fantasy League: venue points to check", actionPath: "/admin#prizes", count: unsure });
      const waiting = store.awards.filter((a) => a.status === "pending" && a.memberId).length;
      if (waiting && awarder.state.allowed === false) items.push({ level: "info", message: "Fantasy League: points are waiting for the venue to switch them on (Settings → Members)", actionPath: "/admin#prizes", count: waiting });
      const j = JSON.stringify(items);
      if (j !== lastAttention) {
        lastAttention = j;
        await bg.setAttention(items).catch(() => undefined);
      }
    })().catch((err) => log.error("minute", "failed", { err: String(err) }));
  }, 60_000);
  minute.unref();

  return {
    app,
    store,
    league,
    data,
    poller,
    auth,
    identity,
    rewards,
    awarder,
    sync,
    async close() {
      clearInterval(minute);
      poller.stop();
      await poller.idle();
      await awarder.flush().catch(() => undefined);
      await monthsRun?.catch(() => undefined);
      await save().catch(() => undefined);
      auth.close();
    },
  };
}
