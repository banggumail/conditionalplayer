import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, symlinkSync, truncateSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { getDatabase, closeDatabase, storagePaths } from "../lib/storage.ts";
import { createUploadSession, appendUploadChunk, completeUploadSession, getUploadSession, removePendingSession } from "../lib/resumable-upload.ts";
import { assertUploadSpace, reservedUploadBytes, UploadSpaceError } from "../lib/upload-space.ts";
import { pruneExpiredUploads, pruneUpdateLogs, runStorageMaintenance, UPLOAD_RETENTION_MS, LOG_RETENTION_MS, LOG_LIMIT_BYTES } from "../lib/storage-maintenance.ts";
import { appendUpdateLog, UPDATE_LOG_LIMIT_BYTES } from "../lib/update-log.ts";
import { writeUpdateFile } from "../lib/server-update.ts";

const root = mkdtempSync(join(tmpdir(), "storage-maintenance-"));
const names = ["DATA_DIR", "UPLOAD_DIR", "UPLOAD_MIN_FREE_MB"];
const previous = new Map(names.map(name => [name, process.env[name]]));
process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
process.env.UPLOAD_MIN_FREE_MB = "1024";
const now = Date.now(), old = now - UPLOAD_RETENTION_MS - 60_000;
const signature = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const create = () => createUploadSession({ name: "sample.mp4", size: 100, lastModified: 123, fingerprint: hash(randomUUID()) });
const partial = (id: string) => join(storagePaths().uploadDir, `${id}.mp4.resume`);
const age = (id: string, state = "uploading") => {
  getDatabase().prepare("UPDATE video_upload_sessions SET state=?,updated_at=? WHERE id=?").run(state, new Date(old).toISOString(), id);
  if (existsSync(partial(id))) utimesSync(partial(id), new Date(old), new Date(old));
};
beforeEach(() => {
  getDatabase().exec("DELETE FROM day_slot_drafts; DELETE FROM day_assets; DELETE FROM uploaded_videos; DELETE FROM video_upload_sessions;");
  rmSync(storagePaths().uploadDir, { recursive: true, force: true }); mkdirSync(storagePaths().uploadDir);
  rmSync(join(root, "data/updates"), { recursive: true, force: true });
  process.env.UPLOAD_MIN_FREE_MB = "1024";
});
after(() => { closeDatabase(); for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } rmSync(root, { recursive: true, force: true }); });

test("expired incomplete uploads are removed with their files; recent activity and completed videos survive", async () => {
  const expired = create(), abandonedFinalization = create(), recent = create(), freshFile = create();
  for (const session of [expired, abandonedFinalization, recent, freshFile]) appendUploadChunk(session.id, 0, signature, hash(signature));
  age(expired.id); age(abandonedFinalization.id, "finalizing");
  getDatabase().prepare("UPDATE video_upload_sessions SET updated_at=? WHERE id=?").run(new Date(old).toISOString(), freshFile.id);
  const completed = createUploadSession({ name: "done.mp4", size: signature.length, lastModified: 123, fingerprint: hash("complete") });
  appendUploadChunk(completed.id, 0, signature, hash(signature)); await completeUploadSession(completed.id);
  age(completed.id, "complete");
  assert.equal(pruneExpiredUploads(now).uploads, 2);
  for (const id of [expired.id, abandonedFinalization.id]) { assert.equal(existsSync(partial(id)), false); assert.throws(() => getUploadSession(id)); }
  for (const id of [recent.id, freshFile.id]) assert.ok(existsSync(partial(id)));
  assert.ok(getUploadSession(completed.id).video);
  assert.ok(existsSync(join(storagePaths().uploadDir, `${completed.id}.mp4`)));
  assert.equal(pruneExpiredUploads(now).uploads, 0);
});

test("resuming and actively finalizing old uploads refresh their protection", async () => {
  const session = createUploadSession({ name: "active.mp4", size: signature.length, lastModified: 123, fingerprint: hash("active") });
  appendUploadChunk(session.id, 0, signature, hash(signature)); age(session.id);
  const completion = completeUploadSession(session.id);
  assert.equal(getUploadSession(session.id).phase, "finalizing");
  assert.equal(pruneExpiredUploads(Date.now()).uploads, 0);
  await completion;
  const pending = create(); age(pending.id);
  createUploadSession({ name: pending.name, size: pending.size, lastModified: pending.lastModified, fingerprint: pending.fingerprint });
  assert.equal(pruneExpiredUploads(Date.now()).uploads, 0);
});

