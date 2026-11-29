import { createServer } from "node:http";
import { DEFAULT_NAME } from "@fantasy/shared";
import { createApp } from "./app.js";
import { makeBarGames } from "./bargames.js";
import { ADMIN_PASSWORD, CACHE_MB, CLIENT_DIST_PATH, DATA_DIR, GAME_NAME, PORT, PRODUCTION } from "./config.js";
import { log } from "./log.js";

// The paid source's key lives in DATA_DIR: nothing written here is for others.
process.umask(0o077);

const bg = makeBarGames({ defaultName: GAME_NAME || DEFAULT_NAME });
const fantasy = await createApp({ dataDir: DATA_DIR, bg, adminPassword: ADMIN_PASSWORD, gameName: GAME_NAME, clientDist: CLIENT_DIST_PATH, production: PRODUCTION, capMb: CACHE_MB });

const server = createServer(fantasy.app);
server.listen(PORT, () => log.info("boot", "listening", { port: PORT, dataDir: DATA_DIR, box: bg.connected, members: fantasy.identity.kind }));

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info("boot", "shutting down", { signal });
  setTimeout(() => process.exit(0), 3000).unref();
  void fantasy
    .close()
    .catch(() => undefined)
    .then(() => bg.flush())
    .finally(() => server.close(() => process.exit(0)));
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
