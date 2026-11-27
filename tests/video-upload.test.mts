import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir, readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { saveVideoUpload } from "../lib/video-upload.ts";
import { closeDatabase, findVideo, getDatabase, listVideos, storagePaths } from "../lib/storage.ts";

const root = await mkdtemp(join(tmpdir(), "stream-upload-test-"));
const previousData = process.env.DATA_DIR, previousUploads = process.env.UPLOAD_DIR;
process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
after(async () => {
  closeDatabase();
  if (previousData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previousData;
  if (previousUploads === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = previousUploads;
  await rm(root, { recursive: true, force: true });
});
const signature = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
const request = (body: ReadableStream<Uint8Array> | Uint8Array, signal?: AbortSignal) => new Request("http://localhost/upload", { method: "POST", body, duplex: "half", signal } as RequestInit);

test("videos above the former 25MB limit stream to disk with accurate size and checksum", async () => {
  const block = new Uint8Array(64 * 1024).fill(7), totalBlocks = 480;
  const expected = createHash("sha256"); let sent = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) {
    if (sent === totalBlocks) { controller.close(); return; }
    const chunk = sent++ === 0 ? new Uint8Array(block) : block;
    if (sent === 1) chunk.set(signature);
    expected.update(chunk); controller.enqueue(chunk);
  } });
  const video = await saveVideoUpload(request(stream), "large.mp4");
  assert.equal(video.size, 30 * 1024 * 1024);
  const filename = video.url.split("/").pop()!, file = join(storagePaths().uploadDir, filename);
  const stored = findVideo(filename)!;
  assert.equal(stored.size, (await stat(file)).size);
  assert.equal(stored.sha256, expected.digest("hex"));
  const actual = createHash("sha256"); for await (const chunk of createReadStream(file)) actual.update(chunk);
  assert.equal(actual.digest("hex"), stored.sha256);
  assert.equal((await readdir(storagePaths().uploadDir)).some(name => name.endsWith(".part")), false);
});

test("signatures split across chunks are checked and small WebM uploads still work", async () => {
  let offset = 0;
  const video = await saveVideoUpload(request(new ReadableStream({ pull(controller) {
    if (offset === signature.length) controller.close(); else controller.enqueue(signature.slice(offset, ++offset));
  } })), "split.mp4");
  assert.deepEqual(new Uint8Array(await readFile(join(storagePaths().uploadDir, video.url.split("/").pop()!))), signature);
  assert.equal((await saveVideoUpload(request(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])), "small.webm")).mime, "video/webm");
});

test("empty, invalid and disconnected uploads leave no file or database record", async () => {
  const beforeFiles = (await readdir(storagePaths().uploadDir)).sort(), beforeRows = listVideos();
  await assert.rejects(saveVideoUpload(request(new Uint8Array()), "empty.mp4"), /EMPTY_UPLOAD/);
  await assert.rejects(saveVideoUpload(request(signature), "wrong.webm"), /INVALID_VIDEO/);
  await assert.rejects(saveVideoUpload(request(new Uint8Array(100)), "renamed.mp4"), /INVALID_VIDEO/);
  await assert.rejects(saveVideoUpload(request(signature), "bad.txt"), /INVALID_VIDEO/);
  let sent = false;
  await assert.rejects(saveVideoUpload(request(new ReadableStream({ pull(controller) {
    if (!sent) { sent = true; controller.enqueue(signature); } else controller.error(new Error("disconnected"));
  } })), "broken.mp4"), /disconnected/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(saveVideoUpload(request(signature, abort.signal), "aborted.mp4"), { name: "AbortError" });
  assert.deepEqual((await readdir(storagePaths().uploadDir)).sort(), beforeFiles);
  assert.deepEqual(listVideos(), beforeRows);
});

test("database failures after writing also remove the completed file", async () => {
  const before = (await readdir(storagePaths().uploadDir)).sort();
  getDatabase().exec("CREATE TRIGGER reject_upload BEFORE INSERT ON uploaded_videos BEGIN SELECT RAISE(ABORT,'test database failure'); END;");
  try { await assert.rejects(saveVideoUpload(request(signature), "database-error.mp4"), /test database failure/); }
  finally { getDatabase().exec("DROP TRIGGER reject_upload"); }
  assert.deepEqual((await readdir(storagePaths().uploadDir)).sort(), before);
});
