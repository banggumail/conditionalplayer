import { test } from "node:test";
import assert from "node:assert/strict";
import { updateProgress, type UpdateJob } from "../lib/update-progress.ts";

const job = (phase: UpdateJob["phase"], progress?: number): UpdateJob => ({ id: "test", phase, progress, message: "test", updatedAt: Date.now() });

test("legacy jobs have stage percentages and only completed updates display 100%", () => {
  assert.equal(updateProgress(null), 0);
  for (const [phase, value] of [["queued", 0], ["preparing", 5], ["backing-up", 15], ["installing", 25], ["building", 65], ["restarting", 95], ["completed", 100]] as const) {
    assert.equal(updateProgress(job(phase)), value);
  }
  assert.equal(updateProgress(job("building", 100)), 99);
  assert.equal(updateProgress(job("failed", 100)), 99);
  assert.equal(updateProgress(job("completed", 10)), 100);
  assert.equal(updateProgress(job("building", NaN)), 65);
  assert.equal(updateProgress(job("building", -1)), 0);
});
