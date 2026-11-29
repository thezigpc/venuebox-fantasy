// The awards ledger's sender on its own: the venue's switch, a blocked or missing member, a box
// that says no (try again) or never answers (staff decide), and a restart mid-send.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "@bargames/gamekit/server";
import type { Award } from "@fantasy/shared";
import { Awarder } from "../src/awards.js";
import { RewardError } from "../src/rewards.js";
import { Store } from "../src/store.js";
import { FakePoints } from "./fakes.js";

const award = (id: string, memberId: string, points: number): Award => ({
  id,
  contestId: "c1",
  scope: "season",
  kind: "place",
  place: 1,
  memberId,
  handle: memberId,
  points,
  note: "Test · 1st place",
  status: "pending",
  createdAt: "2026-12-01T00:00:00Z",
  tries: 0,
});

async function withStore(fn: (store: Store, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "fantasy-awards-"));
  try {
    const store = new Store(dir);
    await store.init();
    await fn(store, dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

const log = createLogger({ write: () => undefined });

test("points wait for the venue's switch, then go once", async () => {
  await withStore(async (store) => {
    const points = new FakePoints();
    points.allowedNow = false;
    const a = new Awarder({ store, rewards: points, log, now: Date.now });
    store.awards.push(award("a1", "m1", 50), award("a2", "m2", 25));
    await a.flush();
    assert.deepEqual(store.awards.map((x) => x.status), ["pending", "pending"]);
    assert.match(store.awards[0]!.error!, /hasn't switched points on/);
    assert.equal(a.state.allowed, false);
    points.allowedNow = true;
    await a.flush();
    await a.flush();
    assert.deepEqual(store.awards.map((x) => x.status), ["given", "given"]);
    assert.deepEqual(points.given.map((g) => [g.memberId, g.points]), [["m1", 50], ["m2", 25]]);
  });
});

test("a missing or blocked member is skipped; a 'no' is tried again; no answer waits for staff", async () => {
  await withStore(async (store) => {
    const points = new FakePoints();
    const a = new Awarder({ store, rewards: points, log, now: Date.now });

    store.awards.push(award("gone", "m1", 10));
    points.failNext = new RewardError("no-member", "404");
    await a.flush();
    assert.equal(store.awards[0]!.status, "skipped");

    // 403 while the venue's switch is on: that member is blocked.
    store.awards.push(award("blocked", "m2", 10));
    points.failNext = new RewardError("not-allowed", "403");
    await a.flush();
    assert.equal(store.awards[1]!.status, "skipped");

    store.awards.push(award("busy", "m3", 10));
    points.failNext = new RewardError("failed", "The box answered 503.");
    await a.flush();
    assert.equal(store.awards[2]!.status, "pending");
    await a.flush();
    assert.equal(store.awards[2]!.status, "given");
    assert.equal(store.awards[2]!.tries, 2);

    store.awards.push(award("lost", "m4", 10));
    points.failNext = new RewardError("no-answer", "timeout");
    await a.flush();
    await a.flush();
    assert.equal(store.awards[3]!.status, "unsure", "never sent again by itself");
    assert.deepEqual(points.given.map((g) => g.memberId), ["m3"]);
  });
});

test("a restart mid-send leaves the award for staff, never sends it twice", async () => {
  await withStore(async (store, dir) => {
    store.awards.push({ ...award("mid", "m1", 10), status: "sending", tries: 1 }, award("next", "m2", 10));
    await store.saveAwards();
    const again = new Store(dir);
    await again.init();
    assert.deepEqual(again.awards.map((x) => x.status), ["unsure", "pending"]);
    const points = new FakePoints();
    await new Awarder({ store: again, rewards: points, log, now: Date.now }).flush();
    assert.deepEqual(points.given.map((g) => g.memberId), ["m2"]);
  });
});
