import { spawn } from "node:child_process";
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { dayDirectory, dayRow, DayError, type DayRow } from "./day-store.ts";
import { findVideo, getDatabase, storagePaths, validVideoFilename } from "./storage.ts";
import type { HlsSegment } from "./day-protocol.ts";
import { assertUploadSpace, reservedUploadBytes } from "./upload-space.ts";
import { rememberVideoProbe } from "./video-inspection.ts";

type Probe = { format?: { duration?: string; format_name?: string }; streams?: Array<{
  codec_type?: string; codec_name?: string; width?: number; height?: number; pix_fmt?: string;
  avg_frame_rate?: string; sample_rate?: string; channels?: number;
}> };

export function validateDayProbe(probe: Probe) {
  const videos = probe.streams?.filter(stream => stream.codec_type === "video") ?? [];
  const audio = probe.streams?.filter(stream => stream.codec_type === "audio") ?? [];
  const video = videos[0], duration = Number(probe.format?.duration);
  if (!probe.format?.format_name?.split(",").some(format => ["mov", "mp4"].includes(format)) || videos.length !== 1 || video?.codec_name !== "h264") {
    throw new Error("MP4 컨테이너의 H.264 영상만 사용할 수 있습니다. 재인코딩하지 않습니다.");
  }
  if (!["yuv420p", "yuvj420p"].includes(video.pix_fmt ?? "")) throw new Error("브라우저 호환성을 위해 H.264 8비트 4:2:0 영상으로 내보내주세요.");
  if (audio.length > 1 || audio.some(stream => stream.codec_name !== "aac")) throw new Error("음성은 AAC 1개 트랙 또는 무음 영상만 지원합니다.");
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("영상 길이를 확인할 수 없습니다. 재생 가능한 MP4 파일을 올려주세요.");
  const [numerator, denominator] = (video.avg_frame_rate ?? "").split("/").map(Number);
  const fps = numerator / denominator;
  if (!video.width || !video.height || !Number.isFinite(fps) || fps <= 0 || fps > 120) throw new Error("영상 해상도와 프레임레이트를 확인할 수 없습니다.");
  // Canonicalize equivalent rational rates such as 30000/1001 and 60000/2002.
  return { width: video.width, height: video.height, fps: fps.toFixed(6), duration,
    audio: audio.length ? `aac:${audio[0].sample_rate}:${audio[0].channels}` : "none" };
}

export function parseHlsSegments(text: string): HlsSegment[] {
  const lines = text.split(/\r?\n/), segments: HlsSegment[] = [];
  let duration: number | undefined;
  for (const line of lines) {
    if (line.startsWith("#EXTINF:")) duration = Number(line.slice(8).split(",")[0]);
    else if (line && !line.startsWith("#")) {
      if (!/^segment-\d{5}\.ts$/.test(line) || duration === undefined || !Number.isFinite(duration) || duration <= 0 || duration > 12.25) {
        throw new Error("키프레임 간격이 너무 길거나 HLS 조각이 올바르지 않습니다. 키프레임 간격을 2초 이하로 내보내주세요.");
      }
      segments.push({ file: line, duration }); duration = undefined;
    }
  }
  if (!text.includes("#EXT-X-ENDLIST") || !segments.length || Math.abs(segments.reduce((sum, segment) => sum + segment.duration, 0) - 3600) > .3) {
    throw new Error("HLS 전체 길이가 1시간과 일치하지 않습니다. 원본 타임스탬프를 확인해주세요.");
  }
  return segments;
}

function validateHlsFiles(directory: string): HlsSegment[] {
  if (!lstatSync(directory).isDirectory()) throw new Error("HLS 저장 경로를 확인해주세요.");
  const playlist = join(directory, "index.m3u8");
  if (!lstatSync(playlist).isFile()) throw new Error("HLS 재생목록을 확인해주세요.");
  const segments = parseHlsSegments(readFileSync(playlist, "utf8"));
  for (const segment of segments) {
    const file = lstatSync(join(directory, segment.file));
    if (!file.isFile() || !file.size) throw new Error("HLS 조각 파일이 누락되었거나 비어 있습니다.");
  }
  return segments;
}

