import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import fs, { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeDatabase, getDatabase, findVideo, saveVideo, readSettingsRow } from "../lib/storage.ts";
import { createUploadSession, appendUploadChunk, completeUploadSession } from "../lib/resumable-upload.ts";
import { dayRow, dayDirectory, getDayState, dayPlaylist, readyDayAssets, registerDayUpload, deleteDayAsset, DayError } from "../lib/day-store.ts";
import { acquireWorker, claimDayJob, processDayJob, validateDayProbe, parseHlsSegments, pruneReadyDaySources } from "../lib/day-hls.ts";
import { listVideoLibrary, deleteLibraryVideo } from "../lib/video-library.ts";
import { DEFAULT_SETTINGS } from "../lib/site-settings.ts";
import { getSiteSettings, saveSiteSettings } from "../lib/settings-store.ts";
import { mergeSettingsSection } from "../lib/settings-sections.ts";
import { inspectVideo } from "../lib/video-inspection.ts";

const root = await mkdtemp(join(tmpdir(), "day-hls-test-"));
const previous = { data: process.env.DATA_DIR, uploads: process.env.UPLOAD_DIR };
process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
after(async () => {
  closeDatabase();
  for (const [key, value] of [["DATA_DIR", previous.data], ["UPLOAD_DIR", previous.uploads]]) {
    if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
  }
  await rm(root, { recursive: true, force: true });
});
const probe = () => ({ format: { duration: "3600", format_name: "mov,mp4,m4a,3gp,3g2,mj2" }, streams: [
  { codec_type: "video", codec_name: "h264", width: 160, height: 90, pix_fmt: "yuv420p", avg_frame_rate: "1/1" },
] });

test("an unapplied 24/7 upload can be deleted before any settings have been saved", async () => {
  assert.equal(readSettingsRow(), null);
  const source = await saveVideo(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]), "unapplied.mp4", "video/mp4");
  const id = source.url.split("/").pop()!.slice(0, -4);
  registerDayUpload(id, 0, findVideo(source.url.split("/").pop()!)!);
  const snapshot = await getSiteSettings(); assert.equal(snapshot.version, 0);
  assert.deepEqual(deleteDayAsset(id, 0, snapshot), snapshot);
  assert.equal(findVideo(`${id}.mp4`), null);
  assert.equal(readSettingsRow(), null);
});

test("24-hour validation rejects incompatible codecs, pixel formats, audio and durations without transcoding", () => {
  assert.equal(validateDayProbe(probe()).width, 160);
  for (const duration of ["7", "3598", "4200"]) assert.equal(validateDayProbe({ ...probe(), format: { ...probe().format, duration } }).duration, Number(duration));
  for (const value of [
    { ...probe(), streams: [{ ...probe().streams[0], codec_name: "hevc" }] },
    { ...probe(), streams: [{ ...probe().streams[0], pix_fmt: "yuv420p10le" }] },
    ...["0", "NaN"].map(duration => ({ ...probe(), format: { ...probe().format, duration } })),
    { ...probe(), streams: [...probe().streams, { codec_type: "audio", codec_name: "mp3", width: 0, height: 0, pix_fmt: "", avg_frame_rate: "" }] },
  ]) assert.throws(() => validateDayProbe(value));
  assert.throws(() => parseHlsSegments("#EXTM3U\n#EXTINF:3600,\n../../secret.ts\n#EXT-X-ENDLIST"));
  assert.throws(() => parseHlsSegments("#EXTM3U\n#EXTINF:3600,\nsegment-00000.ts\n#EXT-X-ENDLIST"));
});

