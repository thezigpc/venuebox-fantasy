// Everything this app keeps, as JSON files in DATA_DIR (the kit's atomic JSON store). All of
// it goes into the box's settings backup.
//   settings.json  venue settings (time zone, open hours, check-in rule, retention, source)
//   secrets.json   the paid stats source's API key (0600). Never logged, never sent to a page.
//   contests.json  contests, their slates, prices and payouts
//   entries.json   entries: a member id, a handle snapshot and lineups. Nothing else about a person.
//   cache/         provider data (schedules, rosters, stat lines), capped (data.ts)

import { chmod } from "node:fs/promises";
import { createJsonStore, type JsonStore } from "@bargames/gamekit/server";
import { CHECK_IN_HOURS, DEFAULT_OPEN_HOURS, type Contest, type Entry, type OpenHours } from "@fantasy/shared";

export type SourceId = "espn" | "paid";

export interface Settings {
  name: string;
  /** Used when the box doesn't say (standalone, older boxes). */
  timezone: string;
  openHours: OpenHours;
  /** Lineups can only be saved by members who checked in recently. */
  checkInRequired: boolean;
  /** "Recently": within this many hours of their last check-in, or 0 for "today". */
  checkInHours: number;
  /** Days after a contest ends that its entries are kept. */
  retentionDays: number;
  source: SourceId;
  /** The paid source's provider, when one is set up. */
  paidProvider: string;
}

export interface Secrets {
  paidKey: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isArr = (v: unknown): v is unknown[] => Array.isArray(v);

export class Store {
  readonly json: JsonStore;
  settings: Settings = { name: "", timezone: "", openHours: DEFAULT_OPEN_HOURS, checkInRequired: false, checkInHours: 0, retentionDays: 365, source: "espn", paidProvider: "" };
  secrets: Secrets = { paidKey: "" };
  contests: Contest[] = [];
  entries: Entry[] = [];

  constructor(readonly dir: string) {
    this.json = createJsonStore(dir);
  }

  async init(): Promise<void> {
    const s = await this.json.read<Settings>("settings.json", isObj as unknown as (v: unknown) => v is Settings);
    if (s) {
      this.settings = { ...this.settings, ...s };
      if (!(CHECK_IN_HOURS as readonly number[]).includes(this.settings.checkInHours)) this.settings.checkInHours = 0;
      if (!isObj(this.settings.openHours) || !isArr(this.settings.openHours.days) || this.settings.openHours.days.length !== 7) this.settings.openHours = DEFAULT_OPEN_HOURS;
    }
    const sec = await this.json.read<Secrets>("secrets.json", isObj as unknown as (v: unknown) => v is Secrets);
    if (sec) this.secrets = { ...this.secrets, ...sec };
    const c = await this.json.read<{ contests: Contest[] }>("contests.json", (v): v is { contests: Contest[] } => isObj(v) && isArr(v.contests));
    if (c) this.contests = c.contests.filter((x) => isObj(x) && typeof x.id === "string");
    const e = await this.json.read<{ entries: Entry[] }>("entries.json", (v): v is { entries: Entry[] } => isObj(v) && isArr(v.entries));
    if (e) this.entries = e.entries.filter((x) => isObj(x) && typeof x.id === "string" && typeof x.memberId === "string");
  }

  saveSettings = () => this.json.write("settings.json", this.settings);
  saveContests = () => this.json.write("contests.json", { contests: this.contests });
  saveEntries = () => this.json.write("entries.json", { entries: this.entries });

  async saveSecrets(): Promise<void> {
    await this.json.write("secrets.json", this.secrets);
    await chmod(this.json.file("secrets.json"), 0o600).catch(() => undefined);
  }
}