// Keep the metadata and ready asset: only the redundant source file is removed.
// The write transaction prevents retries/deletions from changing the asset mid-check.
export function pruneReadyDaySources(id?: string) {
  const db = getDatabase(), result = { files: 0, bytes: 0, errors: 0 };
  const candidates = (id
    ? db.prepare("SELECT id FROM day_assets WHERE state='ready' AND id=?").all(id)
    : db.prepare("SELECT id FROM day_assets WHERE state='ready'").all()) as { id: string }[];
  for (const candidate of candidates) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = dayRow(candidate.id);
      if (row.state !== "ready") { db.exec("COMMIT"); continue; }
      if (!validVideoFilename(row.filename) || !findVideo(row.filename)) throw new Error("원본 영상 기록을 확인해주세요.");
      const source = join(storagePaths().uploadDir, row.filename);
      let file;
      try { file = lstatSync(source); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        db.exec("COMMIT"); continue;
      }
      if (!file.isFile()) throw new Error("원본 영상 저장 경로를 확인해주세요.");
      const segments = validateHlsFiles(dayDirectory(row.id));
      if (JSON.stringify(segments) !== row.segments) throw new Error("HLS 재생목록과 영상 기록이 일치하지 않습니다.");
      unlinkSync(source);
      db.exec("COMMIT");
      result.files++; result.bytes += file.size;
    } catch {
      db.exec("ROLLBACK"); result.errors++;
    }
  }
  return result;
}

function execute(binary: string, args: string[], signal: AbortSignal, onProgress?: (text: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], signal });
    let stdout = "", progressError: unknown;
    child.stdout.on("data", data => {
      if (onProgress) {
        try { onProgress(String(data)); }
        catch (error) { progressError = error; child.kill("SIGTERM"); }
      }
      else {
        stdout += String(data);
        if (stdout.length > 1_000_000) child.kill("SIGTERM");
      }
    });
    // Drain diagnostics without exposing local paths or uploaded metadata to the UI.
    child.stderr.on("data", () => {});
    child.on("error", error => reject((error as NodeJS.ErrnoException).code === "ENOENT"
      ? new Error("서버에 FFmpeg/ffprobe가 없습니다. 설치 경로를 확인해주세요.") : error));
    child.on("close", code => progressError ? reject(progressError) : code === 0 ? resolve(stdout) : reject(new Error("영상 검사 또는 HLS 분할에 실패했습니다. H.264/AAC 형식과 원본 손상 여부를 확인해주세요.")));
  });
}

export function acquireWorker(owner: string, now = Date.now()): boolean {
  return !!getDatabase().prepare(`INSERT INTO hls_worker(id,owner,heartbeat) VALUES('main',?,?)
    ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,heartbeat=excluded.heartbeat
    WHERE hls_worker.owner=excluded.owner OR hls_worker.heartbeat<? RETURNING owner`).get(owner, now, now - 15_000);
}
export function claimDayJob(owner: string): DayRow | null {
  const db = getDatabase();
  const lease = db.prepare("SELECT owner,heartbeat FROM hls_worker WHERE id='main'").get();
  if (lease?.owner !== owner || Date.now() - Number(lease.heartbeat) >= 15_000) return null;
  db.prepare("UPDATE day_assets SET state='queued',owner=NULL,progress=0,updated_at=? WHERE state='processing' AND (owner IS NULL OR owner<>?)").run(Date.now(), owner);
  return db.prepare(`UPDATE day_assets SET state='processing',owner=?,progress=0,error=NULL,updated_at=?
    WHERE id=(SELECT id FROM day_assets WHERE state='queued' ORDER BY updated_at,id LIMIT 1) AND state='queued' RETURNING *`).get(owner, Date.now()) as DayRow | undefined ?? null;
}

