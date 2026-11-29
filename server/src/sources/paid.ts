// The paid source slot (SportsDataIO / MySportsFeeds style, with an API key in the app's
// secret settings), so a venue can switch if the free feed breaks. The key is stored now;
// the adapter comes in a later version. Until then this source says so rather than guessing.
// The key never goes in the repo, a log line or a page.

import type { Game, GameStats, Player, SportId } from "@fantasy/shared";
import { SourceError, type StatsSource } from "./types.js";

export const PAID_PROVIDERS = [{ id: "sportsdataio", label: "SportsDataIO" }, { id: "mysportsfeeds", label: "MySportsFeeds" }] as const;

export class PaidSource implements StatsSource {
  readonly id = "paid";
  readonly label: string;
  constructor(provider: string, private readonly key: () => string) {
    this.label = `${PAID_PROVIDERS.find((p) => p.id === provider)?.label ?? "Paid source"} (needs a key)`;
  }
  schedules(): boolean {
    return false;
  }
  scores(): boolean {
    return false;
  }
  private fail(): never {
    throw new SourceError(this.key() ? "The paid source's adapter comes in a later version. Switch back to the free source for now." : "The paid source needs an API key.", "config");
  }
  async day(_s: SportId, _d: string): Promise<Game[]> {
    this.fail();
  }
  async month(_s: SportId, _m: string): Promise<string[]> {
    this.fail();
  }
  async players(_s: SportId): Promise<Player[]> {
    this.fail();
  }
  async stats(_s: SportId, _g: Game): Promise<GameStats> {
    this.fail();
  }
}
