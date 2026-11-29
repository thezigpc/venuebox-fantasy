// The app's single connection to a Bar Games box. Off a box (no BG_CORE_URL / BG_GAME_TOKEN)
// every call is a no-op and the app runs standalone: contests and the pages work, members
// come from the pretend picker in development only.

import { createBarGames, type BarGames } from "@bargames/sdk/server";
import { APP_ID } from "@fantasy/shared";
import { log } from "./log.js";

export function makeBarGames(opts: { coreUrl?: string; token?: string; defaultName: string }): BarGames {
  const bg = createBarGames({ gameId: APP_ID, defaultName: opts.defaultName, coreUrl: opts.coreUrl, token: opts.token });
  // An app: no rooms.
  bg.setStatusProvider(() => ({ rooms: [] }));
  return bg;
}

/** The venue's name and time zone on a box; nulls standalone or when the box can't be reached. */
export async function venueInfo(bg: BarGames): Promise<{ name: string | null; timezone: string | null }> {
  if (!bg.connected) return { name: null, timezone: null };
  try {
    const v = await bg.venue();
    return { name: v.game.displayName, timezone: v.venue.timezone ?? null };
  } catch (err) {
    log.warn("bargames", "venue context unavailable", { err: String(err) });
    return { name: null, timezone: null };
  }
}
