import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { localVideo, VideoLibraryError } from "./video-library.ts";
import { dayDirectory, type DayRow } from "./day-store.ts";
import { findVideo, getDatabase, storagePaths } from "./storage.ts";
import { parseVideoMetadata, type VideoProbe, type VideoTechnicalMetadata } from "./video-metadata.ts";

export function rememberVideoProbe(filename: string, probe: VideoProbe): VideoTechnicalMetadata {
  const metadata = parseVideoMetadata(probe);
  getDatabase().prepare("INSERT INTO video_technical_metadata(filename,metadata) VALUES(?,?) ON CONFLICT(filename) DO UPDATE SET metadata=excluded.metadata")
    .run(filename, JSON.stringify(metadata));
  return metadata;
}

let active = 0;
const waiting: Array<() => void> = [];
async function probeFile(path: string): Promise<VideoProbe> {
  await new Promise<void>(resolve => { if (active < 2) { active++; resolve(); } else waiting.push(resolve); });
  try {
    return await new Promise((resolve, reject) => execFile(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error",
      "-protocol_whitelist", "file,pipe", "-show_format", "-show_streams", "-of", "json", path],
    { timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) { reject(new VideoLibraryError(422, "미디어 정보를 확인할 수 없습니다.")); return; }
      try { resolve(JSON.parse(stdout)); } catch { reject(new VideoLibraryError(422, "미디어 정보를 확인할 수 없습니다.")); }
    }));
  } finally { const next = waiting.shift(); if (next) next(); else active--; }
}

const pending = new Map<string, Promise<VideoTechnicalMetadata>>();
const localCache = new Map<string, VideoTechnicalMetadata>();
function fileStamp(path: string) {
  try { const file = lstatSync(path); return file.isFile() ? `${file.size}:${file.mtimeMs}` : null; } catch { return null; }
}

export async function inspectVideo(url: string): Promise<VideoTechnicalMetadata> {
  // Only registered local media may be probed; never pass user URLs or network resources to FFprobe.
  const local = localVideo(url), db = getDatabase();
  if (!local) throw new VideoLibraryError(400, "영상 주소를 확인해주세요.");
  if (local.uploaded && !findVideo(local.filename)) throw new VideoLibraryError(404, "영상을 찾을 수 없습니다.");
  const day = local.uploaded ? db.prepare("SELECT * FROM day_assets WHERE filename=?").get(local.filename) as DayRow | undefined : undefined;
  const stamp = fileStamp(local.path);
  if (!stamp && day?.state !== "ready") throw new VideoLibraryError(404, "영상을 찾을 수 없습니다.");
  const stored = local.uploaded ? db.prepare("SELECT metadata FROM video_technical_metadata WHERE filename=?").get(local.filename) : null;
  if (stored) return JSON.parse(String(stored.metadata)) as VideoTechnicalMetadata;
  const key = `${storagePaths().databasePath}:${local.path}:${stamp ?? "hls"}`;
  const cached = localCache.get(key);
  if (cached) return cached;
  const underway = pending.get(key);
  if (underway) return underway;
  const task = (async () => {
    let path = local.path;
    if (!stamp) {
      const first = (JSON.parse(day!.segments ?? "[]") as { file: string }[])[0]?.file;
      if (!first || !/^segment-\d{5}\.ts$/.test(first)) throw new VideoLibraryError(404, "HLS 정보를 찾을 수 없습니다.");
      path = join(dayDirectory(day!.id), first);
      if (!fileStamp(path)) throw new VideoLibraryError(404, "HLS 영상을 찾을 수 없습니다.");
    }
    const metadata = parseVideoMetadata(await probeFile(path), stamp ? "original" : "hls");
    if (day) metadata.duration = day.duration ?? metadata.duration;
    if (local.uploaded) {
      if (!findVideo(local.filename)) throw new VideoLibraryError(404, "영상을 찾을 수 없습니다.");
      // A worker may have saved the original inspection while this older HLS inspection was running.
      db.prepare("INSERT INTO video_technical_metadata(filename,metadata) VALUES(?,?) ON CONFLICT(filename) DO NOTHING")
        .run(local.filename, JSON.stringify(metadata));
      return JSON.parse(String(db.prepare("SELECT metadata FROM video_technical_metadata WHERE filename=?").get(local.filename)!.metadata)) as VideoTechnicalMetadata;
    }
    if (stamp !== fileStamp(local.path)) throw new VideoLibraryError(409, "영상이 변경되었습니다. 다시 확인해주세요.");
    if (localCache.size >= 128) localCache.delete(localCache.keys().next().value!);
    localCache.set(key, metadata);
    return metadata;
  })();
  pending.set(key, task);
  try { return await task; } finally { pending.delete(key); }
}
