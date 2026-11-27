import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getDatabase, closeDatabase, storagePaths, readSettingsRow, writeSettingsRow, saveVideo, findVideo, consumeLoginAttempt, readAdminAccount, writeAdminAccount } from "../lib/storage.ts";

const temporary = await mkdtemp(join(tmpdir(), "video-storage-test-"));
const previousData = process.env.DATA_DIR;
const previousUploads = process.env.UPLOAD_DIR;
process.env.DATA_DIR = join(temporary, "data");
process.env.UPLOAD_DIR = join(temporary, "uploads");
after(async () => {
  closeDatabase();
  if (previousData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previousData;
  if (previousUploads === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = previousUploads;
  await rm(temporary, { recursive: true });
});

test("SQLite persists settings after reopen and rejects stale revisions", () => {
  assert.equal(readSettingsRow(), null);
  const saved = writeSettingsRow('{"title":"Test"}', 0)!;
  assert.equal(saved.version, 1);
  assert.equal(writeSettingsRow("{}", 0), null);
  closeDatabase();
  assert.deepEqual(readSettingsRow(), saved);
  assert.equal(writeSettingsRow('{"title":"Changed"}', 1)?.version, 2);
  assert.equal(writeSettingsRow("{}", 1), null);
});

test("uploaded bytes and metadata survive reopening without allowing path traversal", async () => {
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
  const video = await saveVideo(bytes, "한글 영상.mp4", "video/mp4");
  const filename = video.url.split("/").pop()!;
  closeDatabase();
  const stored = findVideo(filename)!;
  assert.equal(stored.original_name, "한글 영상.mp4");
  assert.equal(stored.size, bytes.length);
  assert.deepEqual(new Uint8Array(await readFile(join(storagePaths().uploadDir, filename))), bytes);
  assert.equal(findVideo("../../.env.local"), null);
  assert.equal(findVideo("invalid.mp4"), null);
});

test("login throttling survives database reopen and resets after a minute", () => {
  for (let i = 0; i < 10; i++) assert.equal(consumeLoginAttempt(1_000_000), true);
  closeDatabase();
  assert.equal(consumeLoginAttempt(1_000_001), false);
  assert.equal(consumeLoginAttempt(1_060_000), true);
  assert.ok(getDatabase());
});

test("account changes persist and concurrent stale changes are rejected", () => {
  assert.equal(readAdminAccount(), null);
  writeAdminAccount("admin", "old-hash");
  assert.ok(writeAdminAccount("new-admin", "new-hash", { username: "admin", passwordHash: "old-hash" }));
  assert.equal(writeAdminAccount("stale-admin", "bad-hash", { username: "admin", passwordHash: "old-hash" }), null);
  closeDatabase();
  assert.equal(readAdminAccount()?.username, "new-admin");
  assert.equal(readAdminAccount()?.password_hash, "new-hash");
});
