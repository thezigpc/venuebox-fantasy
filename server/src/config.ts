import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const PORT = num("PORT", 3018);
/** Built client, served by this process (one origin). */
export const CLIENT_DIST_PATH = process.env.CLIENT_DIST_PATH ?? path.resolve(here, "../../client/dist");
/** Everything written at runtime (see store.ts): contests, entries, settings, the stats cache. */
export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.resolve(here, "../../data"));
/** Overrides the password chosen on the /admin setup screen. */
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "";
/** Standalone name ("Fantasy League" by default; the venue's rename wins on a box). */
export const GAME_NAME = process.env.GAME_NAME ?? "";
export const PRODUCTION = process.env.NODE_ENV === "production";
/** The stats cache on disk is trimmed to this (MB). */
export const CACHE_MB = num("FANTASY_CACHE_MB", 200);
export const VERSION = "0.1.0";
