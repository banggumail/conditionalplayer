import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeDatabase, findVideo, saveVideo, storagePaths } from "../lib/storage.ts";
import { assertVideoAvailable, deleteLibraryVideo, listVideoLibrary, VideoLibraryError } from "../lib/video-library.ts";
import { getSiteSettings, saveSiteSettings } from "../lib/settings-store.ts";
import { DEFAULT_SETTINGS } from "../lib/site-settings.ts";

const directory = await mkdtemp(join(tmpdir(), "video-library-test-"));
const previous = { data: process.env.DATA_DIR, uploads: process.env.UPLOAD_DIR, cwd: process.cwd(), video: process.env.SNOW_VIDEO_URL };
process.env.DATA_DIR = join(directory, "data"); process.env.UPLOAD_DIR = join(directory, "uploads");
delete process.env.SNOW_VIDEO_URL;
process.chdir(directory);
await mkdir("public/videos", { recursive: true });
const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
after(async () => {
  closeDatabase(); process.chdir(previous.cwd);
  for (const [key, value] of [["DATA_DIR", previous.data], ["UPLOAD_DIR", previous.uploads], ["SNOW_VIDEO_URL", previous.video]]) {
    if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
  }
  await rm(directory, { recursive: true, force: true });
});
const hasStatus = (status: number) => (error: unknown) => error instanceof VideoLibraryError && error.status === status;
const filename = (url: string) => url.split("/").pop()!;

test("uploads accumulate, persist after reopening, and do not select themselves", async () => {
  const before = await getSiteSettings();
  const first = await saveVideo(bytes, "first.mp4", "video/mp4");
  const second = await saveVideo(bytes, "second.mp4", "video/mp4");
  closeDatabase();
  assert.ok(listVideoLibrary().some(video => video.url === first.url));
  assert.ok(listVideoLibrary().some(video => video.url === second.url));
  assert.deepEqual(await getSiteSettings(), before);
});

test("a fresh installation starts without an unavailable sample video", async () => {
  const snapshot = await getSiteSettings();
  assert.equal(snapshot.settings.video, null);
  assertVideoAvailable(snapshot.settings.video);
});

test("deleting the default local video clears the default even before settings have been saved", async () => {
  await writeFile("public/videos/sample-720p.mp4", bytes);
  const snapshot = await getSiteSettings(); assert.equal(snapshot.version, 0);
  const deleted = deleteLibraryVideo("/videos/sample-720p.mp4", 0, snapshot);
  assert.equal(deleted.settings.video, null); assert.equal(deleted.version, 1);
  closeDatabase(); assert.equal((await getSiteSettings()).settings.video, null);
  await assert.rejects(readFile("public/videos/sample-720p.mp4"), { code: "ENOENT" });
});

test("deleting an inactive upload removes file and database metadata while preserving the selected video", async () => {
  const [first, second] = listVideoLibrary();
  const settings = { ...structuredClone(DEFAULT_SETTINGS), title: "Preserved title", backgroundColor: "#123456", video: first };
  const saved = (await saveSiteSettings(settings, (await getSiteSettings()).version))!;
  const deleted = deleteLibraryVideo(second.url, saved.version, saved);
  assert.deepEqual(deleted, saved);
  assert.equal(findVideo(filename(second.url)), null);
  await assert.rejects(readFile(join(storagePaths().uploadDir, filename(second.url))), { code: "ENOENT" });
  assert.equal(listVideoLibrary().some(video => video.url === second.url), false);
  assert.ok(findVideo(filename(first.url)));
  await assert.rejects(saveSiteSettings({ ...settings, video: second }, saved.version), hasStatus(400));
});

test("stale deletes leave the file and metadata intact; deleting the active upload clears only video", async () => {
  const saved = await getSiteSettings(), video = saved.settings.video!;
  assert.throws(() => deleteLibraryVideo(video.url, saved.version - 1, saved), hasStatus(409));
  assert.ok(findVideo(filename(video.url)));
  assert.deepEqual(new Uint8Array(await readFile(join(storagePaths().uploadDir, filename(video.url)))), bytes);
  const deleted = deleteLibraryVideo(video.url, saved.version, saved);
  assert.equal(deleted.version, saved.version + 1);
  assert.deepEqual(deleted.settings, { ...saved.settings, video: null });
  assert.equal(findVideo(filename(video.url)), null);
  assert.equal((await getSiteSettings()).settings.video, null);
  assert.throws(() => deleteLibraryVideo(video.url, deleted.version, deleted), hasStatus(404));
});

test("legacy local videos appear in the library and unsafe paths and symlinks cannot delete other files", async () => {
  await writeFile("public/videos/한글 영상.mp4", bytes);
  const local = listVideoLibrary().find(video => video.name === "한글 영상.mp4")!;
  assert.ok(local); assertVideoAvailable(local);
  const snapshot = await getSiteSettings();
  for (const url of ["/videos/../../important.mp4", "/videos/%2e%2e%2fimportant.mp4", "/videos/%5cimportant.mp4", "/api/media/../../important.mp4", "https://example.com/video.mp4"]) {
    assert.throws(() => deleteLibraryVideo(url, snapshot.version, snapshot), hasStatus(400));
  }
  await writeFile("important.mp4", bytes); await symlink(join(directory, "important.mp4"), "public/videos/link.mp4");
  assert.equal(listVideoLibrary().some(video => video.name === "link.mp4"), false);
  assert.throws(() => deleteLibraryVideo("/videos/link.mp4", snapshot.version, snapshot), hasStatus(400));
  assert.deepEqual(new Uint8Array(await readFile("important.mp4")), bytes);
  deleteLibraryVideo(local.url, snapshot.version, snapshot);
  await assert.rejects(readFile("public/videos/한글 영상.mp4"), { code: "ENOENT" });
});