export async function processDayJob(job: DayRow, owner: string, signal: AbortSignal) {
  const target = dayDirectory(job.id), temporary = `${target}.work-${owner}`;
  const source = join(storagePaths().uploadDir, job.filename);
  let lastProgress = 0, ready = false;
  try {
    const probe = JSON.parse(await execute(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe", "-show_format", "-show_streams", "-of", "json", source], signal));
    const info = validateDayProbe(probe);
    signal.throwIfAborted();
    rememberVideoProbe(job.filename, probe);
    // Repeating a short clip to one hour can create much more data than the source file.
    const expectedBytes = Math.ceil((await stat(source)).size * 3600 / info.duration * 1.2) + 16 * 1024 * 1024;
    assertUploadSpace(reservedUploadBytes() + expectedBytes);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    // Other stale work directories belong to a previous lease and cannot be published.
    for (const entry of await readdir(dirname(target))) if (entry.startsWith(`${job.id}.work-`)) await rm(join(dirname(target), entry), { recursive: true, force: true });
    await mkdir(temporary, { recursive: true, mode: 0o700 });
    await execute(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file,pipe",
      ...(info.duration < 3600 ? ["-stream_loop", "-1"] : []), "-i", source,
      "-map", "0:v:0", "-map", "0:a:0?", "-t", "3600", "-c", "copy", "-sn", "-dn", "-f", "hls", "-hls_time", "6",
      "-hls_list_size", "0", "-hls_playlist_type", "vod", "-hls_segment_type", "mpegts",
      "-hls_segment_filename", join(temporary, "segment-%05d.ts"), "-progress", "pipe:1", join(temporary, "index.m3u8")], signal,
    text => {
      const elapsed = text.match(/out_time_us=(\d+)/)?.[1];
      if (elapsed && Date.now() - lastProgress >= 1000) {
        lastProgress = Date.now();
        assertUploadSpace(reservedUploadBytes());
        getDatabase().prepare("UPDATE day_assets SET progress=?,updated_at=? WHERE id=? AND owner=? AND state='processing'")
          .run(Math.min(99, Number(elapsed) / 1_000_000 / 36), Date.now(), job.id, owner);
      }
    });
    const segments = validateHlsFiles(temporary);
    signal.throwIfAborted();
    const current = dayRow(job.id);
    if (current.state !== "processing" || current.owner !== owner) throw new DayError(409, "처리 소유권이 변경되었습니다.");
    // The directory becomes publicly visible only when all files and the DB state are ready.
    await rm(target, { recursive: true, force: true });
    await rename(temporary, target);
    ready = getDatabase().prepare(`UPDATE day_assets SET state='ready',width=?,height=?,duration=?,fps=?,audio=?,segments=?,progress=100,error=NULL,owner=NULL,updated_at=?
      WHERE id=? AND owner=? AND state='processing'`).run(info.width, info.height, info.duration, info.fps, info.audio, JSON.stringify(segments), Date.now(), job.id, owner).changes === 1;
  } catch (error) {
    getDatabase().prepare("UPDATE day_assets SET state=?,progress=0,error=?,owner=NULL,updated_at=? WHERE id=? AND owner=? AND state='processing'")
      .run(signal.aborted ? "queued" : "error", signal.aborted ? null : error instanceof Error ? error.message : "HLS 처리에 실패했습니다.", Date.now(), job.id, owner);
  } finally { await rm(temporary, { recursive: true, force: true }); }
  // Cleanup failure must never turn a published HLS asset into a failed job.
  if (ready) {
    try {
      if (pruneReadyDaySources(job.id).errors) console.warn("24/7 source cleanup will retry during storage maintenance.");
    } catch { console.warn("24/7 source cleanup will retry during storage maintenance."); }
  }
}
