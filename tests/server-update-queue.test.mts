import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { queueServerUpdate, readUpdateFile, updateSupport, writeUpdateFile, reportUpdate } from "../lib/server-update.ts";

const directory = mkdtempSync(join(tmpdir(), "update-queue-test-"));
process.env.DATA_DIR = directory;
after(() => rmSync(directory, { recursive: true, force: true }));

test("updates require an enabled production supervisor with a fresh heartbeat", () => {
  delete process.env.APP_UPDATE_SUPERVISOR; delete process.env.AUTO_UPDATE_ENABLED;
  assert.equal(updateSupport().enabled, false);
  assert.throws(() => queueServerUpdate("a".repeat(40)), /UPDATE_DISABLED/);
  process.env.AUTO_UPDATE_ENABLED = "1"; process.env.APP_UPDATE_SUPERVISOR = "test-supervisor";
  writeUpdateFile("supervisor.json", { token: "another-process", at: Date.now() }); assert.equal(updateSupport().enabled, false);
  writeUpdateFile("supervisor.json", { token: "test-supervisor", at: Date.now() - 30_000 }); assert.equal(updateSupport().enabled, false);
  writeUpdateFile("supervisor.json", { token: "test-supervisor", at: Date.now() }); assert.equal(updateSupport().enabled, true);
});

test("duplicate clicks cannot enqueue multiple updates", () => {
  const first = queueServerUpdate("a".repeat(40));
  assert.equal(first.phase, "queued");
  assert.equal(first.progress, 0);
  assert.equal(readUpdateFile<{ token: string }>("request.json")?.token, "test-supervisor");
  assert.throws(() => queueServerUpdate("a".repeat(40)), /UPDATE_BUSY/);
});

test("recorded milestones survive failure and a new job starts at zero", () => {
  const id = "progress-job";
  assert.equal(reportUpdate(id, "queued", "queued").progress, 0);
  assert.equal(reportUpdate(id, "installing", "installing").progress, 25);
  assert.equal(reportUpdate(id, "building", "building").progress, 65);
  assert.equal(reportUpdate(id, "failed", "restored").progress, 65);
  assert.equal(reportUpdate("next-job", "queued", "queued").progress, 0);
  assert.equal(reportUpdate("next-job", "completed", "completed").progress, 100);
});
