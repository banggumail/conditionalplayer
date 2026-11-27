import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat, appendFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { appendUploadChunk, completeUploadSession, createUploadSession, getUploadSession, listUploadSessions, removePendingSession, UploadError } from "../lib/resumable-upload.ts";
import { closeDatabase, findVideo, getDatabase, listVideos, readSettingsRow, storagePaths, writeSettingsRow } from "../lib/storage.ts";
import { UPLOAD_CHUNK_BYTES } from "../lib/upload-protocol.ts";

const root = await mkdtemp(join(tmpdir(), "resumable-upload-test-"));
const previousData = process.env.DATA_DIR, previousUploads = process.env.UPLOAD_DIR;
process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
after(async () => {
  closeDatabase();
  if (previousData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previousData;
  if (previousUploads === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = previousUploads;
  await rm(root, { recursive: true, force: true });
});
const checksum = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const signature = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
const create = (name: string, size: number) => createUploadSession({ name, size, lastModified: 123, fingerprint: checksum(`${name}:${size}`) });
const status = (value: number) => (error: unknown) => error instanceof UploadError && error.status === value;

test("durable offsets resume after reopen and reuse the same upload without publishing a partial video", async () => {
  const session = create("resume.mp4", signature.length + 100);
  appendUploadChunk(session.id, 0, signature, checksum(signature)); closeDatabase();
  assert.equal(getUploadSession(session.id).offset, signature.length);
  assert.equal(create("resume.mp4", signature.length + 100).id, session.id);
  assert.equal(findVideo(`${session.id}.mp4`), null);
  assert.ok(listUploadSessions().some(value => value.id === session.id));
  // Simulate bytes written just before a crash rolled back the offset transaction.
  await appendFile(join(storagePaths().uploadDir, `${session.id}.mp4.resume`), new Uint8Array(5));
  const rest = new Uint8Array(100).fill(7); appendUploadChunk(session.id, signature.length, rest, checksum(rest));
  const result = await completeUploadSession(session.id);
  assert.equal(result.video!.size, signature.length + 100);
  assert.equal(findVideo(`${session.id}.mp4`)!.sha256, checksum(new Uint8Array([...signature, ...rest])));
  assert.equal(listUploadSessions().some(value => value.id === session.id), false);
});

test("corruption, wrong offsets, invalid signatures and excessive chunks preserve confirmed progress", () => {
  const session = create("checks.mp4", 100);
  assert.throws(() => appendUploadChunk(session.id, 0, signature, "0".repeat(64)), status(422));
  assert.throws(() => appendUploadChunk(session.id, 0, new Uint8Array(12), checksum(new Uint8Array(12))), status(415));
  appendUploadChunk(session.id, 0, signature, checksum(signature));
  assert.throws(() => appendUploadChunk(session.id, 0, signature, checksum(signature)), status(409));
  assert.throws(() => appendUploadChunk(session.id, 12, new Uint8Array(200), checksum(new Uint8Array(200))), status(400));
  assert.throws(() => appendUploadChunk(session.id, 12, new Uint8Array(UPLOAD_CHUNK_BYTES + 1), ""), status(400));
  assert.equal(getUploadSession(session.id).offset, 12);
  assert.throws(() => getUploadSession("../../secret"), status(400));
  removePendingSession(session.id);
});

test("Stop removes partial data and records; delayed requests cannot recreate a stopped upload", async () => {
  const session = create("stop.mp4", 100);
  appendUploadChunk(session.id, 0, signature, checksum(signature));
  removePendingSession(session.id); removePendingSession(session.id);
  assert.throws(() => getUploadSession(session.id), status(404));
  assert.throws(() => appendUploadChunk(session.id, 12, signature, checksum(signature)), status(404));
  await assert.rejects(completeUploadSession(session.id), status(404));
  await assert.rejects(stat(join(storagePaths().uploadDir, `${session.id}.mp4.resume`)), { code: "ENOENT" });
  assert.equal(findVideo(`${session.id}.mp4`), null);
});

test("Stop during finalization cannot publish a late completed video", async () => {
  const session = create("stop-finalizing.mp4", signature.length);
  appendUploadChunk(session.id, 0, signature, checksum(signature));
  const completion = completeUploadSession(session.id);
  removePendingSession(session.id);
  await assert.rejects(completion);
  assert.equal(findVideo(`${session.id}.mp4`), null);
  assert.equal((await readdir(storagePaths().uploadDir)).some(name => name.startsWith(session.id)), false);
});

test("large chunked files and lost completion responses remain idempotent", async () => {
  const size = 30 * 1024 * 1024, session = create("large-resume.mp4", size), hash = createHash("sha256");
  for (let offset = 0; offset < size; offset += UPLOAD_CHUNK_BYTES) {
    const bytes = new Uint8Array(Math.min(size - offset, UPLOAD_CHUNK_BYTES)).fill(3);
    if (!offset) bytes.set(signature);
    hash.update(bytes); appendUploadChunk(session.id, offset, bytes, checksum(bytes));
  }
  const [first, duplicate] = await Promise.all([completeUploadSession(session.id), completeUploadSession(session.id)]);
  assert.deepEqual(first, duplicate);
  assert.deepEqual(await completeUploadSession(session.id), first);
  assert.deepEqual(create("large-resume.mp4", size), first);
  assert.equal(findVideo(`${session.id}.mp4`)!.sha256, hash.digest("hex"));
  assert.equal(listVideos().filter(video => video.filename === `${session.id}.mp4`).length, 1);
});

test("database finalization failures preserve uploaded bytes for Retry", async () => {
  const session = create("retry-database.mp4", signature.length);
  appendUploadChunk(session.id, 0, signature, checksum(signature));
  getDatabase().exec("CREATE TRIGGER fail_resume BEFORE INSERT ON uploaded_videos BEGIN SELECT RAISE(ABORT,'test failure'); END;");
  try { await assert.rejects(completeUploadSession(session.id), /test failure/); }
  finally { getDatabase().exec("DROP TRIGGER fail_resume"); }
  assert.equal(getUploadSession(session.id).offset, signature.length);
  assert.equal((await completeUploadSession(session.id)).video!.size, signature.length);
});

test("schema 3 migrates to resumable sessions without changing settings or videos", () => {
  const beforeVideos = listVideos(); writeSettingsRow('{"title":"Keep"}', 0); const beforeSettings = readSettingsRow();
  getDatabase().exec("DROP TABLE video_upload_sessions; PRAGMA user_version=3;"); closeDatabase();
  assert.deepEqual(listVideos(), beforeVideos); assert.deepEqual(readSettingsRow(), beforeSettings);
  assert.equal(getDatabase().prepare("PRAGMA user_version").get()!.user_version, 6);
  assert.deepEqual(listUploadSessions(), []);
});