let processedId: string;
test("real one-hour H.264 upload is durably queued and stream-copied to HLS at its original resolution", async () => {
  const input = join(root, "source.mp4");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=navy:s=160x90:r=1", "-t", "3600", "-c:v", "libx264", "-preset", "ultrafast", "-g", "2", "-sc_threshold", "0", "-pix_fmt", "yuv420p", input], { stdio: "ignore" });
    child.on("error", reject); child.on("exit", code => code === 0 ? resolve() : reject(new Error("FFmpeg fixture failed")));
  });
  const bytes = new Uint8Array(await readFile(input)), hash = createHash("sha256").update(bytes).digest("hex");
  const session = createUploadSession({ name: "00.mp4", size: bytes.length, lastModified: 0, fingerprint: hash, dayHour: 0 });
  appendUploadChunk(session.id, 0, bytes, hash);
  await completeUploadSession(session.id); processedId = session.id;
  closeDatabase();
  assert.equal(dayRow(session.id).state, "queued");
  assert.equal(getDayState().slots[0].asset!.id, session.id);
  assert.equal(listVideoLibrary().some(video => video.url.includes(session.id)), false);
  const owner = randomUUID(); assert.equal(acquireWorker(owner), true);
  assert.equal(acquireWorker(randomUUID()), false);
  const job = claimDayJob(owner)!; assert.equal(job.id, session.id);
  await processDayJob(job, owner, new AbortController().signal);
  const result = dayRow(session.id);
  assert.equal(result.state, "ready", result.error ?? undefined);
  assert.equal(result.width, 160); assert.equal(result.height, 90);
  const segments = parseHlsSegments(await readFile(join(dayDirectory(session.id), "index.m3u8"), "utf8"));
  assert.equal(segments.length, 600);
  assert.equal(existsSync(join(process.env.UPLOAD_DIR!, `${session.id}.mp4`)), false, "Only the source file is removed after HLS is ready");
  assert.equal(findVideo(`${session.id}.mp4`)!.sha256, hash);
  const metadata = await inspectVideo(`/api/media/${session.id}.mp4`);
  assert.equal(metadata.source, "original", "Original probe metadata must remain after source cleanup");
  assert.equal(metadata.width, 160); assert.equal(metadata.videoCodec, "h264");
  assert.deepEqual(metadata.audio, []);
  assert.equal(getDayState().slots[0].asset!.video.uploadedAt, findVideo(`${session.id}.mp4`)!.uploaded_at);
  // Repeated completion does not create a second asset or processing job.
  await completeUploadSession(session.id); assert.equal(dayRow(session.id).state, "ready");
  getDatabase().prepare("DELETE FROM day_slot_drafts WHERE hour=0").run();
  createUploadSession({ name: "00.mp4", size: bytes.length, lastModified: 0, fingerprint: hash, dayHour: 0 });
  assert.equal(getDayState().slots[0].asset!.id, session.id, "Reuploading an existing completed file must reselect its slot");
  assert.throws(() => deleteLibraryVideo(`/api/media/${session.id}.mp4`, 0, { settings: DEFAULT_SETTINGS, version: 0, updatedAt: null }));
});

