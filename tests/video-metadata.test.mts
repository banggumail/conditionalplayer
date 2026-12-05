import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeDatabase, getDatabase, saveVideo, findVideo, storagePaths } from "../lib/storage.ts";
import { inspectVideo } from "../lib/video-inspection.ts";
import { parseVideoMetadata, videoTechnicalLabels } from "../lib/video-metadata.ts";
import { registerDayUpload, dayDirectory, deleteDayAsset } from "../lib/day-store.ts";
import { deleteLibraryVideo, VideoLibraryError } from "../lib/video-library.ts";
import { DEFAULT_SETTINGS } from "../lib/site-settings.ts";

const directory = await mkdtemp(join(tmpdir(), "video-metadata-"));
const previous = { DATA_DIR: process.env.DATA_DIR, UPLOAD_DIR: process.env.UPLOAD_DIR, FFPROBE_PATH: process.env.FFPROBE_PATH };
process.env.DATA_DIR = join(directory, "data"); process.env.UPLOAD_DIR = join(directory, "uploads");
after(async () => {
  closeDatabase();
  for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await rm(directory, { recursive: true, force: true });
});
const execute = promisify(execFile);
const snapshot = { settings: structuredClone(DEFAULT_SETTINGS), version: 0, updatedAt: null };

test("metadata labels reflect absent, unknown, and multiple audio tracks without substituting recommendations", () => {
  const video = { codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "30000/1001" };
  const base = { format: { format_name: "mov,mp4,m4a", duration: "65" }, streams: [video] };
  assert.deepEqual(videoTechnicalLabels(parseVideoMetadata(base)), ["MP4", "H.264", "29.97 fps", "No audio"]);
  const audio = { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, channel_layout: "stereo", bit_rate: "320000" };
  const stereo = parseVideoMetadata({ ...base, streams: [video, audio] });
  assert.match(videoTechnicalLabels(stereo).join(" / "), /AAC · 48 kHz · Stereo 2ch · 320 kbps \/ 1 track/);
  const multiple = parseVideoMetadata({ ...base, streams: [video, audio,
    { ...audio, sample_rate: "44100", channels: 1, bit_rate: "N/A" }] });
  const labels = videoTechnicalLabels(multiple).join(" / ");
  assert.match(labels, /Track 2: AAC · 44.1 kHz · Mono 1ch · 비트레이트 확인 불가/);
  assert.match(labels, /2 tracks/);
  assert.throws(() => parseVideoMetadata({ streams: [audio] }));
});

let originalUrl: string;
test("real uploaded MP4 inspection persists stream metadata, caches it across reopening, and deletion clears it", async () => {
  const input = join(directory, "stereo.mp4");
  await execute(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=128x72:r=24",
    "-f", "lavfi", "-i", "sine=sample_rate=48000", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-ac", "2", "-b:a", "320k", input]);
  const video = await saveVideo(new Uint8Array(await readFile(input)), "stereo.mp4", "video/mp4");
  originalUrl = video.url;
  const [first, duplicate] = await Promise.all([inspectVideo(video.url), inspectVideo(video.url)]);
  assert.deepEqual(duplicate, first);
  assert.equal(first.width, 128); assert.equal(first.height, 72); assert.equal(first.format, "MP4");
  assert.equal(first.videoCodec, "h264"); assert.equal(first.frameRate, 24);
  assert.equal(first.audio.length, 1); assert.equal(first.audio[0].codec, "aac");
  assert.equal(first.audio[0].sampleRate, 48000); assert.equal(first.audio[0].channels, 2);
  assert.ok(first.audio[0].bitrate! > 0); assert.equal(first.source, "original");
  closeDatabase();
  process.env.FFPROBE_PATH = join(directory, "nonexistent-probe");
  assert.deepEqual(await inspectVideo(video.url), first, "Persisted metadata must not launch FFprobe again");
  if (previous.FFPROBE_PATH === undefined) delete process.env.FFPROBE_PATH; else process.env.FFPROBE_PATH = previous.FFPROBE_PATH;
  const copy = await saveVideo(new Uint8Array(await readFile(input)), "delete.mp4", "video/mp4");
  await inspectVideo(copy.url);
  deleteLibraryVideo(copy.url, 0, snapshot);
  assert.equal(getDatabase().prepare("SELECT metadata FROM video_technical_metadata WHERE filename=?").get(copy.url.split("/").pop()!), undefined);
  await assert.rejects(inspectVideo(copy.url), error => error instanceof VideoLibraryError && error.status === 404);
});

test("legacy 24/7 files recover technical metadata from HLS after the original was deleted", async () => {
  const video = await saveVideo(new Uint8Array(await readFile(join(directory, "stereo.mp4"))), "legacy.mp4", "video/mp4");
  const filename = video.url.split("/").pop()!, id = filename.slice(0, -4);
  registerDayUpload(id, 4, findVideo(filename)!);
  await mkdir(dayDirectory(id), { recursive: true });
  await execute(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-i", join(storagePaths().uploadDir, filename),
    "-c", "copy", "-f", "mpegts", join(dayDirectory(id), "segment-00000.ts")]);
  getDatabase().prepare("UPDATE day_assets SET state='ready',duration=2,segments=? WHERE id=?")
    .run(JSON.stringify([{ file: "segment-00000.ts", duration: 2 }]), id);
  await unlink(join(storagePaths().uploadDir, filename));
  const metadata = await inspectVideo(video.url);
  assert.equal(metadata.source, "hls"); assert.equal(metadata.width, 128); assert.equal(metadata.height, 72);
  assert.equal(metadata.audio[0].sampleRate, 48000); assert.equal(metadata.audio[0].channels, 2);
  assert.equal(metadata.duration, 2);
  assert.match(videoTechnicalLabels(metadata).join(" / "), /MP4 → HLS.*H\.264.*AAC.*48 kHz.*Stereo 2ch/);
  deleteDayAsset(id, 0, snapshot);
  assert.equal(getDatabase().prepare("SELECT metadata FROM video_technical_metadata WHERE filename=?").get(filename), undefined);
});

test("inspection rejects remote addresses, traversal, unregistered uploads and corrupt media", async () => {
  for (const url of ["https://example.com/video.mp4", "file:///etc/passwd", "/videos/../../test.mp4", "/api/media/../../test.mp4"]) {
    await assert.rejects(inspectVideo(url), error => error instanceof VideoLibraryError && error.status === 400);
  }
  await assert.rejects(inspectVideo("/api/media/00000000-0000-4000-8000-000000000000.mp4"), error => error instanceof VideoLibraryError && error.status === 404);
  const corrupt = await saveVideo(new Uint8Array([1, 2, 3]), "bad.mp4", "video/mp4");
  await assert.rejects(inspectVideo(corrupt.url), error => error instanceof VideoLibraryError && error.status === 422);
  assert.equal((await inspectVideo(originalUrl)).format, "MP4");
});
