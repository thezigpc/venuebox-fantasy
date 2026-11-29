// The app's logger: the kit's one-line format, every line passed through redact() so an API
// key, or a provider URL that carries one, never reaches the log.

import { createLogger, type Logger, type LogLevel } from "@bargames/gamekit/server";
import { redact } from "@fantasy/shared";

export function createSafeLogger(write?: (line: string, level: LogLevel) => void): Logger {
  const out = write ?? ((line: string, level: LogLevel) => (level === "error" || level === "warn" ? console.error(line) : console.log(line)));
  return createLogger({ write: (line, level) => out(redact(line), level) });
}

export const log = createSafeLogger();
