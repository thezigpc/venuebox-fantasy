// Venue points, behind one seam. The box keeps one balance per member; this app only gives
// (SDK 0.26.0, manifest "members": { "points": true }, switched on by the venue under
// Settings → Members → "Who can give points"). How many points, and for what, is this app's
// choice: staff set the amounts in Settings, and they start at 0.
//
//   PlatformRewards  bg.members.awardPoints on a box.
//   DevRewards       local work: balances in memory, so the pages can be tried out.
//   NoRewards        standalone in production: nothing to give points to.

import type { Logger } from "@bargames/gamekit/server";
import type { BarGames } from "@bargames/sdk/server";

/**
 * Why points weren't given. "not-allowed": the venue hasn't switched points on for this app (or
 * the member is blocked). "failed": the box answered no, so nothing was given. "no-answer": the
 * box never answered, so it may have been given.
 */
export type RewardFailure = "not-allowed" | "no-member" | "failed" | "no-answer";

export class RewardError extends Error {
  constructor(
    readonly code: RewardFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface RewardsHook {
  readonly kind: "platform" | "dev" | "none";
  /** May this app give points now? "unknown" when the box didn't answer. */
  allowed(): Promise<boolean | "unknown">;
  /** Gives points (1-10000). Throws RewardError. */
  award(memberId: string, points: number, note: string): Promise<{ balance?: number }>;
}

const statusOf = (err: unknown) => (err && typeof err === "object" && typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : undefined);

export class PlatformRewards implements RewardsHook {
  readonly kind = "platform" as const;
  constructor(private readonly bg: BarGames) {}

  async allowed(): Promise<boolean | "unknown"> {
    try {
      const a = await this.bg.members.access();
      return a.box === "ok" ? !!a.points : "unknown";
    } catch {
      return "unknown";
    }
  }

  async award(memberId: string, points: number, note: string): Promise<{ balance?: number }> {
    try {
      const r = await this.bg.members.awardPoints(memberId, points, note);
      return { balance: r.points };
    } catch (err) {
      const s = statusOf(err);
      // 403 is "not allowed", or a blocked member: the caller asks access() which.
      if (s === 403) throw new RewardError("not-allowed", "The box refused (points not switched on, or the member is blocked).");
      if (s === 404) throw new RewardError("no-member", "The box has no such member.");
      if (s) throw new RewardError("failed", `The box answered ${s}.`);
      throw new RewardError("no-answer", "The box didn't answer.");
    }
  }
}

export class DevRewards implements RewardsHook {
  readonly kind = "dev" as const;
  readonly balances = new Map<string, number>();
  constructor(private readonly log?: Logger) {}
  async allowed(): Promise<boolean> {
    return true;
  }
  async award(memberId: string, points: number): Promise<{ balance: number }> {
    const b = (this.balances.get(memberId) ?? 0) + points;
    this.balances.set(memberId, b);
    this.log?.info("points", "pretend points given", { memberId, points });
    return { balance: b };
  }
}

export class NoRewards implements RewardsHook {
  readonly kind = "none" as const;
  async allowed(): Promise<boolean> {
    return false;
  }
  async award(): Promise<never> {
    throw new RewardError("not-allowed", "There's no box to give points on.");
  }
}

export function chooseRewards(bg: BarGames, production: boolean, log?: Logger): RewardsHook {
  if (bg.connected) return new PlatformRewards(bg);
  return production ? new NoRewards() : new DevRewards(log);
}