test("short clips loop and long clips trim to one hour, preserving resolution and metadata while removing sources", async () => {
  const owner = getDatabase().prepare("SELECT owner FROM hls_worker WHERE id='main'").get()!.owner as string;
  for (const duration of [7, 7.5, 4200]) {
    const input = join(root, `${duration}.mp4`);
    await new Promise<void>((resolve, reject) => {
      const fixture = duration === 7.5
        ? ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=24", "-f", "lavfi", "-i", "sine=sample_rate=48000", "-t", String(duration), "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p", "-c:a", "aac", input]
        : ["-stream_loop", "-1", "-i", join(root, "source.mp4"), "-t", String(duration), "-c", "copy", input];
      const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", ...fixture], { stdio: "ignore" });
      child.on("error", reject); child.on("exit", code => code === 0 ? resolve() : reject(new Error("FFmpeg fixture failed")));
    });
    const bytes = new Uint8Array(await readFile(input));
    const video = await saveVideo(bytes, `${duration}.mp4`, "video/mp4");
    const id = video.url.split("/").pop()!.replace(".mp4", "");
    registerDayUpload(id, 0, findVideo(`${id}.mp4`)!);
    const job = claimDayJob(owner)!; assert.equal(job.id, id);
    await processDayJob(job, owner, new AbortController().signal);
    const result = dayRow(id);
    assert.equal(result.state, "ready", result.error ?? undefined);
    assert.equal(result.duration, duration);
    assert.equal(result.width, 160); assert.equal(result.height, 90);
    const segments = parseHlsSegments(await readFile(join(dayDirectory(id), "index.m3u8"), "utf8"));
    assert.ok(Math.abs(segments.reduce((sum, segment) => sum + segment.duration, 0) - 3600) <= .3);
    assert.equal(findVideo(`${id}.mp4`)!.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(existsSync(join(process.env.UPLOAD_DIR!, `${id}.mp4`)), false);
  }
});

test("failed and interrupted processing retain their original files", async () => {
  const owner = getDatabase().prepare("SELECT owner FROM hls_worker WHERE id='main'").get()!.owner as string;
  for (const interrupted of [false, true]) {
    assert.ok(acquireWorker(owner));
    const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
    const video = await saveVideo(bytes, "broken.mp4", "video/mp4");
    const id = video.url.split("/").pop()!.replace(".mp4", "");
    registerDayUpload(id, 0, findVideo(`${id}.mp4`)!);
    const job = claimDayJob(owner)!; assert.equal(job.id, id);
    const controller = new AbortController();
    if (interrupted) controller.abort();
    await processDayJob(job, owner, controller.signal);
    assert.equal(dayRow(id).state, interrupted ? "queued" : "error");
    assert.deepEqual(new Uint8Array(await readFile(join(process.env.UPLOAD_DIR!, `${id}.mp4`))), bytes);
    deleteDayAsset(id, 0, { settings: DEFAULT_SETTINGS, version: 0, updatedAt: null });
  }
});

test("a source deletion error keeps completed HLS playable and maintenance can retry", async context => {
  const owner = getDatabase().prepare("SELECT owner FROM hls_worker WHERE id='main'").get()!.owner as string;
  assert.ok(acquireWorker(owner));
  const video = await saveVideo(new Uint8Array(await readFile(join(root, "source.mp4"))), "cleanup-retry.mp4", "video/mp4");
  const id = video.url.split("/").pop()!.replace(".mp4", "");
  registerDayUpload(id, 0, findVideo(`${id}.mp4`)!);
  const job = claimDayJob(owner)!; assert.equal(job.id, id);
  const unlink = context.mock.method(fs, "unlinkSync", () => { throw Object.assign(new Error("Deletion denied"), { code: "EACCES" }); });
  syncBuiltinESMExports();
  try { await processDayJob(job, owner, new AbortController().signal); }
  finally { unlink.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(dayRow(id).state, "ready"); assert.equal(dayRow(id).error, null);
  assert.ok(existsSync(join(process.env.UPLOAD_DIR!, `${id}.mp4`)));
  const schedule = Array(24).fill(null); schedule[0] = id;
  assert.equal(readyDayAssets(schedule).length, 1);
  assert.equal(dayPlaylist(schedule).timeline.duration, 3600);
  assert.equal(pruneReadyDaySources(id).files, 1);
  assert.equal(existsSync(join(process.env.UPLOAD_DIR!, `${id}.mp4`)), false);
  assert.ok(getDayState().slots[0].asset!.video.name);
  deleteDayAsset(id, 0, { settings: DEFAULT_SETTINGS, version: 0, updatedAt: null });
});

test("Normal and 24/7 can be saved together, partial schedules work, and published deletions clear slots", async () => {
  let original = (await saveSiteSettings({ ...DEFAULT_SETTINGS, video: null }, 0))!;
  assert.throws(() => readyDayAssets(original.settings.daySchedule), error => error instanceof DayError);
  assert.deepEqual(await getSiteSettings(), original);
  const partialSchedule: (string | null)[] = Array(24).fill(null); partialSchedule[0] = processedId;
  const partial = (await saveSiteSettings({ ...original.settings, playbackMode: "day", daySchedule: partialSchedule }, original.version))!;
  assert.deepEqual((await getSiteSettings()).settings.daySchedule, partialSchedule);
  assert.equal(readyDayAssets(partialSchedule).length, 1);
  const partialPlaylist = dayPlaylist(partialSchedule);
  assert.equal(partialPlaylist.timeline.duration, 3600);
  assert.deepEqual(partialPlaylist.timeline.durations, [3600, ...Array(23).fill(0)]);
  assert.deepEqual(partialPlaylist.timeline.offsets, [0, ...Array(23).fill(3600)]);
  assert.equal(partialPlaylist.text.match(/#EXTINF:/g)!.length, 600);
  assert.ok(!partialPlaylist.text.includes("#EXT-X-DISCONTINUITY"));
  const wrongHour = Array(24).fill(null); wrongHour[14] = processedId;
  await assert.rejects(saveSiteSettings({ ...partial.settings, daySchedule: wrongHour }, partial.version), error => error instanceof DayError);
  original = (await saveSiteSettings({ ...partial.settings, playbackMode: "normal" }, partial.version))!;
  const source = dayRow(processedId), ids = [processedId];
  for (let hour = 1; hour < 24; hour++) {
    const video = await saveVideo(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]), `${hour}.mp4`, "video/mp4");
    const id = video.url.split("/").pop()!.replace(".mp4", ""); ids.push(id);
    registerDayUpload(id, hour, findVideo(`${id}.mp4`)!);
    await mkdir(dayDirectory(id), { recursive: true });
    await writeFile(join(dayDirectory(id), "index.m3u8"), "#EXTM3U\n");
    for (const name of ["segment-00000.ts", "segment-00599.ts"]) await writeFile(join(dayDirectory(id), name), "fixture");
    getDatabase().prepare("UPDATE day_assets SET state='ready',width=?,height=?,fps=?,audio=?,duration=3600,segments=?,progress=100 WHERE id=?")
      .run(source.width, source.height, source.fps, source.audio, source.segments, id);
  }
  // A mismatched 24/7 draft must not block applying a Normal selection.
  const normalVideo = await saveVideo(new Uint8Array(await readFile(join(root, "source.mp4"))), "normal.mp4", "video/mp4");
  getDatabase().prepare("UPDATE day_assets SET width=1920,height=1080 WHERE id=?").run(ids[1]);
  const incompatibleDraft = { ...original.settings, video: normalVideo, daySchedule: ids };
  await assert.rejects(saveSiteSettings(mergeSettingsSection(original.settings, incompatibleDraft, "video"), original.version), /24\/7/);
  original = (await saveSiteSettings(mergeSettingsSection(original.settings, incompatibleDraft, "playback"), original.version))!;
  assert.equal(original.settings.video!.url, normalVideo.url);
  assert.deepEqual(original.settings.daySchedule, partialSchedule);
  getDatabase().prepare("UPDATE day_assets SET width=?,height=? WHERE id=?").run(source.width, source.height, ids[1]);
  assert.equal(readyDayAssets(ids).length, 24);
  const playlist = dayPlaylist(ids);
  assert.equal(playlist.timeline.offsets[14], 14 * 3600);
  assert.equal(playlist.timeline.duration, 86400);
  assert.equal(playlist.text.match(/#EXT-X-DISCONTINUITY/g)!.length, 23);
  assert.equal(playlist.text.match(/#EXTINF:/g)!.length, 14400);
  const sparseSchedule: (string | null)[] = Array(24).fill(null); sparseSchedule[14] = ids[14]; sparseSchedule[23] = ids[23];
  const sparsePlaylist = dayPlaylist(sparseSchedule);
  assert.equal(sparsePlaylist.timeline.offsets[14], 0);
  assert.equal(sparsePlaylist.timeline.offsets[23], 3600);
  assert.equal(sparsePlaylist.timeline.durations[0], 0);
  assert.equal(sparsePlaylist.timeline.durations[14], 3600);
  assert.equal(sparsePlaylist.timeline.duration, 7200);
  assert.equal(sparsePlaylist.text.match(/#EXT-X-DISCONTINUITY/g)!.length, 1);
  assert.ok(!sparsePlaylist.text.includes("undefined"));
  const published = (await saveSiteSettings({ ...original.settings, playbackMode: "day", daySchedule: ids }, original.version))!;
  assert.throws(() => deleteDayAsset(processedId, published.version - 1, published), error => error instanceof DayError && error.status === 409);
  assert.ok(findVideo(`${processedId}.mp4`), "A real settings conflict must leave the video intact");
  const removed = deleteDayAsset(processedId, published.version, published);
  assert.equal(removed.settings.daySchedule[0], null);
  assert.deepEqual(removed.settings.video, published.settings.video);
  assert.equal(removed.version, published.version + 1);
  assert.equal(dayPlaylist(removed.settings.daySchedule).timeline.durations[0], 0);
  assert.equal(findVideo(`${processedId}.mp4`), null);
});

test("an expired worker lease requeues interrupted processing jobs for a new worker", () => {
  const row = getDatabase().prepare("SELECT id FROM day_assets LIMIT 1").get()!;
  getDatabase().prepare("UPDATE day_assets SET state='processing',owner='old' WHERE id=?").run(row.id);
  getDatabase().prepare("UPDATE hls_worker SET owner='old',heartbeat=0 WHERE id='main'").run();
  const owner = randomUUID(); assert.equal(acquireWorker(owner), true);
  assert.equal(claimDayJob(owner)!.id, row.id);
});
