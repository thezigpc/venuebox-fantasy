// Rewards, behind one seam: called when staff confirm a contest's winners. The platform has
// no way yet for an app like this one to award member points (only a check-in app or a POS
// connector can; an SDK request), so it's a no-op and staff mark prizes as handed out by hand.

import type { Logger } from "@bargames/gamekit/server";

export interface RewardsHook {
  readonly available: boolean;
  award(memberId: string, reward: { points?: number; note: string }, contestId: string): Promise<void>;
}

export class NoRewards implements RewardsHook {
  readonly available = false;
  constructor(private readonly log?: Logger) {}
  async award(_memberId: string, reward: { points?: number; note: string }, contestId: string): Promise<void> {
    // Ids only in logs, never a handle.
    this.log?.info("rewards", "no rewards on this platform yet; staff hand prizes out", { contestId, points: reward.points ?? 0 });
  }
}
