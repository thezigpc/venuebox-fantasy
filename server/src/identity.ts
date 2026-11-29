// Who a patron is, behind one seam. The app only ever learns a member id and what to call
// them, never a number, an email or a real name beyond what the platform chooses to show.
//
//   PlatformIdentity  the box's venue members (SDK 0.22.0: bg.member / bg.describeMember /
//                     bg.memberSignInUrl). A phone is a member's once it opened the link the
//                     check-in app shows.
//   DevIdentity       a pretend member picker for local work and tests: only when there's no
//                     box and NODE_ENV isn't "production".
//   NoIdentity        standalone in production: anyone can watch, nobody can enter.

import type { IncomingMessage } from "node:http";
import type { BarGames } from "@bargames/sdk/server";
import { cleanHandle, type Patron } from "@fantasy/shared";

export interface PatronIdentity {
  readonly kind: "platform" | "dev" | "none";
  current(req: IncomingMessage): Promise<Patron | null>;
  /** Where "Sign in as a patron" goes (returnTo: a path in this app). */
  signInUrl(returnTo: string): Promise<string | undefined>;
  /** What to call a stored member now; null when they're no longer a member (removed, blocked). */
  describe(memberId: string): Promise<{ handle: string } | null>;
}

export class PlatformIdentity implements PatronIdentity {
  readonly kind = "platform" as const;
  constructor(private readonly bg: BarGames) {}

  async current(req: IncomingMessage): Promise<Patron | null> {
    const m = await this.bg.member(req).catch(() => undefined);
    if (!m) return null;
    return { memberId: m.memberId, handle: cleanHandle(m.displayName) || "Member", checkedInRecently: m.checkedInRecently, ...(typeof m.lastVisitAt === "string" ? { lastVisitAt: m.lastVisitAt } : {}) };
  }

  signInUrl(returnTo: string): Promise<string | undefined> {
    return this.bg.memberSignInUrl(returnTo).catch(() => undefined);
  }

  async describe(memberId: string): Promise<{ handle: string } | null> {
    const m = await this.bg.describeMember(memberId).catch(() => undefined);
    return m ? { handle: cleanHandle(m.displayName) || "Member" } : null;
  }
}

/** The pretend members. Ids start "dev-" so they can never be mistaken for the box's. */
export const DEV_MEMBERS: { memberId: string; handle: string }[] = [
  { memberId: "dev-sam", handle: "Big Sam" },
  { memberId: "dev-riley", handle: "Riley" },
  { memberId: "dev-kava", handle: "Kavaman" },
  { memberId: "dev-jo", handle: "Jo the Pro" },
];

export const DEV_COOKIE = "fantasy_dev_member";

function cookie(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export class DevIdentity implements PatronIdentity {
  readonly kind = "dev" as const;

  async current(req: IncomingMessage): Promise<Patron | null> {
    // "<id>", "<id>:in" (checked in today, as an older box says it) or "<id>:<ISO time>" (a
    // check-in at that time, as an SDK 0.24.0 box says it).
    const v = cookie(req, DEV_COOKIE) ?? "";
    const i = v.indexOf(":");
    const id = i < 0 ? v : v.slice(0, i);
    const flag = i < 0 ? "" : v.slice(i + 1);
    const m = DEV_MEMBERS.find((x) => x.memberId === id);
    if (!m) return null;
    const at = flag && flag !== "in" && Number.isFinite(Date.parse(flag)) ? flag : undefined;
    return { ...m, checkedInRecently: flag === "in" || !!at, ...(at ? { lastVisitAt: at } : {}), dev: true };
  }

  async signInUrl(): Promise<string | undefined> {
    return undefined;
  }

  async describe(memberId: string): Promise<{ handle: string } | null> {
    const m = DEV_MEMBERS.find((x) => x.memberId === memberId);
    return m ? { handle: m.handle } : null;
  }
}

export class NoIdentity implements PatronIdentity {
  readonly kind = "none" as const;
  async current(): Promise<Patron | null> {
    return null;
  }
  async signInUrl(): Promise<string | undefined> {
    return undefined;
  }
  async describe(): Promise<{ handle: string } | null> {
    return null;
  }
}

export function chooseIdentity(bg: BarGames, production: boolean): PatronIdentity {
  if (bg.connected) return new PlatformIdentity(bg);
  return production ? new NoIdentity() : new DevIdentity();
}