test("an upload with a missing file can still be removed from the database", async () => {
  const video = await saveVideo(bytes, "orphan.mp4", "video/mp4");
  await unlink(join(storagePaths().uploadDir, filename(video.url)));
  const snapshot = await getSiteSettings(); deleteLibraryVideo(video.url, snapshot.version, snapshot);
  assert.equal(findVideo(filename(video.url)), null);
});

test("per-video Loop flags persist and deleting a video removes only its own flag", async () => {
  const first = await saveVideo(bytes, "once.mp4", "video/mp4");
  const second = await saveVideo(bytes, "repeat.mp4", "video/mp4");
  const initial = await getSiteSettings();
  const settings = { ...initial.settings, video: first, normalVideoLoops: { [first.url]: false, [second.url]: true } };
  const saved = (await saveSiteSettings(settings, initial.version))!;
  closeDatabase();
  assert.deepEqual((await getSiteSettings()).settings.normalVideoLoops, settings.normalVideoLoops);
  const deleted = deleteLibraryVideo(second.url, saved.version, saved);
  assert.deepEqual(deleted.settings.video, first);
  assert.deepEqual(deleted.settings.normalVideoLoops, { [first.url]: false });
  assert.equal(deleted.version, saved.version + 1);
  const removed = deleteLibraryVideo(first.url, deleted.version, deleted);
  assert.equal(removed.settings.video, null);
  assert.deepEqual(removed.settings.normalVideoLoops, {});
});

test("multiple selections persist, validate every file, and deletion preserves the remaining selections and conditions", async () => {
  const first = await saveVideo(bytes, "snow.mp4", "video/mp4"), second = await saveVideo(bytes, "rain.mp4", "video/mp4");
  const initial = await getSiteSettings();
  const settings = { ...initial.settings, video: first, normalVideos: [first, second], normalVideoConditions: {
    [first.url]: { matchMode: "all" as const, rules: [{ type: "precipitation" as const, value: "snow" as const }] },
    [second.url]: { matchMode: "all" as const, rules: [{ type: "precipitation" as const, value: "rain" as const }] },
  } };
  const saved = (await saveSiteSettings(settings, initial.version))!;
  closeDatabase();
  assert.deepEqual((await getSiteSettings()).settings.normalVideos, [first, second]);
  assert.deepEqual((await getSiteSettings()).settings.normalVideoConditions, settings.normalVideoConditions);
  const deleted = deleteLibraryVideo(first.url, saved.version, saved);
  assert.deepEqual(deleted.settings.video, second);
  assert.deepEqual(deleted.settings.normalVideos, [second]);
  assert.deepEqual(deleted.settings.normalVideoConditions, { [second.url]: settings.normalVideoConditions[second.url] });
  await assert.rejects(saveSiteSettings({ ...deleted.settings, normalVideos: [second, first] }, deleted.version), hasStatus(400));
  const removed = deleteLibraryVideo(second.url, deleted.version, deleted);
  assert.equal(removed.settings.video, null);
  assert.deepEqual(removed.settings.normalVideos, []);
  assert.deepEqual(removed.settings.normalVideoConditions, {});
});

test("condition/video pairs persist and deleting a target clears only that pair's video", async () => {
  const first = await saveVideo(bytes, "snow-condition.mp4", "video/mp4"), second = await saveVideo(bytes, "rain-condition.mp4", "video/mp4");
  const initial = await getSiteSettings();
  const settings = { ...initial.settings, normalPlaybackConditions: [
    { rule: { type: "precipitation" as const, value: "snow" as const }, video: first },
    { rule: { type: "precipitation" as const, value: "rain" as const }, video: second },
  ] };
  const saved = (await saveSiteSettings(settings, initial.version))!;
  closeDatabase();
  assert.deepEqual((await getSiteSettings()).settings.normalPlaybackConditions, settings.normalPlaybackConditions);
  const deleted = deleteLibraryVideo(first.url, saved.version, saved);
  assert.deepEqual(deleted.settings.normalPlaybackConditions, [
    { ...settings.normalPlaybackConditions[0], video: null }, settings.normalPlaybackConditions[1],
  ]);
  assert.deepEqual((await getSiteSettings()).settings.normalPlaybackConditions, deleted.settings.normalPlaybackConditions);
  await assert.rejects(saveSiteSettings(settings, deleted.version), hasStatus(400));
});

test("a condition targeting 24/7 persists without requiring a Normal video", async () => {
  const initial = await getSiteSettings();
  const normalPlaybackConditions = [{ rule: { type: "precipitation" as const, value: "rain" as const }, source: "day" as const, video: null }];
  const saved = (await saveSiteSettings({ ...initial.settings, video: null, normalVideos: [], normalVideoConditions: {}, normalPlaybackConditions }, initial.version))!;
  closeDatabase();
  assert.deepEqual((await getSiteSettings()).settings.normalPlaybackConditions, normalPlaybackConditions);
  assert.equal((await getSiteSettings()).version, saved.version);
});
