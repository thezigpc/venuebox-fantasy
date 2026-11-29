// Sends the awards ledger's pending venue points to the box, one at a time, at most once each.
//
// Before asking the box, an award is saved as "sending". If the box answers, it becomes
// "given"; if the app stops before it hears back, the store turns "sending" into "unsure" on
// the next start, and staff decide (the member's points log on the box says whether it
// arrived). So a restart can lose an award until staff look, but never give it twice.

import type { Logger } from "@bargames/gamekit/server";
import type { Award } from "@fantasy/shared";
import { RewardError, type RewardsHook } from "./rewards.js";
import type { Store } from "./store.js";

export interface AwarderState {
  /** The venue's switch, as last asked: true, false, or "unknown" (not asked yet, or no answer). */
  allowed: boolean | "unknown";
  checkedAt?: string;
}

export class Awarder {
  readonly state: AwarderState = { allowed: "unknown" };
  private running: Promise<void> | undefined;
  private again = false;

  constructor(
    private readonly o: { store: Store; rewards: RewardsHook; log: Logger; now: () => number },
  ) {}

  /** Sends what's pending. A call while a run is going makes it go round once more. */
  flush(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.run();
        } while (this.again);
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** Asks the box whether the venue lets this app give points. */
  async check(): Promise<boolean | "unknown"> {
    this.state.allowed = await this.o.rewards.allowed().catch(() => "unknown" as const);
    this.state.checkedAt = new Date(this.o.now()).toISOString();
    return this.state.allowed;
  }

  private async run(): Promise<void> {
    const { store } = this.o;
    const pending = () => store.awards.filter((a) => a.status === "pending" && a.memberId);
    if (!pending().length) return;
    if ((await this.check()) !== true) {
      const why = this.state.allowed === false ? "The venue hasn't switched points on for Fantasy League (box Settings → Members)." : "The box didn't answer; trying again in a minute.";
      for (const a of pending()) a.error = why;
      await store.saveAwards();
      return;
    }
    for (const a of pending()) {
      a.status = "sending";
      a.tries += 1;
      await store.saveAwards();
      const result = await this.send(a);
      await store.saveAwards();
      if (result === "stop") return;
    }
  }

  private async send(a: Award): Promise<"next" | "stop"> {
    try {
      await this.o.rewards.award(a.memberId, a.points, a.note);
      a.status = "given";
      a.givenAt = new Date(this.o.now()).toISOString();
      delete a.error;
      // Ids only in logs, never a handle.
      this.o.log.info("points", "given", { awardId: a.id, points: a.points });
      return "next";
    } catch (err) {
      const code = err instanceof RewardError ? err.code : "no-answer";
      if (code === "no-answer") {
        // It may have arrived: staff check the member's points log on the box.
        a.status = "unsure";
        a.error = "The box didn't answer, so this may or may not have been given.";
        this.o.log.warn("points", "unsure", { awardId: a.id });
        return "stop";
      }
      if (code === "no-member") {
        a.status = "skipped";
        a.error = "The box has no such member any more.";
        return "next";
      }
      if (code === "not-allowed") {
        // The venue's switch, or this one member is blocked: ask which.
        if ((await this.check()) === false) {
          a.status = "pending";
          a.error = "The venue hasn't switched points on for Fantasy League (box Settings → Members).";
          return "stop";
        }
        a.status = "skipped";
        a.error = "The box refused this member (blocked).";
        return "next";
      }
      // A refusal is an answer: nothing was given, so it's safe to try again later.
      a.status = "pending";
      a.error = err instanceof Error ? err.message : "The box said no.";
      this.o.log.warn("points", "not given yet", { awardId: a.id, tries: a.tries });
      return "stop";
    }
  }
}