test("orphan cleanup only removes expired temporary files, preserving originals, symlinks and registered files", () => {
  const orphan = join(storagePaths().uploadDir, `${randomUUID()}.mp4.part`);
  const original = join(storagePaths().uploadDir, `${randomUUID()}.mp4`);
  const link = join(storagePaths().uploadDir, `${randomUUID()}.mp4.resume`);
  for (const file of [orphan, original]) { writeFileSync(file, "keep unless temporary"); utimesSync(file, new Date(old), new Date(old)); }
  symlinkSync(original, link);
  assert.equal(pruneExpiredUploads(now).orphanFiles, 1);
  assert.equal(existsSync(orphan), false); assert.ok(existsSync(original)); assert.ok(existsSync(link));
  const registered = create(); appendUploadChunk(registered.id, 0, signature, hash(signature)); age(registered.id);
  getDatabase().prepare("INSERT INTO uploaded_videos(filename,original_name,mime,size,sha256,uploaded_at) VALUES(?,?,?,?,?,?)")
    .run(`${registered.id}.mp4`, "protected.mp4", "video/mp4", 12, hash(signature), new Date(old).toISOString());
  assert.equal(pruneExpiredUploads(now).uploads, 0); assert.ok(existsSync(partial(registered.id)));
});

test("log retention applies age and total limits but preserves active jobs and recovery metadata", () => {
  const dir = join(root, "data/updates"); mkdirSync(dir, { recursive: true });
  const make = (size: number, time: number) => { const id = randomUUID(), path = join(dir, `${id}.log`); writeFileSync(path, ""); truncateSync(path, size); utimesSync(path, new Date(time), new Date(time)); return { id, path }; };
  const expired = make(100, now - LOG_RETENTION_MS - 1);
  const active = make(100, now - LOG_RETENTION_MS - 1);
  writeUpdateFile("status.json", { id: active.id, phase: "building", message: "test", updatedAt: now });
  writeUpdateFile("request.json", { id: active.id });
  const oldLog = make(LOG_LIMIT_BYTES / 2, now - 3000), recent = make(LOG_LIMIT_BYTES / 2, now - 2000);
  const newest = make(100, now - 1000);
  assert.equal(pruneUpdateLogs(now).logs, 2);
  assert.equal(existsSync(expired.path), false); assert.equal(existsSync(oldLog.path), false);
  for (const path of [active.path, recent.path, newest.path, join(dir, "status.json"), join(dir, "request.json")]) assert.ok(existsSync(path));
  assert.equal(runStorageMaintenance(now), null, "Maintenance must not mutate upload state during an update");
});

test("individual update logs keep a bounded tail even for oversized writes", () => {
  const file = join(root, "bounded.log");
  appendUpdateLog(file, "initial"); appendUpdateLog(file, Buffer.alloc(UPDATE_LOG_LIMIT_BYTES + 100, 97)); appendUpdateLog(file, "last failure");
  const bytes = readFileSync(file);
  assert.equal(bytes.length, UPDATE_LOG_LIMIT_BYTES); assert.ok(bytes.toString().endsWith("last failure"));
});

test("space checks include pending reservations and reject new uploads without losing progress", async () => {
  assert.doesNotThrow(() => assertUploadSpace(100, 1024 ** 3 + 100));
  assert.throws(() => assertUploadSpace(101, 1024 ** 3 + 100), UploadSpaceError);
  const session = create(); appendUploadChunk(session.id, 0, signature, hash(signature));
  assert.equal(reservedUploadBytes(), 88);
  const finishedInput = { name: "already-done.mp4", size: signature.length, lastModified: 123, fingerprint: hash("already-done") };
  const completed = createUploadSession(finishedInput);
  appendUploadChunk(completed.id, 0, signature, hash(signature)); await completeUploadSession(completed.id);
  process.env.UPLOAD_MIN_FREE_MB = "9007199254740991";
  assert.throws(create, UploadSpaceError);
  assert.equal(getDatabase().prepare("SELECT count(*) AS count FROM video_upload_sessions").get()!.count, 2);
  assert.ok(createUploadSession(finishedInput).video, "A lost completion response can be recovered even when disk space is low");
  assert.throws(() => appendUploadChunk(session.id, 12, signature, hash(signature)), UploadSpaceError);
  assert.equal(getUploadSession(session.id).offset, 12); assert.ok(existsSync(partial(session.id)));
  removePendingSession(session.id);
  assert.equal(reservedUploadBytes(), 0);
});
